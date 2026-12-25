// SUN Workbench catalog backend.
//
// This module owns only its own JSON state. It never writes DSH host files,
// never spawns a process, and never performs a package install or download by
// itself. Side-effecting operations are two-step: the first call returns a
// disclosure for the client to show; the client repeats the same input with
// `confirmed: true`.
//
// Optional host seams (pass through createCatalog):
//   installLocal({package, version, integrity, ignoreScripts, directory, signal})
//     -> {ok:true, integrityVerified:true, scriptsDisabled:true}
//   connectHost({server, signal}) -> {active:boolean, runtimeVerified?:boolean}
//   disconnectHost({server, signal}) -> {ok:boolean}
// installLocal must accept only the supplied pinned package, verify its SHA-512
// integrity, and install with lifecycle scripts disabled. The catalog does not
// implement a default installer; absence of the seam disables local setup.
//
// Optional test seams: `fetchImpl`, `probeMcp`, `env`, `now`, `timeoutMs`.

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const STATE_VERSION = 1;
const STATE_FILENAME = 'catalog-state.json';
const MAX_STATE_BYTES = 512 * 1024;
const MAX_REPORT_BYTES = 64 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_REPORT_ROWS = 50;
const MAX_PATH_LENGTH = 4096;
const MAX_PATH_ENTRIES = 128;
const DEFAULT_TIMEOUT_MS = 10_000;
const MCP_PROTOCOL_REQUEST = '2025-11-25';
const MCP_PROTOCOLS = new Set(['2025-11-25', '2025-06-18', '2025-03-26']);
const MCP_ID_RE = /^[a-z][a-z0-9-]{1,39}$/;
const REPORT_STATUS_RE = /^[a-z][a-z0-9_]{0,39}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const GITHUB_REPORT_RE =
  /^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/(?:actions|blob|tree|issues|pull|security|releases|commit|discussions)(?:\/[A-Za-z0-9_.~:@+\-/]*)?)?\/?$/;

const MICROSOFT_LEARN = Object.freeze({
  id: 'microsoft-learn',
  name: 'Microsoft Learn',
  kind: 'remote-mcp',
  transport: 'streamable-http',
  endpoint: 'https://learn.microsoft.com/api/mcp',
  description: 'Microsoft Learn documentation and training via the public remote MCP endpoint.',
  sourceUrl: 'https://learn.microsoft.com/api/mcp',
});

const CONTEXT7 = Object.freeze({
  id: 'context7',
  name: 'Context7',
  kind: 'pinned-npm',
  package: '@upstash/context7-mcp',
  version: '4.9.15',
  integrity:
    'sha512-xRKsqgxQS2BAOXj4kD5rQUqnTYy9BzvdTHGF6umRQrabQGNHFLaKl5cbOumt/MoCQJUmTb5c9yChHb9mIOyEvQ==',
  bin: 'context7-mcp',
  mcpName: 'io.github.upstash/context7',
  registryUrl: 'https://registry.npmjs.org/%40upstash%2Fcontext7-mcp/4.9.15',
  description:
    'Pinned Context7 MCP package. The private checker only lists it; runtime verification requires local setup and a host probe.',
  sourceUrl: 'https://github.com/upstash/context7',
});

const MCP_DEFINITIONS = Object.freeze([MICROSOFT_LEARN, CONTEXT7]);
const CLI_DEFINITIONS = Object.freeze([
  Object.freeze({
    id: 'ffmpeg',
    name: 'FFmpeg',
    description: 'Existing FFmpeg executable registration. SUN does not download, execute, or test it.',
    sourceUrl: 'https://ffmpeg.org/',
    command: 'ffmpeg',
  }),
  Object.freeze({
    id: 'rea',
    name: 'REA',
    description: 'Existing local REA CLI registration. SUN does not download, execute, or test it.',
    sourceUrl: 'https://github.com/morluto/rea',
    command: 'rea',
    // REA's Windows install commonly exposes a .cmd wrapper. It may be shown
    // and registered as a curated entry, but the catalog never executes it and
    // marks it for host-side revalidation.
    allowWindowsCmdWrapper: true,
    cargoBinFallback: true,
  }),
]);
const ACTIONS = new Set([
  'catalog.list',
  'catalog.report',
  'catalog.probe',
  'catalog.connect',
  'catalog.disconnect',
  'catalog.register',
  'catalog.remove',
]);

class CatalogError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'CatalogError';
    this.code = code;
    this.isCatalogError = true;
    this.extra = extra;
  }
}

function fail(code, message, extra) {
  return new CatalogError(code, message, extra);
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function emptyState() {
  return {
    version: STATE_VERSION,
    mcp: { connections: {} },
    cli: { registrations: {} },
    report: null,
  };
}

function resolveRoot(root) {
  if (typeof root === 'string' && root.trim()) return path.resolve(root);
  if (root instanceof URL && root.protocol === 'file:') return fileURLToPath(root);
  if (isRecord(root)) {
    for (const key of ['dir', 'path', 'stateDir', 'dataDir', 'rootDir', 'root']) {
      const value = root[key];
      if (typeof value === 'string' && value.trim()) return path.resolve(value);
      if (value instanceof URL && value.protocol === 'file:') return fileURLToPath(value);
    }
  }
  throw new TypeError('createCatalog requires {root}: a directory path, file URL, or object with dir/path/stateDir/dataDir/root.');
}

function createSerialQueue() {
  let tail = Promise.resolve();
  return function enqueue(task) {
    const result = tail.then(task, task);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}

function checkSignal(signal) {
  if (signal?.aborted) throw fail('aborted', 'The operation was aborted.');
}

function readClock(now) {
  let value;
  try {
    value = typeof now === 'function' ? now() : now;
  } catch {
    throw fail('clock_error', 'The catalog clock could not be read.');
  }
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (!Number.isFinite(date.getTime())) throw fail('clock_error', 'The catalog clock returned an invalid time.');
  return date;
}

function isIsoTimestamp(value) {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function sanitizeGithubUrl(value) {
  if (typeof value !== 'string' || value.length > 1000) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'github.com' ||
    url.port ||
    url.username ||
    url.password ||
    !GITHUB_REPORT_RE.test(url.pathname)
  ) {
    return null;
  }
  return `https://github.com${url.pathname.replace(/\/$/, '')}`;
}

function normalizeId(value) {
  if (typeof value !== 'string') throw fail('invalid_input', 'A catalog id is required.');
  const id = value.trim().toLowerCase();
  if (!MCP_ID_RE.test(id)) throw fail('invalid_input', 'The catalog id is invalid.');
  return id;
}

function mcpDefinition(id) {
  return MCP_DEFINITIONS.find((definition) => definition.id === id) || null;
}

function cliDefinition(id) {
  return CLI_DEFINITIONS.find((definition) => definition.id === id) || null;
}

function reportCounts(rows) {
  const counts = { total: 0, runtimeVerified: 0, listedOnly: 0, notVerified: 0 };
  for (const row of rows || []) {
    counts.total += 1;
    if (row.verificationLevel === 'runtime-verified') counts.runtimeVerified += 1;
    else if (row.verificationLevel === 'listed-only') counts.listedOnly += 1;
    else counts.notVerified += 1;
  }
  return counts;
}

function validateState(value) {
  if (
    !isRecord(value) ||
    value.version !== STATE_VERSION ||
    !isRecord(value.mcp) ||
    !isRecord(value.mcp.connections) ||
    !isRecord(value.cli) ||
    !isRecord(value.cli.registrations)
  ) {
    throw fail('state_invalid', 'The catalog state file is not in a supported format.');
  }
  for (const registration of Object.values(value.cli.registrations)) {
    if (!isRecord(registration) || typeof registration.path !== 'string') {
      throw fail('state_invalid', 'The catalog state file contains an invalid CLI registration.');
    }
  }
  for (const connection of Object.values(value.mcp.connections)) {
    if (!isRecord(connection)) {
      throw fail('state_invalid', 'The catalog state file contains an invalid MCP connection.');
    }
  }
  if (
    value.report !== null &&
    (!isRecord(value.report) || !Array.isArray(value.report.rows) || !isIsoTimestamp(value.report.checkedAt))
  ) {
    throw fail('state_invalid', 'The catalog state file contains an invalid report.');
  }
  return value;
}

function reportRowText(row, key, max, { required = false, pattern } = {}) {
  const value = row[key];
  if (value === undefined || value === null) {
    if (required) throw fail('invalid_report', `Report row is missing ${key}.`);
    return null;
  }
  if (typeof value !== 'string') throw fail('invalid_report', `Report row ${key} must be text.`);
  const text = value.trim();
  if (!text || text.length > max || CONTROL_RE.test(text) || (pattern && !pattern.test(text))) {
    throw fail('invalid_report', `Report row ${key} is invalid.`);
  }
  return text;
}

function optionalReportInteger(row, key, min, max) {
  const value = row[key];
  if (value === undefined || value === null) return null;
  if (!Number.isInteger(value) || value < min || value > max) {
    throw fail('invalid_report', `Report row ${key} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

function classifyReportRow(status, protocol, toolCount, runtimeTest) {
  if (
    status === 'tools_listed' &&
    MCP_PROTOCOLS.has(protocol) &&
    Number.isInteger(toolCount) &&
    toolCount > 0 &&
    runtimeTest !== 'not_run'
  ) {
    return { verificationLevel: 'runtime-verified', runtimeVerified: true, listedOnly: false };
  }
  if (status === 'listed_only') {
    return { verificationLevel: 'listed-only', runtimeVerified: false, listedOnly: true };
  }
  return { verificationLevel: 'not-verified', runtimeVerified: false, listedOnly: false };
}

function normalizeReportRow(raw) {
  if (!isRecord(raw)) throw fail('invalid_report', 'Each report server row must be an object.');
  const name = reportRowText(raw, 'name', 80, { required: true });
  if (/\s/.test(name[0]) || /\s/.test(name[name.length - 1])) {
    throw fail('invalid_report', 'Report server names cannot start or end with whitespace.');
  }
  const status = reportRowText(raw, 'status', 40, { required: true, pattern: REPORT_STATUS_RE });
  const phase =
    reportRowText(raw, 'phase', 80) ||
    null;
  const protocol = reportRowText(raw, 'protocol', 40) || null;
  const serverVersion = reportRowText(raw, 'server_version', 80) || null;
  const version = reportRowText(raw, 'version', 40) || null;
  const runtimeTest = reportRowText(raw, 'runtime_test', 40) || null;
  const reason = reportRowText(raw, 'reason', 240) || null;
  const toolCount = optionalReportInteger(raw, 'tool_count_first_page', 0, 1_000_000);
  const httpStatus = optionalReportInteger(raw, 'http_status', 100, 599);
  const classification = classifyReportRow(status, protocol, toolCount, runtimeTest);
  return {
    name: name.replace(/\s+/g, ' '),
    status,
    phase,
    protocol,
    serverVersion,
    version,
    runtimeTest,
    reason,
    toolCount,
    httpStatus,
    ...classification,
  };
}

function parseImportedReport(raw, now) {
  let text;
  if (typeof raw === 'string') {
    if (Buffer.byteLength(raw, 'utf8') > MAX_REPORT_BYTES) {
      throw fail('report_too_large', 'The imported report is larger than 64 KiB.');
    }
    text = raw.replace(/^\uFEFF/, '');
  } else if (isRecord(raw)) {
    try {
      text = JSON.stringify(raw);
    } catch {
      throw fail('invalid_report', 'The imported report cannot be serialized.');
    }
    if (!text || Buffer.byteLength(text, 'utf8') > MAX_REPORT_BYTES) {
      throw fail('report_too_large', 'The imported report is larger than 64 KiB.');
    }
  } else {
    throw fail('invalid_report', 'The report must be a JSON object or JSON text.');
  }

  let parsed;
  try {
    parsed = typeof raw === 'string' ? JSON.parse(text) : raw;
  } catch {
    throw fail('invalid_report', 'The imported report is not valid JSON.');
  }
  if (!isRecord(parsed)) throw fail('invalid_report', 'The imported report must be a JSON object.');
  if (!isIsoTimestamp(parsed.checked_at)) {
    throw fail('invalid_report', 'The report checked_at value must be an ISO timestamp.');
  }
  const checkedMs = Date.parse(parsed.checked_at);
  const nowMs = now.getTime();
  if (checkedMs > nowMs + 15 * 60 * 1000) {
    throw fail('invalid_report', 'The report checked_at value is in the future.');
  }
  if (!Array.isArray(parsed.servers) || parsed.servers.length < 1 || parsed.servers.length > MAX_REPORT_ROWS) {
    throw fail('invalid_report', `The report must contain between 1 and ${MAX_REPORT_ROWS} server rows.`);
  }

  const seen = new Set();
  const rows = [];
  for (const rawRow of parsed.servers) {
    const row = normalizeReportRow(rawRow);
    const key = row.name.toLowerCase();
    if (seen.has(key)) throw fail('invalid_report', 'The report contains duplicate server names.');
    seen.add(key);
    rows.push(row);
  }
  return { checkedAt: new Date(checkedMs).toISOString(), rows };
}

function reportSummary(report, configuredUrl) {
  const privateReportUrl = report?.privateReportUrl || configuredUrl || null;
  if (!report) {
    return {
      available: false,
      importedAt: null,
      checkedAt: null,
      privateReportUrl,
      counts: { total: 0, runtimeVerified: 0, listedOnly: 0, notVerified: 0 },
    };
  }
  return {
    available: true,
    importedAt: report.importedAt || null,
    checkedAt: report.checkedAt,
    privateReportUrl,
    counts: reportCounts(report.rows),
  };
}

function reportDetails(report, configuredUrl) {
  const summary = reportSummary(report, configuredUrl);
  return {
    ...summary,
    verificationBasis: 'imported-checker-report',
    rows: report ? report.rows : [],
  };
}

function stateReadError() {
  return fail('state_unreadable', 'The catalog state file could not be read.');
}

function executableTypeError() {
  return fail(
    'unsupported_executable',
    'Only an existing native executable may be registered. The curated REA Windows .cmd wrapper may be recorded but is never executed; other scripts and .cmd/.bat files are not accepted.',
  );
}

function validateLocalAbsolutePath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw fail('invalid_path', 'An absolute executable path is required.');
  }
  if (rawPath.length > MAX_PATH_LENGTH || rawPath.includes('\0') || CONTROL_RE.test(rawPath)) {
    throw fail('invalid_path', 'The executable path is invalid or too long.');
  }
  const normalized = path.normalize(rawPath);
  if (!path.isAbsolute(normalized)) {
    throw fail('invalid_path', 'The executable path must be absolute.');
  }
  if (process.platform === 'win32') {
    // Reject UNC and device paths (including \\?\ and \\.\). They can trigger
    // network access and are not normal local CLI registrations.
    if (!/^[A-Za-z]:[\\/]/.test(normalized)) {
      throw fail('invalid_path', 'The executable path must be a local drive-letter path.');
    }
  } else if (!normalized.startsWith('/')) {
    throw fail('invalid_path', 'The executable path must be absolute.');
  }
  return normalized;
}

function classifyExecutablePath(candidate, allowWindowsCmd) {
  const extension = path.extname(candidate).toLowerCase();
  if (process.platform === 'win32') {
    if (extension === '.exe') return 'native';
    if (allowWindowsCmd && extension === '.cmd') return 'script-wrapper';
    throw executableTypeError();
  }
  if (
    [
      '.cmd',
      '.bat',
      '.ps1',
      '.sh',
      '.bash',
      '.zsh',
      '.fish',
      '.vbs',
      '.js',
      '.mjs',
      '.cjs',
      '.py',
      '.pl',
      '.rb',
      '.php',
    ].includes(extension)
  ) {
    throw executableTypeError();
  }
  return 'native';
}

async function inspectExecutable(rawPath, { allowWindowsCmd = false } = {}) {
  let normalized;
  let kind;
  try {
    normalized = validateLocalAbsolutePath(rawPath);
    kind = classifyExecutablePath(normalized, allowWindowsCmd);
  } catch (error) {
    if (error instanceof CatalogError) return { ok: false, code: error.code };
    return { ok: false, code: 'invalid_path' };
  }

  let resolved;
  try {
    resolved = await fs.realpath(normalized);
  } catch (error) {
    return { ok: false, code: error?.code === 'ENOENT' ? 'path_not_found' : 'path_unreadable' };
  }
  if (resolved.length > MAX_PATH_LENGTH) return { ok: false, code: 'invalid_path' };
  try {
    validateLocalAbsolutePath(resolved);
    kind = classifyExecutablePath(resolved, allowWindowsCmd);
  } catch (error) {
    if (error instanceof CatalogError) return { ok: false, code: error.code };
    return { ok: false, code: 'invalid_path' };
  }

  let stat;
  try {
    stat = await fs.stat(resolved);
  } catch (error) {
    return { ok: false, code: error?.code === 'ENOENT' ? 'path_not_found' : 'path_unreadable' };
  }
  if (!stat.isFile()) return { ok: false, code: 'path_not_file' };
  if (kind === 'script-wrapper') {
    // A curated Windows .cmd wrapper is metadata only. It is deliberately not
    // executed or parsed as a command. The host must revalidate it before use.
    return { ok: true, path: resolved, requestedPath: normalized, executableKind: 'script-wrapper' };
  }

  let header;
  let handle;
  try {
    handle = await fs.open(resolved, 'r');
    const buffer = Buffer.alloc(4);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    header = buffer.subarray(0, bytesRead);
  } catch {
    return { ok: false, code: 'path_unreadable' };
  } finally {
    if (handle) await handle.close().catch(() => undefined);
  }

  if (process.platform === 'win32') {
    if (header.length < 2 || header[0] !== 0x4d || header[1] !== 0x5a) {
      return { ok: false, code: 'unverifiable_executable' };
    }
  } else {
    if ((stat.mode & 0o111) === 0) return { ok: false, code: 'not_executable' };
    const elf = header.length >= 4 && header[0] === 0x7f && header[1] === 0x45 && header[2] === 0x4c && header[3] === 0x46;
    const machO =
      header.length >= 4 &&
      ((header[0] === 0xfe && header[1] === 0xed && header[2] === 0xfa && (header[3] === 0xce || header[3] === 0xcf)) ||
        (header[0] === 0xce && header[1] === 0xfa && header[2] === 0xed && header[3] === 0xfe) ||
        (header[0] === 0xcf && header[1] === 0xfa && header[2] === 0xed && header[3] === 0xfe));
    if ((header[0] === 0x23 && header[1] === 0x21) || (!elf && !machO)) {
      return { ok: false, code: 'unverifiable_executable' };
    }
  }
  return { ok: true, path: resolved, requestedPath: normalized, executableKind: 'native' };
}

function environmentValue(env, wanted) {
  if (!isRecord(env)) return undefined;
  if (typeof env[wanted] === 'string') return env[wanted];
  const key = Object.keys(env).find((name) => name.toLowerCase() === wanted.toLowerCase());
  return key && typeof env[key] === 'string' ? env[key] : undefined;
}

function executableCandidates(definition) {
  if (process.platform !== 'win32') return [{ name: definition.command, allowWindowsCmd: false }];
  const candidates = [{ name: `${definition.command}.exe`, allowWindowsCmd: false }];
  if (definition.allowWindowsCmdWrapper) {
    candidates.push({ name: `${definition.command}.cmd`, allowWindowsCmd: true });
  }
  return candidates;
}

async function findOnPath(definition, env) {
  const pathValue = environmentValue(env, 'PATH');
  const candidates = executableCandidates(definition);
  const entries = (pathValue || '').split(path.delimiter).slice(0, MAX_PATH_ENTRIES);
  for (let entry of entries) {
    entry = entry.trim().replace(/^"(.*)"$/, '$1');
    if (!entry || entry.length > MAX_PATH_LENGTH) continue;
    for (const candidate of candidates) {
      let fullPath;
      try {
        validateLocalAbsolutePath(entry);
        fullPath = path.join(entry, candidate.name);
        validateLocalAbsolutePath(fullPath);
      } catch {
        continue;
      }
      const inspected = await inspectExecutable(fullPath, { allowWindowsCmd: candidate.allowWindowsCmd });
      if (inspected.ok) return { path: inspected.path, executableKind: inspected.executableKind, source: 'PATH' };
    }
  }

  if (process.platform === 'win32' && definition.cargoBinFallback) {
    const home = environmentValue(env, 'USERPROFILE') || environmentValue(env, 'HOME');
    const cargoHome = environmentValue(env, 'CARGO_HOME') || (home && path.join(home, '.cargo'));
    if (cargoHome && cargoHome.length <= MAX_PATH_LENGTH) {
      for (const candidate of candidates) {
        let fullPath;
        try {
          validateLocalAbsolutePath(cargoHome);
          fullPath = path.join(cargoHome, 'bin', candidate.name);
          validateLocalAbsolutePath(fullPath);
        } catch {
          continue;
        }
        const inspected = await inspectExecutable(fullPath, { allowWindowsCmd: candidate.allowWindowsCmd });
        if (inspected.ok) {
          return { path: inspected.path, executableKind: inspected.executableKind, source: 'cargo-bin' };
        }
      }
    }
  }
  return null;
}

function registrationFor(state, id) {
  return hasOwn(state.cli.registrations, id) ? state.cli.registrations[id] : null;
}

async function verifyRegistration(id, registration) {
  const definition = cliDefinition(id);
  return inspectExecutable(registration.path, {
    allowWindowsCmd: process.platform === 'win32' && definition?.allowWindowsCmdWrapper === true,
  });
}

async function buildCli(state, env) {
  const entries = [];
  const ids = new Set(CLI_DEFINITIONS.map((definition) => definition.id));
  for (const id of Object.keys(state.cli.registrations)) {
    if (MCP_DEFINITIONS.some((definition) => definition.id === id)) continue;
    if (MCP_ID_RE.test(id)) ids.add(id);
  }

  for (const id of [...ids].sort()) {
    const builtin = cliDefinition(id);
    const registration = registrationFor(state, id);
    if (!builtin && !registration) continue;
    const displayName =
      builtin?.name ||
      (typeof registration?.name === 'string' && registration.name.trim()
        ? registration.name.trim().slice(0, 80)
        : id);

    let status;
    let executablePath = null;
    let source = null;
    let reason = null;
    let executableKind = null;
    if (registration) {
      const inspected = await verifyRegistration(id, registration);
      source = 'registration';
      if (inspected.ok) {
        status = 'registered';
        executablePath = inspected.path;
        executableKind = inspected.executableKind;
      } else {
        status = 'unusable';
        executablePath = typeof registration.path === 'string' ? registration.path : null;
        reason = inspected.code;
      }
    } else if (builtin) {
      const detected = await findOnPath(builtin, env);
      if (detected) {
        status = 'found';
        executablePath = detected.path;
        executableKind = detected.executableKind;
        source = detected.source;
      } else {
        status = 'not_found';
      }
    } else {
      continue;
    }

    entries.push({
      id,
      name: displayName,
      kind: 'cli',
      custom: !builtin,
      description: builtin?.description || 'Custom existing executable registration. SUN does not execute it.',
      sourceUrl: builtin?.sourceUrl || null,
      status,
      path: executablePath,
      source,
      executableKind,
      scriptWrapper: executableKind === 'script-wrapper',
      requiresHostRevalidation: executableKind === 'script-wrapper',
      catalogExecutes: false,
      registeredAt: registration?.registeredAt || null,
      removable: Boolean(registration),
      canRegister: true,
      runtimeVerified: false,
      verificationLevel: 'not-run',
      reason,
    });
  }
  return entries;
}

function buildHostDescriptor(definition, connection = null) {
  if (definition.kind === 'remote-mcp') {
    return {
      id: definition.id,
      name: definition.name,
      kind: 'remote-mcp',
      transport: definition.transport,
      endpoint: definition.endpoint,
    };
  }
  return {
    id: definition.id,
    name: definition.name,
    kind: 'local-npm',
    package: definition.package,
    version: definition.version,
    integrity: definition.integrity,
    bin: definition.bin,
    mcpName: definition.mcpName,
  };
}

function connectionPublic(definition, connection) {
  if (!connection) return null;
  return {
    configuredAt: connection.configuredAt || connection.connectedAt || null,
    kind: definition.kind,
    hostIntegration: connection.host?.active === true ? 'connected' : 'pending',
    pendingHostIntegration: connection.host?.active !== true,
    hostActive: connection.host?.active === true,
    hostRuntimeVerified: connection.host?.active === true && connection.host?.runtimeVerified === true,
    hostConfigured: connection.host?.configured === true,
    runtimeVerified: connection.runtimeVerified === true,
    verifiedAt: connection.verifiedAt || null,
    protocol: connection.protocol || null,
    serverVersion: connection.serverVersion || null,
    toolCount: Number.isInteger(connection.toolCount) ? connection.toolCount : null,
    installedAt: connection.installedAt || null,
    package: connection.package || null,
    version: connection.version || null,
  };
}

function checkerForRow(row, checkedAt) {
  if (!row) return null;
  return {
    basis: 'imported-checker-report',
    checkedAt,
    status: row.status,
    phase: row.phase || null,
    protocol: row.protocol || null,
    serverVersion: row.serverVersion || null,
    toolCount: row.toolCount ?? null,
    httpStatus: row.httpStatus ?? null,
    version: row.version || null,
    runtimeTest: row.runtimeTest || null,
    reason: row.reason || null,
    verificationLevel: row.verificationLevel,
    listedOnly: row.listedOnly === true,
    runtimeVerified: row.runtimeVerified === true,
  };
}

async function buildCatalog(state, { env, installLocal }) {
  const rows = new Map();
  if (state.report) {
    for (const row of state.report.rows) rows.set(row.name.toLowerCase(), row);
  }

  const mcp = [];
  for (const definition of MCP_DEFINITIONS) {
    const connection = hasOwn(state.mcp.connections, definition.id)
      ? state.mcp.connections[definition.id]
      : null;
    const row = rows.get(definition.name.toLowerCase()) || null;
    const checker = checkerForRow(row, state.report?.checkedAt || null);
    const liveRuntimeVerified =
      connection?.runtimeVerified === true ||
      (connection?.host?.active === true && connection?.host?.runtimeVerified === true);
    const runtimeSources = [];
    if (checker?.runtimeVerified) runtimeSources.push('checker-report');
    if (liveRuntimeVerified) runtimeSources.push('live-probe');
    const hostActive = connection?.host?.active === true;
    mcp.push({
      id: definition.id,
      name: definition.name,
      kind: definition.kind,
      description: definition.description,
      sourceUrl: definition.sourceUrl,
      transport: definition.kind === 'remote-mcp' ? definition.transport : null,
      endpoint: definition.kind === 'remote-mcp' ? definition.endpoint : null,
      package:
        definition.kind === 'pinned-npm'
          ? {
              name: definition.package,
              version: definition.version,
              integrity: definition.integrity,
              bin: definition.bin,
            }
          : null,
      registryUrl: definition.registryUrl || null,
      configured: Boolean(connection),
      connected: hostActive,
      hostActive,
      hostIntegration: connection ? (hostActive ? 'connected' : 'pending') : 'not-configured',
      pendingHostIntegration: Boolean(connection) && !hostActive,
      hostedByWorkbenchOnly: Boolean(connection) && !hostActive,
      runtimeVerified: Boolean(checker?.runtimeVerified || liveRuntimeVerified),
      liveRuntimeVerified,
      verifiedSources: runtimeSources,
      listedOnly: checker?.listedOnly === true,
      verificationLevel:
        checker?.runtimeVerified || liveRuntimeVerified
          ? 'runtime-verified'
          : checker?.listedOnly
            ? 'listed-only'
            : 'not-verified',
      checker,
      connection: connectionPublic(definition, connection),
      localSetupAvailable: definition.kind === 'pinned-npm' ? typeof installLocal === 'function' : undefined,
    });
  }

  const cli = await buildCli(state, env);
  const summary = {
    mcp: {
      total: mcp.length,
      configured: mcp.filter((entry) => entry.configured).length,
      connected: mcp.filter((entry) => entry.connected).length,
      runtimeVerified: mcp.filter((entry) => entry.runtimeVerified).length,
    },
    cli: {
      total: cli.length,
      registered: cli.filter((entry) => entry.status === 'registered').length,
      found: cli.filter((entry) => entry.status === 'found').length,
      notFound: cli.filter((entry) => entry.status === 'not_found').length,
      unusable: cli.filter((entry) => entry.status === 'unusable').length,
    },
  };
  return { catalog: { mcp, cli }, summary };
}

function integrationInfo({ connectHost, disconnectHost, installLocal }) {
  return {
    hostAdapterConfigured: typeof connectHost === 'function',
    hostDisconnectAdapterConfigured: typeof disconnectHost === 'function',
    packageInstallerConfigured: typeof installLocal === 'function',
    hostIntegration: 'pending-parent-integration',
    modelToolAvailability: 'not-proven',
    note: 'Catalog and checker status do not prove that a DSH model can call these tools. Host activation belongs to the parent integration; DSH tool discovery is required to verify model availability.',
  };
}

function connectDisclosure(definition, hostConfigured) {
  if (definition.kind === 'remote-mcp') {
    const host = hostConfigured
      ? ' The configured host adapter may register this server for use in DSH.'
      : ' No host adapter is configured, so this is stored in Workbench only and will not become active in a DSH conversation.';
    return `Connect SUN Workbench to the curated Microsoft Learn remote MCP endpoint (${definition.endpoint}). This sends an MCP initialize and tools/list probe to Microsoft over HTTPS and saves the verified connection in Workbench state. It downloads or installs nothing.${host} Availability is not a safety review.`;
  }
  return `Install only the pinned package ${definition.package}@${definition.version} into SUN Workbench data using the configured local installer. The installer must verify SHA-512 integrity ${definition.integrity} and install with lifecycle scripts disabled. No other package or version is allowed. This grants the installer permission to download that exact package and its declared dependencies. Runtime use is not verified until a host probe succeeds.`;
}

function registerDisclosure(id, rawPath) {
  const target = cliDefinition(id);
  return `Register the existing executable at "${rawPath}" as the ${target?.name || id} CLI in Workbench state${target ? '' : ' (custom entry)'}. SUN will not execute or download it and accepts no command arguments or environment overrides. Only a local native executable path is accepted, except that the curated REA Windows .cmd wrapper may be recorded as non-executed metadata. This does not change any DSH host settings.`;
}

function removeDisclosure(id) {
  return `Remove the ${id} CLI entry from Workbench state. This forgets any registered path only; it does not delete, uninstall, or modify an executable or any host configuration.`;
}

function disconnectDisclosure(id) {
  return `Remove the Workbench connection record for ${id}. For Context7 this does not uninstall the pinned package. If the host adapter marked it active, the configured host adapter will be asked to remove that registration.`;
}

function reportDisclosure(checkedAt, counts) {
  return `Replace the stored MCP status report with the supplied checker JSON (checked at ${checkedAt}; ${counts.total} rows: ${counts.runtimeVerified} runtime-verified, ${counts.listedOnly} listed-only, ${counts.notVerified} not verified). The file is untrusted metadata. Runtime verification is only assigned to rows explicitly reporting tools_listed with a supported protocol and a positive tool count; registry listing remains listed-only. Importing a report is not a safety review and does not connect anything.`;
}

function probeDisclosure(definition) {
  return `Probe the curated ${definition.name} remote MCP endpoint (${definition.endpoint}) using an HTTPS initialize and tools/list request. This contacts Microsoft and does not save a connection or install anything. Availability is not a safety review.`;
}

function confirmResult(action, disclosure, proposal) {
  return {
    ok: true,
    action,
    performed: false,
    confirmationRequired: true,
    disclosure,
    proposal,
  };
}

function errorResult(action, error) {
  const outputAction = typeof action === 'string' ? action : 'unknown';
  if (error?.isCatalogError) {
    return {
      ok: false,
      action: outputAction,
      error: { code: error.code, message: error.message, ...(error.extra || {}) },
    };
  }
  if (error?.name === 'AbortError') {
    return { ok: false, action: outputAction, error: { code: 'aborted', message: 'The operation was aborted.' } };
  }
  return {
    ok: false,
    action: outputAction,
    error: { code: 'internal_error', message: 'The catalog operation failed.' },
  };
}

function raceWithSignal(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(fail('aborted', 'The operation was aborted.'));
      return;
    }
    const onAbort = () => reject(fail('aborted', 'The operation was aborted.'));
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

async function readResponseText(response, signal) {
  let reader;
  try {
    reader = response?.body?.getReader?.();
  } catch {
    reader = null;
  }
  if (!reader) {
    if (typeof response?.text !== 'function') {
      throw fail('probe_invalid_response', 'The MCP endpoint returned an unreadable response.');
    }
    const text = await raceWithSignal(response.text(), signal);
    if (Buffer.byteLength(String(text), 'utf8') > MAX_RESPONSE_BYTES) {
      throw fail('probe_response_too_large', 'The MCP endpoint response was too large.');
    }
    return String(text);
  }
  const decoder = new TextDecoder();
  let total = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await raceWithSignal(reader.read(), signal);
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        throw fail('probe_response_too_large', 'The MCP endpoint response was too large.');
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

function validateRpcResponse(message, expectedId) {
  if (!isRecord(message) || message.jsonrpc !== '2.0' || message.id !== expectedId) {
    throw fail('probe_invalid_response', 'The MCP endpoint returned a mismatched JSON-RPC response.');
  }
  if (hasOwn(message, 'error')) {
    throw fail('probe_rpc_error', 'The MCP endpoint returned a JSON-RPC error.');
  }
  if (!isRecord(message.result)) {
    throw fail('probe_invalid_response', 'The MCP endpoint returned an invalid JSON-RPC result.');
  }
  return message.result;
}

function parseSseEventData(event, expectedId) {
  let parsed;
  try {
    parsed = JSON.parse(event.join('\n'));
  } catch {
    throw fail('probe_invalid_response', 'The MCP endpoint returned malformed event data.');
  }
  if (
    isRecord(parsed) &&
    parsed.jsonrpc === '2.0' &&
    parsed.id === expectedId &&
    (hasOwn(parsed, 'result') || hasOwn(parsed, 'error'))
  ) {
    return parsed;
  }
  return null;
}

function parseSseText(text, expectedId) {
  const event = [];
  for (const line of text.split(/\r\n|\n|\r/)) {
    if (line === '') {
      if (event.length) {
        const message = parseSseEventData(event, expectedId);
        event.length = 0;
        if (message) return validateRpcResponse(message, expectedId);
      }
    } else if (line.startsWith('data:')) {
      event.push(line.slice(5).replace(/^ /, ''));
    }
  }
  if (event.length) {
    const message = parseSseEventData(event, expectedId);
    if (message) return validateRpcResponse(message, expectedId);
  }
  throw fail('probe_invalid_response', 'The MCP endpoint did not return the expected JSON-RPC response.');
}

async function readSseMessage(response, expectedId, signal) {
  let reader;
  try {
    reader = response?.body?.getReader?.();
  } catch {
    reader = null;
  }
  if (!reader) {
    const text = await readResponseText(response, signal);
    return parseSseText(text, expectedId);
  }

  const decoder = new TextDecoder();
  const event = [];
  let buffer = '';
  let total = 0;
  const handleLine = (line) => {
    if (line === '') {
      if (!event.length) return null;
      const message = parseSseEventData(event, expectedId);
      event.length = 0;
      return message;
    }
    if (line.startsWith('data:')) event.push(line.slice(5).replace(/^ /, ''));
    return null;
  };
  try {
    while (true) {
      const { done, value } = await raceWithSignal(reader.read(), signal);
      if (done) {
        buffer += decoder.decode();
        break;
      }
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        throw fail('probe_response_too_large', 'The MCP endpoint response was too large.');
      }
      buffer += decoder.decode(value, { stream: true });
      while (true) {
        let line = null;
        const lf = buffer.indexOf('\n');
        if (lf >= 0) {
          line = buffer.slice(0, lf);
          buffer = buffer.slice(lf + 1);
          if (line.endsWith('\r')) line = line.slice(0, -1);
        } else {
          const cr = buffer.indexOf('\r');
          if (cr >= 0 && cr < buffer.length - 1) {
            line = buffer.slice(0, cr);
            buffer = buffer.slice(cr + 1);
            if (buffer.startsWith('\n')) buffer = buffer.slice(1);
          } else {
            break;
          }
        }
        const message = handleLine(line);
        if (message) return validateRpcResponse(message, expectedId);
      }
    }
    for (const line of buffer.split(/\r\n|\n|\r/)) {
      const message = handleLine(line);
      if (message) return validateRpcResponse(message, expectedId);
    }
    if (event.length) {
      const message = parseSseEventData(event, expectedId);
      if (message) return validateRpcResponse(message, expectedId);
    }
    throw fail('probe_invalid_response', 'The MCP endpoint did not return the expected JSON-RPC response.');
  } finally {
    // Return as soon as the matching event arrives; an SSE response may stay
    // open after that. Cancelling the reader releases the HTTP body.
    await reader.cancel().catch(() => undefined);
  }
}

async function readMcpMessage(response, expectedId, signal) {
  const contentType = (response?.headers?.get?.('content-type') || '').split(';')[0].trim().toLowerCase();
  if (contentType === 'application/json') {
    const text = await readResponseText(response, signal);
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      throw fail('probe_invalid_response', 'The MCP endpoint returned invalid JSON.');
    }
    return validateRpcResponse(message, expectedId);
  }
  if (contentType === 'text/event-stream') {
    return readSseMessage(response, expectedId, signal);
  }
  throw fail('probe_invalid_response', 'The MCP endpoint returned an unsupported content type.');
}

function safeSessionId(value) {
  if (typeof value !== 'string' || !value || value.length > 512 || CONTROL_RE.test(value)) return null;
  return value;
}

function safeServerText(value, max) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= max && !CONTROL_RE.test(trimmed) ? trimmed : null;
}

async function defaultProbeMcp(definition, options) {
  const { fetchImpl, signal, timeoutMs } = options;
  if (typeof fetchImpl !== 'function') {
    throw fail('probe_unavailable', 'No fetch implementation is available for the MCP probe.');
  }
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  timer.unref?.();
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  const endpoint = definition.endpoint;
  const headers = {
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
  };

  const post = async (body, { expectResult = true } = {}) => {
    checkSignal(signal);
    const response = await raceWithSignal(
      fetchImpl(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
        redirect: 'error',
      }),
      controller.signal,
    );
    if (!response || response.ok === false) {
      const status = Number.isInteger(response?.status) ? response.status : null;
      throw fail(
        status === 401 || status === 403 ? 'authentication_required' : 'probe_http_error',
        `The MCP endpoint returned ${status ? `HTTP ${status}` : 'an error response'}.`,
        status ? { httpStatus: status } : {},
      );
    }
    const sessionId = safeSessionId(response.headers?.get?.('mcp-session-id'));
    if (expectResult) {
      return {
        result: await readMcpMessage(response, body.id, controller.signal),
        sessionId,
      };
    }
    try {
      await response.body?.cancel?.();
    } catch {
      // The notification response body is intentionally discarded.
    }
    return { result: null, sessionId };
  };

  try {
    const initializeResponse = await post({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: MCP_PROTOCOL_REQUEST,
        capabilities: {},
        clientInfo: { name: 'sun-workbench', version: '1.0.0' },
      },
    });
    const initialized = initializeResponse.result;
    const protocol = initialized.protocolVersion;
    if (!MCP_PROTOCOLS.has(protocol)) {
      throw fail('probe_unsupported_protocol', 'The MCP endpoint negotiated an unsupported protocol version.');
    }
    headers['mcp-protocol-version'] = protocol;
    if (initializeResponse.sessionId) headers['mcp-session-id'] = initializeResponse.sessionId;

    await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, { expectResult: false });
    const listResponse = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const listed = listResponse.result;
    if (
      !Array.isArray(listed.tools) ||
      listed.tools.length === 0 ||
      !listed.tools.every((tool) => isRecord(tool) && safeServerText(tool.name, 200))
    ) {
      throw fail('probe_invalid_tool_list', 'The MCP endpoint returned an invalid tools list.');
    }
    return {
      protocol,
      serverName: safeServerText(initialized.serverInfo?.name, 80),
      serverVersion: safeServerText(initialized.serverInfo?.version, 80),
      toolCount: listed.tools.length,
    };
  } catch (error) {
    if (signal?.aborted) throw fail('aborted', 'The operation was aborted.');
    if (timedOut) throw fail('probe_timeout', 'The MCP probe timed out.');
    if (error?.code === 'aborted' || error?.name === 'AbortError') {
      throw fail('aborted', 'The operation was aborted.');
    }
    if (error?.isCatalogError) throw error;
    throw fail('probe_failed', 'The MCP probe failed. The endpoint may be unavailable or incompatible.');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

function normalizeProbeResult(result) {
  if (!isRecord(result) || !MCP_PROTOCOLS.has(result.protocol)) {
    throw fail('probe_invalid_response', 'The MCP probe returned an invalid protocol result.');
  }
  const toolCount = result.toolCount;
  if (!Number.isInteger(toolCount) || toolCount < 1 || toolCount > 1_000_000) {
    throw fail('probe_invalid_response', 'The MCP probe returned an invalid tool count.');
  }
  return {
    protocol: result.protocol,
    serverName: safeServerText(result.serverName, 80),
    serverVersion: safeServerText(result.serverVersion, 80),
    toolCount,
  };
}

function hostConnectResult(definition, hostResult) {
  if (!isRecord(hostResult)) {
    return { configured: true, active: false, runtimeVerified: false, error: 'host_adapter_invalid' };
  }
  const active = hostResult.active === true;
  return {
    configured: true,
    active,
    runtimeVerified: active && hostResult.runtimeVerified === true,
    error: active ? null : typeof hostResult.error === 'string' ? 'host_adapter_inactive' : 'host_adapter_inactive',
  };
}

export function createCatalog(options = {}) {
  const {
    root,
    env = process.env,
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    now = () => new Date(),
    installLocal,
    connectHost,
    disconnectHost,
    probeMcp,
    reportUrl,
  } = options;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120_000) {
    throw new TypeError('timeoutMs must be an integer between 100 and 120000.');
  }
  const rootDir = resolveRoot(root);
  const stateFile = path.join(rootDir, STATE_FILENAME);
  const configuredReportUrl = sanitizeGithubUrl(reportUrl || environmentValue(env, 'SUN_MCP_REPORT_URL'));
  const enqueue = createSerialQueue();

  async function loadState() {
    let text;
    try {
      text = await fs.readFile(stateFile, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') return emptyState();
      throw stateReadError();
    }
    if (text.length > MAX_STATE_BYTES) {
      throw fail('state_invalid', 'The catalog state file is too large.');
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw fail('state_invalid', 'The catalog state file is not valid JSON.');
    }
    return validateState(parsed);
  }

  async function saveState(state) {
    let text;
    try {
      text = `${JSON.stringify(state, null, 2)}\n`;
    } catch {
      throw fail('state_write_failed', 'The catalog state could not be serialized.');
    }
    if (text.length > MAX_STATE_BYTES) {
      throw fail('state_write_failed', 'The catalog state is too large.');
    }
    await fs.mkdir(rootDir, { recursive: true }).catch(() => {
      throw fail('state_write_failed', 'The catalog data directory could not be created.');
    });
    const temporary = path.join(rootDir, `.${STATE_FILENAME}.${process.pid}.${randomUUID()}.tmp`);
    try {
      await fs.writeFile(temporary, text, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      await fs.rename(temporary, stateFile);
    } catch {
      throw fail('state_write_failed', 'The catalog state could not be saved.');
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => undefined);
    }
  }

  async function decorate(state, extra = {}) {
    const { catalog, summary } = await buildCatalog(state, { env, installLocal });
    return {
      ok: true,
      catalog,
      report: reportSummary(state.report, configuredReportUrl),
      summary,
      integration: integrationInfo({ connectHost, disconnectHost, installLocal }),
      ...extra,
    };
  }

  async function probeServer(definition, signal) {
    const probe = probeMcp || defaultProbeMcp;
    let result;
    try {
      result = await probe(definition, { fetchImpl, signal, timeoutMs });
    } catch (error) {
      if (signal?.aborted || error?.code === 'aborted' || error?.name === 'AbortError') {
        throw fail('aborted', 'The operation was aborted.');
      }
      if (error?.isCatalogError) throw error;
      throw fail('probe_failed', 'The MCP probe failed. The endpoint may be unavailable or incompatible.');
    }
    if (signal?.aborted) throw fail('aborted', 'The operation was aborted.');
    return normalizeProbeResult(result);
  }

  async function tryConnectHost(definition, signal) {
    if (typeof connectHost !== 'function') {
      return { configured: false, active: false, runtimeVerified: false, error: null };
    }
    if (signal?.aborted) {
      return { configured: true, active: false, runtimeVerified: false, error: 'aborted' };
    }
    try {
      const result = await connectHost({ server: buildHostDescriptor(definition), signal });
      return hostConnectResult(definition, result);
    } catch {
      return {
        configured: true,
        active: false,
        runtimeVerified: false,
        error: signal?.aborted ? 'aborted' : 'host_adapter_failed',
      };
    }
  }

  async function runInstallLocal(definition, signal) {
    checkSignal(signal);
    let result;
    try {
      result = await installLocal({
        package: definition.package,
        version: definition.version,
        integrity: definition.integrity,
        ignoreScripts: true,
        directory: path.join(rootDir, 'packages', `${definition.id}-${definition.version}`),
        signal,
      });
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError' || error?.code === 'aborted') {
        throw fail('aborted', 'The operation was aborted.');
      }
      throw fail('install_failed', 'The configured local installer failed. No installation is recorded.');
    }
    if (!isRecord(result) || result.ok !== true) {
      throw fail('install_failed', 'The configured local installer did not confirm success. No installation is recorded.');
    }
    if (result.integrityVerified !== true) {
      throw fail(
        'install_integrity_unverified',
        'The configured local installer did not confirm SHA-512 integrity verification. No installation is recorded.',
      );
    }
    if (result.scriptsDisabled !== true) {
      throw fail(
        'install_scripts_not_disabled',
        'The configured local installer did not confirm lifecycle scripts were disabled. No installation is recorded.',
      );
    }
    return result;
  }

  function connectionNotice(definition, connection) {
    if (connection.host?.active) return null;
    if (definition.kind === 'remote-mcp') {
      return 'Pending host integration: the MCP endpoint was verified, but host activation belongs to the parent integration and is not recorded here. The Workbench connection is not proven usable by a DSH model.';
    }
    return 'Pending host integration: the pinned package installation is recorded, but host activation belongs to the parent integration. Context7 runtime use is not verified until a host probe succeeds.';
  }

  async function doConnect(input, signal) {
    const id = normalizeId(input.id);
    const definition = mcpDefinition(id);
    if (!definition) throw fail('unknown_server', 'The requested server is not in the curated catalog.');
    if (definition.kind === 'pinned-npm' && typeof installLocal !== 'function') {
      throw fail(
        'local_install_unavailable',
        'Context7 local setup is disabled because no pinned-package installer seam is configured. Nothing was installed.',
        { package: definition.package, version: definition.version, integrity: definition.integrity },
      );
    }
    if (input.confirmed !== true) {
      const proposal =
        definition.kind === 'remote-mcp'
          ? { id, endpoint: definition.endpoint, transport: definition.transport }
          : { id, package: definition.package, version: definition.version, integrity: definition.integrity, scripts: false };
      return confirmResult(
        'catalog.connect',
        connectDisclosure(definition, typeof connectHost === 'function'),
        proposal,
      );
    }
    checkSignal(signal);
    const state = await loadState();
    checkSignal(signal);
    const existing = hasOwn(state.mcp.connections, id) ? state.mcp.connections[id] : null;
    let connection;
    let notice = null;

    if (definition.kind === 'remote-mcp') {
      const probe = await probeServer(definition, signal);
      checkSignal(signal);
      const probedAt = readClock(now).toISOString();
      const host = existing?.host?.active === true ? existing.host : await tryConnectHost(definition, signal);
      connection = {
        id,
        kind: definition.kind,
        configuredAt: existing?.configuredAt || probedAt,
        verifiedAt: probedAt,
        runtimeVerified: true,
        protocol: probe.protocol,
        serverVersion: probe.serverVersion,
        toolCount: probe.toolCount,
        host,
      };
    } else {
      let installedAt = existing?.installedAt || null;
      let runtimeVerified = existing?.runtimeVerified === true;
      if (existing && (existing.version !== definition.version || existing.integrity !== definition.integrity)) {
        throw fail('installed_version_mismatch', 'A different Context7 package version is already recorded. Remove it before installing this pinned version.');
      }
      if (!existing) {
        await runInstallLocal(definition, signal);
        installedAt = readClock(now).toISOString();
        runtimeVerified = false;
      }
      const host = existing?.host?.active === true ? existing.host : await tryConnectHost(definition, signal);
      connection = {
        id,
        kind: definition.kind,
        configuredAt: existing?.configuredAt || installedAt,
        installedAt,
        runtimeVerified,
        package: definition.package,
        version: definition.version,
        integrity: definition.integrity,
        host,
      };
    }

    state.mcp.connections = { ...state.mcp.connections, [id]: connection };
    await saveState(state);
    notice = connectionNotice(definition, connection);
    const result = {
      id,
      kind: definition.kind,
      configured: true,
      connected: connection.host?.active === true,
      hostActive: connection.host?.active === true,
      hostIntegration: connection.host?.active === true ? 'connected' : 'pending',
      pendingHostIntegration: connection.host?.active !== true,
      runtimeVerified: connection.runtimeVerified === true || (connection.host?.active === true && connection.host?.runtimeVerified === true),
      scope: connection.host?.active
        ? 'host'
        : definition.kind === 'remote-mcp'
          ? 'workbench-verified'
          : 'workbench-installed',
      hostAdapterConfigured: typeof connectHost === 'function',
      notice,
    };
    return decorate(state, {
      action: 'catalog.connect',
      performed: true,
      result,
      ...(notice ? { notice } : {}),
    });
  }

  async function doDisconnect(input, signal) {
    const id = normalizeId(input.id);
    const definition = mcpDefinition(id);
    if (!definition) throw fail('unknown_server', 'The requested server is not in the curated catalog.');
    if (input.confirmed !== true) {
      return confirmResult('catalog.disconnect', disconnectDisclosure(id), { id });
    }
    checkSignal(signal);
    const state = await loadState();
    checkSignal(signal);
    const connection = hasOwn(state.mcp.connections, id) ? state.mcp.connections[id] : null;
    if (!connection) {
      return decorate(state, {
        action: 'catalog.disconnect',
        performed: false,
        result: { id, status: 'not_connected' },
        notice: 'No Workbench connection was recorded. Nothing was changed.',
      });
    }
    if (connection.host?.active === true) {
      if (typeof disconnectHost !== 'function') {
        throw fail(
          'host_disconnect_unavailable',
          'This connection is marked active in a host, but no host disconnect adapter is configured. The Workbench record was kept.',
        );
      }
      let hostResult;
      try {
        hostResult = await disconnectHost({ server: buildHostDescriptor(definition, connection), signal });
      } catch {
        throw fail('host_disconnect_failed', 'The host adapter could not remove the connection. The Workbench record was kept.');
      }
      // If the adapter completed successfully, commit the removal even if the
      // caller's signal was aborted meanwhile: the host side effect happened.
      if (isRecord(hostResult) && hostResult.ok === false) {
        throw fail('host_disconnect_failed', 'The host adapter could not remove the connection. The Workbench record was kept.');
      }
    }
    const connections = { ...state.mcp.connections };
    delete connections[id];
    state.mcp.connections = connections;
    await saveState(state);
    return decorate(state, {
      action: 'catalog.disconnect',
      performed: true,
      result: {
        id,
        status: 'disconnected',
        hostDeactivated: connection.host?.active === true,
        packageRetained: definition.kind === 'pinned-npm',
      },
      notice:
        definition.kind === 'pinned-npm'
          ? 'The Workbench connection was removed. The pinned package was not uninstalled.'
          : 'The Workbench connection was removed.',
    });
  }

  async function doProbe(input, signal) {
    const id = normalizeId(input.id);
    const definition = mcpDefinition(id);
    if (!definition) throw fail('unknown_server', 'The requested server is not in the curated catalog.');
    if (definition.kind !== 'remote-mcp') {
      throw fail('probe_unavailable', 'Only the curated remote Microsoft Learn MCP endpoint can be probed by this action.');
    }
    if (input.confirmed !== true) {
      return confirmResult('catalog.probe', probeDisclosure(definition), { id, endpoint: definition.endpoint });
    }
    checkSignal(signal);
    const probe = await probeServer(definition, signal);
    return {
      ok: true,
      action: 'catalog.probe',
      performed: true,
      probe: {
        id,
        name: definition.name,
        endpoint: definition.endpoint,
        ...probe,
        probedAt: readClock(now).toISOString(),
      },
      connectionStored: false,
      notice: 'The endpoint answered an initialize and tools/list probe. No connection was saved and model/tool availability in DSH is not proven.',
    };
  }

  async function doRegister(input, signal) {
    const id = normalizeId(input.id);
    if (MCP_DEFINITIONS.some((definition) => definition.id === id)) {
      throw fail('reserved_id', 'That id is reserved for a curated MCP entry.');
    }
    const rawPath = validateLocalAbsolutePath(input.path);
    if (input.confirmed !== true) {
      return confirmResult('catalog.register', registerDisclosure(id, rawPath), { id, path: rawPath });
    }
    checkSignal(signal);
    const builtin = cliDefinition(id);
    const allowWindowsCmd = process.platform === 'win32' && builtin?.allowWindowsCmdWrapper === true;
    const inspected = await inspectExecutable(rawPath, { allowWindowsCmd });
    if (!inspected.ok) {
      const messages = {
        invalid_path: 'The executable path is invalid.',
        path_not_found: 'The executable path does not exist.',
        path_not_file: 'The registered path is not a regular file.',
        path_unreadable: 'The executable path could not be read.',
        not_executable: 'The registered file is not executable.',
        unsupported_executable: 'Only a native executable may be registered; scripts and .cmd/.bat files are not accepted.',
        unverifiable_executable: 'The executable signature could not be verified.',
      };
      throw fail(inspected.code === 'unsupported_executable' ? 'unsupported_executable' : inspected.code, messages[inspected.code] || 'The executable path is not usable.');
    }
    const state = await loadState();
    checkSignal(signal);
    const existing = registrationFor(state, id);
    let name = null;
    if (!builtin) {
      if (typeof input.name === 'string' && input.name.trim()) {
        name = input.name.trim();
        if (name.length > 80 || CONTROL_RE.test(name)) {
          throw fail('invalid_input', 'The custom CLI name is invalid.');
        }
      } else {
        name = id;
      }
    }
    const registration = {
      id,
      kind: 'native-executable-path',
      name,
      path: inspected.path,
      requestedPath: inspected.requestedPath,
      executableKind: inspected.executableKind,
      registeredAt: readClock(now).toISOString(),
    };
    state.cli.registrations = { ...state.cli.registrations, [id]: registration };
    await saveState(state);
    return decorate(state, {
      action: 'catalog.register',
      performed: true,
      result: {
        id,
        name: builtin?.name || name,
        status: 'registered',
        path: inspected.path,
        executableKind: inspected.executableKind,
        scriptWrapper: inspected.executableKind === 'script-wrapper',
        requiresHostRevalidation: inspected.executableKind === 'script-wrapper',
        replaced: Boolean(existing),
        executed: false,
      },
      notice:
        inspected.executableKind === 'script-wrapper'
          ? 'The curated REA .cmd wrapper path was recorded as metadata only. It was not executed or inspected as a command; the host must revalidate it before any invocation.'
          : 'The existing executable path was recorded. It was not executed and no host settings were changed.',
    });
  }

  async function doRemove(input, signal) {
    const id = normalizeId(input.id);
    if (MCP_DEFINITIONS.some((definition) => definition.id === id)) {
      throw fail('unknown_cli', 'The requested id is not a CLI catalog entry.');
    }
    if (input.confirmed !== true) {
      return confirmResult('catalog.remove', removeDisclosure(id), { id });
    }
    checkSignal(signal);
    const state = await loadState();
    checkSignal(signal);
    const existing = registrationFor(state, id);
    if (!existing) {
      return decorate(state, {
        action: 'catalog.remove',
        performed: false,
        result: { id, status: 'not_registered' },
        notice: 'No Workbench registration was present. Nothing was removed.',
      });
    }
    const registrations = { ...state.cli.registrations };
    delete registrations[id];
    state.cli.registrations = registrations;
    await saveState(state);
    return decorate(state, {
      action: 'catalog.remove',
      performed: true,
      result: { id, status: 'removed', executableDeleted: false },
      notice: 'The Workbench registration was forgotten. The executable was not deleted or modified.',
    });
  }

  async function doReport(input, signal) {
    const hasReport = hasOwn(input, 'report');
    const hasReportJson = hasOwn(input, 'reportJson');
    if (hasReport && hasReportJson) {
      throw fail('invalid_input', 'Supply either report or reportJson, not both.');
    }
    if (!hasReport && !hasReportJson) {
      const state = await loadState();
      return decorate(state, {
        action: 'catalog.report',
        performed: false,
        report: reportDetails(state.report, configuredReportUrl),
      });
    }
    const raw = hasReport ? input.report : input.reportJson;
    const parsed = parseImportedReport(raw, readClock(now));
    const counts = reportCounts(parsed.rows);
    const reportLink =
      sanitizeGithubUrl(input.privateReportUrl) ||
      sanitizeGithubUrl(input.reportUrl) ||
      sanitizeGithubUrl(input.sourceUrl) ||
      configuredReportUrl ||
      null;
    if (input.confirmed !== true) {
      return confirmResult('catalog.report', reportDisclosure(parsed.checkedAt, counts), {
        checkedAt: parsed.checkedAt,
        counts,
        privateReportUrl: reportLink,
      });
    }
    checkSignal(signal);
    const state = await loadState();
    checkSignal(signal);
    state.report = {
      importedAt: readClock(now).toISOString(),
      checkedAt: parsed.checkedAt,
      privateReportUrl: reportLink,
      rows: parsed.rows,
    };
    await saveState(state);
    return decorate(state, {
      action: 'catalog.report',
      performed: true,
      report: reportDetails(state.report, configuredReportUrl),
      result: {
        status: 'report-imported',
        checkedAt: parsed.checkedAt,
        counts,
        privateReportUrl: reportLink,
      },
      notice: 'The checker report was imported as metadata. Listed-only entries remain listed-only; nothing was installed or connected.',
    });
  }

  async function dispatch(action, input, signal) {
    if (typeof action !== 'string' || !ACTIONS.has(action)) {
      return errorResult(action, fail('unknown_action', 'That catalog action is not supported.'));
    }
    if (signal?.aborted) return errorResult(action, fail('aborted', 'The operation was aborted.'));
    if (input !== undefined && input !== null && !isRecord(input)) {
      return errorResult(action, fail('invalid_input', 'Catalog input must be an object.'));
    }
    const safeInput = input || {};
    try {
      if (action === 'catalog.list') {
        checkSignal(signal);
        const state = await loadState();
        checkSignal(signal);
        return await decorate(state, { action, performed: false });
      }
      if (action === 'catalog.report') return await doReport(safeInput, signal);
      if (action === 'catalog.probe') return await doProbe(safeInput, signal);
      if (action === 'catalog.connect') return await doConnect(safeInput, signal);
      if (action === 'catalog.disconnect') return await doDisconnect(safeInput, signal);
      if (action === 'catalog.register') return await doRegister(safeInput, signal);
      if (action === 'catalog.remove') return await doRemove(safeInput, signal);
    } catch (error) {
      return errorResult(action, error);
    }
    return errorResult(action, fail('unknown_action', 'That catalog action is not supported.'));
  }

  return async function handle(action, input, signal) {
    return enqueue(() => dispatch(action, input, signal));
  };
}

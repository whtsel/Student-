// File-based SUN ↔ Arena help port (contract: port/README.md in the Student- repo).
// No credentials or API keys may ever enter a ticket.

import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export function renderTicket(ticket) {
  const slices = Array.isArray(ticket.contextSlices) ? ticket.contextSlices.join('\n') : String(ticket.contextSlices || '');
  return [
    `ID: ${ticket.id}`,
    `Created: ${ticket.created || new Date().toISOString()}`,
    'Approved by owner: yes',
    `Model: ${ticket.model || 'Garlic 9B (PS4)'}`,
    `Goal: ${ticket.goal || ''}`,
    `Garlic request: ${ticket.request || ''}`,
    `Notes: ${ticket.notes || ''}`,
    `Context slices: ${slices}`,
    `Workspace: ${ticket.workspace || ''}`,
    '',
  ].join('\n');
}

export async function writeTicket(portDir, ticket) {
  const dir = join(portDir, 'requests');
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${ticket.id}.md`);
  await writeFile(path, renderTicket(ticket), 'utf8');
  return path;
}

export async function pendingTicketIds(portDir) {
  const dir = join(portDir, 'requests');
  const files = await readdir(dir).catch(() => []);
  return files.filter((f) => /^\d+\.md$/.test(f)).map((f) => f.slice(0, -3)).sort((a, b) => Number(a) - Number(b));
}

export function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

// Hash the response bundle deterministically: sorted relative file paths + file hashes.
export async function bundleHash(responseDir) {
  const files = (await readdir(responseDir, { recursive: true }))
    .filter((name) => !name.endsWith('answer.md'))
    .filter((name) => !name.startsWith('.'))
    .sort();
  const lines = [];
  for (const name of files) {
    const buf = await readFile(join(responseDir, name));
    lines.push(`${name}:${sha256(buf)}`);
  }
  return sha256(lines.join('\n'));
}

export function parseAnswer(text) {
  const lines = String(text || '').split(/\r?\n/);
  const declared = lines.find((l) => /^sha256:[0-9a-f]{64}$/i.test(l.trim()))?.trim().slice(7);
  const files = [];
  let inFiles = false;
  let summary = '';
  for (const line of lines) {
    if (/^files:\s*$/i.test(line.trim())) { inFiles = true; continue; }
    if (/^summary:\s*/i.test(line.trim())) { inFiles = false; summary = line.trim().slice(8).trim(); continue; }
    if (inFiles && /^\s*-\s+\S/.test(line)) files.push(line.trim().replace(/^-\s+/, ''));
  }
  return { declared, files, summary };
}

export async function readVerifiedResponse(portDir, id) {
  const dir = join(portDir, 'responses', String(id));
  let raw;
  try { raw = await readFile(join(dir, 'answer.md'), 'utf8'); }
  catch { return null; }
  const parsed = parseAnswer(raw);
  const actual = await bundleHash(dir);
  const verified = Boolean(parsed.declared && parsed.declared.toLowerCase() === actual);
  return { id: String(id), ...parsed, actual, verified, dir };
}

// Best-effort sync via the local Student- git checkout. Never pushes to any
// other repo, and never fails the ticket creation when git is unavailable.
export async function gitSync(portDir, { branch, message = 'SUN port sync', git = 'git' } = {}) {
  const cwd = join(portDir, '..');
  try {
    const inside = await exec(git, ['rev-parse', '--is-inside-work-tree'], { cwd });
    if (inside.stdout.trim() !== 'true') return { committed: false, reason: 'not a git checkout' };
    const remote = await exec(git, ['remote', 'get-url', 'origin'], { cwd });
    if (!/whtsel\/Student-(\.git)?\s*$/i.test(remote.stdout.trim())) {
      return { committed: false, reason: 'origin is not whtsel/Student-' };
    }
    await exec(git, ['add', 'port'], { cwd });
    const status = await exec(git, ['diff', '--cached', '--name-only'], { cwd });
    if (!status.stdout.trim()) return { committed: false };
    await exec(git, ['commit', '-m', message], { cwd });
    await exec(git, ['push', 'origin', `HEAD:${branch}`], { cwd });
    return { committed: true, files: status.stdout.trim().split('\n') };
  } catch (err) {
    return { committed: false, reason: err.message?.slice(0, 200) || String(err) };
  }
}

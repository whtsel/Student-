import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const VERSION = 1;
const CHUNK_CHARS = 3200;
const INDEX_FILE = 'index.json';
const SESSION_DIR = 'sessions';
const SAFE_ID = /^[A-Za-z0-9._:-]+$/;

function abort(signal) {
  signal?.throwIfAborted();
}

function chunkText(text, size = CHUNK_CHARS) {
  const out = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + size);
    if (end < text.length) {
      const boundary = Math.max(text.lastIndexOf('\n', end), text.lastIndexOf('. ', end));
      if (boundary > start + Math.floor(size * 0.55)) end = boundary + 1;
    }
    out.push(text.slice(start, end));
    start = end;
  }
  return out;
}

function sessionFile(id) {
  if (!SAFE_ID.test(id)) throw new Error('context: session id is not path-safe');
  return `${id}.jsonl`;
}

function formatText(value) {
  return typeof value === 'string' ? value : '';
}

function termsOf(query) {
  return [...new Set(query.toLowerCase().match(/[a-z0-9_]{2,}/g) ?? [])].slice(0, 24);
}

function snippet(text, terms, limit = 900) {
  if (text.length <= limit) return text;
  const lower = text.toLowerCase();
  let at = -1;
  for (const term of terms) {
    const hit = lower.indexOf(term);
    if (hit >= 0 && (at < 0 || hit < at)) at = hit;
  }
  if (at < 0) return `${text.slice(0, limit)}…`;
  const start = Math.max(0, at - Math.floor(limit / 3));
  return `${start > 0 ? '…' : ''}${text.slice(start, start + limit)}${start + limit < text.length ? '…' : ''}`;
}

/**
 * Build a bounded, structured archive of SUN's current chat surfaces. The
 * canonical session logs remain authoritative; this folder is a rebuildable
 * retrieval cache, not a second source of truth.
 */
export function createContext({ stateDir, contextDir, workspaceRoot, sessionQuery }) {
  if (!stateDir || !workspaceRoot || !sessionQuery) {
    throw new TypeError('createContext requires stateDir, workspaceRoot, and sessionQuery');
  }
  const root = resolve(contextDir ?? join(stateDir, 'context'));
  const workspace = resolve(workspaceRoot);
  const sessionsDir = join(root, SESSION_DIR);
  const indexFile = join(root, INDEX_FILE);
  let writeChain = Promise.resolve();

  const serial = (task) => {
    const next = writeChain.catch(() => {}).then(task);
    writeChain = next.catch(() => {});
    return next;
  };

  async function ensure() {
    await mkdir(sessionsDir, { recursive: true });
  }

  async function readIndex() {
    try {
      const value = JSON.parse(await readFile(indexFile, 'utf8'));
      if (value?.version !== VERSION || !Array.isArray(value.sessions)) throw new Error('context: unsupported index format');
      return value;
    } catch (error) {
      if (error?.code === 'ENOENT') return { version: VERSION, updatedAt: null, workspaceRoot: workspace, sessions: [] };
      throw error;
    }
  }

  async function writeIndex(index) {
    const temporary = `${indexFile}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
    await rename(temporary, indexFile);
  }

  function inWorkspace(header) {
    return header?.cwd !== undefined && resolve(header.cwd) === workspace && header.origin !== 'subagent';
  }

  async function rebuild({ signal } = {}) {
    return serial(async () => {
      abort(signal);
      await ensure();
      const records = (await sessionQuery.listSessions(signal)).filter((record) => inWorkspace(record.header));
      const titleResults = records.length === 0
        ? []
        : await sessionQuery.readTitleSnapshots(records.map((record) => record.header.id), signal);
      const titles = new Map();
      for (const result of titleResults) {
        if (result.status === 'fulfilled' && result.value.title?.title) titles.set(result.sessionId, result.value.title.title);
      }
      const sessions = [];
      for (const record of records) {
        abort(signal);
        const id = record.header.id;
        const docs = await sessionQuery.filterEvents(id, [{ kind: 'surface', values: ['current'] }]);
        const entries = [];
        let chars = 0;
        for (const doc of docs) {
          abort(signal);
          const text = formatText(doc.text);
          if (text.trim() === '') continue;
          chars += text.length;
          const parts = chunkText(text);
          parts.forEach((part, index) => entries.push({
            sessionId: id,
            seq: doc.seq,
            type: doc.type,
            time: doc.time,
            surface: doc.surface,
            chunk: index,
            chunks: parts.length,
            text: part,
          }));
        }
        await writeFile(join(sessionsDir, sessionFile(id)), `${entries.map((entry) => JSON.stringify(entry)).join('\n')}${entries.length ? '\n' : ''}`, 'utf8');
        sessions.push({
          id,
          title: titles.get(id) ?? null,
          createdAt: record.header.createdAt,
          cwd: record.header.cwd,
          events: docs.length,
          chunks: entries.length,
          chars,
        });
      }
      sessions.sort((a, b) => b.createdAt - a.createdAt);
      const index = {
        version: VERSION,
        updatedAt: new Date().toISOString(),
        workspaceRoot: workspace,
        sessions,
      };
      await writeIndex(index);
      return { ok: true, contextDir: root, updatedAt: index.updatedAt, sessions: sessions.length, chunks: sessions.reduce((sum, item) => sum + item.chunks, 0) };
    });
  }

  async function stats() {
    const index = await readIndex();
    return {
      ok: true,
      contextDir: root,
      updatedAt: index.updatedAt,
      sessions: index.sessions.length,
      chunks: index.sessions.reduce((sum, item) => sum + item.chunks, 0),
      chars: index.sessions.reduce((sum, item) => sum + item.chars, 0),
    };
  }

  async function list() {
    const index = await readIndex();
    return { ok: true, contextDir: root, updatedAt: index.updatedAt, sessions: index.sessions };
  }

  async function readSessionChunks(id) {
    const raw = await readFile(join(sessionsDir, sessionFile(id)), 'utf8');
    const out = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      out.push(JSON.parse(line));
    }
    return out;
  }

  async function searchArchive({ query, sessionId, limit = 6, maxChars = 6000 }) {
    const index = await readIndex();
    const terms = termsOf(query);
    if (terms.length === 0) return { ok: false, error: { code: 'INVALID_INPUT', message: 'query must include at least one word of two or more letters' } };
    const files = sessionId ? [sessionId] : index.sessions.map((item) => item.id);
    const meta = new Map(index.sessions.map((item) => [item.id, item]));
    const hits = [];
    for (const id of files) {
      let chunks;
      try {
        chunks = await readSessionChunks(id);
      } catch (error) {
        if (error?.code === 'ENOENT') continue;
        throw error;
      }
      for (const chunk of chunks) {
        const lower = chunk.text.toLowerCase();
        let score = 0;
        for (const term of terms) {
          let at = 0;
          while ((at = lower.indexOf(term, at)) >= 0) {
            score += 1;
            at += term.length;
          }
        }
        if (score > 0) hits.push({ ...chunk, score, title: meta.get(id)?.title ?? null });
      }
    }
    hits.sort((a, b) => b.score - a.score || b.time - a.time);
    const results = [];
    let used = 0;
    for (const hit of hits) {
      if (results.length >= limit) break;
      const text = snippet(hit.text, terms, 900);
      if (used + text.length > maxChars) break;
      used += text.length;
      results.push({ sessionId: hit.sessionId, title: hit.title, seq: hit.seq, type: hit.type, time: hit.time, chunk: hit.chunk, chunks: hit.chunks, snippet: text, source: 'archive' });
    }
    return { ok: true, source: 'archive', query, results, truncated: hits.length > results.length };
  }

  async function search({ query, scope = 'workspace', sessionId, limit = 6, maxChars = 6000, signal } = {}) {
    abort(signal);
    const normalized = typeof query === 'string' ? query.trim() : '';
    if (!normalized || normalized.length > 500) return { ok: false, error: { code: 'INVALID_INPUT', message: 'query must be 1–500 characters' } };
    const boundedLimit = Math.min(Math.max(Number(limit) || 6, 1), 12);
    const boundedChars = Math.min(Math.max(Number(maxChars) || 6000, 300), 12000);
    if (sessionQuery.searchSessions && sessionQuery.searchEvents && scope !== 'archive') {
      try {
        let items;
        let header;
        if (scope === 'current' && sessionId) {
          const page = await sessionQuery.searchEvents({ sessionId, query: normalized, limit: boundedLimit }, { signal });
          items = page.items;
          header = page.session;
        } else {
          const filters = scope === 'current' || scope === 'session'
            ? [{ kind: 'cwd', values: [workspace] }, { kind: 'parent', values: [null] }]
            : [{ kind: 'cwd', values: [workspace] }, { kind: 'parent', values: [null] }];
          const page = await sessionQuery.searchSessions({ query: normalized, sessionFilters: filters, limit: boundedLimit }, { signal });
          items = page.items.map((hit) => ({ ...hit.bestMatch, _session: hit.header }));
        }
        const index = await readIndex().catch(() => ({ sessions: [] }));
        const titles = new Map(index.sessions.map((entry) => [entry.id, entry.title]));
        const results = [];
        let used = 0;
        for (const item of items) {
          const text = snippet(item.snippet ?? '', termsOf(normalized), 900);
          if (used + text.length > boundedChars) break;
          used += text.length;
          const id = item.sessionId ?? item._session?.id;
          results.push({
            sessionId: id,
            title: titles.get(id) ?? null,
            seq: item.seq,
            type: item.type,
            time: item.time,
            snippet: text,
            source: 'session-query',
          });
        }
        return { ok: true, source: 'session-query', query: normalized, results, truncated: items.length > results.length };
      } catch (error) {
        abort(signal);
        if (scope === 'current' || scope === 'session') {
          return { ok: false, error: { code: 'SEARCH_FAILED', message: error?.message ?? String(error) } };
        }
      }
    }
    if (!indexSafe(sessionId)) return searchArchive({ query: normalized, limit: boundedLimit, maxChars: boundedChars });
    return searchArchive({ query: normalized, sessionId, limit: boundedLimit, maxChars: boundedChars });
  }

  function indexSafe(id) {
    return typeof id === 'string' && SAFE_ID.test(id);
  }

  async function read({ sessionId, seq, before = 2, after = 2, maxChars = 8000, signal } = {}) {
    abort(signal);
    if (!indexSafe(sessionId)) return { ok: false, error: { code: 'INVALID_INPUT', message: 'sessionId is required' } };
    const from = Math.max(0, Math.trunc(Number(seq) || 0) - Math.max(0, Math.trunc(Number(before) || 0)));
    const to = Math.max(from, Math.trunc(Number(seq) || 0) + Math.max(0, Math.trunc(Number(after) || 0)));
    try {
      const docs = await sessionQuery.filterEvents(sessionId, [{ kind: 'seq', from, to }]);
      const items = [];
      let used = 0;
      for (const doc of docs) {
        const text = formatText(doc.text);
        const bounded = snippet(text, [], Math.min(4000, Math.max(1, maxChars - used)));
        if (used + bounded.length > maxChars) break;
        used += bounded.length;
        items.push({ sessionId: doc.sessionId, seq: doc.seq, type: doc.type, time: doc.time, text: bounded });
      }
      return { ok: true, source: 'session-query', sessionId, from, to, items };
    } catch (error) {
      const chunks = await readSessionChunks(sessionId).catch(() => []);
      const items = chunks.filter((chunk) => chunk.seq >= from && chunk.seq <= to).slice(0, 30);
      return items.length > 0
        ? { ok: true, source: 'archive', sessionId, from, to, items: items.map((chunk) => ({ sessionId, seq: chunk.seq, type: chunk.type, time: chunk.time, text: chunk.text })) }
        : { ok: false, error: { code: 'NOT_FOUND', message: error?.message ?? 'context read failed' } };
    }
  }

  async function handle(action, input = {}, signal) {
    try {
      if (action === 'context.stats') return await stats();
      if (action === 'context.list') return await list();
      if (action === 'context.rebuild') return await rebuild({ signal });
      if (action === 'context.search') return await search({ ...input, signal });
      if (action === 'context.read') return await read({ ...input, signal });
      return { ok: false, error: { code: 'UNKNOWN_ACTION', message: `Unknown context action: ${action}` } };
    } catch (error) {
      if (error?.name === 'AbortError') return { ok: false, error: { code: 'ABORTED', message: 'Context operation aborted.' } };
      return { ok: false, error: { code: 'CONTEXT_FAILED', message: error?.message ?? String(error) } };
    }
  }

  return { root, rebuild, search, read, stats, list, handle };
}

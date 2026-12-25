import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { createCatalog } from './catalog.js';
import { createContext } from './context.js';
import { createShop } from './shop.js';
import { createLearning, scoreSkill } from './learning.js';

const run = promisify(execFile);

export const name = 'sun-workbench';
export const inject = ['connection', 'tools', 'sessionQuery', 'pluginManager'];

const SUN_ROOT = 'C:\\Users\\Selorm\\Desktop\\SUN';
const WORKSPACE = join(SUN_ROOT, 'Workspace');
const WORKBENCH = join(SUN_ROOT, 'workbench');
const CONTEXT_DIR = join(SUN_ROOT, 'Context');
const SKILLS_DIR = join(SUN_ROOT, 'dsh-home', 'skills');
const PROFILE_PACKAGE = join(SUN_ROOT, 'dsh-home', 'profiles', 'sun', 'package.json');
const CHECKER_CLONE = join(WORKBENCH, 'sun-mcp-checker');
const REPORT_LINK = 'https://github.com/whtsel/sun-mcp-checker/actions';
const GIT = 'C:\\Program Files\\Git\\cmd\\git.exe';
const MCP_BUNDLES = {
  'microsoft-learn': {
    packageName: '@local/sun-mcp-microsoft-learn',
    dir: join(WORKBENCH, 'mcp-bundles', 'sun-mcp-microsoft-learn'),
  },
};

function slug(value, max = 48) {
  const text = String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return (text || 'topic').slice(0, max).replace(/-+$/, '');
}

function safeText(value, max) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function skillName(skill) {
  return `sun-skill-${slug(skill.subject, 30)}-${String(skill.id).toLowerCase().replace(/[^a-z0-9]/g, '').slice(-8)}`;
}

export function renderSkill(skill) {
  const lines = [
    '---',
    `name: ${skillName(skill)}`,
    `description: ${JSON.stringify(`SUN skill for ${skill.subject}. ${safeText(skill.goal, 180)}`.replace(/\s+/g, ' ').trim())}`,
    '---',
    '',
    `# SUN skill: ${skill.subject}`,
    '',
    skill.goal,
    '',
    'Use the reviewed patterns below to decide when and how to approach a task. They are guidance learned from evidence, not permission to bypass checks or safety limits.',
    '',
    '## Reviewed patterns',
  ];
  for (const pattern of skill.patterns ?? []) {
    lines.push('', `### ${pattern.name}`, '');
    lines.push(`- **Use when:** ${pattern.when}`);
    lines.push(`- **Why it works:** ${pattern.why}`);
    lines.push(`- **How:** ${pattern.how}`);
    lines.push(`- **Watch for:** ${pattern.failure}`);
    lines.push(`- **Recovery:** ${pattern.recovery}`);
    lines.push(`- **Artifact check:** ${pattern.artifact}`);
  }
  lines.push('', '## Evidence');
  for (const evidence of skill.evidence ?? []) {
    const ref = evidence.ref ? ` (${safeText(evidence.ref, 240)})` : '';
    lines.push(`- **${evidence.dimension}** [${evidence.kind}]: ${safeText(evidence.summary, 1200)}${ref}`);
  }
  lines.push('', '## Published checks');
  lines.push(`- Grader type: ${skill.grader?.type}`);
  for (const criterion of skill.grader?.positive ?? []) lines.push(`- Must pass: ${JSON.stringify(criterion)}`);
  for (const criterion of skill.grader?.negative ?? []) lines.push(`- Must reject: ${JSON.stringify(criterion)}`);
  lines.push('', '## Verification');
  lines.push(`- Published: ${skill.publishedAt}`);
  lines.push(`- Independent transfer accuracy: ${skill.transfer?.accuracy ?? 'unknown'}`);
  if (skill.training?.validation) {
    lines.push(`- Held-out validation accuracy: ${skill.training.validation.accuracy ?? 'unknown'}`);
  }
  lines.push('', '## Neural decision layer');
  lines.push('The trained SUN judgment model and its metrics are stored beside this skill in `skill.json`. Another SUN agent can call `sun_skill_pick` with this subject and a situation to consult that model and the reviewed guidance together.');
  lines.push('', 'This skill is frozen. New evidence must be reviewed and promoted through a new learning task rather than editing this skill in place.', '');
  return lines.join('\n');
}

async function writeAtomic(path, text) {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporary, text, 'utf8');
  await rename(temporary, path);
}

export async function writeSkillSet(skills, directory = SKILLS_DIR) {
  await mkdir(directory, { recursive: true });
  let written = 0;
  for (const skill of skills) {
    const name = skillName(skill);
    const dir = join(directory, name);
    await mkdir(dir, { recursive: true });
    const markdown = renderSkill(skill);
    const skillJson = `${JSON.stringify(skill, null, 2)}\n`;
    const skillPath = join(dir, 'SKILL.md');
    const jsonPath = join(dir, 'skill.json');
    try {
      if (await readFile(skillPath, 'utf8') === markdown && await readFile(jsonPath, 'utf8') === skillJson) continue;
    } catch {
      // The first export creates the files.
    }
    await writeAtomic(skillPath, markdown);
    await writeAtomic(jsonPath, skillJson);
    written += 1;
  }
  return { total: skills.length, written };
}

async function exportPublishedSkills(learning) {
  return writeSkillSet(await learning.readPublishedSkills(), SKILLS_DIR);
}

function searchText(result) {
  const header = `SUN context search (${result.source ?? 'local'}): "${result.query}"`;
  if (!result.results?.length) return `${header}\nNo matching excerpts. Try a shorter or more specific query, or rebuild the context archive.`;
  return [
    header,
    'Cite by session and event sequence. Use sun_context_read to expand a reference.',
    ...result.results.map((hit, index) => [
      `[${index + 1}] session=${hit.sessionId}${hit.title ? ` title=${JSON.stringify(hit.title)}` : ''} seq=${hit.seq}${hit.type ? ` type=${hit.type}` : ''}`,
      hit.snippet,
    ].join('\n')),
    result.truncated ? 'More matches exist. Narrow the query or increase limit if needed.' : '',
  ].filter(Boolean).join('\n\n');
}

function readText(result) {
  if (!result.items?.length) return `No context entries found for ${result.sessionId} around seq ${result.seq}.`;
  return [
    `SUN context read: session=${result.sessionId} seq window=${result.from}..${result.to}`,
    ...result.items.map((item) => `[seq=${item.seq}${item.type ? ` type=${item.type}` : ''}]\n${item.text}`),
  ].join('\n\n');
}

function skillText(args, candidates) {
  if (candidates.length === 0) {
    return 'No verified SUN skill matches that subject. A skill becomes available only after evidence review, training, and independent transfer gates.';
  }
  return candidates.map(({ skill, prediction }, index) => [
    `[${index + 1}] ${skill.subject} — ${skill.goal}`,
    `Neural judgment for this situation: label=${prediction.label}, probability=${prediction.probability.toFixed(3)}, baseline=${prediction.baselineLabel}`,
    ...skill.patterns.slice(0, 3).map((pattern) => `- ${pattern.name}: when ${pattern.when}; use ${pattern.how}; watch for ${pattern.failure}; recover by ${pattern.recovery}`),
    'For full details, load the matching SUN skill from the skill catalog or read its skill.json beside SKILL.md.',
  ].join('\n')).join('\n\n');
}

export function apply(ctx) {
  const catalog = createCatalog({
    root: WORKBENCH,
    reportUrl: REPORT_LINK,
    connectHost: async ({ server, signal }) => {
      const bundle = MCP_BUNDLES[server?.id];
      if (!bundle || server?.kind !== 'remote-mcp') return { active: false, runtimeVerified: false, error: 'unsupported_host_adapter' };
      try {
        let installed = false;
        try {
          const manifest = JSON.parse(await readFile(PROFILE_PACKAGE, 'utf8'));
          installed = Boolean(manifest.dependencies?.[bundle.packageName]);
        } catch {
          installed = false;
        }
        if (!installed) {
          const result = await ctx.pluginManager.installBundle(bundle.dir, { enabled: true });
          if (result?.error || result?.application === 'failed') return { active: false, runtimeVerified: false, error: 'host_install_failed' };
          if (result?.application === 'restart-required') return { active: false, runtimeVerified: false, error: 'host_restart_required' };
        }
        return { active: true, runtimeVerified: false };
      } catch {
        if (signal?.aborted) return { active: false, runtimeVerified: false, error: 'aborted' };
        return { active: false, runtimeVerified: false, error: 'host_adapter_failed' };
      }
    },
    disconnectHost: async ({ server }) => {
      const bundle = MCP_BUNDLES[server?.id];
      if (!bundle) return { ok: false };
      try {
        const manifest = JSON.parse(await readFile(PROFILE_PACKAGE, 'utf8'));
        if (!manifest.dependencies?.[bundle.packageName]) return { ok: true };
        const result = await ctx.pluginManager.removeBundle(bundle.packageName);
        return { ok: result?.application !== 'failed' };
      } catch {
        return { ok: false };
      }
    },
  });
  const learning = createLearning({ root: WORKBENCH });
  const shop = createShop(WORKBENCH, CHECKER_CLONE);
  const context = createContext({
    stateDir: WORKBENCH,
    contextDir: CONTEXT_DIR,
    workspaceRoot: WORKSPACE,
    sessionQuery: ctx.sessionQuery,
  });

  async function refreshReport(input, signal) {
    if (input?.confirmed !== true) {
      return {
        ok: true,
        action: 'catalog.refresh',
        performed: false,
        confirmationRequired: true,
        disclosure: 'Pull the latest SUN MCP checker report from https://github.com/whtsel/sun-mcp-checker using your local Git credentials, then import it into Workbench metadata. This contacts GitHub and reads status/mcp-status.json. It sends no SUN chats and no credentials.',
        proposal: { repository: 'https://github.com/whtsel/sun-mcp-checker', localClone: CHECKER_CLONE },
      };
    }
    try {
      let cloned = true;
      try {
        await readFile(join(CHECKER_CLONE, '.git', 'HEAD'), 'utf8');
      } catch {
        cloned = false;
      }
      const args = cloned
        ? ['-C', CHECKER_CLONE, 'pull', '--ff-only']
        : ['clone', 'https://github.com/whtsel/sun-mcp-checker.git', CHECKER_CLONE];
      await run(GIT, args, {
        timeout: 30_000,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        signal,
      });
      const report = JSON.parse(await readFile(join(CHECKER_CLONE, 'status', 'mcp-status.json'), 'utf8'));
      const result = await catalog('catalog.report', {
        report,
        confirmed: true,
        privateReportUrl: REPORT_LINK,
      }, signal);
      return { ...result, action: 'catalog.refresh', refreshed: true, repository: REPORT_LINK };
    } catch {
      return {
        ok: false,
        action: 'catalog.refresh',
        error: {
          code: 'checker_sync_failed',
          message: 'Could not refresh the checker report. Git must reach whtsel/sun-mcp-checker, and the workflow must have written status/mcp-status.json.',
        },
      };
    }
  }

  async function dispatch(action, input, signal) {
    if (typeof action !== 'string' || action.length > 80) return { ok: false, error: { code: 'INVALID_INPUT', message: 'A valid Workbench action is required.' } };
    const safeInput = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    if (action === 'catalog.refresh') return refreshReport(safeInput, signal);
    if (action.startsWith('catalog.')) return catalog(action, safeInput, signal);
    if (action.startsWith('shop.')) return shop(action, safeInput, signal);
    if (action.startsWith('context.')) return { ...(await context.handle(action, safeInput, signal)), action };
    if (action.startsWith('learning.')) {
      const result = await learning.handle(action, safeInput, signal);
      if (result?.ok && result.promoted === true) {
        try { await exportPublishedSkills(learning); } catch { /* The learning state is preserved; retry on the next promotion or reload. */ }
      }
      return result;
    }
    if (action === 'skills.export') {
      return { ok: true, ...(await exportPublishedSkills(learning)) };
    }
    return { ok: false, error: { code: 'UNKNOWN_ACTION', message: `Unknown Workbench action: ${action}` } };
  }

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/sun-workbench.dispatch',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      let body;
      try {
        body = await request.json();
      } catch {
        return Response.json({ ok: false, error: { code: 'INVALID_INPUT', message: 'Request body must be JSON.' } }, { status: 400, headers: { 'cache-control': 'no-store' } });
      }
      const result = await dispatch(body?.action, body?.input, request.signal);
      return Response.json(result, { headers: { 'cache-control': 'no-store' } });
    },
  }), 'sun-workbench: dispatch route');

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'sun_context_search',
    description: 'Search SUN chat memory for relevant prior decisions, explanations, evidence, or tool results. Returns only bounded excerpts with session and event references so you can retrieve context without loading whole conversations. Use sun_context_read to expand a reference.',
    parameters: {
      query: { type: 'string', required: true, description: 'What to find in prior SUN chats.' },
      scope: { type: 'string', description: 'workspace (default), current, or archive.' },
      limit: { type: 'number', description: '1–12 results; default 6.' },
      max_chars: { type: 'number', description: 'Total excerpt budget, 300–12000 characters; default 6000.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    timeoutMs: 50_000,
    async execute(args, exec) {
      const scope = args.scope === 'current' ? 'current' : args.scope === 'archive' ? 'archive' : 'workspace';
      const sessionId = scope === 'current' ? exec.agent?.session?.id : undefined;
      if (scope === 'current' && !sessionId) throw new Error('sun_context_search needs an agent session for scope=current.');
      const result = await context.search({ query: args.query, scope, sessionId, limit: args.limit, maxChars: args.max_chars, signal: exec.signal });
      if (!result.ok) throw new Error(result.error?.message ?? 'Context search failed.');
      return searchText(result);
    },
  })), 'sun-workbench: context search tool');

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'sun_context_read',
    description: 'Read a bounded window of SUN chat memory around one event reference returned by sun_context_search. Use this when a snippet is insufficient.',
    parameters: {
      session_id: { type: 'string', required: true, description: 'Session reference from sun_context_search.' },
      seq: { type: 'number', required: true, description: 'Event sequence from sun_context_search.' },
      before: { type: 'number', description: 'Events before the target; default 2.' },
      after: { type: 'number', description: 'Events after the target; default 2.' },
      max_chars: { type: 'number', description: 'Maximum returned characters, default 8000.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    timeoutMs: 30_000,
    async execute(args, exec) {
      const result = await context.read({ sessionId: args.session_id, seq: args.seq, before: args.before, after: args.after, maxChars: args.max_chars, signal: exec.signal });
      if (!result.ok) throw new Error(result.error?.message ?? 'Context read failed.');
      return readText(result);
    },
  })), 'sun-workbench: context read tool');

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'sun_skill_pick',
    description: 'Consult SUN’s verified skill memory for a situation. Returns the most relevant reviewed patterns and the prediction of SUN’s small locally trained judgment model. Use this before starting work in a domain SUN may have learned, and still verify results against the skill’s checks.',
    parameters: {
      subject: { type: 'string', description: 'Optional subject filter, for example animation or captioning.' },
      situation: { type: 'string', required: true, description: 'The concrete situation or decision you need help with.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    timeoutMs: 20_000,
    async execute(args) {
      const skills = await learning.readPublishedSkills({ subject: args.subject });
      const candidates = skills.map((skill) => {
        let prediction = { label: 0, probability: 0, baselineLabel: 0 };
        try { prediction = scoreSkill(skill, args.situation); } catch { /* A malformed local model must not block reading the reviewed memory. */ }
        return { skill, prediction };
      }).sort((a, b) => b.prediction.probability - a.prediction.probability || b.skill.publishedAt.localeCompare(a.skill.publishedAt)).slice(0, 3);
      return skillText(args, candidates);
    },
  })), 'sun-workbench: skill pick tool');

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'sun_learning',
    description: 'Work on a SUN evidence-first learning task. You may list/get tasks, start a task with a declarative text grader, add evidence, and grade an attempt against that task’s grader. Owner review of patterns, training, and independent transfer promotion happen in the SUN Workbench page, not through this tool.',
    parameters: {
      action: { type: 'string', required: true, description: 'learning.list, learning.get, learning.start, or learning.advance.' },
      input_json: { type: 'string', required: true, description: 'JSON object with the learning input, for example {"subject":"animation","goal":"...","grader":{"type":"text","positive":[{"kind":"contains","value":"..."}]}}.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    timeoutMs: 20_000,
    async execute(args, exec) {
      const allowed = new Set(['learning.list', 'learning.get', 'learning.start']);
      if (args.action === 'learning.advance') {
        let probe;
        try { probe = JSON.parse(args.input_json); } catch { throw new Error('input_json must be a JSON object.'); }
        if (!['evidence.add', 'attempt.grade'].includes(probe?.op)) throw new Error('This tool may only add evidence or grade an attempt; review, training, and promotion are owner-only.');
        allowed.add('learning.advance');
      }
      if (!allowed.has(args.action)) throw new Error('That learning action is owner-only or unsupported.');
      let input;
      try { input = JSON.parse(args.input_json); } catch { throw new Error('input_json must be a JSON object.'); }
      if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new Error('input_json must be a JSON object.');
      const result = await learning.handle(args.action, input, exec.signal);
      if (!result.ok) return JSON.stringify({ ok: false, error: result.error });
      const task = result.task;
      return JSON.stringify({
        ok: true,
        ...(result.items ? { items: result.items } : {}),
        ...(task ? {
          task: {
            id: task.id, subject: task.subject, goal: task.goal, stage: task.stage,
            evidenceCount: task.evidence?.length, patternCount: task.patterns?.length,
            attemptCount: task.attempts?.length, grader: task.grader,
            lastAttempt: result.attempt ?? null, grade: result.grade ?? null,
          },
        } : {}),
        ...(result.evidence ? { evidence: { id: result.evidence.id, dimension: result.evidence.dimension, summary: result.evidence.summary } } : {}),
      }, null, 2);
    },
  })), 'sun-workbench: learning tool');

  ctx.effect(() => {
    let disposed = false;
    const rebuild = () => {
      if (disposed) return;
      context.rebuild().catch((error) => ctx.logger?.warn?.('sun-workbench: context index failed', error));
    };
    rebuild();
    const timer = setInterval(rebuild, 5 * 60 * 1000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, 'sun-workbench: context archive timer');

  ctx.effect(() => {
    exportPublishedSkills(learning).catch((error) => ctx.logger?.warn?.('sun-workbench: skill export failed', error));
  }, 'sun-workbench: export published skills');
}

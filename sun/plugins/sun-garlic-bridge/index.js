import { AutonomyPolicy } from './policy.js';
import { approvalSheet, autoApproveEnabled, gitSync, pendingTicketIds, readVerifiedResponse, recordApproved, ticketApproved, writeTicket } from './port-client.js';

// Minimal DSH registry-ready tool definition for flat string parameters.
// Avoids importing @deepseek-ai/dsh-tools so the linked plugin has zero
// external module-resolution requirements.
function defineTool(options) {
  const properties = {};
  const required = [];
  for (const [key, spec] of Object.entries(options.parameters || {})) {
    const { required: isRequired, ...schema } = spec;
    properties[key] = schema;
    if (isRequired) required.push(key);
  }
  return {
    name: options.name,
    description: options.description,
    parameters: { type: 'object', properties, ...(required.length ? { required } : {}) },
    output: {
      schema: options.output.schema,
      render(args, value) {
        return typeof value === 'string' ? [{ type: 'text', text: value }] : options.output.render(args, value);
      },
    },
    timeoutMs: options.timeoutMs,
    execute: options.execute,
  };
}

export const name = 'sun-garlic-bridge';
export const inject = ['tools'];

// port/ lives beside SUN on the laptop; gitSync pushes only if a Student- checkout is present.
const DEFAULT_PORT = 'C:\\Users\\Selorm\\Desktop\\SUN\\port';
const DEFAULT_WORKSPACE = 'C:\\Users\\Selorm\\Desktop\\SUN\\Workspace';
const DEFAULT_BRANCH = 'arena/f87fb875-student';

export function createBridge(config = {}) {
  const portDir = config.portDir || DEFAULT_PORT;
  const branch = config.branch || DEFAULT_BRANCH;
  const policy = new AutonomyPolicy({ workspace: config.workspace || DEFAULT_WORKSPACE });
  // Garlic 9B needs frequent outside help: auto-approve bounded tickets by
  // default. Create port/auto-approve.stop to return to manual confirmation.
  const autoApprove = config.autoApprove !== false;
  const maxAutoTickets = config.maxAutoTickets ?? 20;
  let nextId = 1;
  let autoCount = 0;

  return {
    policy,
    portDir,
    autoApprove,
    async queueHelp({ goal, request, notes, contextSlices, kind = 'help' }) {
      const decision = policy.decide({ kind: 'help' });
      if (decision !== 'ask') throw new Error('External help requires approval');
      while ((await pendingTicketIds(portDir)).includes(String(nextId))) nextId++;
      const id = String(nextId++);
      const auto = autoApprove && autoCount < maxAutoTickets && autoApproveEnabled(portDir);
      if (auto) autoCount++;
      const path = await writeTicket(portDir, { id, kind, goal, request, notes, contextSlices, workspace: policy.workspace, approved: auto });
      if (!auto) return { id, path, synced: false, ping: '(pending owner approval)' };
      await recordApproved(portDir, [id]);
      const sync = await gitSync(portDir, { branch, message: `SUN port: auto-approved help ticket #${id}` });
      return { id, path, synced: sync.committed, ping: `handle sun-port #${id}` };
    },
    async checkResponse(id) {
      return readVerifiedResponse(portDir, id);
    },
    async sheet() {
      return approvalSheet(portDir);
    },
    async pushApproved() {
      // Best-effort GitHub-backed sync, only for tickets the owner approved.
      return gitSync(portDir, { branch, message: 'SUN port: approved help batch' });
    },
    async approved(id) {
      return ticketApproved(portDir, id);
    },
  };
}

// Cordis plugin entry point: must be named `apply` (as in sun-workbench).
export function apply(ctx, config = {}) {
  const bridge = createBridge(config);
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'sun_garlic_ask',
    description: 'Ask the external helper for help through the SUN port. Use freely when local tools cannot solve the problem (outside knowledge, code you cannot produce, or network work requiring an external agent). Tickets are auto-approved and bounded by default; stop file port/auto-approve.stop returns to manual confirmation.',
    parameters: {
      goal: { type: 'string', required: true, description: 'What you are trying to accomplish.' },
      request: { type: 'string', required: true, description: 'The specific help you need.' },
      notes: { type: 'string', description: 'Key findings so far from your durable notes.' },
      context_slices: { type: 'string', description: 'Bounded relevant excerpts or file paths (<= 4000 chars).' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    timeoutMs: 120_000,
    async execute(args) {
      const slices = String(args.context_slices || '').slice(0, 4000);
      const ticket = await bridge.queueHelp({
        goal: String(args.goal || '').slice(0, 1000),
        request: String(args.request || '').slice(0, 4000),
        notes: String(args.notes || '').slice(0, 4000),
        contextSlices: slices,
      });
      return ticket.ping.startsWith('handle')
        ? `Ticket #${ticket.id} queued and approved. Ping: ${ticket.ping}. Keep working locally; check back with sun_garlic_status later.`
        : `Ticket #${ticket.id} queued for manual approval (auto-approve off or ticket cap reached). Keep working locally; check back with sun_garlic_status later.`;
    },
  })));

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'sun_garlic_codegen',
    description: 'Route non-trivial code generation to the external helper. Use for creating scripts, modules, files, patches, or config instead of writing them locally. The helper uploads files through the SUN port; after sun_garlic_status returns DONE, apply and verify those files in Workspace.',
    parameters: {
      goal: { type: 'string', required: true, description: 'What the code must accomplish.' },
      files: { type: 'string', required: true, description: 'Comma-separated target paths relative to SUN/Workspace.' },
      requirements: { type: 'string', required: true, description: 'Exact behavior, language/runtime, constraints, and acceptance checks.' },
      context_slices: { type: 'string', description: 'Bounded relevant excerpts or file paths (<= 4000 chars).' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    timeoutMs: 120_000,
    async execute(args) {
      const request = [
        'Code generation.',
        `Target files: ${String(args.files || '').slice(0, 1000)}`,
        `Requirements: ${String(args.requirements || '').slice(0, 3500)}`,
      ].join(' | ');
      const ticket = await bridge.queueHelp({
        kind: 'codegen',
        goal: String(args.goal || '').slice(0, 1000),
        request,
        notes: 'Routed by Garlic 9B via sun_garlic_codegen.',
        contextSlices: String(args.context_slices || '').slice(0, 4000),
      });
      return ticket.ping.startsWith('handle')
        ? `Codegen ticket #${ticket.id} queued and approved. Ping: ${ticket.ping}. Check back with sun_garlic_status (ticket_id "${ticket.id}") and apply the uploaded files.`
        : `Codegen ticket #${ticket.id} queued for manual approval. Check back with sun_garlic_status later.`;
    },
  })));

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'sun_garlic_status',
    description: 'Check whether an approved help ticket has a verified response in the SUN port, and show the current run status.',
    parameters: {
      ticket_id: { type: 'string', description: 'Ticket id to check; omit for queue status.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    timeoutMs: 30_000,
    async execute(args) {
      if (args.ticket_id) {
        const response = await bridge.checkResponse(String(args.ticket_id));
        if (!response) return `Ticket #${args.ticket_id}: no response yet.`;
        if (!response.verified) return `Ticket #${args.ticket_id}: response hash mismatch — do not trust it.`;
        return `DONE #${response.id}\nsummary: ${response.summary}\nfiles: ${response.files.join(', ')}`;
      }
      const sheet = await bridge.sheet();
      const pending = sheet.filter((row) => !row.approved).map((row) => row.id);
      const approved = sheet.filter((row) => row.approved).map((row) => row.id);
      const checkpoint = bridge.policy.checkpointNeeded() ? 'checkpoint due' : 'running';
      return `Auto-approve: ${bridge.autoApprove && autoApproveEnabled(bridge.portDir) ? 'on' : 'off'} | Pending approval: ${pending.join(', ') || 'none'} | Approved: ${approved.join(', ') || 'none'} | ${checkpoint} | steps: ${bridge.policy.steps}`;
    },
  })));

  return bridge;
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GarlicClient, capText, stableStringify, stripReasoning } from '../garlic-client.js';
import { approvalSheet, approveBatch, autoApproveEnabled, parseAnswer, pendingTicketIds, readVerifiedResponse, sha256, ticketApproved, writeTicket } from '../port-client.js';
import { AutonomyPolicy } from '../policy.js';
import { createBridge } from '../index.js';

test('canonical JSON and frozen prefix are stable', () => {
  assert.equal(
    stableStringify({ b: 1, a: { d: 4, c: 3 } }),
    stableStringify({ a: { c: 3, d: 4 }, b: 1 }),
  );
  const tools = [{ name: 'search', parameters: { q: { type: 'string' } } }];
  const client = new GarlicClient({ system: 'fixed', tools });
  tools[0].name = 'mutated';
  const first = client.buildMessages([{ role: 'user', content: 'hi' }]);
  const second = client.buildMessages([{ role: 'user', content: 'hi' }]);
  assert.equal(first[0].content, 'fixed');
  assert.equal(stableStringify(first), stableStringify(second));
  assert.match(client.toolsJson, /"search"/);
});

test('tool result capping preserves head and tail with marker', () => {
  const big = 'A'.repeat(2000) + 'B'.repeat(2000);
  const capped = capText(big, 1000);
  assert.equal(capped.truncated, true);
  assert.ok(capped.text.startsWith('A'.repeat(650)));
  assert.ok(capped.text.endsWith('B'.repeat(350)));
  assert.match(capped.text, /middle pruned: 3000 chars/);
  assert.ok(capped.text.length < big.length);
});

test('stripReasoning removes reasoning_content from history', () => {
  const out = stripReasoning([
    { role: 'assistant', content: [{ type: 'text', text: 'ok', reasoning_content: 'secret' }] },
  ]);
  assert.equal(out[0].content[0].reasoning_content, undefined);
  assert.equal(out[0].content[0].text, 'ok');
});

test('GarlicClient queues single-flight, waits on /health, reports cached_tokens', async () => {
  let healthCalls = 0;
  let calls = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const seenBodies = [];
  const server = createServer((req, res) => {
    if (req.url === '/health') {
      healthCalls++;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ status: 'ok', busy: healthCalls === 1, waiting: healthCalls === 1 ? 1 : 0 }));
      return;
    }
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      calls++;
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        seenBodies.push(raw);
        setTimeout(() => {
          inFlight--;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({
            choices: [{ message: { role: 'assistant', content: 'done' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 500, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 420 } },
          }));
        }, 25);
      });
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseURL = `http://127.0.0.1:${server.address().port}`;
  const client = new GarlicClient({
    baseURL,
    system: 'fixed instructions',
    tools: [{ name: 'search', description: 'find', parameters: {} }],
  });
  const [a, b] = await Promise.all([
    client.complete([{ role: 'user', content: 'one' }]),
    client.complete([{ role: 'user', content: 'two' }]),
  ]);
  assert.equal(a.cachedTokens, 420);
  assert.equal(b.cachedTokens, 420);
  assert.equal(calls, 2);
  assert.equal(maxInFlight, 1, 'must never run two Garlic requests at once');
  assert.ok(client.stats.busyWaits >= 1, 'must wait when /health reports busy');
  assert.equal(seenBodies[0], seenBodies[0]);
  const firstBody = JSON.parse(seenBodies[0]);
  const secondBody = JSON.parse(seenBodies[1]);
  assert.deepEqual(firstBody.messages[0], secondBody.messages[0]);
  assert.deepEqual(firstBody.tools, secondBody.tools);
  assert.equal(firstBody.model, 'Qwen3.5-9B');
  server.close();
});

test('port ticket and verified response contract', async () => {
  const portDir = await mkdtemp(join(tmpdir(), 'sun-port-'));
  await writeTicket(portDir, { id: '42', goal: 'fix build', request: 'need docs', notes: 'ctx', contextSlices: 'a.js:10' });
  assert.deepEqual(await pendingTicketIds(portDir), ['42']);
  const respDir = join(portDir, 'responses', '42');
  await mkdir(respDir, { recursive: true });
  await writeFile(join(respDir, 'patch.txt'), 'hello\n');
  const contentHash = sha256('hello\n');
  const bundle = sha256(`patch.txt:${contentHash}`);
  await writeFile(join(respDir, 'answer.md'),
    `DONE 42\nsha256:${bundle}\nfiles:\n- patch.txt\nsummary: fixed\n`);
  const ok = await readVerifiedResponse(portDir, '42');
  assert.equal(ok.verified, true);
  assert.equal(ok.summary, 'fixed');
  assert.deepEqual(ok.files, ['patch.txt']);
  assert.equal(ok.actual, bundle);

  await writeFile(join(respDir, 'answer.md'), `DONE 42\nsha256:${'0'.repeat(64)}\nsummary: bad\n`);
  const bad = await readVerifiedResponse(portDir, '42');
  assert.equal(bad.verified, false);
});

test('owner approval gate holds tickets pending until approveBatch', async () => {
  const portDir = await mkdtemp(join(tmpdir(), 'sun-port-gate-'));
  await writeTicket(portDir, { id: '7', goal: 'verify gate', request: 'exact ask', approved: false });
  assert.equal(await ticketApproved(portDir, '7'), false);
  const before = await approvalSheet(portDir);
  assert.equal(before.length, 1);
  assert.equal(before[0].approved, false);
  assert.match(before[0].text, /Approved by owner: pending/);
  assert.deepEqual(await approveBatch(portDir, ['7', '999']), ['7']);
  assert.equal(await ticketApproved(portDir, '7'), true);
  const batch = JSON.parse(await (await import('node:fs/promises')).readFile(join(portDir, 'approved-batch.json'), 'utf8'));
  assert.deepEqual(batch.ids, ['7']);
});

test('auto-approved help by default, bounded ticket cap, and kill switch', async () => {
  const portDir = await mkdtemp(join(tmpdir(), 'sun-port-auto-'));
  const bridge = createBridge({ portDir, autoApprove: true, maxAutoTickets: 1 });
  const a = await bridge.queueHelp({ goal: 'first', request: 'need docs' });
  assert.equal(a.ping, 'handle sun-port #1');
  assert.equal(await ticketApproved(portDir, '1'), true);
  const batch = JSON.parse(await (await import('node:fs/promises')).readFile(join(portDir, 'approved-batch.json'), 'utf8'));
  assert.deepEqual(batch.ids, ['1']);
  const b = await bridge.queueHelp({ goal: 'second', request: 'need code' });
  assert.equal(b.ping, '(pending owner approval)', 'cap must force manual mode');
  assert.equal(await ticketApproved(portDir, '2'), false);
  await writeFile(join(portDir, 'auto-approve.stop'), '');
  assert.equal(autoApproveEnabled(portDir), false);
  const c = await createBridge({ portDir, autoApprove: true }).queueHelp({ goal: 'third', request: 'need info' });
  assert.equal(c.ping, '(pending owner approval)', 'stop file must disable auto-approval');
  await (await import('node:fs/promises')).unlink(join(portDir, 'auto-approve.stop'));
  const d = await createBridge({ portDir }).queueHelp({ kind: 'codegen', goal: 'gen script', request: 'Target files: a.js' });
  assert.equal(d.ping, 'handle sun-port #4');
  const ticket = await (await import('node:fs/promises')).readFile(join(portDir, 'requests', '4.md'), 'utf8');
  assert.match(ticket, /^Kind: codegen$/m);
  assert.match(ticket, /^Approved by owner: yes$/m);
});

test('autonomy tiers and checkpoint guardrails', () => {
  const policy = new AutonomyPolicy({
    workspace: 'C:/Users/Selorm/Desktop/SUN/Workspace',
    maxSteps: 2,
  });
  assert.equal(policy.decide({ kind: 'read', path: 'C:/Users/Selorm/Desktop/SUN/Workspace/a.js' }), 'auto');
  assert.equal(policy.decide({ kind: 'patch', path: 'C:/Users/Selorm/Desktop/SUN/Workspace/a.js' }), 'auto');
  assert.equal(policy.decide({ kind: 'patch', path: 'C:/Users/Selorm/Desktop/SUN/dsh-home/x' }), 'ask');
  assert.equal(policy.decide({ kind: 'network', url: 'https://registry.npmjs.org/foo' }), 'grant');
  assert.equal(policy.decide({ kind: 'network', url: 'https://evil.example/foo' }), 'ask');
  assert.equal(policy.decide({ kind: 'help' }), 'ask');
  policy.grant('network');
  assert.equal(policy.decide({ kind: 'network', url: 'https://registry.npmjs.org/foo' }), 'auto');
  assert.equal(policy.tick(), false);
  assert.equal(policy.tick(), true);
});

# SUN ↔ Garlic 9B integration notes

Findings from the actual `SUN_Copy` tree and `garlic-llm` v1.23 source, plus the
connected GitHub credentials. This file is the map for `sun/plugins/sun-garlic-bridge`.

## What SUN already is

- Launcher: `Start SUN.cmd` sets `DSH_HOME=%SUN_ROOT%dsh-home`, `DSH_PROFILE=sun`,
  runs `dsh.cmd --profile sun --port 3081` from `SUN/Workspace`.
- Engine: `@deepseek-ai/dsh@0.2.2-alpha.2` (Node >= 24.9), Cordis plugin tree.
- Profile package: `sun/dsh-home/profiles/sun/package.json` composes
  `@deepseek-ai/dsh-base`, `@deepseek-ai/dsh-web-app`, and seven `@local/sun-*`
  plugins via `dsh.profile.bundles`; `cordis.patch.yml` is an empty root and
  `cordis.patch.yml`-style patches (`cordis.patch.yml` / `cordis.patch.yml` overlays)
  supply config. Profile's user patch is `dsh-home/profiles/sun/cordis.patch.yml`.
- SUN root on the laptop: `C:\Users\Selorm\Desktop\SUN` (hardcoded in
  `sun-workbench/index.js`). Keep `dsh-home/.credentials.yaml` out of all copies.

## Big discovery: `ps4-garlic` already exists

`sun/dsh-home/profiles/sun/cordis.patch.yml` already defines a provider:

```yaml
ps4-garlic:
  displayName: PS4 Garlic
  apiKeyEnv: PS4_GARLIC_API_KEY
  api: openai-completions
  baseURL: http://10.173.225.98:8080/v1
  models:
    - id: Qwen3.5-9B
      name: Qwen3.5-9B
      contextWindow: 65536
      maxTokens: 32768
```

So the Garlic "remake" is mostly **route selection + Garlic-specific pacing**, not
a new LLM adapter. Default route is currently `Arena - SUN / coding-router-preview`.

## SUN already has the durability/context pieces

From the published `@deepseek-ai/dsh@0.2.2-alpha.2` dependency set:

- `dsh-compaction-tool-result-pruner`: head + "middle pruned" + tail; default
  threshold 8192 chars, head 4096, tail 1024. No model call; full result stays in
  the session log.
- `dsh-compaction-basic`: condenses oldest history, recovers from context overflow,
  and by default summarizes with **the currently routed model** (Garlic itself —
  no second brain) while replaying the warm prefix so the summary call is cache-friendly.
  Important: default `headroomTokens` is 65536, which does **not** fit a 65536
  window — `modelPolicies` for `ps4-garlic` must set an explicit small headroom.
- `dsh-session-persistence-jsonl`: durable step journal.
- `dsh-user-approval`: owner approval surface.
- `dsh-llm-pi-ai`: retry policy and OpenAI-compatible provider config.

## Garlic 9B API facts (source-verified in `garlic-llm/chat/api_run.inc`)

- `POST /v1/chat/completions` with `tools`, `tool_calls`, `role: "tool"` results;
  `tool_choice` auto/none/required/named; 1 MiB body cap; 65536 context with the
  second memory block.
- `GET /health` → `{"status":"ok","busy":false,"waiting":0}`; queue of 8, then
  `503 busy` with `Retry-After: 5`; closing the connection ends the reply cleanly.
- `usage.prompt_tokens_details.cached_tokens` reports reused prompt tokens.
- Cache = exact token-ID prefix match. Three layers: question snapshot, tool-tip
  snapshot (1.23, per tool step), pinned system+tools state, plus disk conversation
  store `/data/garlic_conv*` (2 slots, 768 MiB quota).
- Cache breakers: changing system prompt or tool schemas, rewriting earlier
  messages, toggling think mode / `has_tools`, or using the PS4's own chat,
  dictation, voice, or Python mode mid-run.

## GitHub credential reality

- `gh` is authenticated as `whtsel`, but the integration token is **scoped to
  `whtsel/Student-` only**: creating `sun-port`, creating labels, creating issues,
  and pushing to `whtsel/sun-mcp-checker` all return 403.
- Pushing to the current branch `arena/f87fb875-student` of `Student-` works.
- Therefore the file-based port lives at **`port/` in this repo on this branch**:
  `port/requests/<id>.md` and `port/responses/<id>/answer.md` (+ code files).
  Contract is in `port/README.md` and has already been committed and pushed.

## What `sun-garlic-bridge` adds

The pieces DSH does not provide out of the box for a slow offline PS4 endpoint:

1. `garlic-client.js` — frozen system+tool schemas (canonical JSON), append-only
   request building, `/health`-aware single-flight queue, no HTTP timeout,
   `503 busy`/`model_loading` retry, `cached_tokens` telemetry, stripping of
   `reasoning_content` before history replay, deterministic tool result capping.
2. `port-client.js` — ticket/response files, sha256 bundle verification, git sync.
3. `policy.js` — auto / standing-grant / batched-ask tiers and time/step guardrails.
4. `index.js` — Cordis plugin registering `sun_garlic_ask`, `sun_garlic_note`,
   and `sun_garlic_status` via `@deepseek-ai/dsh-tools` `defineTool`.
5. `garlic-overlay.patch.yml` — reversible DSH config overlay switching SUN's
   active route to `ps4-garlic` and tuning pruner/compaction for 9B.

## Live findings (2026-12-25, Windows laptop + PS4 10.173.225.98)

- `dsh` installed in `SUN_Copy` does **not** accept `--patch`, despite the
  published 0.2.2-alpha.2 CLI listing it. Therefore Garlic settings are merged
  directly into `dsh-home/profiles/sun/cordis.patch.yml` and plain
  `Start SUN.cmd` is used. The installer now does this merge automatically.
- PS4 `API · :8080` (no IP) and HTTP `/health` timing out were resolved by fully
  restarting Garlic; it then showed `API · 10.173.225.98:8080` and returned
  `200 {"status":"ok","busy":false,"waiting":0}`.
- The `context X / 65k` counter on Garlic's console screen stays near **0 during
  SUN API runs**. That meter reflects the console chat screen's own loaded
  context, not API jobs (which keep separate snapshots in dictation work memory
  and `/data/garlic_conv*`). Use `usage.prompt_tokens_details.cached_tokens`
  from SUN/API responses as the cache-health signal instead.
- First live tool-calling task ("list files and read port/README.md") completed
  in 4m 15s, with 59.3K cumulative usage across its steps (cold start, full
  tool schemas, workspace listing). Subsequent write/read task ("create
  notes.txt and read it back") completed in **22s** with a live context of
  **~15K tokens** — healthy, and inside the 16K compaction checkpoint target.
  This suggests Garlic's tool-tip prefix cache is already doing its job during
  short runs; `GarlicClient` remains valuable for long runs (no timeout,
  /health single-flight, cached_tokens telemetry, output capping).

## Live bridge registration and port test (2026-12-25)

- Two issues kept `sun_garlic_ask`/`sun_garlic_status` from registering:
  1. Our plugin imported `@deepseek-ai/dsh-tools` but had no resolvable
     `node_modules` of its own. Fixed by shipping a local minimal `defineTool`
     covering flat string parameters (zero external imports).
  2. Cordis loads plugins through an exported **`apply(ctx)`** function; our
     plugin exported `register(ctx)`, so it never registered. Fixed.
- After restarting SUN (`Start SUN.cmd`), Garlic called `sun_garlic_status` and
  got `Tickets: none | running | steps: 0` (3m 37s cold, 29.6K usage).
- Garlic called `sun_garlic_ask` to queue test ticket `#1` in 13s (30.2K usage),
  confirming the bridge tool schema works through Garlic's API.
- Helper prepared `port/responses/1/answer.md` + `port-info.txt` with deterministic
  `sha256` bundle hash; Garlic called `sun_garlic_status` with `ticket_id "1"` and
  received `DONE #1`, the verified summary, and `files: port-info.txt` in 14s.
  End-to-end Garlic → SUN → port → helper → verified bounded result works.
- Observed chat-UI linkification corrupts pasted URLs and even filenames shown in
  pasted PowerShell output. Split URL strings or use plain file copies; do not
  paste `[text](http://...)` into PowerShell.

## External help approval policy (auto-approve ON by default)

User reversed the manual-confirmation default on 2026-12-25: Garlic 9B needs
frequent outside help, so bounded external help tickets are **auto-approved**.

- `createBridge` has `autoApprove = true` and `maxAutoTickets = 20` per run.
  `queueHelp` writes `requests/<id>.md` with `Approved by owner: yes`, records
  the id in `approved-batch.json` (union of approved ids), best-effort pushes
  via the local `whtsel/Student-` checkout, and returns
  `handle sun-port #<id>` for SunPing.
- Bounds remain: goal 1000 / request 4000 / notes 4000 / context 4000 chars,
  no credentials in tickets, SunPing focus/idle/cooldown/allowlist + kill
  switch `sunping.stop`.
- Kill switch to manual mode: create `port\auto-approve.stop` or run
  `powershell -File port\approve.ps1 -Auto off`. New tickets then stay
  `Approved by owner: pending` until `-Approve <id>` / `-ApproveAll`.
  `-Auto on` resumes auto-approval. `approve.ps1` with no args prints the
  exact request sheet at any time.
- `sunping/SunPing.ps1` still refuses any `handle sun-port #<id>` not listed
  in `approved-batch.json` and marked `yes`.
- 8/8 bridge tests pass, covering auto-approval, ticket cap, and kill switch.

## Code-generation routing and fast port (2026-12-25)

- User changed the workflow: **Garlic decides the task, the external helper
  generates code, Garlic applies it.** Added `sun_garlic_codegen` to the bridge
  plugin alongside `sun_garlic_ask` and `sun_garlic_status`; tickets carry
  `Kind: codegen | help`, are auto-approved, bounded, and once-pinged.
- Standing persona updated so non-trivial code generation (new scripts,
  modules, files, patches, config) goes through `sun_garlic_codegen` by default,
  while local reads/checks/small one-line edits stay local.
- Latency cut: SunPing and Sync-Port active checks **20s → 3s**, SunPing
  cooldown for a fresh waiting ticket **1 min → 0** with once-per-ticket
  `sentIds` state (no duplicate pings after restart); idle backoff 3 → 120s.
  Sync-Port now requires `manifests/<id>.json` before writing `answer.md`.
- Enforced mechanically: `cordis.patch.yml` sets `@deepseek-ai/dsh-tool-fs`
  `write: false` and `edit: false` for the Garlic profile, so Garlic cannot
  bypass the port by writing code locally. `port/Sync-Port.ps1` verifies the
  bundle's `sha256` hash itself and stages `Kind: codegen` files into
  `SUN\Workspace\` (logged in `Workspace\codegen-applied.log`); Garlic keeps
  `read`, `bash`/`pwsh`, and `sun_context_*` to use/run the staged code.
- 8/8 bridge tests pass, including `Kind: codegen` tickets.

## Live pi-ai stream idle timeout (2026-12-25)

- Symptom during long Garlic automation: `Retry delay: 515ms` /
  `Failure reason: pi-ai stream idle timeout after 300000ms`.
- Source-verified in `@deepseek-ai/dsh-llm-pi-ai@0.2.2-alpha.2`:
  `DEFAULT_STREAM_IDLE_TIMEOUT_MS = 300000`, configurable per provider as
  `streamIdleTimeoutMs` (max `2147483647`). A base PS4 can spend ~8+ minutes
  reading a 30K-token prompt, so the 5-minute watchdog aborted the stream
  mid-read and triggered retries.
- Fix: `streamIdleTimeoutMs: 1800000` (30 min) on provider `ps4-garlic` in
  `cordis.patch.yml` / `garlic-overlay.patch.yml`, applied on existing installs
  with `installer/Apply-Garlic-Timeout.ps1`. Combined with `retryPolicy` and
  early compaction (16K), long runs no longer die at the 5-minute mark.
- Second timeout layer surfaced: `Node.js fetch timed out waiting for response
  headers; configure a matching undici fetch and fetchOptions.dispatcher with an
  Agent whose headersTimeout is at least the SDK timeout.` Node's built-in
  `fetch` uses undici's 300000ms `headersTimeout` default, aborting before
  Garlic even starts streaming headers. Fix: ship `undici@7.19.1` (MIT) and
  `installer/garlic-fetch-preload.cjs`, loaded via `NODE_OPTIONS=--require=...`
  in `Start SUN.cmd`, calling `setGlobalDispatcher(new Agent({ headersTimeout:
  1800000, bodyTimeout: 1800000, connectTimeout: 60000 }))`. Applied on existing
  installs by `installer/Apply-Garlic-Fetch.ps1`.

## Still to do

- Slim the toolset exposed to Garlic API requests to the fixed coarse tools and
  wire `GarlicClient` frozen-prefix transport into the live run loop.
- Live `cached_tokens` telemetry on a long multi-step run.
- SunPing focus/typing test with an approved batch.

## SunPing dynamic timing (2026-12-25)

- Replaced the fixed 15-minute cooldown with adaptive timing: 1 min while an
  approved ticket awaits a response, then 2/4/6... up to 15 min as deferrals
  accumulate, resetting on a successful send. `-CooldownMinutes` still overrides.
- `-Watch` mode polls dynamically (20s while tickets are waiting, 20 → 240s with
  jitter when idle) and ships as one-click `Start SunPing (Dynamic).cmd`.
- Approval check, allowlist, focus/idle, cooldown state, and `sunping.stop`
  kill switch all remain enforced.
- Added `port/Sync-Port.ps1` + one-click `Start Port Sync.cmd`: dynamic watcher
  that pulls `responses/<id>/` bundles listed in `port/manifests/<id>.json`
  from the repo branch into `SUN\port\responses\<id>\`. With auto-approval,
  SunPing, and Port Sync all running, the Garlic ↔ help loop needs no per-ticket
  manual copy or approval; kill switches are `sunping.stop`,
  `auto-approve.stop`, and `sync.stop`.
- Standing persona (`sun/garlic-persona.txt`, applied via `dsh-system-prompt`
  `personaPrefix`): Garlic calls `sun_garlic_ask` automatically whenever local
  tools cannot finish, keeps working locally, and checks `sun_garlic_status` on
  later steps — no per-task owner prompting. Static text is part of the frozen
  system prefix, so Garlic's token-ID cache remains byte-stable.
- `sun/autopilot/Autopilot.ps1` + `Start Autopilot.cmd`: durable, resumable
  goal runner. Set goals once in `Workspace\goals.txt`; Autopilot sends the next
  unsent goal into the SUN chat window when focused/idle, waits for Garlic and
  any in-flight help tickets to finish, resumes from
  `Workspace\autopilot-state.json` after restarts, and stops on
  `Workspace\autopilot.stop`. This removes per-task prompting entirely.

# @local/sun-garlic-bridge

Keeps Garlic 9B (PS4, offline) as the **only brain** while SUN on the laptop
provides the interface, hands, internet, durability, and the owner-approved help port.

## What it contains

- `garlic-client.js` — frozen system + tool schemas (canonical JSON), append-only
  history, `/health`-aware single-flight queue, no HTTP timeout, `503 busy` /
  `model_loading` retry, `cached_tokens` telemetry, `reasoning_content` stripping,
  deterministic tool-result capping.
- `port-client.js` — file-based ticket/response contract (`port/README.md`),
  sha256 bundle verification, shell-free git sync.
- `policy.js` — auto / standing-grant / batched-ask tiers and time/step guardrails.
- `index.js` — Cordis plugin registering `sun_garlic_ask`, `sun_garlic_status`.
- `../../garlic-overlay.patch.yml` — reversible DSH config overlay selecting the
  existing `ps4-garlic` route and tuning SUN's built-in pruner and compaction.

## Key fact about SUN

SUN's profile already declares a `ps4-garlic` provider at
`http://10.173.225.98:8080/v1` with model `Qwen3.5-9B` and 65536 context.
The overlay switches the default route to it. SUN already ships
`dsh-compaction-basic`, `dsh-compaction-tool-result-pruner`,
`dsh-session-persistence-jsonl`, and `dsh-user-approval`; compaction uses the
routed model (Garlic itself), so no second model is introduced.

## Install on the Windows laptop

1. Copy `sun/plugins/sun-garlic-bridge/` into
   `C:\Users\Selorm\Desktop\SUN\plugins\sun-garlic-bridge`.
2. Add to `dsh-home\profiles\sun\package.json`:
   - dependencies: `"@local/sun-garlic-bridge": "link:C:/Users/Selorm/Desktop/SUN/plugins/sun-garlic-bridge"`
   - `dsh.profile.bundles`: `"@local/sun-garlic-bridge"`
3. Run `dsh plugin --profile sun install` (or reinstall profile deps).
4. Apply `sun/garlic-overlay.patch.yml` via `--patch`, or merge its entries into
   `dsh-home\profiles\sun\cordis.patch.yml`.
5. Start SUN with `Start SUN.cmd` and select `PS4 Garlic 9B (offline)`.
   Keep the PS4's own chat/keyboard/voice/Python untouched during a run.

The bridge defaults `portDir` to `C:\Users\Selorm\Desktop\SUN\port` and `branch`
to `arena/f87fb875-student`. Tickets are always written locally; git push is
best-effort and only happens when that folder sits inside a `whtsel/Student-`
checkout on the correct branch.

## Test

`node --test sun/plugins/sun-garlic-bridge/test/bridge.test.js`
Uses a local mock Garlic server; no PS4 required.

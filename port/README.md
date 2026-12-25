# SUN ↔ Garlic external help port

File-based ticket/response mailbox between SUN (on the laptop) and the Arena helper.
Repo/issue creation is not permitted by the connected GitHub integration, so this
directory is the port. Everything here is plain UTF-8 text or attached files.

## Flow

Auto-approval is **ON by default** because Garlic 9B needs frequent outside help.

1. Garlic calls `sun_garlic_codegen` (non-trivial code generation) or
   `sun_garlic_ask` (outside knowledge / network / local limits) → SUN writes a
   bounded ticket marked `Kind: codegen` or `Kind: help`, `Approved by owner: yes`,
   records it in `approved-batch.json`, and best-effort pushes through the
   GitHub-backed port.
2. SunPing (`sunping\SunPing.ps1 -Enable -Watch`) sends one short ping in Arena
   (`handle sun-port #<id>`) with focus/idle/dynamic-cooldown checks.
3. Helper writes `port/responses/<id>/answer.md` + bounded code files and a
   file list `port/manifests/<id>.json` to this repo on the current branch.
4. `port\Sync-Port.ps1` (one-click `Start Port Sync.cmd`) pulls the response
   bundle into `SUN\port\responses\<id>\` on a dynamic check interval, verifies
   the `sha256` bundle hash, and for `Kind: codegen` tickets stages the verified
   files into `SUN\Workspace\<path>` (logged in `Workspace\codegen-applied.log`).
5. Garlic calls `sun_garlic_status` with the ticket id and uses the staged code
   in `Workspace` (local `write`/`edit` tools are disabled in the Garlic profile,
   so all code generation flows through this port).

Kill switch / manual mode:
- `powershell -File port\approve.ps1 -Auto off` creates `port\auto-approve.stop`; new tickets then stay `Approved by owner: pending` until `-Approve <id>` or `-ApproveAll`.
- `powershell -File port\approve.ps1 -Auto on` resumes auto-approval.
- `port\sunping.stop` stops SunPing typing; `port\approve.ps1` with no arguments prints the exact request sheet at any time.
5. Arena helper reads the ticket, does the work, and pushes
   `port/responses/<id>/answer.md` + any code files.
6. SUN polls `port/responses/<id>/`, verifies `sha256`, stages a diff for owner
   review, and returns only the short summary + file paths to Garlic as the
   `ask_for_help` tool result.

## Ticket format (`port/requests/<id>.md`)

```markdown
ID: <id>
Created: <ISO timestamp>
Approved by owner: pending   (owner flips to `yes` with approve.ps1 -Approve <id>)
Kind: codegen | help
Model: Garlic 9B (PS4)
Goal: <one paragraph>
Garlic request: <exact ask_for_help question>
Notes: <Garlic's note scratchpad>
Context slices: <bounded relevant excerpts / paths>
Workspace: <laptop path>
```

## Response format (`port/responses/<id>/answer.md`)

```markdown
DONE <id>
sha256:<sha256 of the response bundle>
files:
- <path relative to responses/<id>/>
summary: <short answer for Garlic, <= 1500 chars>
```

## Rules

- No credentials, API keys, or `.credentials.yaml` contents in tickets.
- Deterministic help (fetch docs, install pinned package, run build/test) is
  handled locally by SUN and never creates a ticket.
- SUN never auto-applies a response without owner review of the staged diff.

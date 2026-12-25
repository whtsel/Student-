# SUN ↔ Garlic external help port

File-based ticket/response mailbox between SUN (on the laptop) and the Arena helper.
Repo/issue creation is not permitted by the connected GitHub integration, so this
directory is the port. Everything here is plain UTF-8 text or attached files.

## Flow

1. Garlic calls `sun_garlic_ask` → SUN queues the request as `Approved by owner: pending`. Nothing is sent.
2. Owner reviews the exact requests with `powershell -File port\approve.ps1` (approval sheet).
3. Owner confirms a batch: `powershell -File port\approve.ps1 -Approve 1,2`. Only then is the ticket marked `yes`, recorded in `approved-batch.json`, and best-effort pushed through the GitHub-backed port.
4. Owner sends one short ping in Arena (`handle sun-port #<id>`); SunPing refuses unapproved ticket IDs.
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

# SunPing (optional, Windows)

Small tray-less PowerShell helper that types **one approved short ping** into the
open Arena chat at a human pace, so the port loop does not need manual typing.

## Guards

- **Off by default** — requires `-Enable`.
- **Allowlisted text only** — matches `^handle sun-port #\d+(-\d+)?$`; never sends
  the question, notes, file contents, or credentials. The whole request lives in
  `port/requests/<id>.md`.
- **Focus + idle checks** — only fires when a window whose title contains `Arena`
  is foreground and the keyboard/mouse has been idle for >= 10 seconds.
- **Cooldown** — 15 minutes between sends, recorded in `sunping-state.json`.
- **Kill switch** — create `sunping.stop` in this folder and it will refuse to send.

## Usage

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\SunPing.ps1 -Enable -Message "handle sun-port #42"
```

Exit codes: `0` sent / disabled / cooldown, `2` deferred (not focused or not idle).
SUN should retry on `2` at its next checkpoint.

## Caveat

This is UI automation, not an official API. A browser UI change may break the
window-title check, and automated typing into a chat may not be permitted by the
platform's terms. If that is a concern, replace it with a one-click "Send ping"
button or a supported API/connector — the rest of the port design is unchanged.

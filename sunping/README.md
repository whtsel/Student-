# SunPing (optional, Windows)

Small tray-less PowerShell helper that types **approved short pings** into the
open Arena chat at a human pace, so Garlic 9B's help loop does not need manual typing.

## Guards

- **Off by default** — requires `-Enable`.
- **Allowlisted text only** — matches `^handle sun-port #\d+(-\d+)?$`; never sends
  the question, notes, file contents, or credentials. The whole request lives in
  `port/requests/<id>.md`.
- **Approval check** — `port/approved-batch.json` must list the ticket and
  `requests/<id>.md` must say `Approved by owner: yes`.
- **Focus + idle checks** — only fires when a window whose title contains `Arena`
  is foreground and the keyboard/mouse has been idle for >= 10 seconds.
- **Dynamic timing (default)** — never a fixed 15-minute wait:
  - Cooldown: **none** for a fresh waiting ticket (pinged once per ticket via
    `sentIds` in state), otherwise **2, 4, 6, ... up to 15 minutes**, growing
    with consecutive deferrals and resetting after a successful send.
  - Watch check interval: **3 seconds** while tickets are waiting (fast codegen
    loop), otherwise **3 → 120 seconds** with jitter as deferrals accumulate.
  - `-CooldownMinutes <n>` overrides the dynamic cooldown with a fixed value.
- **Kill switches** — create `sunping.stop` in this folder to stop typing, or
  run `port\approve.ps1 -Auto off` to stop new tickets from being auto-approved.

## Usage

One-click continuous dynamic watcher (double-click):
```
Start SunPing (Dynamic).cmd
```

Or from PowerShell:
```powershell
# Send one approved ping, dynamic cooldown
powershell -NoProfile -ExecutionPolicy Bypass -File .\SunPing.ps1 -Enable -Message "handle sun-port #42"

# Keep checking with dynamic timing
powershell -NoProfile -ExecutionPolicy Bypass -File .\SunPing.ps1 -Enable -Watch

# Force a fixed cooldown instead of dynamic
powershell -NoProfile -ExecutionPolicy Bypass -File .\SunPing.ps1 -Enable -Watch -CooldownMinutes 5
```

Exit codes: `0` sent / disabled / cooldown / stopped, `1` deferred (not focused or
not idle / cooldown), `2` refused (unapproved or malformed).

## Caveat

This is UI automation, not an official API. A browser UI change may break the
window-title check, and automated typing into a chat may not be permitted by the
platform's terms. If that is a concern, replace it with a one-click "Send ping"
button or a supported API/connector — the rest of the port design is unchanged.

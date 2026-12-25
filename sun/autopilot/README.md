# SUN Autopilot (durable goal runner)

Lets you stop prompting Garlic step by step. You write goals **once** in
`C:\Users\Selorm\Desktop\SUN\Workspace\goals.txt` (one goal per line), and
Autopilot feeds the next unsent goal into the open SUN chat window
automatically. Garlic 9B still makes every decision and uses
`sun_garlic_ask` / `sun_garlic_status` through the port whenever it needs help.

## How it avoids overlap

- Waits at least `MinWaitSeconds` (default 120s) after sending a goal before
  considering the next one.
- Waits for any approved help ticket to receive its verified response
  (`port\responses\<id>\answer.md`, delivered by Port Sync) before sending the
  next goal.
- Only types when the SUN browser window is foreground and idle >= 10s.
- Records sent goal lines in `Workspace\autopilot-state.json` and logs to
  `Workspace\autopilot-log.txt`, so restarting SUN/autopilot **resumes** at the
  next unsent goal instead of repeating work.

## Start / stop

Double-click `Start Autopilot.cmd`, or:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\Autopilot.ps1 -Enable
```

Kill switch: create `Workspace\autopilot.stop` (or `Remove-Item` to resume).
Edit `goals.txt` any time — new lines are picked up at the next check.

## Caveats

- UI automation (like SunPing): if the SUN web tab title changes, `-WindowTitle`
  defaults to `SUN` and also matches `3081` in the title.
- Goals are plain lines of text; keep them specific and bounded.

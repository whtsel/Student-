SUN + Garlic 9B update (one-click installer)
===========================================

Prerequisite: extract SUN_Copy.zip into C:\Users\Selorm\Desktop\SUN
(so that C:\Users\Selorm\Desktop\SUN\engine\node_modules\.bin\dsh.cmd exists).

Then:
  1. Download SUN-Garlic-Update.zip and unzip it anywhere.
  2. Double-click Install-Garlic.cmd.

The installer copies the bridge plugin, overlay, port folder, SunPing helper and
notes into your SUN folder, updates dsh-home\profiles\sun\package.json, links
dependencies, and writes "Start SUN (Garlic).cmd".

To run: double-click "Start SUN (Garlic).cmd", and in SUN select
"PS4 Garlic 9B (offline)". Keep Garlic's API enabled on the PS4 (L3).

Nothing in dsh-home\.credentials.yaml is touched or copied.

Source and full notes: https://github.com/whtsel/Student- (branch arena/f87fb875-student)

@echo off
setlocal
title SUN - AI Agent
set "SUN_ROOT=%~dp0"
set "DSH_HOME=%SUN_ROOT%dsh-home"
set "DSH_PROFILE=sun"
set "NODE_OPTIONS=--require=%SUN_ROOT%installer\garlic-fetch-preload.cjs %NODE_OPTIONS%"
for %%V in (DSH_PROFILE_DIR DSH_SESSION_ID DSH_WEB_URL DSH_SHELL AUTO_AGENT_POOL_MODE AUTO_AGENT_POOL_PORT) do set "%%V="
cd /d "%SUN_ROOT%Workspace"
if not exist "%SUN_ROOT%engine\node_modules\.bin\dsh.cmd" (
  echo [ERROR] SUN engine is missing. Re-copy the engine into "%SUN_ROOT%engine".
  pause
  exit /b 1
)
if not exist "%DSH_HOME%\profiles\sun\package.json" (
  echo [ERROR] SUN profile is missing from "%DSH_HOME%\profiles\sun".
  pause
  exit /b 1
)
powershell -NoProfile -Command "if (Get-NetTCPConnection -State Listen -LocalPort 3081 -ErrorAction SilentlyContinue) { exit 9 }"
if errorlevel 9 (
  echo SUN is already running on http://127.0.0.1:3081.
  echo Use its existing SUN tab, or close that SUN window and run this launcher again.
  pause
  exit /b 1
)
echo Starting SUN on http://127.0.0.1:3081 ...
echo Keep this window open while using SUN. Close it to stop the server.
echo.
call "%SUN_ROOT%engine\node_modules\.bin\dsh.cmd" --profile sun --port 3081
if errorlevel 1 (
  echo.
  echo [ERROR] SUN could not start or stopped with an error.
  echo If SUN is already running, close its existing console first.
  pause
)
endlocal

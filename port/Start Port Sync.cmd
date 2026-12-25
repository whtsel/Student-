@echo off
title SUN Port Sync (dynamic timing)
echo Starting Port Sync with dynamic timing. Press Ctrl+C to stop.
echo Create sync.stop in the port folder to kill it at any time.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Sync-Port.ps1"
pause

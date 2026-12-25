@echo off
title SUN Ping (dynamic timing)
echo Starting SunPing with dynamic timing. Press Ctrl+C to stop.
echo Create sunping.stop in this folder to kill it at any time.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0SunPing.ps1" -Enable -Watch
pause

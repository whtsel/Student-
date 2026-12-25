@echo off
title SUN Autopilot (durable goals)
echo Starting SUN Autopilot with dynamic timing. Press Ctrl+C to stop.
echo Goals:  %%USERPROFILE%%\Desktop\SUN\Workspace\goals.txt
echo Kill switch: create autopilot.stop in Workspace to stop.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Autopilot.ps1" -Enable
pause

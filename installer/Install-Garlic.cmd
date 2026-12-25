@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Apply-SUN-Garlic.ps1" %*
pause

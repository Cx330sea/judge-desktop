@echo off
setlocal
chcp 65001 >nul
title Wali Judge 2.0
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0WaliJudge.Start.ps1"
set "START_RC=%ERRORLEVEL%"
if not "%START_RC%"=="0" pause
exit /b %START_RC%

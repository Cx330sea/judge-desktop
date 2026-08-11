@echo off
setlocal
chcp 65001 >nul
title Wali Judge 2.0 Setup
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0WaliJudge.Install.ps1"
set "INSTALL_RC=%ERRORLEVEL%"
if not "%INSTALL_RC%"=="0" pause
exit /b %INSTALL_RC%

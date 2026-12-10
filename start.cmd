@echo off
rem Agent Floorboard — start on Windows (cmd). Opens the office in your default browser.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 20+ is required: https://nodejs.org
  pause
  exit /b 1
)
node server\server.mjs --open

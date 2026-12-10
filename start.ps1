# Agent Floorboard — start on Windows (PowerShell). Opens the office in your default browser.
# If scripts are blocked: powershell -ExecutionPolicy Bypass -File .\start.ps1
Set-Location -Path $PSScriptRoot
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "Node.js 20+ is required: https://nodejs.org"
  exit 1
}
node (Join-Path 'server' 'server.mjs') --open

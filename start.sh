#!/bin/sh
# Agent Floorboard — start on macOS / Linux. Opens the office in your default browser.
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null 2>&1 || { echo "Node.js 20+ is required: https://nodejs.org"; exit 1; }
exec node server/server.mjs --open

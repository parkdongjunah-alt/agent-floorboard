# Agent Floorboard

A local 3D office for watching your Claude Code sessions. Each live session is a person at a desk: they type while the session works, raise a hand when it waits for your answer, rest on the sofa when it is idle, and leave when the session is gone.

The office only reads and shows state. It does not run agents and gives them no permissions.

Everything runs locally: a dependency-free Node server, a three.js page (bundled in `web/vendor`) and an Electron app for macOS and Windows.

![Office overview (demo data)](media/01-overview-day.jpg)

> Interface in English and Russian: picked from your browser language, switch in the ⚙︎ menu. All screenshots use synthetic demo data.

## Install (app, no setup)
The app is the main way to run the office: install it, open it, done. It finds your live Claude Code sessions by itself — how many there are, their names (session title or `Agent N`), desks and colours; language and time zone come from your system; weather is off. Session titles are shown on screen (up to 80 characters reach the page; 24 at the desk): e-mail addresses and keys are masked and paths are shortened to the last folder name, but other words in the title stay visible — rename sessions or use `team.json` if titles can be private. It lives in the menu bar (macOS) or the notification area (Windows), shows "waiting for you" notifications and starts at login (switch off in its menu).

1. Get the installer: `Agent Floorboard-<version>.dmg` (macOS) or `Agent-Floorboard-Setup-<version>.exe` (Windows) from the build workflow (`.github/workflows/build.yml` → artifacts) or Releases.
2. The app is **not signed** (no paid certificates), so the system warns on first launch:
   - **macOS:** open the `.dmg`, drag the app to Applications, then right-click the app → *Open* → *Open*. If macOS still blocks it: System Settings → Privacy & Security → *Open Anyway*.
   - **Windows:** SmartScreen shows "Windows protected your PC" → *More info* → *Run anyway*. The installer is per-user and needs no admin rights.
3. The office window opens. Closing it keeps the office in the menu bar / notification area; *Quit* is in its menu.
   If macOS has not allowed notifications for the app, a "●" appears next to its menu-bar icon instead (the text is in the icon's tooltip); it clears when you open the window. To get real notifications: System Settings → Notifications → Agent Floorboard.

The app's own files (logs, the optional `team.json`) live in the app data folder: `~/Library/Application Support/Agent Floorboard` on macOS, `%APPDATA%\Agent Floorboard` on Windows.

**Windows:** not tried on a real Windows machine yet. All 229 tests pass on macOS; CI workflows for Windows are included in `.github/workflows/`.

## Run from source
Requirements: Node.js 20+.
- App: `npm install`, then `npm start`. Installers: `npm run dist:mac` (on a Mac) — the Windows installer is built by the GitHub workflow on `windows-latest`.
- Page in a browser only, no Electron: `start.cmd` / `start.ps1` (Windows; if scripts are blocked: `powershell -ExecutionPolicy Bypass -File .\start.ps1` — applies only to this one run), `./start.sh` (macOS, Linux), or `node server/server.mjs` and open the sign-in link it prints (`http://127.0.0.1:8765/?t=<token>`; the token is per run, `PORT=…` changes the port, `OFFICE_TOKEN=<secret>` sets a fixed one).
- Legacy Swift menu-bar app (macOS only, kept for reference): `mac/build.sh && mac/install.sh`.
- Tests:
  ```bash
  node --test app/test web/app/test web/ui/test web/scene/test web/data/test tools/test
  ```
  On Windows four tests that need `ps`, `sh` or symlinks are skipped. CI: `.github/workflows/test.yml` (macOS, Windows, Ubuntu × Node 20).

## Settings (optional)
- **Team (`web/data/team.json`).** Only needed to set names, desks and colours. Copy `web/data/team.example.json` to `team.json` in the app data folder (from source: `web/data/team.json`): `hostSessionId` is the Claude Code session id (`local_…`), plus name, colour and desk. With a `team.json` only listed sessions sit at desks; add `"autoSeat": true` to also seat unlisted sessions at free desks. `team.json` is git-ignored.
- **Language.** English or Russian by `navigator.language`; the ⚙︎ menu switches it (remembered in this browser). `?lang=en` / `?lang=ru` in the address also works.
- **Time.** The system time zone by default (via `Intl`). Optional overrides in `team.json`:
  ```json
  "locale": { "timeZone": "Europe/Berlin" }
  ```
  `timeZone` is an IANA zone name (daylight saving included); `utcOffsetH` is a fixed offset in hours and wins over `timeZone`.
- **Weather.** Off by default (no network requests). To get weather in the windows, add a city:
  ```json
  "locale": { "city": { "name": "Example City", "lat": 50.0, "lon": 10.0 } }
  ```
  The only external request is to Open-Meteo, once an hour, and only when a city is set. It carries the city coordinates and nothing else. `OFFICE_WEATHER=0` turns it off.
- **Graphics.** The quality preset switches automatically; on 8 GB machines use the *medium* preset (512 px textures for people, about 47 MB of video memory for them). Not yet verified on an 8 GB M1.
- **Guests.** With a `team.json` and without `autoSeat`, unlisted sessions appear as nameless guests; their history is not loaded. Set `"showGuests": false` to hide them.
- **Optional signals.** If the files are absent the office simply does not show them. Default folder `~/.office-agents/signals/` (`OFFICE_SIGNALS_DIR` overrides): `tts.lock` (shared voice/render lock, an empty folder), `heavy_queue/` and `heavy_queue.log` (queue of heavy jobs), `browser.lock/owner`, `office-feed.json` (task feed), `meetings/<YYYY-MM-DD> <Type>/`. Formats: `web/data/STATE.md`.
- **Heavy-job queue convention.** If your agents run long jobs (voice, render) through a wrapper script named `heavy.sh` — `heavy.sh "<who: what>" <command…>` — the office shows the job label above that agent and places it in the queue. The script itself is not part of this repository; without it the office simply shows a normal command.

## How it works
- `web/data/collector.js` — the collector. Every 2.5 s it reads the tails of the logs of live sessions (or of those listed in `team.json`) and produces a short state per agent: working, waiting, idle or absent; what it is doing as one label; scheduled tasks; messages between sessions as "who to whom and when" only. It stops when nobody is watching the page.
- `server/server.mjs` — listens on `127.0.0.1` only. Static files come from an allowlist. `/state.json` and the `/events` stream need the token. Menu actions (`POST /action`) need the app token. Requests with a foreign Host, Origin or `Sec-Fetch-Site` get 403.
- `web/app`, `web/scene`, `web/ui` — the page: three.js scene, room layout (`web/assets/layout.json`), labels and menus.
- `app/` — the Electron app: starts the server on its own Node, the office window, tray menu (`/tray.json`), notifications, start at login.
- `mac/` — legacy macOS menu-bar shell in Swift: WKWebView window, "waiting for you" notifications, "open chat" button.
- `tools/outbox_relay.mjs` — forwards actions from the office (`outbox/*.json`) to sessions.

## What the office reads, and what it does not
Checked with bait files on a fake home folder. Auto mode and the Windows changes are covered by unit tests.

**Reads:**
- the tail of each session log: first 320 KB, then at most 1 MB per cycle and no deeper than 8 MB from the end; 64 KB for sub-agents;
- `~/.claude/sessions/<pid>.json` — to know whether a session is alive;
- macOS and Linux: `ps` (process start time, to match sessions); macOS: `/usr/bin/pmset -g batt` (battery, once a minute). Neither runs on Windows;
- names of files in the optional signal folders above (queue tickets, meeting folders) and `office-feed.json`;
- only if you set `"showAgentDescriptions": true` in `team.json` (off by default): the first 60 characters of each sub-agent's description from its `meta.json`, with e-mail addresses, keys, codes and phone numbers replaced, shown for team members only, never for guests. It stays in the local state and is not sent anywhere; the sub-agent's prompt is never read into the state.

**Never put into the state or the office log:**
- your prompts and message texts (including the last prompt);
- texts of messages from other sessions — only "from whom";
- model thinking — only a "thinking" mark;
- the command queue, API requests, tool results, attachments.

Paths in labels are masked down to the last name (`/Users/…`, `C:\Users\…`, `\\server\share\…`).

**Never opened:** the `tool-results` folder, `*.key` files, the `messagingSocketPath` and `bridgeSessionId` fields.

## Known limitations
- Legacy Swift app: a snapshot of a minimised window comes out white (WKWebView does not draw hidden windows).
- The app is not signed: macOS and Windows warn on first launch (see Install).
- Not verified live yet: the "open chat" bridge, frame rate on an 8 GB M1.
- Windows: not tried on real Windows yet; CI workflows are included but have not run yet.
- The room has 8 desks; in auto mode a ninth session and beyond get no desk of their own.

## Plans
- Who sits at a desk when the team is larger than the room.
- A phone view.

## Licenses
Code — MIT (`LICENSE`). Models and textures — see `web/assets/LICENSES.md`: Microsoft Rocketbox (MIT, `web/assets/LICENSE-Rocketbox.txt`), Quaternius, Poly Haven and ambientCG (CC0). three.js — MIT.

// Agent Floorboard — программа на Electron (macOS и Windows). Ноль настроек: агенты — живые сессии Claude Code,
// язык и часовой пояс — системные, погоды нет. Сервер (server/server.mjs) — отдельный процесс на встроенном Node
// (ELECTRON_RUN_AS_NODE), только 127.0.0.1, токен — на этот запуск. Окно — та же страница, что в браузере.
'use strict';
const { app, BrowserWindow, Menu, Tray, Notification, shell, dialog, ipcMain, nativeImage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { parseTray, parseAction, newNotifications, serverBody, chatUrl, langFor } = require('./traymodel.cjs');

const ROOT = path.join(__dirname, '..');
const NAME = 'Agent Floorboard';
const TOKEN = crypto.randomBytes(24).toString('hex');
let port = 0, server = null, serverReady = false, restarts = 0, quitting = false;
let win = null, tray = null, trayModel = null, traySig = '', notifyState = null, trayTimer = null;
let tr = (s) => s; // перевод подписей меню (web/ui/i18n.js), ставится после загрузки
const LANG = () => langFor(app.getLocale());

if (!app.requestSingleInstanceLock()) { app.quit(); }
app.on('second-instance', () => showWindow());
if (process.platform === 'win32') app.setAppUserModelId('io.github.agentfloorboard'); // уведомления Windows

const stateDir = () => app.getPath('userData');
const logLine = (msg) => {
  try {
    fs.mkdirSync(path.join(stateDir(), 'logs'), { recursive: true });
    fs.appendFileSync(path.join(stateDir(), 'logs', 'app.log'), new Date().toISOString() + ' ' + msg + '\n');
  } catch { /* журнал — не главное */ }
};

// ---------- сервер ----------
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

async function startServer() {
  if (!port) port = await freePort();
  serverReady = false;
  const env = {
    ...process.env, ELECTRON_RUN_AS_NODE: '1', PORT: String(port), OFFICE_TOKEN: TOKEN, OFFICE_PARENT_PIPE: '1',
    OFFICE_STATE_DIR: stateDir(), OFFICE_LOG_DIR: path.join(stateDir(), 'logs'),
  };
  server = spawn(process.execPath, [path.join(ROOT, 'server', 'server.mjs')], { cwd: ROOT, env, stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  server.stderr.on('data', (d) => logLine('server: ' + String(d).trim().slice(0, 500)));
  server.on('exit', (code) => {
    server = null; serverReady = false;
    if (quitting) return;
    logLine('server exited ' + code);
    if (++restarts <= 5) setTimeout(() => startServer().then(waitReady).catch((e) => logLine('restart: ' + e.message)), 1000 * restarts);
  });
}

function request(p, { method = 'GET', body = null } = {}) {
  return new Promise((resolve) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request({ host: '127.0.0.1', port, path: p, method, timeout: 5000,
      headers: { 'X-Office-Token': TOKEN, Host: '127.0.0.1:' + port, ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', () => resolve({ status: 0, body: '' }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: '' }); });
    if (data) req.write(data);
    req.end();
  });
}

async function waitReady() {
  for (let i = 0; i < 60; i++) {
    const r = await request('/tray.json');
    if (r.status === 200) { serverReady = true; restarts = 0; if (win && !win.isDestroyed()) loadOffice(); return true; }
    await new Promise((res) => setTimeout(res, 250));
  }
  logLine('server not ready in 15 s');
  return false;
}

// ---------- окно ----------
const officeOrigin = () => 'http://127.0.0.1:' + port;
function loadOffice() {
  // вход: сервер проверит токен, поставит cookie HttpOnly и уберёт токен из адреса
  if (win && serverReady) win.loadURL(officeOrigin() + '/?t=' + TOKEN).catch((e) => logLine('load: ' + e.message));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 800, minWidth: 720, minHeight: 480, show: false, title: NAME, backgroundColor: '#1b1e24',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(officeOrigin() + '/')) e.preventDefault(); });
  win.webContents.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false)); // странице не нужны камера, микрофон и т. п.
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } }); // закрыть окно — офис остаётся в трее
  win.once('ready-to-show', () => win.show());
  if (serverReady) loadOffice(); else win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
    '<body style="background:#1b1e24;color:#ccd;font:16px system-ui;display:grid;place-items:center;height:100vh;margin:0">' + (LANG() === 'ru' ? 'Офис запускается…' : 'Starting the office…') + '</body>'));
}

function showWindow() {
  if (!win || win.isDestroyed()) createWindow();
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
  if (tray && process.platform === 'darwin') tray.setTitle(''); // окно открыли — запасная метка не нужна
}

// уведомление не показалось (на Mac нет разрешения) — метка «●» у значка в строке меню и текст в подсказке
function notifyFallback(text, err) {
  logLine('notification failed: ' + (err || '?'));
  if (!tray) return;
  if (process.platform === 'darwin') tray.setTitle('●');
  tray.setToolTip(NAME + ' — ' + String(text).slice(0, 120));
}

// ---------- действия ----------
async function runAction(action) {
  if (!action) return;
  if (action.type === 'openOffice') return showWindow();
  if (action.type === 'openChat') { const u = chatUrl(action.hostSessionId); if (u) shell.openExternal(u).catch(() => logLine('openChat failed')); return; }
  if (action.type === 'answer') {
    const ru = LANG() === 'ru';
    const r = await dialog.showMessageBox({ type: 'question', buttons: [ru ? 'Отправить' : 'Send', ru ? 'Отмена' : 'Cancel'], defaultId: 0, cancelId: 1,
      message: ru ? 'Отправить ответ из офиса?' : 'Send this answer from the office?', detail: action.option });
    if (r.response !== 0) return;
  }
  const body = serverBody(action);
  if (body) { const r = await request('/action', { method: 'POST', body }); if (r.status !== 200) logLine('action ' + action.type + ' → ' + r.status); }
  if (action.type === 'focusAgent') showWindow();
  pollTray();
}

ipcMain.on('office', (e, msg) => {
  if (!win || e.sender !== win.webContents) return;
  const a = parseAction(msg);
  if (a && a.type === 'openChat') runAction(a); // со страницы — только «открыть чат»
});

// ---------- трей ----------
function trayIcon() {
  const f = process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png';
  const img = nativeImage.createFromPath(path.join(__dirname, 'icons', f));
  if (process.platform === 'darwin') img.setTemplateImage(true);
  return img;
}

function toMenu(items) {
  return items.map((it) => {
    if (it.kind === 'separator') return { type: 'separator' };
    if (it.kind === 'submenu') return { label: tr(it.label), enabled: it.enabled, submenu: toMenu(it.submenu) };
    return { label: tr(it.label), enabled: it.enabled, type: it.checked ? 'checkbox' : 'normal', checked: it.checked, click: () => runAction(it.action) };
  });
}

function autostartItem() {
  const ru = LANG() === 'ru';
  return { label: ru ? 'Запускать при входе' : 'Start at login', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin,
    click: (mi) => { app.setLoginItemSettings({ openAtLogin: mi.checked }); } };
}

function rebuildTray() {
  const ru = LANG() === 'ru';
  const base = trayModel ? toMenu(trayModel.items) : [{ label: ru ? 'Офис запускается…' : 'Starting…', enabled: false }];
  const menu = Menu.buildFromTemplate([...base, { type: 'separator' }, autostartItem(),
    { label: ru ? 'Выйти' : 'Quit', click: () => { quitting = true; app.quit(); } }]);
  tray.setContextMenu(menu);
  if (trayModel) {
    tray.setToolTip(tr(trayModel.toolTip) || NAME);
    if (process.platform === 'darwin') tray.setTitle(tr(trayModel.title));
  }
}

async function pollTray() {
  if (!serverReady) return;
  const r = await request('/tray.json');
  if (r.status !== 200) return;
  let m;
  try { m = parseTray(JSON.parse(r.body)); } catch (e) { logLine('tray: ' + e.message); return; }
  const { show, next } = newNotifications(notifyState, m);
  notifyState = next;
  for (const n of show) {
    const text = tr(n.text);
    if (!Notification.isSupported()) { notifyFallback(text, 'unsupported'); continue; }
    const note = new Notification({ title: NAME, body: text, silent: false });
    note.on('click', () => showWindow());
    note.on('failed', (_e, err) => notifyFallback(text, err));
    note.show();
  }
  if (m.signature !== traySig) { traySig = m.signature; trayModel = m; rebuildTray(); }
}

// ---------- запуск ----------
app.whenReady().then(async () => {
  try { const i18n = await import(require('node:url').pathToFileURL(path.join(ROOT, 'web', 'ui', 'i18n.js')).href); i18n.setLang(LANG()); tr = (s) => i18n.tr(s); }
  catch (e) { logLine('i18n: ' + e.message); }
  // первый запуск: автозапуск включён (его можно выключить в меню трея) — пользователю ничего настраивать не нужно
  const first = path.join(stateDir(), 'first-run.done');
  // только у установленной программы: запуск из исходников (npm start) не должен прописывать голый Electron в автозапуск
  if (app.isPackaged && !fs.existsSync(first)) {
    try { app.setLoginItemSettings({ openAtLogin: true }); fs.mkdirSync(stateDir(), { recursive: true }); fs.writeFileSync(first, new Date().toISOString()); } catch { /* */ }
  }
  if (process.platform === 'darwin') app.dock.hide(); // как Swift-оболочка: значок в строке меню, окно — по щелчку
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null);
  tray = new Tray(trayIcon());
  tray.setToolTip(NAME);
  tray.on('click', () => { if (process.platform !== 'darwin') showWindow(); });
  rebuildTray();
  await startServer();
  createWindow();
  await waitReady();
  pollTray();
  trayTimer = setInterval(pollTray, 3000);
}).catch((e) => { logLine('start: ' + (e && e.stack || e)); dialog.showErrorBox(NAME, String(e && e.message || e)); app.quit(); });

app.on('activate', () => showWindow());
app.on('before-quit', () => { quitting = true; if (trayTimer) clearInterval(trayTimer); });
app.on('window-all-closed', () => { /* остаёмся в трее */ });
app.on('will-quit', () => { if (server) { try { server.stdin.end(); server.kill(); } catch { /* */ } } });

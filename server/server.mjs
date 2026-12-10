#!/usr/bin/env node
// Офис агентов — локальный сервер (только 127.0.0.1, без зависимостей).
//   GET /            — статика из web/
//   GET /state.json  — текущее состояние (сборщик web/data/collector.js)
//   GET /events      — SSE: событие «state» при изменениях (проверка раз в 2,5 с), «:» — пульс раз в 15 с;
//                      «ui» — {screenMode, focusAgent?} сразу после действия из меню
//   GET /tray.json   — меню строки меню для оболочки (server/actions.mjs → web/ui/traymenu.js)
//   POST /action     — действие из меню или страницы: только с X-Office-Token, пишет один файл в outbox/ (см. actions.mjs)
// Пока никто не смотрит (нет подписчиков SSE), сборщик не крутится: состояние собирается по запросу.
// Запросы не с loopback, с чужим Host (защита от DNS rebinding) или чужим Origin — 403.
//
//   node server/server.mjs                 (PORT=8765 по умолчанию)
//   OFFICE_DATA_ROOT=<папка> node server/server.mjs   — тестовая копия данных
//   OFFICE_TOKEN=<секрет>  — включает POST /action (без него действия выключены); OFFICE_DRY_RUN=1 — файлы в qa/outbox-dry/
//   OFFICE_PARENT_PIPE=1   — выйти, когда закроется stdin (оболочка умерла — сервер не остаётся сиротой)
import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import { createCollector, stateFingerprint, BUILD_ID, DEFAULTS as COLLECTOR_DEFAULTS } from '../web/data/collector.js';
import { fileURLToPath } from 'node:url';
import { createNodeIO, dataRoot, teamPath, OFFICE_DIR, officeDirFor } from './node-io.mjs';
import { createActionHandler, createNotifyFeed, trayResponse } from './actions.mjs';
import { createDebug } from './debug.mjs';
import { createWeather } from './weather.mjs';
import { configureLocale } from '../web/data/locale.js';

const HOST = '127.0.0.1';
const WEB_DIR = path.join(OFFICE_DIR, 'web');
const TICK_MS = Number(process.env.OFFICE_TICK_MS) || 2500;
const HEARTBEAT_MS = 15000;
const MAX_STALE_MS = 2000; // /state.json без подписчиков: не чаще одного цикла в 2 с

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream', '.ktx2': 'image/ktx2', '.hdr': 'application/octet-stream',
  '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.ico': 'image/x-icon', '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
};

export function isLoopback(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

// Статика — только белый список (приватность B4, docs/Проверка приватности.md): расширения страницы и её ресурсов;
// из web/data/ — только код *.js (team.json, channels.json, *.mjs сборщика, STATE.md — нет); папки test/tests — нет;
// скрытые файлы, «..», «\», NUL — нет. Сравнение без учёта регистра (файловая система macOS к регистру нечувствительна),
// «//» схлопывается до проверки. Путь берётся из сырого req.url, а не из уже нормализованного URL.
const STATIC_EXT = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.glb', '.gltf',
  '.bin', '.ktx2', '.hdr', '.woff2', '.ico', '.wasm']);
const DENY_DIRS = new Set(['test', 'tests', 'node_modules']);

/** Относительный путь внутри web/ → разрешён ли он к раздаче. rel — уже декодированный, через «/». */
export function staticAllowed(rel) {
  if (typeof rel !== 'string' || !rel || rel.includes('\0') || rel.includes('\\')) return false;
  const segs = rel.split('/').filter(Boolean);
  if (!segs.length) return false;
  for (const s of segs) {
    if (s === '.' || s === '..' || s.startsWith('.')) return false;
    if (DENY_DIRS.has(s.toLowerCase())) return false;
  }
  const ext = path.extname(segs[segs.length - 1]).toLowerCase();
  if (!STATIC_EXT.has(ext)) return false;
  if (segs[0].toLowerCase() === 'data' && ext !== '.js') return false;
  return true;
}

/** Сырой путь запроса → файл в webDir или null. */
export function resolveStatic(webDir, rawPath) {
  let rel;
  try { rel = decodeURIComponent(String(rawPath)); } catch { return null; }
  if (rel.endsWith('/')) rel += 'index.html';
  if (!staticAllowed(rel)) return null;
  const clean = rel.split('/').filter(Boolean).join('/');
  const file = path.resolve(webDir, clean);
  const r = path.relative(webDir, file);
  if (!r || r.startsWith('..') || path.isAbsolute(r)) return null;
  return file;
}

// Пути с данными — только с токеном (B5): заголовок X-Office-Token или cookie, которую ставит вход «/?t=<токен>».
const DATA_PATHS = new Set(['/state.json', '/tray.json', '/events', '/health']);
// Ключи «_…» (служебные, отладочные) наружу не уходят никогда.
// Журналы и файлы состояния сервера (actions.log, ui-state.json, answered.json) — по тому же правилу, что collector.log:
// OFFICE_LOG_DIR → туда; OFFICE_DATA_ROOT → в тестовую копию; иначе logs/ папки офиса (баг №23).
export function logsDirFor(env = process.env) {
  if (env.OFFICE_LOG_DIR) return path.resolve(env.OFFICE_LOG_DIR);
  if (env.OFFICE_DATA_ROOT) return path.join(path.resolve(env.OFFICE_DATA_ROOT), 'office-agents/logs');
  if (env.OFFICE_STATE_DIR) return path.join(path.resolve(env.OFFICE_STATE_DIR), 'logs');
  return path.join(OFFICE_DIR, 'logs');
}
const publicJSON = (v) => JSON.stringify(v, (k, x) => (k && k[0] === '_' ? undefined : x));

/** Столы офиса из web/assets/layout.json (для режима «авто»); нет файла — столы по умолчанию сборщика. */
function layoutDesks() {
  try {
    const d = JSON.parse(fsSync.readFileSync(path.join(OFFICE_DIR, 'web/assets/layout.json'), 'utf8')).desks;
    const ids = d && typeof d === 'object' ? Object.keys(d).filter((k) => /^[a-z0-9-]{1,40}$/.test(k)) : [];
    const pref = (k) => { const i = COLLECTOR_DEFAULTS.autoDesks.indexOf(k); return i < 0 ? 1e3 : i; }; // известные столы — в привычном порядке
    return ids.length ? ids.sort((a, b) => pref(a) - pref(b)) : null;
  } catch { return null; }
}

export function createOfficeServer(opts = {}) {
  const port = opts.port ?? (Number(process.env.PORT) || 8765);
  const io = opts.io || createNodeIO();
  // указатель заданий по времени: фоновый разовый проход с паузами и кэш между запусками (в тестах с opts.home — выключено)
  const collector = opts.collector || createCollector(io, { home: opts.home || dataRoot(), ...(layoutDesks() ? { autoDesks: layoutDesks() } : {}), signalsDir: opts.signalsDir || process.env.OFFICE_SIGNALS_DIR || undefined, teamPath: opts.teamPath || teamPath(),
    cronCache: opts.cronCache ?? !opts.home, cronBackground: opts.cronBackground ?? !opts.home });
  const allowedHosts = () => new Set([`127.0.0.1:${actualPort}`, `localhost:${actualPort}`]);
  const allowedOrigins = () => new Set([`http://127.0.0.1:${actualPort}`, `http://localhost:${actualPort}`]);
  let actualPort = port;
  let state = null, stateAt = 0, fingerprint = '', inflight = null;
  const clients = new Set();
  let timer = null, beat = null;

  // токен оболочки: данные и действия только с ним; без токена всё, кроме статики, закрыто (401)
  const webDir = opts.webDir ? path.resolve(opts.webDir) : WEB_DIR; // подмена — только для тестов
  const token = String(opts.token ?? process.env.OFFICE_TOKEN ?? '');
  const tokenBuf = Buffer.from(token, 'utf8');
  const cookieName = () => `office_token_${actualPort}`; // cookie не различает порты — имя различает
  const sameToken = (v) => {
    if (!token || typeof v !== 'string') return false;
    const b = Buffer.from(v, 'utf8');
    return b.length === tokenBuf.length && crypto.timingSafeEqual(b, tokenBuf);
  };
  function cookieToken(req) {
    const raw = String(req.headers.cookie || '');
    for (const part of raw.split(';')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i).trim() === cookieName()) return part.slice(i + 1).trim();
    }
    return null;
  }
  const authed = (req) => sameToken(req.headers['x-office-token']) || sameToken(cookieToken(req));

  // действия и уведомления для оболочки (server/actions.mjs)
  const dryRun = opts.dryRun ?? process.env.OFFICE_DRY_RUN === '1';
  const logsDir = opts.logsDir || logsDirFor();
  const actionLog = opts.actionLog === undefined ? path.join(logsDir, 'actions.log') : opts.actionLog;
  const logLine = (line) => { if (actionLog) actions.log(line); };
  const notifyFeed = createNotifyFeed({ log: logLine });
  const actions = createActionHandler({
    token,
    outboxDir: opts.outboxDir || path.join(process.env.OFFICE_STATE_DIR ? officeDirFor() : OFFICE_DIR, dryRun ? 'qa/outbox-dry' : 'outbox'),
    dryRun, logFile: actionLog, limits: opts.actionLimits,
    // режим «показать экран» между перезапусками; в dry-run (самопроверка, QA) и тестах (opts.home) — только в памяти
    uiStateFile: opts.uiStateFile !== undefined ? opts.uiStateFile : (dryRun || opts.home ? null : path.join(logsDir, 'ui-state.json')),
    answeredFile: opts.answeredFile !== undefined ? opts.answeredFile : (dryRun || opts.home ? null : path.join(logsDir, 'answered.json')),
    getState: () => refresh(false),
    onApplied: (rec) => {
      const ui = { screenMode: actions.screenMode, ...(rec.type === 'focusAgent' ? { focusAgent: rec.args.role } : {}) };
      for (const c of clients) send(c, 'ui', JSON.stringify(ui));
    },
  });
  let trayErrLogged = '';
  const trayLog = (line) => { if (line !== trayErrLogged) { trayErrLogged = line; logLine(line); } };
  // в отдаваемое состояние добавляется режим «показать экран» (он живёт в сервере, переключается из меню)
  // местное время и город — необязательное поле "locale" в team.json (web/data/locale.js); погода (Open-Meteo, раз в час)
  // только если задан город; тесты и OFFICE_WEATHER=0 — без сети, «нет данных»
  let localeCfg = configureLocale(null);
  try { localeCfg = configureLocale(JSON.parse(fsSync.readFileSync(opts.teamPath || teamPath(), 'utf8')).locale); } catch { /* нет team.json — по умолчанию */ }
  const weather = opts.weather || createWeather({ city: localeCfg.city, enabled: !opts.home && process.env.OFFICE_WEATHER !== '0' });
  const view = (s) => (s ? { ...s, weather: weather.get(), locale: localeCfg, ui: { screenMode: actions.screenMode } } : s);

  async function refresh(force) {
    if (inflight) return inflight;
    if (!force && state && Date.now() - stateAt < MAX_STALE_MS) return state;
    inflight = (async () => {
      try {
        state = await collector.cycle();
        stateAt = Date.now();
        notifyFeed.update(state, actions.screenMode);
      } catch (e) {
        try { io.log && io.log(new Date().toISOString() + ' cycle: ' + String(e && e.message || e).slice(0, 300)); } catch { /* */ }
        if (!state) state = { schema: 1, buildId: BUILD_ID, generatedAt: new Date().toISOString(), agents: [], inbox: [], errors: ['сборщик: ошибка цикла'] };
      } finally { inflight = null; }
      return state;
    })();
    return inflight;
  }

  function send(res, ev, data) { res.write(`event: ${ev}\ndata: ${data}\n\n`); }
  // отладка графики для QA: к/с, снимок холста, трасса (server/debug.mjs)
  // запись отладки: токен в заголовке; cookie входа /?t= — только в dry-run (QA гоняет страницу в браузере без оболочки)
  const debugAuthed = (req) => sameToken(req.headers['x-office-token']) || (dryRun && sameToken(cookieToken(req)));
  const debug = createDebug({ officeDir: opts.officeDir || (process.env.OFFICE_STATE_DIR ? officeDirFor() : OFFICE_DIR), logsDir, authed: debugAuthed, watch: opts.debugWatch ?? !opts.home,
    broadcast: (ev, data) => { for (const c of clients) send(c, ev, data); return clients.size; }, clientCount: () => clients.size });

  async function tick() {
    await refresh(true);
    const fp = stateFingerprint(view(state));
    if (fp !== fingerprint) {
      fingerprint = fp;
      const body = publicJSON(view(state));
      for (const c of clients) send(c, 'state', body);
    }
  }

  function startLoop() {
    if (timer) return;
    timer = setInterval(() => { tick().catch(() => {}); }, TICK_MS);
    beat = setInterval(() => { for (const c of clients) c.write(': пульс\n\n'); }, HEARTBEAT_MS);
  }
  function stopLoop() {
    if (timer) clearInterval(timer);
    if (beat) clearInterval(beat);
    timer = beat = null;
  }

  function deny(res, code, msg) {
    res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    res.end(msg);
  }

  const securityHeaders = {
    'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store',
    'cross-origin-resource-policy': 'same-origin',
  };

  const server = http.createServer(async (req, res) => {
    try {
      if (!isLoopback(req.socket.remoteAddress)) return deny(res, 403, 'только с этого Mac');
      const host = String(req.headers.host || '').toLowerCase();
      if (!allowedHosts().has(host)) return deny(res, 403, 'чужой Host');
      const origin = req.headers.origin;
      if (origin && !allowedOrigins().has(String(origin).toLowerCase())) return deny(res, 403, 'чужой Origin');
      const url = new URL(req.url, `http://${host}`);
      const rawPath = String(req.url || '/').split(/[?#]/)[0];
      // единственная запись: действие из меню или страницы (токен в заголовке, схема, лимит — в actions.mjs)
      if (url.pathname === '/action') return await actions.handle(req, res);
      if (await debug.handle(req, res, url.pathname)) return;
      if (req.method !== 'GET' && req.method !== 'HEAD') return deny(res, 405, 'только чтение');
      if (DATA_PATHS.has(rawPath) && !authed(req)) {
        actions.logDenial(`data: отказ 401 ${rawPath} — нет токена или токен неверный`);
        return deny(res, 401, 'нужен токен');
      }
      // вход страницы: оболочка открывает /?t=<токен> → cookie HttpOnly; SameSite=Strict → перенаправление без токена в адресе
      if ((rawPath === '/' || rawPath === '/index.html') && url.searchParams.has('t')) {
        if (!sameToken(url.searchParams.get('t'))) {
          actions.logDenial('data: отказ 401 вход страницы — неверный токен');
          return deny(res, 401, 'неверный токен');
        }
        url.searchParams.delete('t');
        const q = url.searchParams.toString();
        res.writeHead(303, { ...securityHeaders, location: rawPath + (q ? '?' + q : ''),
          'set-cookie': `${cookieName()}=${token}; Path=/; HttpOnly; SameSite=Strict` });
        return res.end();
      }
      const json = (body) => {
        res.writeHead(200, { ...securityHeaders, 'content-type': 'application/json; charset=utf-8' });
        return res.end(req.method === 'HEAD' ? undefined : body);
      };
      if (rawPath === '/state.json') return json(publicJSON(view(await refresh(false))));
      if (rawPath === '/tray.json') {
        const s = await refresh(false);
        const tray = trayResponse(s, { screenMode: actions.screenMode, log: trayLog, notify: notifyFeed.snapshot(), answered: actions.answered });
        if (tray.ok) trayErrLogged = '';
        return json(publicJSON(tray));
      }
      if (rawPath === '/events') {
        res.writeHead(200, { ...securityHeaders, 'content-type': 'text/event-stream; charset=utf-8', connection: 'keep-alive' });
        res.write('retry: 3000\n\n');
        clients.add(res);
        req.on('close', () => { clients.delete(res); if (!clients.size) stopLoop(); });
        const s = await refresh(false);
        fingerprint = stateFingerprint(view(s));
        if (clients.has(res)) { send(res, 'state', publicJSON(view(s))); startLoop(); }
        return;
      }
      if (rawPath === '/health') {
        return json(publicJSON({ ok: true, buildId: BUILD_ID, clients: clients.size, lastCycle: collector.getStats ? collector.getStats() : null,
          actions: actions.enabled, dryRun }));
      }
      // статика из web/ — только белый список (staticAllowed); символические ссылки проверяются по настоящему пути
      const file = resolveStatic(webDir, rawPath);
      if (!file) return deny(res, 404, 'нет');
      let st, real;
      try { real = await fs.realpath(file); st = await fs.stat(real); } catch { return deny(res, 404, 'нет'); }
      const realRel = path.relative(await fs.realpath(webDir), real);
      if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel) || !staticAllowed(realRel.split(path.sep).join('/'))) return deny(res, 404, 'нет');
      if (!st.isFile()) return deny(res, 404, 'нет');
      const ext = path.extname(real).toLowerCase();
      res.writeHead(200, { ...securityHeaders, 'content-type': TYPES[ext] || 'application/octet-stream', 'content-length': st.size });
      if (req.method === 'HEAD') return res.end();
      res.end(await fs.readFile(real));
    } catch (e) {
      try { io.log && io.log(new Date().toISOString() + ' http: ' + String(e && e.message || e).slice(0, 300)); } catch { /* */ }
      if (!res.headersSent) deny(res, 500, 'ошибка');
      else res.end();
    }
  });

  return {
    server, collector, debug,
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, HOST, () => { actualPort = server.address().port; debug.start(); resolve(actualPort); });
      });
    },
    close() {
      stopLoop();
      debug.stop();
      for (const c of clients) { try { c.end(); } catch { /* */ } }
      clients.clear();
      return new Promise((r) => server.close(() => r()));
    },
    get port() { return actualPort; },
  };
}

// запуск из командной строки (сравнение настоящих путей: /tmp → /private/tmp и другие ссылки не мешают)
const realArgv = (p) => { try { return fsSync.realpathSync(p); } catch { return path.resolve(p); } };
if (process.argv[1] && realArgv(process.argv[1]) === realArgv(fileURLToPath(import.meta.url))) {
  // Без OFFICE_TOKEN (ручной запуск из терминала) — разовый случайный токен; ссылка со входом печатается только в терминал,
  // не в файл журнала. Оболочка всегда передаёт свой токен.
  // --open (start.cmd, start.ps1, start.sh): открыть офис в браузере по умолчанию со ссылкой входа. Ссылка уходит только системной
  // команде открытия (open / xdg-open / start), не в журнал.
  const OPEN = process.argv.includes('--open');
  const openBrowser = (url) => {
    const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
      : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    try { execFile(cmd, args, { windowsHide: true }, (e) => { if (e) console.error('Не удалось открыть браузер / Could not open the browser:', e.message); }); }
    catch (e) { console.error('Не удалось открыть браузер / Could not open the browser:', e.message); }
  };
  const ownToken = !process.env.OFFICE_TOKEN;
  const cliToken = ownToken ? crypto.randomBytes(32).toString('hex') : process.env.OFFICE_TOKEN;
  const s = createOfficeServer({ token: cliToken });
  s.listen().then((p) => {
    const act = process.env.OFFICE_DRY_RUN === '1' ? 'действия: dry-run' : 'действия: outbox';
    console.log(`${new Date().toISOString()} Офис агентов: http://127.0.0.1:${p}/  (данные: ${dataRoot()}, сборка ${BUILD_ID}, ${act})`);
    if (ownToken) {
      if (process.stdout.isTTY) console.log(`Вход (токен на этот запуск) / Sign-in link for this run: http://127.0.0.1:${p}/?t=${cliToken}`);
      else if (!OPEN) console.log('OFFICE_TOKEN не задан: данные и действия закрыты (401). Задайте OFFICE_TOKEN или запустите из терминала. / OFFICE_TOKEN is not set: run from a terminal or with --open.');
    }
    if (OPEN) openBrowser(`http://127.0.0.1:${p}/?t=${cliToken}`);
  }).catch((e) => { console.error(`${new Date().toISOString()} Не удалось запустить сервер:`, e.message); process.exit(1); });
  let leaving = false;
  const bye = () => {
    if (leaving) return;
    leaving = true;
    setTimeout(() => process.exit(0), 1500).unref(); // открытые keep-alive соединения не держат выход
    s.close().then(() => process.exit(0));
  };
  process.on('SIGINT', bye); process.on('SIGTERM', bye);
  // Запуск из оболочки: stdin — труба от неё. Закрылась (оболочка вышла или упала) — выходим.
  if (process.env.OFFICE_PARENT_PIPE === '1') {
    process.stdin.on('end', bye); process.stdin.on('close', bye); process.stdin.on('error', bye);
    process.stdin.resume();
  }
}

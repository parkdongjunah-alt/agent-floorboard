// Отладка графики для QA (ТЗ «Для проверяемости», 3D-контракт п. 3): журнал к/с, снимок холста, трасса движения.
// Рантайм (часть B), 2.12.2026.
//   POST /fps   {at, avg, min, quality, visible}          → <logs>/fps.log (строка JSON; ≤ 1 МБ + .1)
//   POST /snap  {id, png:"data:image/png;base64,…", …}    → qa/snaps/canvas-<время>.png + .json рядом; ответ — debug/canvas.result.json
//   POST /trace {id, lines:[…]}                           → qa/snaps/trace-<время>.jsonl
//   debug/snap.request  — текст «show time=HH:MM weather=rain quality=medium camera=lounge screen=on» → событие snap страницам
//   debug/canvas.request — то же, но только для страницы (оболочка не читает); сервер удаляет его сразу — для QA лучше этот
//   debug/trace.request — «seconds=30» → событие trace; файл удаляется сразу
// Права: заголовок X-Office-Token или cookie входа /?t= (страница в браузере без оболочки — тоже), плюс проверка Origin/Host сервера.
// Имена файлов выбирает сервер; тело ограничено; PNG проверяется по сигнатуре.
// snap.request читает и оболочка (снимок окна, сама удаляет файл через ≤ 2 с) — сервер файл не удаляет, а помнит mtime+текст.
import fs from 'node:fs/promises';
import path from 'node:path';

export const LIMITS = Object.freeze({ fps: 4 * 1024, snap: 24 * 1024 * 1024, trace: 16 * 1024 * 1024, logMax: 1024 * 1024 });
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const KEYS = new Set(['time', 'weather', 'quality', 'camera', 'screen']);

/** Текст запроса снимка → {show, params}. Неизвестное отбрасывается, значения — короткие и безопасные. */
export function parseSnapRequest(text) {
  const out = { show: false, params: {} };
  for (const tok of String(text || '').slice(0, 500).split(/\s+/).filter(Boolean)) {
    if (tok.toLowerCase() === 'show') { out.show = true; continue; }
    const i = tok.indexOf('=');
    if (i <= 0) continue;
    const k = tok.slice(0, i).toLowerCase(), v = tok.slice(i + 1);
    if (KEYS.has(k) && /^[A-Za-z0-9:_-]{1,40}$/.test(v)) out.params[k] = v;
  }
  return out;
}

export function parseTraceRequest(text) {
  const m = /seconds\s*=\s*(\d{1,4})/i.exec(String(text || ''));
  return { seconds: Math.max(1, Math.min(120, m ? Number(m[1]) : 30)) };
}

const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

async function readBody(req, limit) {
  const chunks = []; let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > limit) { const e = new Error('too big'); e.code = 413; throw e; }
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function appendCapped(file, line, max) {
  try { const st = await fs.stat(file); if (st.size > max) await fs.rename(file, file + '.1'); } catch { /* нет файла */ }
  await fs.appendFile(file, line, { mode: 0o600 });
}

export function createDebug({ officeDir, logsDir, authed, broadcast, clientCount = () => 1, pollMs = 1000, watch = true }) {
  // OFFICE_DEBUG_DIR (4.12): своя папка запросов у прогона QA — живой сервер офиса его файлы не видит
  const debugDir = process.env.OFFICE_DEBUG_DIR ? path.resolve(process.env.OFFICE_DEBUG_DIR) : path.join(officeDir, 'debug');
  const snapsDir = path.join(officeDir, 'qa', 'snaps');
  const seen = { snap: '', trace: '' };
  const pending = new Map(); // id → {params, at}
  let timer = null, seq = 0;

  async function poll() {
    if (!clientCount()) return; // нет открытой страницы — запрос ждёт её (файл не трогаем)
    try {
      const f = path.join(debugDir, 'snap.request');
      const st = await fs.stat(f).catch(() => null);
      if (st && Date.now() - st.mtimeMs < 2 * 60 * 1000) { // старый запрос (до запуска сервера, без оболочки) — не исполнять
        const text = await fs.readFile(f, 'utf8').catch(() => '');
        const key = `${st.mtimeMs}|${text}`;
        if (key !== seen.snap) { seen.snap = key; request('snap', parseSnapRequest(text)); }
      }
      // долг B (4.12, W1): свой файл для снимка холста — оболочка его не читает, гонки с ней нет; сервер удаляет его сам
      const c = path.join(debugDir, 'canvas.request');
      const ct = await fs.readFile(c, 'utf8').catch(() => null);
      if (ct !== null) { await fs.rm(c, { force: true }); request('snap', parseSnapRequest(ct)); }
      const t = path.join(debugDir, 'trace.request');
      const tt = await fs.readFile(t, 'utf8').catch(() => null);
      if (tt !== null) { await fs.rm(t, { force: true }); request('trace', parseTraceRequest(tt)); }
    } catch { /* следующий раз */ }
  }

  function request(kind, body) {
    const id = `${kind}-${Date.now().toString(36)}-${++seq}`;
    pending.set(id, { kind, at: Date.now(), ...body });
    for (const [k, v] of pending) if (Date.now() - v.at > 10 * 60 * 1000) pending.delete(k);
    const n = broadcast(kind, JSON.stringify(kind === 'snap' ? { id, params: body.params } : { id, seconds: body.seconds }));
    if (!n) writeResult(kind, { id, error: 'нет открытой страницы офиса (снимок холста делает страница)' }).catch(() => {});
    return id;
  }

  async function writeResult(kind, rec) {
    await fs.mkdir(debugDir, { recursive: true });
    await fs.writeFile(path.join(debugDir, kind === 'snap' ? 'canvas.result.json' : 'trace.result.json'), JSON.stringify({ at: new Date().toISOString(), ...rec }, null, 2));
  }

  const reply = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); };

  /** Возвращает true, если запрос обработан. */
  async function handle(req, res, pathname) {
    if (pathname !== '/fps' && pathname !== '/snap' && pathname !== '/trace') return false;
    if (req.method !== 'POST') { reply(res, 405, { error: 'только POST' }); return true; }
    const site = req.headers['sec-fetch-site']; // №35: как на /action
    if (site && site !== 'same-origin' && site !== 'none') { reply(res, 403, { error: 'чужой источник' }); return true; }
    if (!authed(req)) { reply(res, 401, { error: 'нужен токен' }); return true; }
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) { reply(res, 415, { error: 'нужен application/json' }); return true; }
    let body;
    try { body = JSON.parse((await readBody(req, LIMITS[pathname.slice(1)])).toString('utf8')); }
    catch (e) { reply(res, e.code === 413 ? 413 : 400, { error: e.code === 413 ? 'слишком большое тело' : 'неверный JSON' }); return true; }
    if (!body || typeof body !== 'object') { reply(res, 400, { error: 'неверный JSON' }); return true; }

    if (pathname === '/fps') {
      const num = (x) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : 0);
      const rec = { at: new Date().toISOString(), avg: num(body.avg), min: num(body.min), quality: body.quality === 'medium' ? 'medium' : 'high', visible: body.visible !== false };
      if (typeof body.err === 'string' && body.err) rec.err = body.err.slice(0, 1500);
      await fs.mkdir(logsDir, { recursive: true });
      await appendCapped(path.join(logsDir, 'fps.log'), JSON.stringify(rec) + '\n', LIMITS.logMax);
      reply(res, 200, { ok: true });
      return true;
    }
    const id = typeof body.id === 'string' && /^[a-z]+-[a-z0-9]+-\d+$/.test(body.id) ? body.id : null;
    const name = `${pathname === '/snap' ? 'canvas' : 'trace'}-${stamp()}-${(seq++ % 1000).toString().padStart(3, '0')}`;
    await fs.mkdir(snapsDir, { recursive: true });
    if (pathname === '/snap') {
      const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(body.png || ''));
      const png = m ? Buffer.from(m[1], 'base64') : null;
      if (!png || png.length < 64 || !png.subarray(0, 8).equals(PNG_SIG)) { reply(res, 400, { error: 'не PNG' }); return true; }
      const meta = { id, params: pending.get(id)?.params || body.params || {}, quality: body.quality, viewport: body.viewport, labels: Array.isArray(body.labels) ? body.labels.slice(0, 60) : [],
        build: body.build, env: body.env, chars: body.chars, at: new Date().toISOString() };
      await fs.writeFile(path.join(snapsDir, name + '.png'), png);
      await fs.writeFile(path.join(snapsDir, name + '.json'), JSON.stringify(meta, null, 2));
      if (id) pending.delete(id);
      await writeResult('snap', { id, error: null, png: `qa/snaps/${name}.png`, json: `qa/snaps/${name}.json` });
      reply(res, 200, { ok: true, png: `qa/snaps/${name}.png` });
      return true;
    }
    const lines = Array.isArray(body.lines) ? body.lines.slice(0, 1000) : null;
    if (!lines) { reply(res, 400, { error: 'нет lines' }); return true; }
    await fs.writeFile(path.join(snapsDir, name + '.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    if (id) pending.delete(id);
    await writeResult('trace', { id, error: null, file: `qa/snaps/${name}.jsonl`, samples: lines.length });
    reply(res, 200, { ok: true, file: `qa/snaps/${name}.jsonl` });
    return true;
  }

  return {
    handle, request, poll,
    start() { if (watch && !timer) { timer = setInterval(() => { poll(); }, pollMs); timer.unref?.(); } },
    stop() { if (timer) clearInterval(timer); timer = null; },
  };
}

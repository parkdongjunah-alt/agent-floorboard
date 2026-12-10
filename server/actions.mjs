// Офис агентов — меню строки меню (/tray.json), уведомления и приём действий (/action) для оболочки на Swift.
// Подключается из server.mjs. Без зависимостей. Ничего не исполняет: действие = один JSON-файл в outbox.
//
//   GET  /tray.json — {title, toolTip, menu, ok, screenMode, generatedAt, notify:{epoch, seq, items[]}}
//                     модель строит buildTrayModel (web/ui/traymenu.js) из состояния сборщика и ленты скрама;
//                     перед отдачей — validateTrayModel; модель не прошла — запасное меню и запись в журнал.
//   POST /action    — {type, args?, source?}; type: answer | focusAgent | toggleScreenMode.
//                     Нужен точный заголовок X-Office-Token (токен оболочки, env OFFICE_TOKEN; нет или неверный — 401),
//                     Content-Type: application/json, тело ≤ 4 КБ, не больше 10 действий в минуту.
//                     answer — только на вопрос из живой ленты скрама (state.registry = office-feed.json): status waiting,
//                     kind === "choice", chat_only === false, вариант — один из его вариантов в ленте, ни вопрос, ни варианты
//                     не задевают словарь опасных основ (isChatOnly из traymenu.js — та же функция, что у меню; не дублируется).
//                     Меню, записке и странице не доверяем. Один ответ на qid: отвеченные — logs/answered.json, второй — 409.
//                     Пишет один файл в ~/office-agents/outbox/ (OFFICE_DRY_RUN=1 — в qa/outbox-dry/).
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildTrayModel, validateTrayModel, notificationsFor, isChatOnly, truncate } from '../web/ui/traymenu.js';

export const SERVER_ACTIONS = Object.freeze(['answer', 'focusAgent', 'toggleScreenMode']);
export const ACTION_LIMITS = Object.freeze({ bodyBytes: 4096, perWindow: 10, windowMs: 60000, bodyTimeoutMs: 5000, logDenialsPerMin: 30 });
const NOTIFY_KEEP = 20;

const isObj = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x);
const arr = (x) => (Array.isArray(x) ? x : []);
const short = (e) => String((e && e.message) || e).replace(/\s+/g, ' ').slice(0, 200);

// ───────────────────────── меню ─────────────────────────

/**
 * Состояние сборщика → входы buildTrayModel.
 * traymenu.js ищет агента по `role` (ключи manager, writer1, writer2, writer3, analyst, scrum, qa) — это `id` из team.json,
 * а не `role` («ведёт команду»). Гости в меню не попадают. Лента — безопасная копия реестра из состояния (поля как в office-feed.json).
 */
export function trayInputs(state, { screenMode = false, now } = {}) {
  const agents = arr(state && state.agents)
    .filter((a) => isObj(a) && !a.guest && typeof a.id === 'string' && a.id)
    .map((a) => ({ role: a.id, name: typeof a.name === 'string' ? a.name : '',
      hostSessionId: a.hostSessionIdValid === false ? null : (typeof a.hostSessionId === 'string' ? a.hostSessionId : null),
      status: typeof a.state === 'string' ? a.state : null }));
  const reg = state && state.registry;
  const feed = isObj(reg) && reg.available ? {
    generated_at: typeof reg.generatedAt === 'string' ? reg.generatedAt : null,
    waiting_for_user: arr(reg.waiting), blockers: arr(reg.blockers), alerts: arr(reg.alerts), actions: arr(reg.actions),
    releases: isObj(reg.releases) ? reg.releases : {},
  } : null;
  const nowIso = now || (state && typeof state.generatedAt === 'string' ? state.generatedAt : new Date().toISOString());
  // лоток «Ждёт вас» сборщика (реестр + вопросы из журналов) — главный источник для меню (traymenu.waitingList)
  const inbox = Array.isArray(state && state.inbox) ? state.inbox : undefined;
  return { trayState: { now: nowIso, screenMode: Boolean(screenMode), agents, ...(inbox ? { inbox } : {}) }, feed };
}

export function fallbackTrayModel(reason = 'ошибка меню') {
  return {
    title: '!',
    toolTip: 'Офис агентов · ' + String(reason).slice(0, 60),
    menu: [
      { label: 'Меню не собралось — см. logs/actions.log', type: 'normal', enabled: false },
      { type: 'separator' },
      { label: 'Открыть офис ⌥⌘O', type: 'normal', enabled: true, action: { type: 'openOffice' } },
    ],
  };
}

/** Модель меню для оболочки. Никогда не бросает: при ошибке — запасное меню (ok:false) и строка в журнале. */
export function trayResponse(state, { screenMode = false, log, notify, answered } = {}) {
  let model = null, errors = [];
  try {
    const { trayState, feed } = trayInputs(state, { screenMode });
    model = markAnswered(buildTrayModel(trayState, feed), answered, screenMode);
    errors = validateTrayModel(model);
  } catch (e) { errors = ['исключение: ' + short(e)]; }
  if (errors.length) {
    if (log) log('tray: модель не прошла проверку: ' + errors.slice(0, 5).join('; '));
    model = fallbackTrayModel();
  }
  return { ...model, ok: errors.length === 0, screenMode: Boolean(screenMode),
    generatedAt: state && typeof state.generatedAt === 'string' ? state.generatedAt : null,
    notify: notify || { epoch: '', seq: 0, items: [] } };
}

/**
 * Вопросы, на которые уже ответили из офиса: кнопки ответа убираются, вместо них — неактивная строка
 * «Отвечено из офиса: «…»» (в режиме «показать экран» — без текста). Изменить ответ — только в чате агента.
 * answered: Map qid → {option}. Модель не меняется на месте.
 */
export function markAnswered(model, answered, screenMode = false) {
  if (!model || !answered || !answered.size) return model;
  const walk = (list) => {
    if (!Array.isArray(list)) return list;
    const out = [];
    const done = new Set();
    for (const it of list) {
      const a = it && it.action;
      if (a && a.type === 'answer' && a.args && answered.has(a.args.qid)) {
        const qid = a.args.qid;
        if (done.has(qid)) continue;
        done.add(qid);
        const opt = answered.get(qid).option;
        out.push({ label: truncate(screenMode ? 'Отвечено из офиса' : `Отвечено из офиса: «${opt}»`, 60), type: 'normal', enabled: false });
        continue;
      }
      out.push(it && it.type === 'submenu' ? { ...it, submenu: walk(it.submenu) } : it);
    }
    return out;
  };
  return { ...model, menu: walk(model.menu) };
}

// ───────────────────────── уведомления ─────────────────────────

/**
 * Лента уведомлений для оболочки: на каждом новом состоянии — notificationsFor(prev, cur, prevFeed, feed).
 * Первый расчёт после запуска сервера пустой (точка отсчёта). Оболочка помнит {epoch, seq} и показывает только новые.
 * Реестр скрама на миг недоступен (файл переписывается) — расчёт пропускается и потом идёт от последнего хорошего:
 * иначе вопросы реестра «пропали бы» и при возврате пришли бы повторно, а новый вопрос за время сбоя потерялся бы.
 * Реестра нет дольше 2 мин — новая точка отсчёта без него (уведомления по вопросам из журналов идут дальше);
 * вернулся — снова тихая точка отсчёта.
 */
export function createNotifyFeed({ log, now = () => Date.now(), outageMs = 120000 } = {}) {
  const epoch = crypto.randomBytes(6).toString('hex');
  let seq = 0, prevState = null, prevFeed = null, prevHadFeed = null, outageSince = null;
  const items = [];
  return {
    update(state, screenMode) {
      try {
        const { trayState, feed } = trayInputs(state, { screenMode });
        const hasFeed = Boolean(feed);
        if (prevHadFeed === true && !hasFeed) {
          if (outageSince === null) outageSince = now();
          if (now() - outageSince < outageMs) return; // короткий сбой: ждём реестр
        }
        if (hasFeed) outageSince = null;
        const rebase = prevHadFeed !== null && prevHadFeed !== hasFeed;
        const texts = rebase ? [] : notificationsFor(prevState, trayState, prevFeed, feed);
        prevState = trayState; prevFeed = feed; prevHadFeed = hasFeed;
        for (const text of texts) items.push({ seq: ++seq, text, at: Date.now() });
        if (items.length > NOTIFY_KEEP) items.splice(0, items.length - NOTIFY_KEEP);
      } catch (e) { if (log) log('notify: ' + short(e)); }
    },
    snapshot() { return { epoch, seq, items: items.map((x) => ({ ...x })) }; },
  };
}

// ───────────────────────── действия ─────────────────────────

const QID_RE = /^[\p{L}\p{N}_.:-]{1,40}$/u;
const ROLE_RE = /^[A-Za-z0-9_-]{1,40}$/;
// eslint-disable-next-line no-control-regex
const CTRL_RE = /[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/;

function exactKeys(o, keys) {
  const k = Object.keys(o);
  return k.length === keys.length && keys.every((x) => k.includes(x));
}

/** Проверка формы тела. null — всё в порядке, иначе текст ошибки. */
export function checkActionShape(body) {
  if (!isObj(body)) return 'тело — не объект';
  for (const k of Object.keys(body)) if (!['type', 'args', 'source'].includes(k)) return `лишнее поле «${k.slice(0, 20)}»`;
  if (typeof body.type !== 'string' || !SERVER_ACTIONS.includes(body.type)) return 'действие не принимается сервером';
  if (body.source !== undefined && body.source !== 'tray' && body.source !== 'page') return 'source: tray или page';
  const a = body.args;
  if (body.type === 'toggleScreenMode') {
    if (a !== undefined && !(isObj(a) && Object.keys(a).length === 0)) return 'у toggleScreenMode нет аргументов';
    return null;
  }
  if (!isObj(a)) return 'args — не объект';
  if (body.type === 'answer') {
    if (!exactKeys(a, ['qid', 'option'])) return 'answer: нужны ровно qid и option';
    if (typeof a.qid !== 'string' || !QID_RE.test(a.qid)) return 'answer: qid';
    if (typeof a.option !== 'string' || !a.option.trim() || Array.from(a.option).length > 300 || CTRL_RE.test(a.option)) return 'answer: option';
    return null;
  }
  if (body.type === 'focusAgent') {
    if (!exactKeys(a, ['role'])) return 'focusAgent: нужен ровно role';
    if (typeof a.role !== 'string' || !ROLE_RE.test(a.role)) return 'focusAgent: role';
    return null;
  }
  return 'действие не принимается сервером';
}

/**
 * Ответ кнопкой — только по живой ленте скрама (state.registry — безопасная копия office-feed.json).
 * Всё берётся из ленты, а не из запроса: вопрос ждёт, kind === "choice", chat_only === false (явно), вариант — из его списка,
 * словарь опасных основ (isChatOnly, traymenu.js) не задет ни вопросом, ни вариантами, ни выбранным вариантом.
 */
export function checkAnswerAgainstFeed(args, state) {
  const reg = state && state.registry;
  if (!isObj(reg) || !reg.available) return { code: 409, error: 'лента скрама недоступна — ответ только в чате агента' };
  const q = arr(reg.waiting).find((x) => isObj(x) && String(x.id) === args.qid);
  if (!q || (q.status || 'waiting') !== 'waiting') return { code: 409, error: 'вопрос уже не ждёт ответа' };
  if (q.kind !== 'choice') return { code: 403, error: 'это не выбор из вариантов — ответ только в чате агента' };
  if (q.chat_only !== false) return { code: 403, error: 'на этот вопрос — только в чате агента' };
  const options = arr(q.options).filter((o) => typeof o === 'string');
  if (!options.includes(args.option)) return { code: 400, error: 'нет такого варианта ответа' };
  // выбранный вариант проверяем и отдельно, как самостоятельный текст (словарь тот же)
  if (isChatOnly(q) || isChatOnly({ kind: 'choice', chat_only: false, question: args.option, options: [] })) {
    return { code: 403, error: 'опасная формулировка — ответ только в чате агента' };
  }
  return { ok: true, question: q };
}

/** Проверка по текущему состоянию. null — можно, иначе {code, error}. Для answer возвращает и сам вопрос. */
export function checkActionAgainstState(body, state) {
  if (body.type === 'answer') return checkAnswerAgainstFeed(body.args, state);
  if (body.type === 'focusAgent') {
    const agent = arr(state && state.agents).find((x) => isObj(x) && !x.guest && x.id === body.args.role);
    if (!agent) return { code: 400, error: 'нет такого агента' };
    return { ok: true, agent };
  }
  return { ok: true };
}

/** Местное время для имени файла: 20261202-184512-123. */
export function fileStamp(t) {
  const d = new Date(t);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

function appendLog(file, line) {
  if (!file) return;
  try {
    fsSync.mkdirSync(path.dirname(file), { recursive: true });
    try { if (fsSync.statSync(file).size > 1 << 20) fsSync.renameSync(file, file + '.1'); } catch { /* нет файла */ }
    fsSync.appendFileSync(file, line + '\n');
  } catch { /* журнал не должен ронять сервер */ }
}

// Режим «показать экран» переживает перезапуск сервера: logs/ui-state.json, {"screenMode": bool}.
// Файла нет — выкл; файл битый — выкл и строка в журнале (не падаем).
export function loadUiState(file, log) {
  if (!file) return { screenMode: false };
  try {
    const raw = JSON.parse(fsSync.readFileSync(file, 'utf8'));
    return { screenMode: isObj(raw) && raw.screenMode === true };
  } catch (e) {
    if (e && e.code !== 'ENOENT' && log) log('ui-state: файл не прочитан, режим «показать экран» выкл: ' + short(e));
    return { screenMode: false };
  }
}

export async function saveUiState(file, st, log) {
  if (!file) return;
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(tmp, JSON.stringify({ screenMode: Boolean(st.screenMode), updatedAt: new Date().toISOString() }) + '\n', { mode: 0o600 });
    await fs.rename(tmp, file);
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    if (log) log('ui-state: не сохранён: ' + short(e));
  }
}

// Один ответ на вопрос: отвеченные из офиса — logs/answered.json {"schema":1,"answered":{"Q5":{option,at,id}}}.
// Файл битый — ответы кнопкой выключаются (409), а не «забываются»: иначе второй ответ прошёл бы.
export function createAnsweredStore(file, log) {
  const map = new Map();
  let broken = null;
  if (file) {
    try {
      const raw = JSON.parse(fsSync.readFileSync(file, 'utf8'));
      if (!isObj(raw) || !isObj(raw.answered)) throw new Error('нет поля answered');
      for (const [qid, v] of Object.entries(raw.answered)) if (isObj(v) && typeof v.option === 'string') map.set(qid, { option: v.option, at: v.at || null, id: v.id || null });
    } catch (e) {
      if (!(e && e.code === 'ENOENT')) {
        broken = 'журнал ответов logs/answered.json повреждён — ответ только в чате агента';
        if (log) log('answered: ' + short(e) + ' — ответы кнопкой выключены, пока файл не исправят');
      }
    }
  }
  return {
    get broken() { return broken; },
    has: (qid) => map.has(qid),
    map,
    async add(qid, rec) {
      map.set(qid, rec);
      while (map.size > 2000) map.delete(map.keys().next().value);
      if (!file) return;
      const tmp = `${file}.${process.pid}.tmp`;
      try {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(tmp, JSON.stringify({ schema: 1, answered: Object.fromEntries(map) }, null, 1) + '\n', { mode: 0o600 });
        await fs.rename(tmp, file);
      } catch (e) {
        await fs.rm(tmp, { force: true }).catch(() => {});
        if (log) log('answered: не сохранён (в памяти помню): ' + short(e));
      }
    },
  };
}

function readBody(req, maxBytes, timeoutMs) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) { reject(Object.assign(new Error('тело больше 4 КБ'), { status: 413 })); return; }
    const chunks = [];
    let size = 0, done = false;
    const finish = (err, val) => { if (done) return; done = true; clearTimeout(timer); if (err) reject(err); else resolve(val); };
    const timer = setTimeout(() => finish(Object.assign(new Error('тело не пришло за 5 с'), { status: 408 })), timeoutMs);
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > maxBytes) { finish(Object.assign(new Error('тело больше 4 КБ'), { status: 413 })); return; }
      chunks.push(c);
    });
    req.on('end', () => finish(null, Buffer.concat(chunks).toString('utf8')));
    req.on('error', (e) => finish(Object.assign(new Error('обрыв: ' + short(e)), { status: 400 })));
  });
}

/**
 * Обработчик POST /action.
 * opts: token, outboxDir, dryRun, logFile (null — без журнала), getState() → Promise<state>, onApplied(rec), now(),
 *       uiStateFile — где хранить режим «показать экран» между запусками сервера (null — только в памяти),
 *       answeredFile — журнал «на что уже ответили» (null — только в памяти; правило «один ответ на qid» действует всегда)
 */
export function createActionHandler(opts = {}) {
  const token = typeof opts.token === 'string' ? opts.token : '';
  const tokenBuf = Buffer.from(token, 'utf8');
  const limits = { ...ACTION_LIMITS, ...(opts.limits || {}) };
  const now = opts.now || (() => Date.now());
  const hits = [];
  let screenMode = loadUiState(opts.uiStateFile, (line) => appendLog(opts.logFile, `${new Date().toISOString()} ${line}`)).screenMode;
  let serial = Promise.resolve();
  const answered = createAnsweredStore(opts.answeredFile, (line) => appendLog(opts.logFile, `${new Date().toISOString()} ${line}`));
  let denials = { minute: 0, count: 0, hidden: 0 };

  const log = (line) => appendLog(opts.logFile, `${new Date(now()).toISOString()} ${line}`);
  // отказы пишутся не чаще 30 строк в минуту — перебор токена или сбойный клиент не раздувают журнал
  function logDenial(line) {
    const m = Math.floor(now() / 60000);
    if (m !== denials.minute) {
      if (denials.hidden) log(`action: … ещё ${denials.hidden} отказов не записано`);
      denials = { minute: m, count: 0, hidden: 0 };
    }
    if (denials.count++ < limits.logDenialsPerMin) log(line); else denials.hidden++;
  }

  function tokenOk(given) {
    if (!token || typeof given !== 'string') return false;
    const g = Buffer.from(given, 'utf8');
    return g.length === tokenBuf.length && crypto.timingSafeEqual(g, tokenBuf);
  }

  function rateOk() {
    const t = now();
    while (hits.length && t - hits[0] >= limits.windowMs) hits.shift();
    if (hits.length >= limits.perWindow) return false;
    hits.push(t);
    return true;
  }

  function reply(res, code, obj, extra = {}) {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff', ...extra });
    res.end(JSON.stringify(obj));
  }

  async function writeOutbox(rec) {
    await fs.mkdir(opts.outboxDir, { recursive: true, mode: 0o700 });
    const name = `${fileStamp(now())}-${rec.type}-${rec.id.slice(0, 8)}.json`;
    const tmp = path.join(opts.outboxDir, `.${name}.tmp`);
    await fs.writeFile(tmp, JSON.stringify(rec, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    try { await fs.rename(tmp, path.join(opts.outboxDir, name)); }
    catch (e) { await fs.rm(tmp, { force: true }); throw e; }
    return name;
  }

  async function handle(req, res) {
    const fail = (code, error, extra) => {
      logDenial(`action: отказ ${code} — ${error}`);
      reply(res, code, { ok: false, error }, extra);
    };
    if (req.method !== 'POST') return fail(405, 'только POST', { allow: 'POST' });
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') return fail(403, 'чужой источник');
    if (!token) return fail(401, 'действия выключены: сервер запущен без токена');
    if (!tokenOk(req.headers['x-office-token'])) return fail(401, 'нет токена или токен неверный');
    if (!/^application\/json\s*(;|$)/i.test(String(req.headers['content-type'] || ''))) return fail(415, 'нужен Content-Type: application/json');
    let raw;
    try { raw = await readBody(req, limits.bodyBytes, limits.bodyTimeoutMs); }
    catch (e) { return fail(e.status || 400, short(e), { connection: 'close' }); }
    let body;
    try { body = JSON.parse(raw); } catch { return fail(400, 'тело — не JSON'); }
    const shapeErr = checkActionShape(body);
    if (shapeErr) return fail(400, shapeErr);
    if (!rateOk()) return fail(429, `слишком часто: не больше ${limits.perWindow} действий в минуту`, { 'retry-after': String(Math.ceil(limits.windowMs / 1000)) });
    // проверка по состоянию, запись и переключение режима — строго по одному (два быстрых «показать экран» = два переключения)
    const run = serial.then(() => apply(res, body, fail));
    serial = run.catch(() => {});
    return run;
  }

  async function apply(res, body, fail) {
    const state = await opts.getState();
    const chk = checkActionAgainstState(body, state);
    if (chk.code) return fail(chk.code, chk.error);
    if (body.type === 'answer') {
      if (answered.broken) return fail(409, answered.broken);
      if (answered.has(body.args.qid)) return fail(409, 'уже отвечено, изменить — в чате агента');
    }

    const id = crypto.randomUUID();
    const rec = {
      schema: 1, id, createdAt: new Date(now()).toISOString(), from: 'office', marker: 'из офиса',
      source: body.source || 'tray', dryRun: Boolean(opts.dryRun), type: body.type, args: body.args || {},
    };
    let nextScreen = screenMode;
    if (body.type === 'answer') {
      const q = chk.question;
      rec.context = { question: typeof q.question === 'string' ? q.question : '', owner: q.owner || null,
        askedBy: arr(q.asked_by).filter((x) => typeof x === 'string'), options: arr(q.options).filter((x) => typeof x === 'string') };
      rec.note = 'Ответ пользователя кнопкой в «Офисе агентов». Передать владельцу вопроса с пометкой «из офиса». Только безопасные действия по таблице уровней (ТЗ п. 6).';
    } else if (body.type === 'focusAgent') {
      rec.note = 'Только интерфейс офиса: показать агента. Для агентов ничего делать не нужно.';
    } else {
      nextScreen = !screenMode;
      rec.context = { screenMode: nextScreen };
      rec.note = 'Только интерфейс офиса: режим «показать экран». Для агентов ничего делать не нужно.';
    }
    let file;
    try { file = await writeOutbox(rec); }
    catch (e) {
      log(`action: не записано ${body.type}: ${short(e)}`);
      return reply(res, 500, { ok: false, error: 'не удалось записать действие' });
    }
    if (screenMode !== nextScreen) {
      screenMode = nextScreen;
      await saveUiState(opts.uiStateFile, { screenMode }, log);
    }
    if (body.type === 'answer') await answered.add(body.args.qid, { option: body.args.option, at: rec.createdAt, id });
    log(`action: принято ${body.type}${body.type === 'answer' ? ' ' + body.args.qid : body.type === 'focusAgent' ? ' ' + body.args.role : ''} → ${opts.dryRun ? 'qa/outbox-dry' : 'outbox'}/${file}`);
    try { if (opts.onApplied) opts.onApplied(rec); } catch { /* */ }
    return reply(res, 200, { ok: true, id, file, dir: opts.dryRun ? 'qa/outbox-dry' : 'outbox', dryRun: Boolean(opts.dryRun), screenMode });
  }

  return {
    handle,
    get screenMode() { return screenMode; },
    get enabled() { return Boolean(token); },
    /** qid → {option} — уже отвеченные из офиса (для меню: кнопки ответа убираются) */
    get answered() { return answered.map; },
    log, logDenial,
  };
}

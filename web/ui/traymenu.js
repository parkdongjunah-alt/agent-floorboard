import { offsetMs } from "../data/locale.js";
// Меню строки меню офиса агентов: чистые функции, без ввода-вывода и без путей.
// Автор — скрам-мастер, 2.12.2026. Меню рисует оболочка на Swift из JSON, встраивает менеджер.
//
// buildTrayModel(state, feed) -> {title, toolTip, menu} — только чистый JSON: без функций и undefined.
//   state — состояние от сборщика (схема: web/data/STATE.md, сверено 2.12). Читается защищённо:
//           state.agents[]: {id (ключ team.json), name, role, hostSessionId, guest?} — гости не показываются
//           state.inbox[]: лоток «Ждёт вас» сборщика (реестр + вопросы из журналов) — главнее feed.waiting_for_user
//           state.now? от приложения, иначе state.generatedAt, иначе feed.generated_at
//           state.screenMode?: bool — режим «показать экран» (ставит приложение, в STATE.md его нет)
//   feed  — office-feed.json скрам-мастера (схема — в его поле _schema) или null.
//
// MenuItem = {label, type: "normal"|"separator"|"submenu", enabled?, submenu?, action?, checked?}
//   action = {type: "answer", args: {qid, option}}
//          | {type: "openChat", args: {hostSessionId}}
//          | {type: "focusAgent", args: {role}}
//          | {type: "openOffice"}
//          | {type: "toggleScreenMode"}
//   checked — только у пункта «Режим „показать экран“» (галочка в Swift).
//
// notificationsFor(prevState, state, prevFeed, feed) -> string[]
//   Тексты уведомлений macOS (≤ 300 символов) только о НОВЫХ вопросах к пользователю и НОВЫХ «❌».
//   Первый вызов (prevFeed нет) — пустой список: точка отсчёта, а не новость.
//
// Уровни опасности (ТЗ, «Управление»): меню не публикует, не меняет даты в студии, не удаляет и не тратит.
//   Ответ вариантом — да, если вопрос не помечен chat_only и не похож на такие действия; иначе только «Открыть чат».
//   Пометку «из офиса» ставит обработчик action "answer" в приложении.
//
// Пути: модуль не знает путей и не читает файлы. Домашнюю папку, ленту и состояние передаёт приложение.

export const ACTION_TYPES = Object.freeze(["answer", "openChat", "focusAgent", "openOffice", "toggleScreenMode"]);
export const ITEM_TYPES = Object.freeze(["normal", "separator", "submenu"]);

export const LIMITS = Object.freeze({ title: 30, toolTip: 100, label: 60, notification: 300, questionsShown: 10, hotShown: 7, conflictsShown: 12 });

const ELLIPSIS = "…";
// «Горит» в меню: сроки на 24 ч вперёд и просроченные; полный список за 48 ч — на табло в 3D-офисе.
const HOT_HOURS = 24;

// Защита в глубину поверх chat_only: при этих основах слов ответ одной кнопкой запрещён.
// Ищем по основам (публик-, выпуск-, удал-, перенос-, сдвиг-, отлож-…), а не по отдельным формам глаголов.
// «Studio» само по себе кнопку не запрещает — только рядом с датой или «ставим».
const DANGER = new RegExp([
  "публик", "выпуск", "выклад", "выложи", "загруж", "загрузи", "залив", "залить", "удал", "стереть", "сотр[её]",
  "перен[её]с", "перенос", "сдвиг", "сдвин", "отлож", "дедлайн", "срок[аиу]?\\s", "срок[?!.,]", "срок$",
  "покуп", "куп(и|ить|им|аем|ит)", "оплат", "плат[её]ж", "заплат", "(?<![\\p{L}\\p{N}])трат", "потрат", "затрат", "деньг",
  "studio.{0,30}\\d{1,2}[./]\\d{1,2}", "\\d{1,2}[./]\\d{1,2}.{0,30}studio", "став(им|ить|лю|ь).{0,30}studio",
  "publish", "upload", "delete", "remove", "reschedule", "schedule", "(?<![\\p{L}\\p{N}])pay", "(?<![\\p{L}\\p{N}])buy", "purchase",
  // по провалам QA «Управление» (2.12): даты и дни, отсрочки, траты, реклама, голос, отправка, доступ, уборка, рендер
  "став(им|ить|лю|ь|ят|ит|ишь).{0,60}(понедельник|вторник|сред[уыае]|четверг|пятниц|суббот|воскресен|завтра|сегодня|\\d{1,2}[.:/]\\d{1,2})",
  "(?<![\\p{L}\\p{N}])(пн|вт|ср|чт|пт|сб|вс)(?![\\p{L}\\p{N}])", "отклад", "отмен", "оплач", "плат(и|ить|им|ят|ишь|ёж|еж)", "платн", "тариф", "премиум", "подписк", "реклам",
  "переозвуч", "озвуч", "голос", "перезапис", "отправ", "приват", "доступ", "откры", "скры", "скро(ем|й|ете)",
  "стир", "чист", "убира", "убер(ём|ем|и|ите|у)", "корзин", "рендер", "пересоб", "пересбор", "замор[оа]", "размор[оа]",
  // «на пятницу», «на 11.12», «на завтра» — назначение дня/даты в вопросе или варианте ответа
  "(?<![\\p{L}\\p{N}])на\\s+(понедельник|вторник|сред[уыае]|четверг|пятниц|суббот|воскресен|завтра|послезавтра|следующ|\\d{1,2}[.:/]\\d{1,2})",
].join("|"), "iu"); // флаг u: \\p{L} — буквы любого алфавита, границы слов работают и для кириллицы

const ROLE_ALIASES = [
  ["manager", ["менеджер", "менеджер", "manager"]],
  ["writer2", ["format one", "writer2", "w2"]],
  ["writer3", ["format two", "writer3", "w3"]],
  ["writer1", ["channel beta", "канал b", "writer1", "w1"]],
  ["analyst", ["аналитик", "analyst"]],
  ["scrum", ["скрам", "scrum"]],
  ["qa", ["channel gamma", "qa"]],
];

// ---------- мелкие помощники ----------

export function truncate(text, max) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  const chars = Array.from(s);
  if (chars.length <= max) return s;
  return chars.slice(0, Math.max(0, max - 1)).join("").trimEnd() + ELLIPSIS;
}

// Разбить текст на строки ≤ max символов по словам; длинное слово режется. Склейка строк пробелом = исходный текст.
export function wrapLines(text, max) {
  const words = String(text ?? "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const lines = [];
  let cur = "";
  for (let w of words) {
    while (Array.from(w).length > max) {
      if (cur) { lines.push(cur); cur = ""; }
      const ch = Array.from(w);
      lines.push(ch.slice(0, max).join(""));
      w = ch.slice(max).join("");
    }
    if (!w) continue;
    const next = cur ? cur + " " + w : w;
    if (Array.from(next).length <= max) cur = next;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  return lines;
}

export function roleOf(name) {
  const n = String(name ?? "").toLowerCase();
  if (!n) return null;
  for (const [role, aliases] of ROLE_ALIASES) {
    for (const a of aliases) {
      // короткие псевдонимы (w1, w2, w3) — только как отдельное слово
      const re = a.length <= 3 ? new RegExp(`(^|[^a-zа-яё])${a}([^a-zа-яё]|$)`, "i") : null;
      if (re ? re.test(n) : n.includes(a)) return role;
    }
  }
  return null;
}

// Текст вопроса для экранов: без кавычек-ёлочек по краям и без служебного номера пункта («2. …», «3) …»).
export function displayQuestion(text) {
  return str(text).trim().replace(/^«|»$/g, "").replace(/^\s*\d{1,2}[.)]\s+/, "").trim();
}

// Исполнитель из подписи владельца: «W1 → менеджер» — это W1 (до стрелки), «менеджер, W3» — менеджер.
export function ownerRole(owner) {
  const s = str(owner);
  const first = s.split(/→|->|,|\//)[0];
  return roleOf(first) || roleOf(s);
}

export function validHostSessionId(id) {
  return typeof id === "string" && /^local_[A-Za-z0-9-]{1,64}$/.test(id);
}

const KNOWN_ROLES = new Set(["manager", "writer1", "writer2", "writer3", "analyst", "scrum", "qa"]);

// Агенты из state (STATE.md, agents[]): id — ключ из team.json; role там — подпись, а не ключ.
function agentsOf(state) {
  const a = state && state.agents;
  const list = Array.isArray(a) ? a : a && typeof a === "object" ? Object.values(a) : [];
  return list.filter((x) => x && typeof x === "object" && x.guest !== true).map((x) => ({
    role: (KNOWN_ROLES.has(x.id) ? x.id : null) || roleOf(x.role) || roleOf(x.name) || null,
    name: x.name || "",
    hostSessionId: x.hostSessionId || null,
    status: x.status || null,
  }));
}

function agentByRole(state, role) {
  if (!role) return null;
  return agentsOf(state).find((a) => a.role === role) || null;
}

// Кривая лента не должна ронять меню: всё, что ожидается массивом, приводим к массиву.
export const arr = (x) => (Array.isArray(x) ? x : []);
export const str = (x) => (typeof x === "string" ? x : x == null ? "" : String(x));

// Местное время (web/data/locale.js) для любой ISO-строки: с поясом или с Z.
export function localParts(iso) {
  if (typeof iso !== "string") return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const d = new Date(t + offsetMs(t));
  const p2 = (n) => String(n).padStart(2, "0");
  return { date: `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`,
    day: d.getUTCDate(), month: d.getUTCMonth() + 1, hh: p2(d.getUTCHours()), mm: p2(d.getUTCMinutes()) };
}

export function localDate(iso) {
  const p = localParts(iso);
  return p ? p.date : null;
}

export function hhmm(iso) {
  const p = localParts(iso);
  return p ? `${p.hh}:${p.mm}` : "";
}

export function ddmm(iso) {
  const p = localParts(iso);
  if (!p) return "";
  return `${p.day}.${String(p.month).padStart(2, "0")}${p.hh === "23" && p.mm === "59" ? "" : " " + p.hh + ":" + p.mm}`;
}

export function uniqueBy(list, key) {
  const seen = new Set();
  const out = [];
  for (const x of arr(list)) {
    const k = x && x[key];
    if (k == null || seen.has(k)) continue;
    seen.add(k);
    out.push(x);
  }
  return out;
}

function item(label, action) {
  const m = { label: truncate(label, LIMITS.label), type: "normal", enabled: true };
  if (action) m.action = action;
  return m;
}
function info(label) {
  return { label: truncate(label, LIMITS.label), type: "normal", enabled: false };
}
function off(label) {
  return info(label);
}
const SEP = Object.freeze({ type: "separator" });
const A = {
  answer: (qid, option) => ({ type: "answer", args: { qid, option } }),
  openChat: (hostSessionId) => ({ type: "openChat", args: { hostSessionId } }),
  focusAgent: (role) => ({ type: "focusAgent", args: { role } }),
  openOffice: () => ({ type: "openOffice" }),
  toggleScreenMode: () => ({ type: "toggleScreenMode" }),
};

// «Сейчас»: state.now от приложения, иначе время сборки состояния, иначе время ленты.
function nowOf(state, feed) {
  return (state && (state.now || state.generatedAt)) || (feed && feed.generated_at) || null;
}

const byDeadline = (a, b) => str(a.deadline || "9999").localeCompare(str(b.deadline || "9999"));
const isQid = (id) => /^Q\d+$/.test(str(id));

// Лоток «Ждёт вас». Главный источник — state.inbox (сборщик: реестр скрама + вопросы из журналов агентов).
// Без state.inbox — лента скрама (feed.waiting_for_user). Нет ни того, ни другого — null («нет данных»).
// Кнопкой можно ответить только на вопрос реестра (id Q<n>) с явным chatOnly/chat_only === false.
export function waitingList(state, feed) {
  if (state && Array.isArray(state.inbox)) {
    const list = state.inbox.filter((q) => q && typeof q === "object" && str(q.question).trim()).map((q) => ({
      id: isQid(q.id) ? q.id : null,
      key: isQid(q.id) ? q.id : `j:${str(q.question).slice(0, 120)}`,
      label: isQid(q.id) ? q.id : "?",
      question: str(q.question), options: arr(q.options), owner: str(q.owner),
      ownerId: KNOWN_ROLES.has(q.ownerId) ? q.ownerId : null,
      agentIds: arr(q.agentIds).filter((x) => KNOWN_ROLES.has(x)),
      asked_by: arr(q.askedBy), deadline: q.deadline || null, blocks: str(q.blocks),
      kind: q.kind === "agenda" || q.kind === "choice" ? q.kind : "question",
      // вопрос из журнала, которого нет в реестре скрама (сборщик: source journal / inRegistry false / note)
      notInRegistry: q.source === "journal" || q.inRegistry === false || /не в реестре/.test(str(q.note)),
      chat_only: !(isQid(q.id) && q.inRegistry !== false && q.chatOnly === false),
    }));
    return uniqueBy(list, "key").sort(byDeadline);
  }
  if (!feed || typeof feed !== "object") return null;
  return waitingQuestions(feed).map((q) => ({ ...q, key: q.id, label: q.id, ownerId: null, agentIds: [], kind: q.kind === "agenda" || q.kind === "choice" ? q.kind : "question" }));
}

function waitingQuestions(feed) {
  // Сначала фильтр по статусу, потом убираем повторы id: [Q1 answered, Q1 waiting] → Q1 ждёт.
  const waiting = arr(feed && feed.waiting_for_user).filter((q) => q && typeof q === "object" && str(q.id) && (q.status || "waiting") === "waiting");
  return uniqueBy(waiting, "id")
    .sort((a, b) => str(a.deadline || "9999").localeCompare(str(b.deadline || "9999")));
}

// Белый список (блокер QA «Управление», 2.12): ответ кнопкой — только у вопроса с явной пометкой kind === "choice"
// и chat_only === false. Пометку ставит скрам-мастер, только если ответ ничего не публикует, не удаляет, не тратит,
// не двигает сроки и даты, не запускает переозвучку или рендер. Второй слой — словарь опасных основ (DANGER) в тексте
// вопроса и в вариантах: совпадение — без кнопок даже при choice.
export function isChatOnly(q) {
  if (!q || typeof q !== "object") return true;
  if (q.kind !== "choice") return true;
  if (q.chat_only !== false) return true;
  if (DANGER.test(str(q.question))) return true;
  return arr(q.options).some((o) => DANGER.test(str(o)));
}

// ---------- блоки меню ----------

function questionMenu(q, state, screen) {
  const ownerRoleId = q.ownerId || ownerRole(q.owner) || ownerRole(arr(q.asked_by)[0]) || arr(q.agentIds)[0] || null;
  const agent = agentByRole(state, ownerRoleId);
  const tag = q.kind === "agenda" ? "повестка: " : "";
  // №24 (QA, 2.12): в режиме «показать экран» — только плашка, без вариантов и без кнопок ответа (вслепую не ответить).
  if (screen) {
    return { label: truncate(`${q.label} · ${tag}вопрос скрыт`, LIMITS.label), type: "submenu", enabled: true, submenu: [
      info("Текст скрыт: режим «показать экран»"),
      SEP,
      item("Открыть офис", A.openOffice()),
    ] };
  }
  const sub = [];
  for (const line of wrapLines(q.question, LIMITS.label)) sub.push(info(line));
  const meta = q.kind === "agenda" ? [`Повестка: ответ — на встрече${q.deadline ? " " + ddmm(q.deadline) : ""}`] : [`Ждёт: ${q.owner || "—"}`];
  if (q.deadline && q.kind !== "agenda") meta.push(`срок ${ddmm(q.deadline)}`);
  sub.push(info(meta.join(" · ")));
  if (q.blocks) sub.push(info(`Без ответа: ${q.blocks}`));
  // №25 (QA, 2.12): вопрос из журнала агента, которого нет в реестре скрама, — помечаем
  if (q.notInRegistry) sub.push(info("Не в реестре скрама — из чата агента"));
  sub.push(SEP);
  const opts = arr(q.options).filter((o) => typeof o === "string" && o.trim());
  if (isChatOnly(q)) {
    sub.push(info("Ответ — только в чате агента"));
  } else if (opts.length && q.id) {
    for (const opt of opts) sub.push(item(`Ответить: «${opt}»`, A.answer(q.id, opt)));
  }
  const chatOk = agent && validHostSessionId(agent.hostSessionId);
  sub.push(chatOk ? item("Открыть чат", A.openChat(agent.hostSessionId)) : off("Открыть чат"));
  sub.push(ownerRoleId ? item("Показать в офисе", A.focusAgent(ownerRoleId)) : off("Показать в офисе"));
  return { label: truncate(`${q.label} · ${tag}${q.question}`, LIMITS.label), type: "submenu", enabled: true, submenu: sub };
}

function waitingBlock(state, feed, screen) {
  const qs = waitingList(state, feed);
  if (qs === null) return { label: "Ждёт вас: нет данных ленты", type: "normal", enabled: false };
  if (!qs.length) return { label: "Ждёт вас: ничего", type: "normal", enabled: false };
  const shown = qs.slice(0, LIMITS.questionsShown).map((q) => questionMenu(q, state, screen));
  if (qs.length > LIMITS.questionsShown) {
    shown.push(SEP);
    shown.push(item(`Ещё ${qs.length - LIMITS.questionsShown} — открыть офис`, A.openOffice()));
  }
  return { label: truncate(`Ждёт вас (${qs.length})`, LIMITS.label), type: "submenu", enabled: true, submenu: shown };
}

// Ролики недели без повторов (ключ — канал, время, номер); тот же список для меню и для подсказки.
function weekReleases(feed) {
  const rel = feed && feed.releases;
  if (!rel || typeof rel !== "object" || !Array.isArray(rel.week)) return null;
  return uniqueBy(arr(rel.week).filter((r) => r && typeof r === "object").map((r) => ({ ...r, _k: `${r.channel}|${r.at}|${r.number}` })), "_k");
}

function releaseLabel(r, screen) {
  const flag = arr(r.flags).length ? "⚠ " : "";
  const what = screen ? r.format || r.channel || "" : `${r.format || r.channel || ""} · ${r.number ? r.number + " " : ""}${r.title || ""}`;
  return `${flag}${hhmm(r.at)} · ${what}`;
}

const FLAG_TEXT = { two_same_channel_day: "два ролика канала в один день", not_uploaded_24h: "не загружен, выход < 24 ч",
  frozen_release: "выход в замороженном канале" };

function releasesBlock(state, feed, screen) {
  const rel = feed && feed.releases;
  const week = weekReleases(feed);
  if (!week) return { label: "Сегодня выходит: нет данных", type: "normal", enabled: false };
  const today = localDate(nowOf(state, feed));
  const byDay = (d) => week.filter((r) => localDate(r.at) === d);
  const tomorrow = today ? new Date(Date.parse(today + "T00:00:00Z") + 86400000).toISOString().slice(0, 10) : null;
  const tToday = today ? byDay(today) : [];
  const tTomorrow = tomorrow ? byDay(tomorrow) : [];
  const open = A.openOffice();
  const sub = [];
  if (tToday.length) tToday.forEach((r) => sub.push(item(releaseLabel(r, screen), open)));
  else sub.push(info("Сегодня — ничего"));
  sub.push(SEP);
  sub.push(info("Завтра"));
  if (tTomorrow.length) tTomorrow.forEach((r) => sub.push(item(releaseLabel(r, screen), open)));
  else sub.push(info("ничего"));
  const conflicts = uniqueBy(arr(rel.conflicts).filter((r) => r && typeof r === "object").map((r) => ({ ...r, _k: `${r.channel}|${r.at}|${r.number}` })), "_k");
  if (conflicts.length) {
    sub.push(SEP);
    sub.push(info(`Конфликты (${conflicts.length})`));
    conflicts.slice(0, LIMITS.conflictsShown).forEach((r) => {
      const why = arr(r.flags).map((f) => FLAG_TEXT[f] || str(f)).join(", ");
      sub.push(item(`${ddmm(r.at)} · ${screen ? r.format || "" : r.title || ""} — ${why}`, open));
    });
  }
  const n = tToday.length;
  const warn = conflicts.length ? " ⚠" : "";
  return { label: truncate(`Сегодня выходит (${n})${warn}`, LIMITS.label), type: "submenu", enabled: true, submenu: sub };
}

function hotItems(state, feed) {
  if (!feed) return [];
  const now = Date.parse(nowOf(state, feed) || "");
  const out = [];
  // Порядок (менеджер, 2.12): сначала ❌, потом ⚠️, потом блокеры, потом сроки ≤ 24 ч.
  const alerts = uniqueBy(arr(feed.alerts).filter((x) => x && typeof x === "object"), "id");
  for (const st of ["failed", "at_risk"]) {
    for (const a of alerts.filter((x) => x.status === st)) {
      out.push({ key: "a:" + a.id, mark: st === "failed" ? "❌" : "⚠", id: a.id, text: a.action, owner: a.owner });
    }
  }
  for (const b of uniqueBy(arr(feed.blockers).filter((x) => x && typeof x === "object"), "id")) {
    out.push({ key: "b:" + b.id, mark: "⛔", id: b.id, text: b.title, owner: b.owner });
  }
  if (!Number.isNaN(now)) {
    const soon = arr(feed.actions).filter((a) => a && typeof a === "object").filter((a) => {
      if (!a.deadline || a.status === "at_risk" || a.status === "failed") return false;
      const t = Date.parse(a.deadline);
      return !Number.isNaN(t) && t - now <= HOT_HOURS * 3600 * 1000;
    }).sort((x, y) => String(x.deadline).localeCompare(String(y.deadline)));
    for (const a of uniqueBy(soon, "id")) {
      const late = Date.parse(a.deadline) < now;
      out.push({ key: "d:" + a.id, mark: late ? "⏰" : "⏳", id: a.id, text: `${ddmm(a.deadline)} · ${a.action}`, owner: a.owner });
    }
  }
  return uniqueBy(out, "key");
}

function hotBlock(state, feed, screen) {
  if (!feed) return { label: "Горит: нет данных ленты", type: "normal", enabled: false };
  const hot = hotItems(state, feed);
  if (!hot.length) return { label: "Горит: ничего", type: "normal", enabled: false };
  // Не больше 7 пунктов всего: если не влезает — 6 пунктов и последним «Ещё N — открыть офис».
  const fits = hot.length <= LIMITS.hotShown;
  const shown = fits ? hot : hot.slice(0, LIMITS.hotShown - 1);
  const sub = shown.map((h) => {
    const role = ownerRole(h.owner);
    return item(screen ? `${h.mark} ${h.id}` : `${h.mark} ${h.id} · ${h.text}`, role ? A.focusAgent(role) : A.openOffice());
  });
  if (!fits) sub.push(item(`Ещё ${hot.length - shown.length} — открыть офис`, A.openOffice()));
  return { label: truncate(`Горит (${hot.length})`, LIMITS.label), type: "submenu", enabled: true, submenu: sub };
}

// ---------- публичные функции ----------

export function buildTrayModel(state, feed) {
  const screen = Boolean(state && state.screenMode);
  const qs = waitingList(state, feed) || [];
  const failed = feed ? uniqueBy(arr(feed.alerts).filter((x) => x && typeof x === "object"), "id").filter((a) => a.status === "failed").length : 0;
  const title = truncate(`${qs.length ? `⚠ ${qs.length}` : "✓"}${failed ? ` · ❌ ${failed}` : ""}`, LIMITS.title);

  const week = weekReleases(feed);
  const today = localDate(nowOf(state, feed));
  const todayCount = week && today ? week.filter((r) => localDate(r.at) === today).length : 0;
  const hotCount = feed ? hotItems(state, feed).length : 0;
  const toolTip = feed
    ? truncate(`Офис агентов · ждут вас: ${qs.length} · сегодня выходит: ${todayCount} · горит: ${hotCount}`, LIMITS.toolTip)
    : truncate("Офис агентов · лента реестра недоступна", LIMITS.toolTip);

  const menu = [
    waitingBlock(state, feed, screen),
    releasesBlock(state, feed, screen),
    hotBlock(state, feed, screen),
    SEP,
    item("Открыть офис ⌥⌘O", A.openOffice()),
    { ...item(`Режим «показать экран»: ${screen ? "вкл" : "выкл"}`, A.toggleScreenMode()), checked: screen },
  ];
  // Глубокая копия через JSON: отдаём только чистые данные, без общих ссылок между вызовами.
  return JSON.parse(JSON.stringify({ title, toolTip, menu }));
}

export function notificationsFor(prevState, state, prevFeed, feed) {
  const prevList = waitingList(prevState, prevFeed);
  if (prevList === null) return []; // первый вызов — точка отсчёта
  const screen = Boolean(state && state.screenMode);
  const out = [];
  const prevQ = new Set(prevList.map((q) => q.key));
  for (const q of waitingList(state, feed) || []) {
    if (prevQ.has(q.key)) continue;
    const askers = arr(q.asked_by).map(str).filter(Boolean);
    const who = (askers.length ? askers.join(", ") : str(q.owner)) || "агент";
    const body = screen ? `Новый вопрос ${q.label} — откройте меню офиса` : `Ждёт вас (${q.label}, спрашивает: ${who}): ${q.question}`;
    out.push(truncate(body, LIMITS.notification));
  }
  const alertsOf = (f) => uniqueBy(arr(f && f.alerts).filter((x) => x && typeof x === "object"), "id");
  // Без прошлой ленты сорванное не с чем сравнить — точка отсчёта, не новость.
  const prevF = prevFeed ? new Set(alertsOf(prevFeed).filter((a) => a.status === "failed").map((a) => a.id)) : null;
  for (const a of prevF ? alertsOf(feed) : []) {
    if (a.status !== "failed" || prevF.has(a.id)) continue;
    const body = screen ? `❌ Сорвано: ${a.id}` : `❌ Сорвано: ${a.id} · ${a.action}${a.owner ? ` (${a.owner})` : ""}`;
    out.push(truncate(body, LIMITS.notification));
  }
  return Array.from(new Set(out));
}

// Проверка модели для тестов и для приложения: чистый JSON, известные типы, длины, действия с нужными аргументами.
export function validateTrayModel(model) {
  const errors = [];
  if (!model || typeof model !== "object") return ["model is not an object"];
  if (typeof model.title !== "string" || Array.from(model.title).length > LIMITS.title) errors.push("title");
  if (typeof model.toolTip !== "string" || Array.from(model.toolTip).length > LIMITS.toolTip) errors.push("toolTip");
  const impure = [];
  const pure = (v, path) => {
    if (v === null || typeof v === "string" || typeof v === "boolean") return;
    if (typeof v === "number") { if (!Number.isFinite(v)) impure.push(path); return; }
    if (Array.isArray(v)) { v.forEach((x, i) => pure(x, `${path}[${i}]`)); return; }
    if (typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
      for (const [k, x] of Object.entries(v)) pure(x, `${path}.${k}`);
      return;
    }
    impure.push(path); // function, undefined, symbol, bigint, Date, class instance…
  };
  pure(model, "model");
  for (const p of impure) errors.push(`${p}: not pure JSON`);
  const walkItems = (list, path) => {
    if (!Array.isArray(list)) { errors.push(`${path}: menu is not an array`); return; }
    list.forEach((m, i) => {
      const p = `${path}[${i}]`;
      if (!m || typeof m !== "object") { errors.push(`${p}: not an object`); return; }
      for (const [k, v] of Object.entries(m)) if (typeof v === "function" || v === undefined) errors.push(`${p}.${k}: not JSON`);
      if (!ITEM_TYPES.includes(m.type)) errors.push(`${p}: type ${m.type}`);
      if (m.type === "separator") return;
      if (typeof m.label !== "string" || Array.from(m.label).length > LIMITS.label) errors.push(`${p}: label`);
      if (m.type === "submenu") walkItems(m.submenu, `${p}.submenu`);
      if (m.action) {
        const a = m.action;
        if (!ACTION_TYPES.includes(a.type)) errors.push(`${p}: action ${a.type}`);
        if (a.type === "answer" && !(a.args && a.args.qid && typeof a.args.option === "string")) errors.push(`${p}: answer args`);
        if (a.type === "openChat" && !(a.args && validHostSessionId(a.args.hostSessionId))) errors.push(`${p}: openChat args`);
        if (a.type === "focusAgent" && !(a.args && typeof a.args.role === "string")) errors.push(`${p}: focusAgent args`);
        if (m.enabled === false) errors.push(`${p}: disabled item has action`);
      }
    });
  };
  walkItems(model.menu, "menu");
  return errors;
}


// Доска задач для переговорной в 3D-офисе: чистая функция, без ввода-вывода и без путей.
// Автор — скрам-мастер, 2.12.2026. Встраивает менеджер.
//
// buildBoardModel(feed, now, team?, meeting?) -> BoardModel (чистый JSON)
//   meeting — state.shared.meeting (сборщик, STATE.md): строка встречи «Ретро · ответили 3 из 4 · срок 11:00»;
//             после срока — alert «нет ответа: W1» (красным на доске)
//   feed — office-feed.json скрам-мастера (схема — в его _schema) или null
//   now  — ISO-строка, Date или миллисекунды; без него берётся feed.generated_at
//   team — необязательно: содержимое web/data/team.json (цвета агентов). Без него — встроенная палитра.
//
// BoardModel = {now, generatedAt, empty, columns: Column[4], meeting: null | {text, alert, active, late}}
// Column     = {id: "hot"|"today"|"week"|"waiting", title, total, more, cards: Card[≤8]}
// Card       = {id, kind, text ≤ 50, owner, ownerId, deadline, deadlineLabel, color, severity, accent, source}
//   kind     — alert | blocker | overdue | conflict | deadline | release | question | agenda (пункт повестки встречи)
//   severity — failed | at_risk | blocker | overdue | conflict | normal
//   color    — цвет агента-исполнителя (как у фигуры); accent — цвет срочности (рамка)
//
// Что куда (карточка попадает ровно в одну колонку, повторов между колонками нет):
//   Горит     — ❌ сорвано, ⚠ под угрозой, ⛔ блокеры, ⏰ просроченные сроки, ролики с конфликтом в ближайшие 48 ч;
//   Сегодня   — сроки и выходы сегодня (по местному времени), ещё не прошедшие;
//   На неделе — сроки и выходы с завтра и на 7 дней вперёд;
//   Ждёт вас  — вопросы к пользователю со статусом waiting.
// Вместе это всё за 48 ч и дальше на неделю. В колонке до 8 карточек, остальное — в поле more.

import { arr, str, truncate, ownerRole, uniqueBy, localParts, localDate, hhmm, ddmm, displayQuestion } from "./traymenu.js";

export const BOARD_LIMITS = Object.freeze({ cards: 8, text: 50, conflictHours: 48, weekDays: 7 });

const COLUMN_TITLES = { hot: "Горит", today: "Сегодня", week: "На неделе", waiting: "Ждёт вас" };

// Встроенная палитра — та же, что в web/data/team.json (2.12). team.json, если передан, главнее.
export const AGENT_COLORS = Object.freeze({
  manager: "#5B6B8C", writer1: "#1F3A5F", writer2: "#E07B39", writer3: "#3C9D5D", analyst: "#2D7DD2", scrum: "#8E6BBF", qa: "#C0392B",
});
const DEFAULT_COLORS = AGENT_COLORS;
const NEUTRAL = "#7F8C8D";
const ACCENT = { failed: "#C0392B", at_risk: "#E0A100", blocker: "#7F8C8D", overdue: "#C0392B", conflict: "#C0392B", normal: "#D0D5DD" };
const FORMAT_AGENT = { W2: "writer2", W3: "writer3", W1: "writer1" };

function colorsFrom(team) {
  const out = { ...DEFAULT_COLORS };
  for (const a of arr(team && team.agents)) {
    if (a && typeof a.id === "string" && typeof a.color === "string" && /^#[0-9A-Fa-f]{6}$/.test(a.color)) out[a.id] = a.color;
  }
  return out;
}

function toMs(now) {
  if (now instanceof Date) return now.getTime();
  if (typeof now === "number") return now;
  if (typeof now === "string") return Date.parse(now);
  return NaN;
}

function isoLocal(ms) {
  const p = localParts(new Date(ms).toISOString());
  return p ? `${p.date}T${p.hh}:${p.mm}:00+05:00` : null;
}

function dayDiff(dateA, dateB) {
  return Math.round((Date.parse(dateA + "T00:00:00Z") - Date.parse(dateB + "T00:00:00Z")) / 86400000);
}

function deadlineLabel(iso, nowMs, today) {
  const t = Date.parse(str(iso));
  if (Number.isNaN(t)) return "без срока";
  const d = localDate(iso);
  const time = hhmm(iso);
  const allDay = time === "23:59";
  if (Number.isNaN(nowMs)) return ddmm(iso); // «сейчас» неизвестно — просто дата
  if (t < nowMs) return `просрочено, ${ddmm(iso)}`;
  const diff = today ? dayDiff(d, today) : null;
  if (diff === 0) return allDay ? "сегодня" : `сегодня ${time}`;
  if (diff === 1) return allDay ? "завтра" : `завтра ${time}`;
  return ddmm(iso);
}

function card(fields, colors, nowMs, today) {
  const ownerId = fields.ownerId !== undefined ? fields.ownerId : ownerRole(fields.owner);
  const severity = fields.severity || "normal";
  return {
    id: str(fields.id),
    kind: fields.kind,
    text: truncate(fields.text, BOARD_LIMITS.text),
    owner: str(fields.owner),
    ownerId: ownerId || null,
    deadline: fields.deadline && !Number.isNaN(Date.parse(fields.deadline)) ? fields.deadline : null,
    deadlineLabel: deadlineLabel(fields.deadline, nowMs, today),
    color: (ownerId && colors[ownerId]) || NEUTRAL,
    severity,
    accent: ACCENT[severity] || ACCENT.normal,
    source: str(fields.source),
  };
}

function column(id, cards) {
  const shown = cards.slice(0, BOARD_LIMITS.cards);
  return { id, title: COLUMN_TITLES[id], total: cards.length, more: Math.max(0, cards.length - shown.length), cards: shown };
}

const byDeadline = (a, b) => str(a.deadline || "9999").localeCompare(str(b.deadline || "9999"));

const MEETING_TITLE = { "разбор": "Разбор", "статус": "Статус", "ретро": "Ретро", "брейншторм": "Брейншторм" };

export function meetingLine(meeting, team) {
  if (!meeting || typeof meeting !== "object" || typeof meeting.type !== "string") return null;
  const names = new Map(arr(team && team.agents).filter((a) => a && a.id).map((a) => [a.id, a.shortName || a.name || a.id]));
  const nameOf = (id) => names.get(id) || DEFAULT_NAMES[id] || id;
  const expected = arr(meeting.expected).filter((x) => typeof x === "string");
  const answered = arr(meeting.answered).filter((x) => expected.includes(x));
  const title = MEETING_TITLE[meeting.type] || (meeting.type[0] ? meeting.type[0].toUpperCase() + meeting.type.slice(1) : "Встреча");
  const due = meeting.dueAt ? hhmm(meeting.dueAt) : "";
  const text = `${title} · ответили ${answered.length} из ${expected.length}${due ? ` · срок ${due}` : ""}`;
  const missing = arr(meeting.missing).filter((x) => typeof x === "string");
  const alert = meeting.late && missing.length ? `нет ответа: ${missing.map(nameOf).join(", ")}` : null;
  if (!meeting.active && !alert) return null; // встреча прошла и все ответили — строку не держим
  return { text: truncate(text, 60), alert: alert ? truncate(alert, 60) : null, active: Boolean(meeting.active), late: Boolean(meeting.late) };
}
const DEFAULT_NAMES = { manager: "Менеджер", writer1: "W1", writer2: "Format One", writer3: "W3", analyst: "Аналитик", scrum: "Скрам", qa: "Channel Gamma" };

export function buildBoardModel(feed, now, team, meeting) {
  const f = feed && typeof feed === "object" ? feed : null;
  let nowMs = toMs(now);
  if (Number.isNaN(nowMs)) nowMs = toMs(f && f.generated_at);
  const hasNow = !Number.isNaN(nowMs);
  const today = hasNow ? localDate(new Date(nowMs).toISOString()) : null;
  const colors = colorsFrom(team);
  const mk = (fields) => card(fields, colors, hasNow ? nowMs : NaN, today);
  const objs = (x) => arr(x).filter((o) => o && typeof o === "object");

  const hot = [], todayCol = [], week = [], waiting = [];

  // --- Горит: ❌, ⚠, ⛔, ⏰, конфликты выходов ---
  const alerts = uniqueBy(objs(f && f.alerts), "id");
  const alertIds = new Set(alerts.map((a) => a.id));
  for (const st of ["failed", "at_risk"]) {
    for (const a of alerts.filter((x) => x.status === st)) {
      hot.push(mk({ id: a.id, kind: "alert", text: a.action, owner: a.owner, deadline: a.deadline, severity: st, source: a.source }));
    }
  }
  for (const b of uniqueBy(objs(f && f.blockers), "id")) {
    hot.push(mk({ id: b.id, kind: "blocker", text: b.title, owner: b.owner, deadline: null, severity: "blocker", source: b.source }));
  }

  // --- сроки действий ---
  const actions = uniqueBy(objs(f && f.actions).filter((a) => !alertIds.has(a.id) && a.status !== "done"), "id").sort(byDeadline);
  for (const a of actions) {
    const t = Date.parse(str(a.deadline));
    if (Number.isNaN(t) || !hasNow) continue; // без срока — не на доске (они в реестре)
    const fields = { id: a.id, kind: "deadline", text: a.action, owner: a.owner, deadline: a.deadline, source: a.source };
    if (t < nowMs) { hot.push(mk({ ...fields, kind: "overdue", severity: "overdue" })); continue; }
    const diff = dayDiff(localDate(a.deadline), today);
    if (diff === 0) todayCol.push(mk(fields));
    else if (diff >= 1 && diff < BOARD_LIMITS.weekDays) week.push(mk(fields));
  }

  // --- выходы роликов ---
  const rel = f && f.releases && typeof f.releases === "object" ? f.releases : {};
  const releases = uniqueBy(objs(rel.week).concat(objs(rel.conflicts)).map((r) => ({ ...r, _k: `${r.channel}|${r.at}|${r.number}` })), "_k")
    .sort((a, b) => str(a.at).localeCompare(str(b.at)));
  for (const r of releases) {
    const t = Date.parse(str(r.at));
    if (Number.isNaN(t) || !hasNow || t < nowMs) continue; // вышедшие — не на доске
    const ownerId = FORMAT_AGENT[r.format] || null;
    const text = `${hhmm(r.at)} ${r.format || r.channel || ""} · ${r.number ? r.number + " " : ""}${r.title || ""}`;
    const flags = arr(r.flags);
    const fields = { id: `${r.channel}|${r.number || r.at}`, kind: "release", text, owner: r.format || r.channel || "", ownerId, deadline: r.at, source: r.source };
    if (flags.length && t - nowMs <= BOARD_LIMITS.conflictHours * 3600 * 1000) { hot.push(mk({ ...fields, kind: "conflict", severity: "conflict" })); continue; }
    const diff = dayDiff(localDate(r.at), today);
    if (diff === 0) todayCol.push(mk(fields));
    else if (diff >= 1 && diff < BOARD_LIMITS.weekDays) week.push(mk(fields));
  }

  // --- Ждёт вас ---
  const qs = uniqueBy(objs(f && f.waiting_for_user).filter((q) => str(q.id) && (q.status || "waiting") === "waiting"), "id").sort(byDeadline);
  for (const q of qs) {
    const agenda = q.kind === "agenda";
    waiting.push(mk({ id: q.id, kind: agenda ? "agenda" : "question", text: `${agenda ? "повестка: " : ""}${displayQuestion(q.question)}`, owner: q.owner || arr(q.asked_by)[0] || "", deadline: q.deadline, source: q.source }));
  }

  todayCol.sort(byDeadline);
  week.sort(byDeadline);
  const columns = [column("hot", hot), column("today", todayCol), column("week", week), column("waiting", waiting)];
  const model = {
    now: hasNow ? isoLocal(nowMs) : null,
    generatedAt: f && typeof f.generated_at === "string" ? f.generated_at : null,
    empty: columns.every((c) => c.total === 0),
    columns,
    meeting: meetingLine(meeting, team),
  };
  return JSON.parse(JSON.stringify(model));
}

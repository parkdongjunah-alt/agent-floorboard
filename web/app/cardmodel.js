// Карточка агента (клик по человеку): чистая модель из state, без DOM. ТЗ п. 5–6, контракт п. 3.
// Автор — рантайм (часть B), 2.12.2026.
//
// buildCard(agent, state, {strings, nowMs, screenMode}) -> CardModel (чистый JSON)
// Кнопки — по уровням ТЗ п. 6:
//   «Открыть чат» — мост оболочки (всегда, если ссылка у агента проверена сборщиком);
//   ответ на вопрос кнопкой — только вопрос реестра скрама (Q<n>), kind choice, chat_only false и не задетый словарём
//     опасных основ (isChatOnly из traymenu.js — та же функция, что у меню и сервера); на странице — 30 с на отмену;
//   «Статус?», «Покажи результат», «Что мешает?» (уровень 1) и «Продолжай», «Пауза до утра», «Сначала это» (уровень 2) —
//     видны, но выключены: сервер и пересыльщик скрама (tools/outbox_relay.mjs) пока принимают только answer/focusAgent/
//     toggleScreenMode. Опасного (перенос срока, публикация, удаление, траты, переозвучка) в карточке нет вовсе — только чат.

import { isChatOnly, displayQuestion } from "../ui/traymenu.js";
import { offsetMs } from "../data/locale.js";

const isObj = (x) => Boolean(x) && typeof x === "object" && !Array.isArray(x);
const arr = (x) => (Array.isArray(x) ? x : []);
const str = (x) => (typeof x === "string" ? x : x == null ? "" : String(x));
const fill = (tpl, vars) => str(tpl).replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : `{${k}}`));

export function hhmmLocal(ms) {
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms + offsetMs(ms));
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

export function ago(ms, nowMs, strings) {
  const f = (strings && strings.freshness) || {};
  if (!Number.isFinite(ms) || !Number.isFinite(nowMs)) return "";
  const min = Math.max(0, Math.round((nowMs - ms) / 60000));
  if (min < 1) return f.just_now || "только что";
  if (min < 60) return fill(f.minutes_ago || "{n} мин назад", { n: min });
  return fill(f.hours_ago || "{n} ч назад", { n: Math.floor(min / 60) });
}

function toMs(x) {
  if (typeof x === "number") return x;
  if (typeof x === "string") { const t = Date.parse(x); return Number.isNaN(t) ? NaN : t; }
  return NaN;
}

/** 4.12: свободный агент, у которого задача в очереди heavy (ждёт или идёт), — не «отдыхает», а ждёт Mac. */
export function macWait(agent) {
  const h = isObj(agent && agent.heavy) ? agent.heavy : null;
  if (!h || agent.state !== "idle" || !(h.holding || Number(h.queued) > 0)) return null;
  const task = str(h.holding ? h.label : h.queueLabel).trim();
  return { running: Boolean(h.holding), task, text: task ? `ждёт Mac: ${task}` : "ждёт Mac" };
}

export function stateLabel(agent, strings) {
  const s = (strings && strings.state) || {};
  // 4.12: «на паузе» — только пауза самого агента (paused в составе); заморозка канала (frozen) статус агента не подменяет
  if (agent.paused && (agent.state === "idle" || agent.state === "offline")) return s.paused || "на паузе";
  if (macWait(agent)) return s.waiting_mac || "ждёт Mac";
  return s[agent.state] || agent.state || "—";
}

export function activityText(agent, strings) {
  const a = isObj(agent.activity) ? agent.activity : null;
  const mw = macWait(agent);
  if (mw) return mw.text;
  if (!a) return agent.state === "idle" ? stateLabel(agent, strings) : "";
  if (a.label) return str(a.label);
  const acts = (strings && strings.activity) || {};
  return fill(acts[a.kind] || acts.other || "", { n: (agent.subagents && agent.subagents.running) || 1 });
}

/** Вопрос реестра для этого агента, на который можно ответить кнопкой (или null). */
export function answerableQuestion(agent, state) {
  const reg = state && state.registry;
  if (!isObj(reg) || !reg.available) return null;
  const inbox = arr(state.inbox).filter((q) => isObj(q) && /^Q\d+$/.test(str(q.id)) && q.inRegistry !== false && arr(q.agentIds).includes(agent.id));
  for (const q of inbox) {
    const raw = arr(reg.waiting).find((w) => isObj(w) && str(w.id) === q.id && (w.status || "waiting") === "waiting");
    if (!raw) continue;
    if (isChatOnly(raw)) continue;
    const options = arr(raw.options).filter((o) => typeof o === "string" && o.trim());
    if (!options.length) continue;
    return { qid: raw.id, question: displayQuestion(str(raw.question)), options };
  }
  return null;
}

export function buildCard(agent, state, { strings = {}, nowMs = Date.now(), screenMode = false } = {}) {
  const a = isObj(agent) ? agent : {};
  const guest = Boolean(a.guest);
  const hide = screenMode || guest;
  const since = toMs(a.since);
  const model = {
    id: str(a.id), name: str(a.name || a.sessionName || a.id), shortName: str(a.shortName || a.name || a.id), color: a.color || "#7F8C8D",
    guest, screenMode: Boolean(screenMode), state: str(a.state), stateLabel: stateLabel(a, strings), frozen: Boolean(a.frozen),
    since: Number.isFinite(since) ? `с ${hhmmLocal(since)} · ${ago(since, nowMs, strings).replace(" назад", "")}` : "",
    activity: hide ? "" : activityText(a, strings),
    plan: null, recap: null, scheduled: [], question: null, answer: null, subagents: 0, freshness: null, buttons: [], notes: [],
  };
  model.subagents = Number(a.subagents && a.subagents.running) || 0;

  if (!guest && isObj(a.plan)) {
    const items = arr(a.plan.items).filter(isObj).map((it, i) => ({
      n: i + 1, status: str(it.status), mark: it.status === "completed" ? "✓" : it.status === "in_progress" ? "▶" : "○",
      text: screenMode ? "" : str(it.content),
    }));
    const done = Number.isFinite(a.plan.done) ? a.plan.done : items.filter((x) => x.status === "completed").length;
    const total = Number.isFinite(a.plan.total) ? a.plan.total : items.length;
    const past = Boolean(a.plan.pastTurn) && a.state !== "working" && a.state !== "stuck";
    const upd = toMs(a.plan.updatedAt);
    model.plan = { items, done, total, progress: `${done} из ${total}`, stale: Boolean(a.plan.stale), note: hide ? "" : str(a.plan.note),
      past, title: past ? `План прошлого хода${Number.isFinite(upd) ? ` (${hhmmLocal(upd)})` : ""}` : "План" };
  }
  if (!hide && isObj(a.recap) && a.recap.text) {
    model.recap = { text: str(a.recap.text), at: hhmmLocal(toMs(a.recap.at)), stale: Boolean(a.recap.stale) };
  }
  if (!guest) {
    model.scheduled = arr(a.scheduled).filter(isObj).slice(0, 5).map((j) => ({
      when: str(j.nextLabel) || hhmmLocal(toMs(j.nextAt)), title: screenMode ? "" : str(j.title), overdue: Boolean(j.overdue),
    }));
  }
  if (!guest && isObj(a.question)) {
    const qs = arr(a.question.questions).filter(isObj);
    const q0 = qs[0] || {};
    model.question = screenMode ? { text: "", options: [], hidden: true, stale: Boolean(a.question.stale) }
      : { text: displayQuestion(str(q0.question)), options: arr(q0.options).map((o) => (isObj(o) ? str(o.label) : str(o))).filter(Boolean).slice(0, 6), stale: Boolean(a.question.stale), hidden: false };
  }
  if (!guest && !screenMode) {
    const ans = answerableQuestion(a, state);
    if (ans) {
      model.answer = ans;
      if (!model.question) model.question = { text: ans.question, options: ans.options, stale: false, hidden: false };
    }
  }
  if (isObj(a.freshness)) {
    const t = toMs(a.freshness.confirmedAt);
    model.freshness = { text: Number.isFinite(t) ? `подтверждён ${ago(t, nowMs, strings)}${a.freshness.source && !hide ? ` · ${str(a.freshness.source)}` : ""}` : "",
      stale: Boolean(a.freshness.stale) };
  }

  const hint = strings.hint || {};
  const offline = a.state === "offline";
  model.buttons.push({ id: "openChat", label: hint.open_chat || "Открыть чат агента", tier: 0, enabled: Boolean(a.openChat), reason: a.openChat ? "" : "нет проверенной ссылки на чат" });
  model.buttons.push({ id: "focus", label: hint.camera_agent || "Поближе к агенту", tier: 0, enabled: !offline, reason: offline ? "нет на месте" : "" });
  if (!guest) {
    const off = "кнопка-просьба: сервер и пересыльщик скрама пока её не принимают — спросите в чате";
    for (const [id, label] of [["ask_status", "Статус?"], ["ask_result", "Покажи результат"], ["ask_blocker", "Что мешает?"]]) model.buttons.push({ id, label, tier: 1, enabled: false, reason: off });
    for (const [id, label] of [["steer_continue", "Продолжай"], ["steer_pause", "Пауза до утра"], ["steer_first", "Сначала это"]]) model.buttons.push({ id, label, tier: 2, enabled: false, reason: off });
    model.notes.push("Перенос срока, публикация, удаление, траты и переозвучка — только в чате агента.");
  }
  return model;
}

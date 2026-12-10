// Поведение фигур в 3D-офисе: чистая функция, без ввода-вывода и без путей.
// Автор — скрам-мастер, 2.12.2026. Правила — ТЗ п. 4 и 8а; поля агента — web/data/STATE.md, agents[].
//
// behaviorFor(agent, now, seed) -> {zone, spot, pose, prop, bubble, badge, color}
//   agent — элемент state.agents: {id, desk, state, since, activity{kind,label,since}, messaging{to,at},
//           subagents{running}, heavy{holding,queued}, errors{streak}, frozen, color?}
//   now   — ISO-строка, Date или мс («сейчас»; нужно для «давно без дела» и цвета «застрял»)
//   seed  — число или строка; вместе с id агента и началом простоя выбирает занятие в лаунже
//
// zone  — "desk:<desk>" | "lounge" | "voice-booth" | "render-room" | "studio-screen" | "meeting" | "away"
// spot  — место внутри зоны: chair | sofa | hookah | coffee-machine | foosball-table | mic | console | queue | screen | table | null
// pose  — sit_typing | sit_idle | sit_talk | stand_idle | stand_point | walk | lie_sofa | hookah | coffee | foosball |
//         raise_hand | scratch_head | null (никого нет)
// prop  — null | {type:"paper_plane", to} | {type:"interns", count} | {type:"progress"} | {type:"papers"} | {type:"screen"}
// bubble — текст над головой ≤ 40 символов (из activity.label) или ""
// badge — null | {type:"question"|"stuck"|"zzz"|"queue", color, text, n?} — у очереди n = место (1 — следующий)
// color — цвет агента (agent.color → палитра team.json → нейтральный)
//
// Зона "meeting" (переговорная, 2.12): агент пишет на встречу — agent.meeting = {role: answer|questions|summary, type}
//   (сборщик ставит его по файлам встречи; STATE.md, shared.meeting). Приоритет: offline → ждёт вас (рука за столом) →
//   застрял → кабина озвучки / монтажная / Studio → переговорная → работа за столом или лаунж.
// Переходы между зонами — шагом (поза "walk"), это делает сцена при смене zone.

import { truncate, str } from "../ui/traymenu.js";
import { AGENT_COLORS } from "../ui/boardmodel.js";

export const ZONES = Object.freeze(["lounge", "voice-booth", "render-room", "studio-screen", "meeting", "away"]); // + desk:<desk>
export const POSES = Object.freeze(["sit_typing", "sit_idle", "sit_talk", "stand_idle", "stand_point", "walk", "lie_sofa",
  "hookah", "coffee", "foosball", "raise_hand", "scratch_head"]);
export const LOUNGE = Object.freeze([
  { pose: "lie_sofa", spot: "sofa" },
  { pose: "hookah", spot: "hookah" },
  { pose: "coffee", spot: "coffee-machine" },
  { pose: "foosball", spot: "foosball-table" },
]);
export const BEHAVIOR_LIMITS = Object.freeze({ bubble: 40, zzzAfterMin: 60, stuckRedAfterMin: 30, stuckRedErrorStreak: 3 });

const NEUTRAL = "#7F8C8D";
const BADGE = {
  question: { type: "question", color: "#F2994A", text: "?" },
  stuckYellow: { type: "stuck", color: "#E0A100", text: "!" },
  stuckRed: { type: "stuck", color: "#C0392B", text: "!" },
  zzz: { type: "zzz", color: "#9AA5B1", text: "Zzz" },
};

// FNV-1a 32 бита — детерминированный выбор занятия.
function hash(s) {
  let h = 0x811c9dc5;
  for (const ch of String(s)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function toMs(x) {
  if (x instanceof Date) return x.getTime();
  if (typeof x === "number") return x;
  if (typeof x === "string") return Date.parse(x);
  return NaN;
}

function colorOf(agent) {
  if (typeof agent.color === "string" && /^#[0-9A-Fa-f]{6}$/.test(agent.color)) return agent.color;
  return AGENT_COLORS[agent.id] || NEUTRAL;
}

function deskZone(agent) {
  const d = str(agent.desk).trim();
  return d ? `desk:${d}` : "desk:unknown";
}

function minutesSince(sinceMs, nowMs) {
  if (Number.isNaN(sinceMs) || Number.isNaN(nowMs)) return null;
  return Math.max(0, (nowMs - sinceMs) / 60000);
}

const MEETING_TO = { "разбор": "на разбор", "статус": "на статус", "ретро": "на ретро", "брейншторм": "к брейншторму" };

function meetingBubble(m) {
  if (m.role === "summary") return "пишет итог встречи";
  if (m.role === "questions") return "рассылает вопросы";
  const to = MEETING_TO[str(m.type)] || "на встречу";
  return `отвечает ${to}`;
}

function out(zone, spot, pose, prop, bubble, badge, color) {
  return JSON.parse(JSON.stringify({ zone, spot: spot ?? null, pose: pose ?? null, prop: prop ?? null,
    bubble: truncate(bubble || "", BEHAVIOR_LIMITS.bubble), badge: badge ?? null, color }));
}

// Работа: куда идёт и что делает — по виду действия (STATE.md, activity.kind).
function working(agent, color) {
  const act = agent.activity && typeof agent.activity === "object" ? agent.activity : {};
  const kind = str(act.kind);
  const label = str(act.label);
  const desk = deskZone(agent);
  // очередь тяжёлых задач (QA, 2.12): держатель замка — у микрофона или пульта; ждущие — в очереди у монтажной
  const heavy = agent.heavy && typeof agent.heavy === "object" ? agent.heavy : null;
  const holding = Boolean(heavy && heavy.holding);
  const queued = Boolean(heavy && Number(heavy.queued) > 0 && !holding);
  const position = heavy && Number.isFinite(Number(heavy.position)) && Number(heavy.position) > 0 ? Number(heavy.position) : null;
  const queueBadge = queued
    ? { type: "queue", color: "#9AA5B1", text: position ? `${position}-й в очереди` : `в очереди: ${Number(heavy.queued)}`, n: position }
    : null;
  if (queued && ["tts", "render", "video", "command"].includes(kind)) {
    return out("render-room", "queue", "stand_idle", null, label || "ждёт очереди на Mac", queueBadge, color);
  }
  switch (kind) {
    case "tts":
      return out("voice-booth", "mic", "sit_talk", null, label || "записывает голос", null, color);
    case "render":
    case "video":
      return out("render-room", "console", "stand_point", { type: "progress" }, label || "рендерит видео", null, color);
    case "studio":
      return out("studio-screen", "screen", "stand_point", null, label || "в студии", null, color);
    case "messaging": {
      const to = (agent.messaging && agent.messaging.to) || act.target || null;
      return out(desk, "chair", "sit_typing", { type: "paper_plane", to: to ? str(to) : null }, label || "пишет коллеге", queueBadge, color);
    }
    case "subagents": {
      const n = Number(agent.subagents && agent.subagents.running) || Number((/\((\d+)\)/.exec(label) || [])[1]) || 1;
      return out(desk, "chair", "sit_talk", { type: "interns", count: n }, label || `ждёт помощников (${n})`, queueBadge, color);
    }
    case "browser":
    case "web_search":
      return out(desk, "chair", "sit_idle", { type: "screen" }, label || "ищет в интернете", queueBadge, color);
    case "reading":
      return out(desk, "chair", "sit_idle", { type: "papers" }, label || "читает файлы", queueBadge, color);
    case "thinking":
      return out(desk, "chair", "sit_idle", null, label || "думает", queueBadge, color);
    case "typing":
    case "command":
    default:
      return out(desk, "chair", "sit_typing", null, label, queueBadge, color);
  }
}

export function behaviorFor(agent, now, seed) {
  const a = agent && typeof agent === "object" ? agent : {};
  const color = colorOf(a);
  const nowMs = toMs(now);
  const sinceMs = toMs(a.since);
  const state = str(a.state);

  if (state === "offline" || !state) return out("away", null, null, null, "", null, color);

  if (state === "waiting_user") {
    return out(deskZone(a), "chair", "raise_hand", null, "ждёт вашего ответа", BADGE.question, color);
  }

  if (state === "stuck") {
    const mins = minutesSince(sinceMs, nowMs);
    const streak = Number(a.errors && a.errors.streak) || 0;
    const red = (mins !== null && mins >= BEHAVIOR_LIMITS.stuckRedAfterMin) || streak >= BEHAVIOR_LIMITS.stuckRedErrorStreak;
    const label = a.activity && a.activity.label ? str(a.activity.label) : "давно без движения";
    return out(deskZone(a), "chair", "scratch_head", null, label, red ? BADGE.stuckRed : BADGE.stuckYellow, color);
  }

  // физические комнаты важнее встречи
  const kind = str(a.activity && a.activity.kind);
  const busyRoom = state !== "idle" && ["tts", "render", "video", "studio"].includes(kind);
  if (!busyRoom && a.meeting && typeof a.meeting === "object" && (state === "working" || state === "idle")) {
    return out("meeting", "table", "sit_talk", null, meetingBubble(a.meeting), null, color);
  }

  if (state === "idle") {
    // Занятие стабильно весь простой: зависит только от seed, id агента и начала простоя (since), не от now.
    const pick = LOUNGE[hash(`${str(seed)}|${str(a.id)}|${Number.isNaN(sinceMs) ? str(a.since) : sinceMs}`) % LOUNGE.length];
    const mins = minutesSince(sinceMs, nowMs);
    const zzz = mins !== null && mins >= BEHAVIOR_LIMITS.zzzAfterMin ? BADGE.zzz : null;
    return out("lounge", pick.spot, pick.pose, null, "", zzz, color);
  }

  // working и любой незнакомый статус — работа
  return working(a, color);
}

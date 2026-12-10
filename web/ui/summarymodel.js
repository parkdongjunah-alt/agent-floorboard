// «Пока вас не было» и стопка «Ваши решения»: чистые функции, без ввода-вывода и без путей.
// Автор — скрам-мастер, 2.12.2026. Встраивает менеджер. Поля state — web/data/STATE.md; feed — office-feed.json.
//
// buildMorningSummary(state, feed, sinceMs) -> {since, now, empty, counts, channels[]}
//   Что вышло, что сломалось, что ждёт вас, что выходит сегодня — по каналам, до 3 строк на канал
//   (порядок важности: сломалось → ждёт → вышло → выходит сегодня; остальное — в more).
//   channel = {id, label, color, lines:[{kind, icon, text ≤ 60, at}], more}
//   kind: broken | waiting | released | today
//   Источники:
//     вышло       — feed.releases.recent (последние 24 ч) и week с at в [since, now];
//     сломалось   — ❌ из feed.alerts; агенты в state со state = stuck; провалы heavy (state.shared.heavyLog.recent, rc ≠ 0) после since;
//     ждёт        — state.inbox, иначе feed.waiting_for_user (waiting);
//     сегодня     — feed.releases.week сегодня по местному времени и позже now.
//
// buildDecisionsModel(feed, limit = 10) -> {total, more, items:[{id, at, quote, short, doneIn, source}]}
//   Последние решения пользователя дословно (quote не меняется), новые сверху; short — для корешка в стопке (≤ 60).

import { arr, str, truncate, ownerRole, uniqueBy, localDate, hhmm, ddmm } from "./traymenu.js";

export const SUMMARY_LIMITS = Object.freeze({ linesPerChannel: 3, text: 60, decisions: 10, short: 60 });

const CHANNELS = [
  { id: "channel-alpha", label: "Channel Alpha", color: "#E07B39" },
  { id: "channel-beta", label: "Channel Beta", color: "#1F3A5F" },
  { id: "channel-gamma", label: "Channel Gamma", color: "#C0392B" },
  { id: "all", label: "Штаб", color: "#5B6B8C" },
];
const ROLE_CHANNEL = { writer2: "channel-alpha", writer3: "channel-alpha", writer1: "channel-beta", qa: "channel-gamma", manager: "all", analyst: "all", scrum: "all" };
const RELEASE_CHANNEL = { "Channel Alpha": "channel-alpha", "Channel Beta": "channel-beta", "Channel Gamma": "channel-gamma" };
const ICON = { broken: "❌", waiting: "✋", released: "✅", today: "🎬" };
const RANK = { broken: 0, waiting: 1, released: 2, today: 3 };

const isObj = (x) => Boolean(x) && typeof x === "object" && !Array.isArray(x);
const objs = (x) => arr(x).filter(isObj);

function toMs(x) {
  if (x instanceof Date) return x.getTime();
  if (typeof x === "number") return x;
  if (typeof x === "string") return Date.parse(x);
  return NaN;
}

function channelOfRole(role) {
  return ROLE_CHANNEL[role] || "all";
}

function nowMsOf(state, feed) {
  for (const v of [state && state.now, state && state.generatedAt, state && state.generatedAtMs, feed && feed.generated_at]) {
    const t = toMs(v);
    if (!Number.isNaN(t)) return t;
  }
  return NaN;
}

function line(kind, text, at) {
  return { kind, icon: ICON[kind], text: truncate(text, SUMMARY_LIMITS.text), at: at || null };
}

export function buildMorningSummary(state, feed, sinceMs) {
  const s = isObj(state) ? state : {};
  const f = isObj(feed) ? feed : {};
  const nowMs = nowMsOf(s, f);
  const since = toMs(sinceMs);
  const hasNow = !Number.isNaN(nowMs);
  const hasSince = !Number.isNaN(since);
  const today = hasNow ? localDate(new Date(nowMs).toISOString()) : null;
  const buckets = new Map(CHANNELS.map((c) => [c.id, []]));
  const push = (channel, l) => (buckets.get(channel) || buckets.get("all")).push(l);
  const counts = { released: 0, broken: 0, waiting: 0, today: 0 };

  // выходы: вышло (since..now) и выходит сегодня (после now)
  const rel = isObj(f.releases) ? f.releases : {};
  const releases = uniqueBy(objs(rel.recent).concat(objs(rel.week)).map((r) => ({ ...r, _k: `${r.channel}|${r.at}|${r.number}` })), "_k")
    .sort((a, b) => str(a.at).localeCompare(str(b.at)));
  for (const r of releases) {
    const t = toMs(r.at);
    if (Number.isNaN(t) || !hasNow) continue;
    const ch = RELEASE_CHANNEL[r.channel] || "all";
    const what = `${r.format ? r.format + " · " : ""}${r.number ? r.number + " " : ""}${str(r.title)}`.trim();
    if (hasSince && t >= since && t <= nowMs) { push(ch, line("released", `вышел ${hhmm(r.at)} · ${what}`, r.at)); counts.released++; }
    else if (t > nowMs && localDate(r.at) === today) {
      const flag = arr(r.flags).length ? " ⚠" : "";
      push(ch, line("today", `сегодня ${hhmm(r.at)} · ${what}${flag}`, r.at)); counts.today++;
    }
  }

  // сломалось: ❌ из реестра
  for (const a of uniqueBy(objs(f.alerts), "id").filter((x) => x.status === "failed")) {
    push(channelOfRole(ownerRole(a.owner)), line("broken", `сорвано: ${str(a.id)} · ${str(a.action)}`, a.deadline));
    counts.broken++;
  }
  // сломалось: застрявшие агенты (без гостей)
  for (const a of objs(s.agents).filter((x) => !x.guest && x.state === "stuck")) {
    const ch = typeof a.channel === "string" && buckets.has(a.channel) ? a.channel : channelOfRole(a.id);
    push(ch, line("broken", `${str(a.name) || str(a.id)} застрял — давно без движения`, null));
    counts.broken++;
  }
  // сломалось: провалы тяжёлых задач после since
  const heavy = isObj(s.shared) && isObj(s.shared.heavyLog) ? objs(s.shared.heavyLog.recent) : [];
  for (const h of heavy) {
    const t = toMs(h.at);
    if (Number(h.rc) === 0 || Number.isNaN(Number(h.rc)) || (hasSince && !Number.isNaN(t) && t < since)) continue;
    push(channelOfRole(ownerRole(str(h.label).split(":")[0])), line("broken", `тяжёлая задача упала: ${str(h.label)}`, h.at));
    counts.broken++;
  }

  // ждёт вас
  const inbox = Array.isArray(s.inbox)
    ? objs(s.inbox).filter((q) => str(q.question).trim())
    : objs(f.waiting_for_user).filter((q) => str(q.id) && (q.status || "waiting") === "waiting");
  for (const q of uniqueBy(inbox.map((q) => ({ ...q, _k: str(q.id) || str(q.question).slice(0, 120) })), "_k")) {
    const role = (typeof q.ownerId === "string" && ROLE_CHANNEL[q.ownerId] ? q.ownerId : null) || ownerRole(q.owner) || ownerRole(arr(q.asked_by || q.askedBy)[0]);
    push(channelOfRole(role), line("waiting", `ждёт вас: ${str(q.question).replace(/^«|»$/g, "")}`, q.deadline));
    counts.waiting++;
  }

  const channels = CHANNELS.map((c) => {
    const lines = buckets.get(c.id).sort((a, b) => RANK[a.kind] - RANK[b.kind] || str(a.at || "9").localeCompare(str(b.at || "9")));
    const shown = lines.slice(0, SUMMARY_LIMITS.linesPerChannel);
    return { id: c.id, label: c.label, color: c.color, lines: shown, more: lines.length - shown.length };
  }).filter((c) => c.lines.length);

  return JSON.parse(JSON.stringify({
    since: hasSince ? new Date(since).toISOString() : null,
    now: hasNow ? new Date(nowMs).toISOString() : null,
    sinceLabel: hasSince ? ddmm(new Date(since).toISOString()) : "",
    empty: channels.length === 0,
    counts,
    channels,
    note: "Выходы — из ленты скрама: прошедшие сутки и неделя вперёд; раньше суток назад — не показываются.",
  }));
}

export function buildDecisionsModel(feed, limit = SUMMARY_LIMITS.decisions) {
  const f = isObj(feed) ? feed : {};
  const num = (id) => Number((/(\d+)$/.exec(str(id)) || [])[1]) || 0;
  const items = uniqueBy(objs(f.user_decisions).filter((d) => str(d.id) && str(d.quote).trim()), "id")
    .sort((a, b) => num(b.id) - num(a.id));
  const n = Math.max(0, Number(limit) || 0);
  const shown = items.slice(0, n).map((d) => ({
    id: str(d.id), at: str(d.at), quote: str(d.quote), short: truncate(`«${str(d.quote)}»`, SUMMARY_LIMITS.short),
    doneIn: str(d.done_in), source: str(d.source),
  }));
  return JSON.parse(JSON.stringify({ total: items.length, more: items.length - shown.length, items: shown }));
}

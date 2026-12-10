// node --test web/ui/test/boardmodel.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildBoardModel, BOARD_LIMITS } from "../boardmodel.js";
import { configureLocale } from "../../data/locale.js";
configureLocale({ utcOffsetH: 5 }); // тестовые данные — в поясе UTC+5 (вымышленный город, без координат)

const NOW = "2026-12-02T18:00:00+05:00";
const here = (p) => fileURLToPath(new URL(p, import.meta.url));

function feedWith(over = {}) {
  return { generated_at: NOW, waiting_for_user: [], blockers: [], actions: [], alerts: [],
    releases: { today: [], tomorrow: [], week: [], conflicts: [], not_covered: [] }, user_decisions: [], ...over };
}
const col = (m, id) => m.columns.find((c) => c.id === id);
const ids = (m, id) => col(m, id).cards.map((c) => c.id);

function checkShape(m) {
  assert.deepEqual(JSON.parse(JSON.stringify(m)), m);
  assert.deepEqual(m.columns.map((c) => c.id), ["hot", "today", "week", "waiting"]);
  assert.deepEqual(m.columns.map((c) => c.title), ["Горит", "Сегодня", "На неделе", "Ждёт вас"]);
  for (const c of m.columns) {
    assert.ok(c.cards.length <= BOARD_LIMITS.cards);
    assert.equal(c.more, Math.max(0, c.total - c.cards.length));
    for (const k of c.cards) {
      assert.ok(Array.from(k.text).length <= BOARD_LIMITS.text, k.text);
      assert.match(k.color, /^#[0-9A-Fa-f]{6}$/);
      assert.match(k.accent, /^#[0-9A-Fa-f]{6}$/);
      assert.equal(typeof k.deadlineLabel, "string");
    }
  }
  assert.ok(!JSON.stringify(m).includes("/Users/"));
  return m;
}

test("пустые и кривые данные: модель есть, колонки пустые", () => {
  for (const f of [null, undefined, {}, feedWith(), { alerts: {}, actions: "x", blockers: [null], releases: { week: {} }, waiting_for_user: "мусор" }]) {
    const m = checkShape(buildBoardModel(f, NOW));
    assert.equal(m.empty, true);
  }
  const m = checkShape(buildBoardModel(null, undefined));
  assert.equal(m.now, null);
});

test("каждая карточка ровно в одной колонке по правилам", () => {
  const f = feedWith({
    alerts: [{ id: "W1", action: "под угрозой", owner: "W2", status: "at_risk", deadline: "2026-12-05T23:59:00+05:00" },
      { id: "F1", action: "сорвано", owner: "W3", status: "failed" }],
    blockers: [{ id: "Б1", title: "Сон Mac", owner: "пользователь" }],
    actions: [
      { id: "W1", action: "дубль алерта", owner: "W2", deadline: "2026-12-05T23:59:00+05:00", status: "at_risk" },
      { id: "O1", action: "просрочено", owner: "W1", deadline: "2026-12-02T12:00:00+05:00", status: "in_progress" },
      { id: "T1", action: "сегодня вечером", owner: "аналитик", deadline: "2026-12-02T22:04:00+05:00", status: "in_progress" },
      { id: "N1", action: "завтра", owner: "W1 → менеджер", deadline: "2026-12-03T18:00:00+05:00", status: "in_progress" },
      { id: "N2", action: "через 6 дней", owner: "W3", deadline: "2026-12-08T23:59:00+05:00", status: "in_progress" },
      { id: "X1", action: "через 10 дней", owner: "W3", deadline: "2026-12-12T23:59:00+05:00", status: "in_progress" },
      { id: "Z1", action: "без срока", owner: "W3", deadline: null, status: "in_progress" },
    ],
    waiting_for_user: [{ id: "Q1", question: "Вопрос?", owner: "менеджер", status: "waiting" }, { id: "Q2", question: "Ответил", status: "answered" }],
  });
  const m = checkShape(buildBoardModel(f, NOW));
  assert.deepEqual(ids(m, "hot"), ["F1", "W1", "Б1", "O1"]);
  assert.deepEqual(ids(m, "today"), ["T1"]);
  assert.deepEqual(ids(m, "week"), ["N1", "N2"]);
  assert.deepEqual(ids(m, "waiting"), ["Q1"]);
  const all = m.columns.flatMap((c) => c.cards.map((k) => k.id));
  assert.equal(new Set(all).size, all.length);
  const n1 = col(m, "week").cards[0];
  assert.equal(n1.ownerId, "writer1");
  assert.equal(n1.deadlineLabel, "завтра 18:00");
  assert.equal(col(m, "today").cards[0].deadlineLabel, "сегодня 22:04");
  assert.equal(col(m, "hot").cards[3].deadlineLabel, "просрочено, 2.12 12:00");
  assert.equal(col(m, "week").cards[1].deadlineLabel, "8.12");
  assert.equal(col(m, "hot").cards[0].accent, "#C0392B");
  assert.equal(m.empty, false);
});

test("выходы: сегодня, на неделе, конфликт в 48 ч — в «Горит», вышедшие — нигде", () => {
  const week = [
    { at: "2026-12-02T06:00:00+05:00", channel: "Channel Alpha", format: "W2", number: "#12", title: "уже вышел", flags: [] },
    { at: "2026-12-02T22:00:00+05:00", channel: "Channel Beta", format: "W1", number: "Ep 001", title: "Sample Story", flags: [] },
    { at: "2026-12-03T06:00:00+05:00", channel: "Channel Alpha", format: "W2", number: "#14", title: "Paper Boat", flags: [] },
    { at: "2026-12-03T21:00:00+05:00", channel: "Channel Alpha", format: "W3", number: "#4", title: "Glass Tower", flags: ["two_same_channel_day"] },
    { at: "2026-12-07T21:00:00+05:00", channel: "Channel Alpha", format: "W3", number: "#9", title: "далёкий конфликт", flags: ["not_uploaded_24h"] },
  ];
  const m = checkShape(buildBoardModel(feedWith({ releases: { week, conflicts: [week[3]] } }), NOW));
  assert.deepEqual(col(m, "hot").cards.map((k) => k.kind), ["conflict"]);
  assert.match(col(m, "hot").cards[0].text, /^21:00 W3 · #4 Glass Tower/);
  assert.equal(col(m, "hot").cards[0].ownerId, "writer3");
  assert.deepEqual(col(m, "today").cards.map((k) => k.text), ["22:00 W1 · Ep 001 Sample Story"]);
  assert.deepEqual(col(m, "week").cards.map((k) => k.text.slice(0, 9)), ["06:00 W2 ", "21:00 W3 "]);
  assert.ok(!JSON.stringify(m).includes("уже вышел"));
});

test("до 8 карточек в колонке, остальное — в more", () => {
  const blockers = Array.from({ length: 13 }, (_, i) => ({ id: `Б${i + 1}`, title: "блокер ".repeat(20), owner: "W3" }));
  const m = checkShape(buildBoardModel(feedWith({ blockers }), NOW));
  assert.equal(col(m, "hot").total, 13);
  assert.equal(col(m, "hot").cards.length, 8);
  assert.equal(col(m, "hot").more, 5);
  assert.ok(col(m, "hot").cards[0].text.endsWith("…"));
});

test("«сейчас» в UTC и около полуночи по местному времени", () => {
  const f = feedWith({ actions: [
    { id: "A", action: "до полуночи", owner: "W2", deadline: "2026-12-02T23:30:00+05:00", status: "in_progress" },
    { id: "B", action: "после полуночи", owner: "W2", deadline: "2026-12-03T00:30:00+05:00", status: "in_progress" },
  ] });
  const m = checkShape(buildBoardModel(f, "2026-12-02T18:50:00Z")); // 23:50 по UTC+5
  assert.deepEqual(ids(m, "hot"), ["A"]);   // 23:30 уже прошло
  assert.deepEqual(ids(m, "week"), ["B"]);  // это уже завтра
  assert.equal(m.now, "2026-12-02T23:50:00+05:00");
  assert.equal(checkShape(buildBoardModel(f, Date.parse("2026-12-02T18:50:00Z"))).now, m.now);
});

test("без now берётся время ленты; без времени вообще — сроки не раскладываются", () => {
  const f = feedWith({ actions: [{ id: "T", action: "x", owner: "W2", deadline: "2026-12-02T22:00:00+05:00", status: "in_progress" }] });
  assert.deepEqual(ids(buildBoardModel(f), "today"), ["T"]);
  const m = checkShape(buildBoardModel({ ...f, generated_at: null }));
  assert.equal(col(m, "today").total, 0);
});

test("цвета: из team.json, иначе встроенные; неизвестный владелец — нейтральный", () => {
  const f = feedWith({ blockers: [{ id: "Б1", title: "x", owner: "W3" }, { id: "Б2", title: "y", owner: "пользователь" }] });
  const def = checkShape(buildBoardModel(f, NOW));
  assert.equal(col(def, "hot").cards[0].color, "#3C9D5D");
  assert.equal(col(def, "hot").cards[1].color, "#7F8C8D");
  const custom = checkShape(buildBoardModel(f, NOW, { agents: [{ id: "writer3", color: "#123456" }, { id: "writer2", color: "не цвет" }] }));
  assert.equal(col(custom, "hot").cards[0].color, "#123456");
});

test("настоящие файлы: team.json и лента собираются в доску", () => {
  const teamPath = here("../../data/team.example.json");
  const team = existsSync(teamPath) ? JSON.parse(readFileSync(teamPath, "utf8")) : null;
  const feedPath = process.env.OFFICE_FEED;
  const feed = feedPath && existsSync(feedPath) ? JSON.parse(readFileSync(feedPath, "utf8")) : feedWith();
  checkShape(buildBoardModel(feed, new Date(), team));
});

// ---- строка встречи (переговорная, 2.12) ----
import { meetingLine } from "../boardmodel.js";

test("строка встречи: активна — «Ретро · ответили 3 из 4 · срок 11:00»; после срока — «нет ответа: W1»", () => {
  const team = { agents: [{ id: "writer1", shortName: "W1" }, { id: "writer3", shortName: "W3" }] };
  const active = { active: true, type: "ретро", expected: ["writer2", "writer3", "writer1", "analyst"], answered: ["writer2", "writer3", "analyst"], missing: ["writer1"], dueAt: "2026-12-03T06:00:00.000Z", late: false };
  assert.deepEqual(meetingLine(active, team), { text: "Ретро · ответили 3 из 4 · срок 11:00", alert: null, active: true, late: false });
  const late = meetingLine({ ...active, late: true }, team);
  assert.equal(late.alert, "нет ответа: W1");
  const doneLate = meetingLine({ ...active, active: false, late: true }, team);
  assert.equal(doneLate.alert, "нет ответа: W1"); // встреча прошла, но кто-то не ответил — строка остаётся
  assert.equal(meetingLine({ ...active, active: false, late: true, missing: [] }, team), null);
  assert.equal(meetingLine({ active: false }, team), null);
  assert.equal(meetingLine(null, team), null);
  const m = buildBoardModel({ generated_at: "2026-12-03T10:00:00+05:00" }, "2026-12-03T10:00:00+05:00", team, active);
  assert.equal(m.meeting.text, "Ретро · ответили 3 из 4 · срок 11:00");
  assert.equal(buildBoardModel({}, "2026-12-03T10:00:00+05:00").meeting, null);
});

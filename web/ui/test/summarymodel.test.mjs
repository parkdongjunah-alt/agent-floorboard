// node --test web/ui/test/summarymodel.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { buildMorningSummary, buildDecisionsModel, SUMMARY_LIMITS } from "../summarymodel.js";
import { configureLocale } from "../../data/locale.js";
configureLocale({ utcOffsetH: 5 }); // тестовые данные — в поясе UTC+5 (вымышленный город, без координат)

const NOW = "2026-12-03T09:00:00+05:00";
const SINCE = Date.parse("2026-12-02T23:00:00+05:00");

function feedWith(over = {}) {
  return { generated_at: NOW, waiting_for_user: [], blockers: [], actions: [], alerts: [],
    releases: { week: [], conflicts: [] }, user_decisions: [], ...over };
}

function check(m) {
  assert.deepEqual(JSON.parse(JSON.stringify(m)), m);
  for (const c of m.channels) {
    assert.ok(c.lines.length <= SUMMARY_LIMITS.linesPerChannel);
    for (const l of c.lines) assert.ok(Array.from(l.text).length <= SUMMARY_LIMITS.text, l.text);
  }
  assert.ok(!JSON.stringify(m).includes("/Users/"));
  return m;
}

test("пустые и кривые данные — пустая сводка без ошибок", () => {
  for (const [s, f] of [[null, null], [{}, {}], [{ agents: "x", inbox: {} }, { alerts: {}, releases: { week: "x" } }]]) {
    const m = check(buildMorningSummary(s, f, SINCE));
    assert.equal(m.empty, true);
  }
});

test("вышло, сегодня, сломалось, ждёт — по каналам, сломанное первым", () => {
  const week = [
    { at: "2026-12-03T06:00:00+05:00", channel: "Channel Alpha", format: "W2", number: "#14", title: "Paper Boat", flags: [] },
    { at: "2026-12-03T21:00:00+05:00", channel: "Channel Alpha", format: "W3", number: "#4", title: "Glass Tower", flags: ["two_same_channel_day"] },
    { at: "2026-12-04T22:00:00+05:00", channel: "Channel Beta", format: "W1", number: "Ep 002", title: "завтра — не сегодня", flags: [] },
  ];
  const state = {
    generatedAt: NOW,
    agents: [{ id: "writer3", name: "Format Two", channel: "channel-alpha", state: "stuck" }, { id: "g", guest: true, state: "stuck", name: "чужой" }],
    shared: { heavyLog: { recent: [{ label: "W2: рендер хука", at: "2026-12-03T01:00:00+05:00", rc: 1 }, { label: "W3: глава 1", at: "2026-12-03T02:00:00+05:00", rc: 0 }] } },
    inbox: [{ id: "Q1", question: "«Готово, сделал?»", ownerId: "manager", owner: "менеджер" }],
  };
  const f = feedWith({ releases: { week, conflicts: [week[1]] }, alerts: [{ id: "H5", action: "Сценарий серии", owner: "W1", status: "failed" }] });
  const m = check(buildMorningSummary(state, f, SINCE));
  assert.deepEqual(m.counts, { released: 1, broken: 3, waiting: 1, today: 1 });
  const lc = m.channels.find((c) => c.id === "channel-alpha");
  assert.deepEqual(lc.lines.map((l) => l.kind), ["broken", "broken", "released"]);
  assert.equal(lc.more, 1);
  assert.ok(lc.lines.some((l) => l.text.startsWith("тяжёлая задача упала: W2: рендер хука")));
  assert.ok(lc.lines.some((l) => l.text === "Format Two застрял — давно без движения"));
  assert.ok(!JSON.stringify(m).includes("чужой"));
  const writer1 = m.channels.find((c) => c.id === "channel-beta");
  assert.equal(writer1.lines[0].text, "сорвано: H5 · Сценарий серии");
  assert.ok(!JSON.stringify(m).includes("завтра — не сегодня"));
  const hq = m.channels.find((c) => c.id === "all");
  assert.equal(hq.lines[0].text, "ждёт вас: Готово, сделал?");
  assert.equal(m.sinceLabel, "2.12 23:00");
});

test("без state.inbox «ждёт вас» берётся из ленты; выход до since не считается вышедшим", () => {
  const f = feedWith({
    waiting_for_user: [{ id: "Q2", question: "Вопрос W3", owner: "W3", status: "waiting" }, { id: "Q3", question: "старый", status: "answered" }],
    releases: { week: [{ at: "2026-12-02T22:30:00+05:00", channel: "Channel Beta", format: "W1", number: "Ep 001", title: "до since", flags: [] }], conflicts: [] },
  });
  const m = check(buildMorningSummary({}, f, SINCE));
  assert.deepEqual(m.counts, { released: 0, broken: 0, waiting: 1, today: 0 });
  assert.equal(m.channels[0].id, "channel-alpha");
});

test("решения: дословно, новые сверху, лимит, short ≤ 60", () => {
  const long = "очень длинная цитата пользователя ".repeat(5).trim();
  const f = feedWith({ user_decisions: [
    { id: "UD1", at: "2.12 01:26", quote: "да, принимаю", done_in: "инструкция", source: "Для офиса.md#L1" },
    { id: "UD12", at: "2.12", quote: long, done_in: "ТЗ", source: "x" },
    { id: "UD3", at: "2.12", quote: "", done_in: "пустая — не берём", source: "x" },
    { id: "UD1", at: "дубль", quote: "дубль", done_in: "", source: "" },
  ] });
  const m = buildDecisionsModel(f);
  assert.deepEqual(m.items.map((d) => d.id), ["UD12", "UD1"]);
  assert.equal(m.items[0].quote, long);
  assert.ok(Array.from(m.items[0].short).length <= SUMMARY_LIMITS.short);
  assert.equal(m.items[1].doneIn, "инструкция");
  assert.equal(buildDecisionsModel(f, 1).more, 1);
  assert.deepEqual(buildDecisionsModel(null), { total: 0, more: 0, items: [] });
});

test("вчерашний вечерний выход из releases.recent попадает в «вышло»", () => {
  const f = feedWith({ releases: { recent: [{ at: "2026-12-02T23:30:00+05:00", channel: "Channel Beta", format: "W1", number: "Ep 001", title: "Sample Story", flags: [] }], week: [], conflicts: [] } });
  const m = check(buildMorningSummary({ generatedAt: NOW }, f, SINCE));
  assert.equal(m.counts.released, 1);
  assert.equal(m.channels[0].lines[0].text, "вышел 23:30 · W1 · Ep 001 Sample Story");
});

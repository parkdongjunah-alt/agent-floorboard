// node --test web/scene/test/textures.test.mjs — текстуры на макете контекста, который записывает вызовы
import test from "node:test";
import assert from "node:assert/strict";
import { drawKanban, drawCalendar, drawInboxScreen, drawDeskPlate, contextPercent, inboxModel } from "../textures/index.js";
import { buildBoardModel } from "../../ui/boardmodel.js";
import { configureLocale } from "../../data/locale.js";
configureLocale({ utcOffsetH: 5 }); // тестовые данные — в поясе UTC+5 (вымышленный город, без координат)

const NOW = "2026-12-02T19:00:00+05:00";

// Макет CanvasRenderingContext2D: ширина текста ≈ 0.56 × кегль × число символов.
function mockCtx() {
  const calls = [];
  const texts = [];
  const ctx = {
    font: "400 16px sans-serif", fillStyle: "#000", strokeStyle: "#000", lineWidth: 1, textAlign: "left", textBaseline: "alphabetic",
    setTransform: (...a) => calls.push(["setTransform", ...a]),
    clearRect: (...a) => calls.push(["clearRect", ...a]),
    fillRect: (...a) => calls.push(["fillRect", ...a]),
    beginPath: () => {}, closePath: () => {}, moveTo: () => {}, lineTo: () => {}, arcTo: () => {},
    fill: () => calls.push(["fill", ctx.fillStyle]), stroke: () => calls.push(["stroke", ctx.strokeStyle]),
    measureText: (s) => ({ width: Array.from(String(s)).length * 0.56 * size() }),
    fillText: (s, x, y) => texts.push({ s: String(s), x, y, size: size(), align: ctx.textAlign, color: ctx.fillStyle, width: Array.from(String(s)).length * 0.56 * size() }),
  };
  function size() { return Number((/(\d+(?:\.\d+)?)px/.exec(ctx.font) || [])[1]) || 16; }
  return { ctx, calls, texts };
}

function within(texts, w, h) {
  for (const t of texts) {
    const left = t.align === "center" ? t.x - t.width / 2 : t.align === "right" ? t.x - t.width : t.x;
    assert.ok(left >= -0.5 && left + t.width <= w + 0.5, `текст вылез по ширине: «${t.s}» (${left.toFixed(1)}..${(left + t.width).toFixed(1)} из ${w})`);
    assert.ok(t.y - t.size * 0.8 >= -0.5 && t.y <= h + 0.5, `текст вылез по высоте: «${t.s}» y=${t.y}`);
  }
}

const LONG = "Очень длинный текст задачи, который никак не помещается в одну строку карточки и должен аккуратно обрезаться многоточием в конце";

function bigFeed() {
  const actions = Array.from({ length: 14 }, (_, i) => ({ id: `T${i}`, action: `${LONG} ${i}`, owner: i % 2 ? "W3" : "W1 → менеджер",
    deadline: `2026-12-0${3 + (i % 4)}T1${i % 10}:00:00+05:00`, status: "in_progress" }));
  return {
    generated_at: NOW,
    alerts: [{ id: "F1", action: "СЕКРЕТ сорвано " + LONG, owner: "W2", status: "failed" }],
    blockers: Array.from({ length: 9 }, (_, i) => ({ id: `Б${i}`, title: `СЕКРЕТ блокер ${LONG}`, owner: "менеджер" })),
    actions,
    waiting_for_user: [{ id: "Q1", question: "СЕКРЕТ " + LONG, owner: "менеджер", status: "waiting", options: [] }],
    releases: {
      week: [
        { at: "2026-12-02T22:00:00+05:00", channel: "Channel Beta", format: "W1", number: "Ep 001", title: "СЕКРЕТ Sample Story", flags: [] },
        { at: "2026-12-03T06:00:00+05:00", channel: "Channel Alpha", format: "W2", number: "#14", title: "СЕКРЕТ Paper Boat", flags: [] },
        { at: "2026-12-03T21:00:00+05:00", channel: "Channel Alpha", format: "W3", number: "#4", title: "СЕКРЕТ Glass Tower", flags: ["two_same_channel_day"] },
        ...Array.from({ length: 6 }, (_, i) => ({ at: `2026-12-04T0${i}:00:00+05:00`, channel: "Channel Alpha", format: "W2", number: `#${30 + i}`, title: "СЕКРЕТ много", flags: [] })),
      ],
      conflicts: [],
    },
  };
}

for (const [name, draw, model] of [
  ["kanban", drawKanban, () => buildBoardModel(bigFeed(), NOW)],
  ["calendar", drawCalendar, () => bigFeed()],
  ["inbox", drawInboxScreen, () => inboxModel(null, bigFeed())],
  ["deskplate", drawDeskPlate, () => ({ shortName: "Аналитик", color: "#2D7DD2", context: { tokens: 124000 } })],
]) {
  test(`${name}: кривые данные не роняют, dpr ставится, текст не вылезает`, () => {
    for (const m of [null, undefined, {}, "мусор", { columns: "x", releases: "x", items: "x" }]) {
      const { ctx } = mockCtx();
      assert.doesNotThrow(() => draw(ctx, m, { w: 800, h: 450, dpr: 2, theme: "glass" }), name);
    }
    for (const theme of ["glass", "paper"]) {
      for (const [w, h] of [[1600, 900], [640, 360], [300, 120]]) {
        const { ctx, calls, texts } = mockCtx();
        draw(ctx, model(), { w, h, dpr: 2, theme });
        assert.deepEqual(calls[0], ["setTransform", 2, 0, 0, 2, 0, 0]);
        within(texts, w, h);
      }
    }
  });

  if (name !== "deskplate") {
    test(`${name}: режим «показать экран» прячет тексты задач, вопросов и роликов`, () => {
      const { ctx, texts } = mockCtx();
      draw(ctx, model(), { w: 1600, h: 900, dpr: 1, theme: "glass", screenMode: true });
      assert.ok(!texts.some((t) => t.s.includes("СЕКРЕТ")), texts.filter((t) => t.s.includes("СЕКРЕТ")).map((t) => t.s).join(" | "));
      const { ctx: c2, texts: t2 } = mockCtx();
      draw(c2, model(), { w: 1600, h: 900, dpr: 1, theme: "glass" });
      assert.ok(t2.some((t) => t.s.includes("СЕКРЕТ")), "без режима экрана тексты видны");
    });
  }
}

test("kanban: длинный текст обрезан «…», переполнение колонки — «+ ещё N», пустые колонки подписаны", () => {
  const { ctx, texts } = mockCtx();
  drawKanban(ctx, buildBoardModel(bigFeed(), NOW), { w: 1600, h: 900, theme: "glass" });
  assert.ok(texts.some((t) => t.s.endsWith("…")));
  assert.ok(texts.some((t) => /^\+ ещё \d+$/.test(t.s)));
  const { ctx: c2, texts: t2 } = mockCtx();
  drawKanban(c2, buildBoardModel({ generated_at: NOW }, NOW), { w: 1600, h: 900, theme: "paper" });
  for (const s of ["Ничего не горит", "Сегодня тихо", "На неделе пусто", "Никто ничего не ждёт"]) assert.ok(t2.some((t) => t.s === s), s);
});

test("calendar: 7 дней с «сегодня», конфликт красным с «!», переполнение ячейки «+N», Channel Gamma «на паузе»", () => {
  const { ctx, texts, calls } = mockCtx();
  drawCalendar(ctx, bigFeed(), { w: 1600, h: 900, theme: "glass" });
  assert.ok(texts.some((t) => t.s === "сегодня 2.12"));
  assert.ok(texts.some((t) => t.s === "вс 6.12"));
  assert.ok(texts.some((t) => t.s === "21:00 W3 #4") && texts.some((t) => t.s === "!"));
  assert.ok(calls.some((c) => c[0] === "stroke" && c[1] === "#FF6B5E"));
  assert.ok(texts.some((t) => /^\+\d+$/.test(t.s)));
  assert.ok(texts.some((t) => t.s === "на паузе"));
  const { ctx: c2, texts: t2 } = mockCtx();
  drawCalendar(c2, {}, { w: 800, h: 450 });
  assert.ok(t2.some((t) => t.s === "Нет данных ленты"));
});

test("inbox: пусто — «Никто ничего не ждёт»; вопрос дословно строками; нет сборщика — честно", () => {
  const { ctx, texts } = mockCtx();
  drawInboxScreen(ctx, { items: [] }, { w: 1200, h: 700 });
  assert.ok(texts.some((t) => t.s === "Никто ничего не ждёт"));
  const q = "Чек-лист W3 в пилот: внедряем или оставляем как было?";
  const { ctx: c2, texts: t2 } = mockCtx();
  drawInboxScreen(c2, { items: [{ label: "Q2", question: q, owner: "W3", deadline: "2026-12-04T12:00:00+05:00" }] }, { w: 1200, h: 700 });
  const body = t2.filter((t) => t.size > 20 && t.s !== "Ждёт вас" && t.s !== "1").map((t) => t.s).join(" ");
  assert.ok(body.includes(q), body);
  assert.ok(t2.some((t) => t.s === "ждёт: W3 · срок 4.12 12:00"));
  const { ctx: c3, texts: t3 } = mockCtx();
  drawInboxScreen(c3, inboxModel(null, null), { w: 1200, h: 700 });
  assert.ok(t3.some((t) => t.s === "Нет данных от сборщика"));
});

test("inbox: много вопросов — «+ ещё N — в меню офиса»; state.inbox главнее ленты", () => {
  const items = Array.from({ length: 9 }, (_, i) => ({ label: `Q${i}`, question: LONG, owner: "менеджер" }));
  const { ctx, texts } = mockCtx();
  drawInboxScreen(ctx, { items }, { w: 1200, h: 700 });
  assert.ok(texts.some((t) => /^\+ ещё \d+ — в меню офиса$/.test(t.s)));
  const m = inboxModel({ inbox: [{ id: null, question: "Из журнала?", ownerId: "writer1", agentIds: ["writer1"] }] }, bigFeed());
  assert.deepEqual(m.items.map((x) => x.label), ["?"]);
});

test("табличка: процент контекста, цвета порога, без данных — без полоски", () => {
  assert.equal(contextPercent({ context: { tokens: 100000 } }), 50);
  assert.equal(contextPercent({ context: { tokens: 100000 }, contextLimit: 1000000 }), 10);
  assert.equal(contextPercent({ contextPercent: 130 }), 100);
  assert.equal(contextPercent({}), null);
  assert.equal(contextPercent({ contextPercent: null }), null); // нет данных — не 0 %
  assert.equal(contextPercent({ context: { tokens: null } }), null);
  assert.equal(contextPercent({ context: { tokens: "100" } }), null);
  const { ctx, texts, calls } = mockCtx();
  drawDeskPlate(ctx, { shortName: "W3", color: "#3C9D5D", contextPercent: 96 }, { w: 400, h: 160 });
  assert.ok(texts.some((t) => t.s === "контекст 96%"));
  assert.ok(calls.some((c) => c[0] === "fill" && c[1] === "#D2483B")); // красный на бумаге
  const { ctx: c2, texts: t2 } = mockCtx();
  drawDeskPlate(c2, { shortName: "Format One", color: "#E07B39" }, { w: 400, h: 160 });
  assert.ok(!t2.some((t) => t.s.startsWith("контекст")));
  assert.ok(t2.some((t) => t.s === "Format One"));
});

test("inbox: служебный номер пункта срезан, «повестка» видна по-другому", () => {
  const m = inboxModel(null, { generated_at: NOW, waiting_for_user: [
    { id: "Q1", question: "«2. Safari как второй браузер. Сделаем так»", owner: "менеджер", status: "waiting", kind: "question" },
    { id: "Q3", question: "«В пятницу на брейншторме решаем»", owner: "менеджер", status: "waiting", kind: "agenda", deadline: "2026-12-04T12:00:00+05:00" },
  ] });
  assert.equal(m.items.find((x) => x.label === "Q1").question, "Safari как второй браузер. Сделаем так");
  const { ctx, texts } = mockCtx();
  drawInboxScreen(ctx, m, { w: 1200, h: 700 });
  assert.ok(texts.some((t) => t.s === "повестка · ответ — на встрече 4.12 12:00"));
  assert.ok(texts.some((t) => t.s === "ждёт: менеджер"));
  assert.ok(!texts.some((t) => t.s.startsWith("2. ")));
});

test("доска: строка встречи в шапке, «нет ответа» — красным", () => {
  const team = { agents: [{ id: "writer1", shortName: "W1" }] };
  const meeting = { active: true, type: "ретро", expected: ["writer2", "writer1"], answered: ["writer2"], missing: ["writer1"], dueAt: "2026-12-02T06:00:00.000Z", late: true };
  const { ctx, texts } = mockCtx();
  drawKanban(ctx, buildBoardModel({ generated_at: NOW }, NOW, team, meeting), { w: 1600, h: 900, theme: "glass" });
  const line = texts.find((t) => t.s.startsWith("нет ответа: W1"));
  assert.ok(line, texts.map((t) => t.s).join(" | "));
  assert.ok(line.s.includes("Ретро · ответили 1 из 2") || line.s.endsWith("…"));
  assert.equal(line.color, "#FF6B5E");
  within(texts, 1600, 900);
});

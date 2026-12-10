// node --test web/ui/test/traymenu.test.mjs
// Настоящую ленту можно проверить так: OFFICE_FEED=<путь к office-feed.json> node --test …
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import {
  arr, buildTrayModel, notificationsFor, validateTrayModel, truncate, wrapLines, roleOf, validHostSessionId, isChatOnly, LIMITS,
} from "../traymenu.js";
import { configureLocale } from "../../data/locale.js";
configureLocale({ utcOffsetH: 5 }); // тестовые данные — в поясе UTC+5 (вымышленный город, без координат)

const NOW = "2026-12-02T18:00:00+05:00";

const STATE = {
  now: NOW,
  agents: [
    { role: "manager", name: "Менеджер", hostSessionId: "local_00000000-0000-0000-0000-000000000008", status: "busy" },
    { name: "Channel Alpha: Format Two", hostSessionId: "local_00000000-0000-0000-0000-000000000009", status: "idle" },
    { role: "analyst", name: "Аналитик", hostSessionId: "local_x&open=evil", status: "idle" },
  ],
};

function q(id, extra = {}) {
  return { id, question: `Вопрос ${id}: оставить как есть?`, verbatim: true, asked_by: ["менеджер"], owner: "менеджер",
    deadline: null, deadline_text: "—", blocks: "", options: ["Да", "Нет"], chat_only: false, kind: "choice", status: "waiting", source: "Для офиса.md#L1", ...extra };
}

function feedWith(over = {}) {
  return {
    generated_at: NOW,
    waiting_for_user: [], blockers: [], actions: [], alerts: [],
    releases: { today: [], tomorrow: [], week: [], conflicts: [], not_covered: [] },
    user_decisions: [],
    ...over,
  };
}

function walk(menu, fn) {
  for (const m of menu) {
    fn(m);
    if (m.submenu) walk(m.submenu, fn);
  }
}

function find(menu, pred) {
  let hit = null;
  walk(menu, (m) => { if (!hit && pred(m)) hit = m; });
  return hit;
}

function valid(model) {
  assert.deepEqual(validateTrayModel(model), []);
  return model;
}

test("пустые данные: ничего не падает, модель валидна, есть «Открыть офис» и режим экрана", () => {
  for (const [s, f] of [[undefined, undefined], [{}, null], [null, {}], [{ agents: {} }, feedWith()], [{ agents: "мусор" }, { waiting_for_user: "мусор" }]]) {
    const m = valid(buildTrayModel(s, f));
    const open = find(m.menu, (x) => x.label && x.label.startsWith("Открыть офис"));
    assert.deepEqual(open.action, { type: "openOffice" });
    const scr = find(m.menu, (x) => x.label && x.label.startsWith("Режим «показать экран»"));
    assert.deepEqual(scr.action, { type: "toggleScreenMode" });
    assert.equal(scr.checked, false);
  }
});

test("модель — чистый JSON: без функций и undefined, круговой JSON не меняет её", () => {
  const m = buildTrayModel(STATE, feedWith({ waiting_for_user: [q("Q1")] }));
  assert.deepEqual(JSON.parse(JSON.stringify(m)), m);
  walk(m.menu, (x) => { for (const v of Object.values(x)) assert.notEqual(typeof v, "function"); });
  assert.ok(!JSON.stringify(m).includes("/Users/"));
});

test("нет ленты: блоки честно говорят «нет данных», заголовок ✓", () => {
  const m = valid(buildTrayModel(STATE, null));
  assert.equal(m.title, "✓");
  assert.match(m.menu[0].label, /нет данных/);
  assert.equal(m.menu[0].enabled, false);
  assert.match(m.toolTip, /недоступна/);
});

test("0 вопросов: «Ждёт вас: ничего», заголовок ✓", () => {
  const m = valid(buildTrayModel(STATE, feedWith()));
  assert.equal(m.title, "✓");
  assert.equal(m.menu[0].label, "Ждёт вас: ничего");
});

test("12 вопросов: показано 10 и «Ещё 2 — открыть офис», заголовок ⚠ 12", () => {
  const qs = Array.from({ length: 12 }, (_, i) => q(`Q${i + 1}`));
  const m = valid(buildTrayModel(STATE, feedWith({ waiting_for_user: qs })));
  assert.equal(m.title, "⚠ 12");
  const sub = m.menu[0].submenu;
  assert.equal(sub.filter((x) => x.type === "submenu").length, 10);
  assert.deepEqual(sub.find((x) => x.label === "Ещё 2 — открыть офис").action, { type: "openOffice" });
});

test("дубли id: один вопрос — одна строка", () => {
  const m = valid(buildTrayModel(STATE, feedWith({ waiting_for_user: [q("Q1"), q("Q1", { question: "дубль" }), q("Q2")] })));
  assert.equal(m.title, "⚠ 2");
  assert.equal(m.menu[0].submenu.filter((x) => x.type === "submenu").length, 2);
});

test("отвеченные и снятые вопросы в лоток не попадают", () => {
  const m = valid(buildTrayModel(STATE, feedWith({ waiting_for_user: [q("Q1", { status: "answered" }), q("Q2", { status: "withdrawn" })] })));
  assert.equal(m.menu[0].label, "Ждёт вас: ничего");
});

test("длинные тексты: каждый пункт ≤ 60, вопрос виден дословно строками", () => {
  const long = "Очень длинный вопрос ".repeat(20) + "Суперкалифрагилистикэкспиалидоциозноедлинноесловобезпробеловвообще";
  const m = valid(buildTrayModel(STATE, feedWith({
    waiting_for_user: [q("Q1", { question: long, owner: "менеджер ".repeat(20), blocks: "x ".repeat(80) })],
    blockers: [{ id: "Б1", title: "б".repeat(200), owner: "W3" }],
  })));
  walk(m.menu, (x) => { if (x.label) assert.ok(Array.from(x.label).length <= LIMITS.label, x.label); });
  const sub = m.menu[0].submenu[0].submenu;
  const lines = [];
  for (const x of sub) { if (x.enabled === false && !x.label.startsWith("Ждёт:") && !x.label.startsWith("Без ответа:")) lines.push(x.label); else break; }
  assert.equal(lines.join(" ").replace(/\s+/g, ""), long.replace(/\s+/g, ""));
});

test("действия: ответ вариантом, чат по валидному hostSessionId владельца, показ в офисе", () => {
  const m = valid(buildTrayModel(STATE, feedWith({ waiting_for_user: [q("Q7", { owner: "W3", asked_by: ["менеджер", "W3"] })] })));
  const sub = m.menu[0].submenu[0].submenu;
  assert.deepEqual(find(sub, (x) => x.label === "Ответить: «Нет»").action, { type: "answer", args: { qid: "Q7", option: "Нет" } });
  assert.deepEqual(find(sub, (x) => x.label === "Открыть чат").action, { type: "openChat", args: { hostSessionId: "local_00000000-0000-0000-0000-000000000009" } });
  assert.deepEqual(find(sub, (x) => x.label === "Показать в офисе").action, { type: "focusAgent", args: { role: "writer3" } });
});

test("невалидный hostSessionId или нет агента — «Открыть чат» выключен и без действия", () => {
  for (const owner of ["аналитик", "Channel Gamma"]) {
    const m = valid(buildTrayModel(STATE, feedWith({ waiting_for_user: [q("Q1", { owner, asked_by: [owner] })] })));
    const chat = find(m.menu[0].submenu[0].submenu, (x) => x.label === "Открыть чат");
    assert.equal(chat.enabled, false, owner);
    assert.equal("action" in chat, false, owner);
  }
});

test("опасные вопросы: ответа кнопкой нет, только чат", () => {
  for (const qq of [q("Q1", { chat_only: true }), q("Q2", { question: "Опубликовать Ep 003 сегодня?" }),
    q("Q3", { question: "Перенести срок сценария?" }), q("Q4", { options: ["Удалить старую версию", "Оставить"] })]) {
    assert.equal(isChatOnly(qq), true, qq.id);
    const m = valid(buildTrayModel(STATE, feedWith({ waiting_for_user: [qq] })));
    const sub = m.menu[0].submenu[0].submenu;
    assert.equal(sub.filter((x) => x.action && x.action.type === "answer").length, 0, qq.id);
    assert.ok(sub.some((x) => x.label === "Ответ — только в чате агента"));
  }
  assert.equal(isChatOnly(q("Q5", { question: "В Safari откройте студию Channel Alpha и войдите" })), false);
});

test("режим «показать экран»: тексты вопросов, задач и роликов скрыты, галочка стоит", () => {
  const f = feedWith({
    waiting_for_user: [q("Q1", { question: "СЕКРЕТНЫЙ текст вопроса", options: ["СЕКРЕТНЫЙ вариант"] })],
    blockers: [{ id: "Б1", title: "СЕКРЕТНЫЙ блокер", owner: "W3" }],
    releases: { week: [{ at: "2026-12-02T22:00:00+05:00", channel: "Channel Beta", format: "W1", number: "Ep 001", title: "СЕКРЕТНЫЙ герой", flags: [] }], conflicts: [] },
  });
  const m = valid(buildTrayModel({ ...STATE, screenMode: true }, f));
  walk(m.menu, (x) => { if (x.label) assert.ok(!x.label.includes("СЕКРЕТНЫЙ"), x.label); });
  const scr = find(m.menu, (x) => x.label && x.label.startsWith("Режим «показать экран»"));
  assert.equal(scr.checked, true);
  assert.match(scr.label, /вкл$/);
});

test("«Сегодня выходит»: сегодня, завтра, конфликты с причиной", () => {
  const week = [
    { at: "2026-12-02T22:00:00+05:00", channel: "Channel Beta", format: "W1", number: "Ep 001", title: "Sample Story", uploaded: true, flags: [] },
    { at: "2026-12-03T06:00:00+05:00", channel: "Channel Alpha", format: "W2", number: "#14", title: "Paper Boat", uploaded: true, flags: [] },
    { at: "2026-12-03T21:00:00+05:00", channel: "Channel Alpha", format: "W3", number: "#4", title: "Glass Tower", uploaded: false, flags: ["two_same_channel_day", "not_uploaded_24h"] },
  ];
  const m = valid(buildTrayModel(STATE, feedWith({ releases: { week, conflicts: [week[2]] } })));
  const rel = m.menu[1];
  assert.match(rel.label, /^Сегодня выходит \(1\) ⚠/);
  assert.ok(rel.submenu.some((x) => x.label === "22:00 · W1 · Ep 001 Sample Story"));
  assert.ok(rel.submenu.some((x) => x.label && x.label.includes("06:00 · W2 · #14 Paper Boat")));
  assert.ok(rel.submenu.some((x) => x.label && x.label.includes("два ролика канала в один день")));
});

test("«Сегодня выходит» без state.now берёт дату из feed.generated_at", () => {
  const week = [{ at: "2026-12-02T22:00:00+05:00", channel: "Channel Beta", format: "W1", number: "Ep 001", title: "Sample Story", flags: [] }];
  const m = valid(buildTrayModel({}, feedWith({ releases: { week, conflicts: [] } })));
  assert.match(m.menu[1].label, /^Сегодня выходит \(1\)/);
});

test("«Горит»: ❌ и ⚠ из alerts, блокеры, сроки ≤ 48 ч; дальние сроки не попадают", () => {
  const f = feedWith({
    alerts: [{ id: "H5", action: "Сценарий серии", owner: "W1", status: "failed" }, { id: "H6", action: "Голос", owner: "W1", status: "at_risk" }],
    blockers: [{ id: "Б1", title: "Сон Mac", owner: "пользователь" }],
    actions: [
      { id: "B2", action: "Перепроверка героев", owner: "аналитик", deadline: "2026-12-03T18:00:00+05:00", status: "in_progress" },
      { id: "D2", action: "План конвейера", owner: "W1", deadline: "2026-12-15T23:59:00+05:00", status: "in_progress" },
    ],
  });
  const m = valid(buildTrayModel(STATE, f));
  assert.equal(m.title, "✓ · ❌ 1");
  const hot = m.menu[2];
  assert.equal(hot.label, "Горит (4)");
  const labels = hot.submenu.map((x) => x.label);
  assert.ok(labels.some((l) => l.startsWith("❌ H5")));
  assert.ok(labels.some((l) => l.startsWith("⚠ H6")));
  assert.ok(labels.some((l) => l.startsWith("⛔ Б1")));
  assert.ok(labels.some((l) => l.startsWith("⏳ B2")));
  assert.ok(!labels.some((l) => l.includes("D2")));
  assert.deepEqual(hot.submenu.find((x) => x.label.startsWith("⏳ B2")).action, { type: "focusAgent", args: { role: "analyst" } });
  assert.deepEqual(hot.submenu.find((x) => x.label.startsWith("⛔ Б1")).action, { type: "openOffice" });
});

test("«Горит»: порядок ❌ → ⚠ → блокеры → сроки; окно 24 ч; просроченные попадают", () => {
  const f = feedWith({
    alerts: [{ id: "W1", action: "под угрозой", owner: "W2", status: "at_risk" }, { id: "F1", action: "сорвано", owner: "W3", status: "failed" }],
    blockers: [{ id: "Б9", title: "блокер", owner: "менеджер" }],
    actions: [
      { id: "S2", action: "через 23 ч", owner: "W1", deadline: "2026-12-03T17:00:00+05:00", status: "in_progress" },
      { id: "S1", action: "просрочено", owner: "W1", deadline: "2026-12-02T12:00:00+05:00", status: "in_progress" },
      { id: "S3", action: "через 26 ч", owner: "W1", deadline: "2026-12-03T20:00:00+05:00", status: "in_progress" },
    ],
  });
  const m = valid(buildTrayModel(STATE, f));
  const ids = m.menu[2].submenu.map((x) => x.label.split(" ")[1]);
  assert.deepEqual(ids, ["F1", "W1", "Б9", "S1", "S2"]);
  assert.ok(m.menu[2].submenu[3].label.startsWith("⏰ S1"));
});

test("«Горит»: не больше 7 пунктов, последним — «Ещё N — открыть офис»", () => {
  const blockers = Array.from({ length: 10 }, (_, i) => ({ id: `Б${i + 1}`, title: `блокер ${i + 1}`, owner: "W3" }));
  const m = valid(buildTrayModel(STATE, feedWith({ blockers })));
  const sub = m.menu[2].submenu;
  assert.equal(m.menu[2].label, "Горит (10)");
  assert.equal(sub.length, 7);
  assert.equal(sub.at(-1).label, "Ещё 4 — открыть офис");
  assert.deepEqual(sub.at(-1).action, { type: "openOffice" });
  assert.ok(!sub.some((x) => x.type === "separator"));
  const seven = valid(buildTrayModel(STATE, feedWith({ blockers: blockers.slice(0, 7) })));
  assert.equal(seven.menu[2].submenu.length, 7);
  assert.ok(!seven.menu[2].submenu.some((x) => x.label.startsWith("Ещё")));
});

// ---- по итогам независимой проверки кода (2.12) ----

test("опасные формулировки в любой форме — только чат; безопасные — с кнопками", () => {
  const danger = ["Публикуем Ep 003?", "Опубликуем?", "Публиковать сегодня?", "Удаляем старую версию?",
    "Переносим выход на 11.12?", "Перенесём срок?", "Сдвигаем срок?", "Ставим в студии на 4.12?",
    "Покупаем подписку?", "Выпускаем в обычном ритме?", "Отложим до пятницы?", "Заливаем в Video?"];
  for (const text of danger) assert.equal(isChatOnly(q("Q", { question: text })), true, text);
  const safe = ["Готово, сделал?", "В Safari откройте студию Channel Alpha и войдите", "Скрам-мастер готов к разбору?",
    "Стратегия на неделю понятна?", "Чек-лист W3 в пилот: внедряем или оставляем как было?"];
  for (const text of safe) assert.equal(isChatOnly(q("Q", { question: text })), false, text);
});

test("нет поля chat_only (старая лента) — только чат", () => {
  const qq = q("Q1");
  delete qq.chat_only;
  assert.equal(isChatOnly(qq), true);
  assert.equal(isChatOnly(q("Q2", { chat_only: "нет" })), true);
});

test("время в UTC показывается по местному времени", () => {
  const week = [{ at: "2026-12-02T17:00:00Z", channel: "Channel Beta", format: "W1", number: "Ep 001", title: "Sample Story", flags: [] }];
  const m = valid(buildTrayModel({ now: "2026-12-02T13:00:00Z" }, feedWith({
    releases: { week, conflicts: [] },
    actions: [{ id: "S1", action: "срок ночью", owner: "W1", deadline: "2026-12-02T19:30:00Z", status: "in_progress" }],
  })));
  assert.ok(m.menu[1].submenu.some((x) => x.label === "22:00 · W1 · Ep 001 Sample Story"));
  assert.ok(m.menu[2].submenu.some((x) => x.label.startsWith("⏳ S1 · 3.12 00:30")));
});

test("«сегодня» и «завтра» около полуночи по местному времени при now в UTC", () => {
  const week = [
    { at: "2026-12-02T23:30:00+05:00", channel: "Channel Alpha", format: "W3", number: "#1", title: "до полуночи", flags: [] },
    { at: "2026-12-03T00:30:00+05:00", channel: "Channel Alpha", format: "W2", number: "#2", title: "после полуночи", flags: [] },
  ];
  const m = valid(buildTrayModel({ now: "2026-12-02T18:50:00Z" }, feedWith({ releases: { week, conflicts: [] } }))); // 23:50 по UTC+5
  const labels = m.menu[1].submenu.map((x) => x.label);
  assert.ok(labels.indexOf("23:30 · W3 · #1 до полуночи") < labels.indexOf("Завтра"));
  assert.ok(labels.indexOf("00:30 · W2 · #2 после полуночи") > labels.indexOf("Завтра"));
});

test("кривая лента не роняет меню и уведомления", () => {
  const bad = feedWith({
    waiting_for_user: [q("Q1", { options: "Да / Нет", asked_by: "менеджер" }), null, "мусор", { id: "" }],
    alerts: {}, actions: "x", blockers: [null, { id: "Б1", title: "ок", owner: "W3" }],
    releases: { week: [null, { at: "мусор" }], conflicts: {} },
  });
  const m = valid(buildTrayModel(STATE, bad));
  assert.equal(m.title, "⚠ 1");
  assert.equal(find(m.menu[0].submenu, (x) => x.label && x.label.startsWith("Ответить")), null);
  assert.doesNotThrow(() => notificationsFor(STATE, STATE, feedWith(), bad));
  assert.match(notificationsFor(STATE, STATE, feedWith(), bad)[0], /спрашивает: менеджер/);
});

test("повторы id убираются после фильтра: [Q1 answered, Q1 waiting] → Q1 ждёт", () => {
  const m = valid(buildTrayModel(STATE, feedWith({ waiting_for_user: [q("Q1", { status: "answered" }), q("Q1")] })));
  assert.equal(m.title, "⚠ 1");
});

test("подсказка считает ролики без повторов, как меню", () => {
  const r = { at: "2026-12-02T22:00:00+05:00", channel: "Channel Beta", format: "W1", number: "Ep 001", title: "A", flags: [] };
  const m = valid(buildTrayModel(STATE, feedWith({ releases: { week: [r, { ...r }], conflicts: [] } })));
  assert.match(m.menu[1].label, /^Сегодня выходит \(1\)/);
  assert.match(m.toolTip, /сегодня выходит: 1/);
});

test("«Горит»: исполнитель «W1 → менеджер» — это W1", () => {
  const f = feedWith({ actions: [{ id: "D2", action: "План", owner: "W1 → менеджер", deadline: "2026-12-03T12:00:00+05:00", status: "in_progress" }] });
  const m = valid(buildTrayModel(STATE, f));
  assert.deepEqual(m.menu[2].submenu[0].action, { type: "focusAgent", args: { role: "writer1" } });
});

test("validateTrayModel ловит функцию глубоко в args", () => {
  const bad = { title: "x", toolTip: "y", menu: [{ label: "a", type: "normal", action: { type: "openOffice", args: { f: () => 1 } } }] };
  assert.ok(validateTrayModel(bad).some((e) => e.includes("not pure JSON")));
});

test("модели двух вызовов независимы: правка одной не меняет другую", () => {
  const f = feedWith({ waiting_for_user: [q("Q1")] });
  const a = buildTrayModel(STATE, f);
  const b = buildTrayModel(STATE, f);
  a.menu[0].submenu[0].label = "испорчено";
  assert.notEqual(b.menu[0].submenu[0].label, "испорчено");
});

test("notificationsFor: первый вызов пуст; новые вопросы и новые ❌ — по одному разу", () => {
  const f1 = feedWith({ waiting_for_user: [q("Q1")], alerts: [{ id: "H6", action: "Голос", status: "at_risk" }] });
  assert.deepEqual(notificationsFor(null, STATE, null, f1), []);
  assert.deepEqual(notificationsFor(STATE, STATE, f1, f1), []);
  const f2 = feedWith({
    waiting_for_user: [q("Q1"), q("Q2"), q("Q2"), q("Q3", { status: "answered" })],
    alerts: [{ id: "H6", action: "Голос", owner: "W1", status: "failed" }, { id: "H6", action: "Голос", status: "failed" }],
  });
  const n = notificationsFor(STATE, STATE, f1, f2);
  assert.equal(n.length, 2);
  assert.match(n[0], /^Ждёт вас \(Q2, спрашивает: менеджер\): Вопрос Q2/);
  assert.match(n[1], /^❌ Сорвано: H6 · Голос \(W1\)$/);
  assert.deepEqual(notificationsFor(STATE, STATE, f2, f2), []);
});

test("notificationsFor: ≤ 300 символов и без текстов в режиме экрана", () => {
  const f1 = feedWith();
  const f2 = feedWith({ waiting_for_user: [q("Q9", { question: "длинно ".repeat(100) })] });
  const [text] = notificationsFor(STATE, STATE, f1, f2);
  assert.ok(Array.from(text).length <= LIMITS.notification);
  assert.ok(text.endsWith("…"));
  const [hidden] = notificationsFor(STATE, { ...STATE, screenMode: true }, f1, f2);
  assert.equal(hidden, "Новый вопрос Q9 — откройте меню офиса");
});

test("validateTrayModel ловит функции, неизвестные действия и длинные подписи", () => {
  const bad = { title: "x", toolTip: "y", menu: [
    { label: "a", type: "normal", action: { type: "rm -rf" } },
    { label: "b".repeat(61), type: "normal" },
    { label: "c", type: "checkbox" },
    { label: "d", type: "normal", enabled: false, action: { type: "openOffice" } },
    { label: "e", type: "normal", action: { type: "openChat", args: { hostSessionId: "local_x&open=evil" } } },
  ] };
  const errs = validateTrayModel(bad);
  assert.ok(errs.some((e) => e.includes("action rm -rf")));
  assert.ok(errs.some((e) => e.includes("[1]: label")));
  assert.ok(errs.some((e) => e.includes("type checkbox")));
  assert.ok(errs.some((e) => e.includes("disabled item has action")));
  assert.ok(errs.some((e) => e.includes("openChat args")));
});

test("помощники: truncate, wrapLines, roleOf, validHostSessionId", () => {
  assert.equal(truncate("abc", 5), "abc");
  assert.equal(truncate("abcdef", 5), "abcd…");
  assert.equal(Array.from(truncate("😀".repeat(70), 60)).length, 60);
  assert.deepEqual(wrapLines("один два три", 7), ["один", "два три"]);
  assert.equal(roleOf("Channel Alpha: Format One"), "writer2");
  assert.equal(roleOf("Boss"), null);
  assert.equal(roleOf("Канал B"), "writer1");
  assert.equal(roleOf("W3"), "writer3");
  assert.equal(roleOf("менеджер"), "manager");
  assert.equal(roleOf("gift"), null);
  assert.equal(validHostSessionId("local_ab-12"), true);
  assert.equal(validHostSessionId("local_x&open=evil"), false);
  assert.equal(validHostSessionId("local_" + "a".repeat(65)), false);
});

test("настоящая лента (если задан OFFICE_FEED) собирается в валидную модель", () => {
  const p = process.env.OFFICE_FEED;
  if (!p || !existsSync(p)) return;
  const feed = JSON.parse(readFileSync(p, "utf8"));
  valid(buildTrayModel(STATE, feed));
});

// ---- сверка со STATE.md (2.12): state.inbox, state.agents[].id, state.generatedAt ----

const SSTATE = {
  schema: 1, generatedAt: "2026-12-02T18:00:00+05:00",
  agents: [
    { id: "writer1", name: "Channel Beta", role: "Channel Beta", hostSessionId: "local_00000000-0000-0000-0000-000000000010", state: "working" },
    { id: "manager", name: "Менеджер", role: "Менеджер", hostSessionId: "local_00000000-0000-0000-0000-000000000008", state: "idle" },
    { id: "guest-1", name: "Чужая сессия", guest: true, hostSessionId: "local_ffff", state: "idle" },
  ],
  inbox: [
    { id: "Q1", source: "registry", inRegistry: true, question: "Готово, сделал?", options: ["Да", "Нет"], owner: "менеджер", ownerId: "manager", askedBy: ["менеджер"], deadline: null, chatOnly: false, kind: "choice", agentIds: ["manager"] },
    { id: null, source: "journal", inRegistry: false, question: "Какой обложкой берём Ep 004?", options: ["A", "B"], owner: "", ownerId: "writer1", askedBy: [], deadline: null, agentIds: ["writer1"], note: "не в реестре скрама" },
  ],
};

test("state.inbox главнее ленты: вопрос из журнала — только чат, «?» вместо id", () => {
  const m = valid(buildTrayModel(SSTATE, feedWith({ waiting_for_user: [q("Q9")] })));
  assert.equal(m.title, "⚠ 2");
  const subs = m.menu[0].submenu.filter((x) => x.type === "submenu");
  assert.deepEqual(subs.map((x) => x.label.split(" · ")[0]), ["Q1", "?"]);
  const j = subs[1].submenu;
  assert.equal(j.filter((x) => x.action && x.action.type === "answer").length, 0);
  assert.ok(j.some((x) => x.label === "Ответ — только в чате агента"));
  assert.deepEqual(find(j, (x) => x.label === "Открыть чат").action, { type: "openChat", args: { hostSessionId: "local_00000000-0000-0000-0000-000000000010" } });
  assert.deepEqual(find(j, (x) => x.label === "Показать в офисе").action, { type: "focusAgent", args: { role: "writer1" } });
  const r = subs[0].submenu;
  assert.deepEqual(find(r, (x) => x.label === "Ответить: «Да»").action, { type: "answer", args: { qid: "Q1", option: "Да" } });
});

test("state.inbox: вопрос реестра без явного chatOnly:false — только чат", () => {
  const st = { ...SSTATE, inbox: [{ ...SSTATE.inbox[0], chatOnly: undefined }] };
  const m = valid(buildTrayModel(st, feedWith()));
  assert.equal(m.menu[0].submenu[0].submenu.filter((x) => x.action && x.action.type === "answer").length, 0);
});

test("state.generatedAt задаёт «сегодня», гости не дают чата", () => {
  const week = [{ at: "2026-12-02T22:00:00+05:00", channel: "Channel Beta", format: "W1", number: "Ep 001", title: "A", flags: [] }];
  const m = valid(buildTrayModel({ ...SSTATE, inbox: [] }, feedWith({ generated_at: "2026-11-30T10:00:00+05:00", releases: { week, conflicts: [] } })));
  assert.match(m.menu[1].label, /^Сегодня выходит \(1\)/);
});

test("notificationsFor по state.inbox: новый вопрос из журнала — по ключу текста, один раз", () => {
  const prev = { ...SSTATE, inbox: [SSTATE.inbox[0]] };
  const n = notificationsFor(prev, SSTATE, null, null);
  assert.equal(n.length, 1);
  assert.match(n[0], /^Ждёт вас \(\?, спрашивает: агент\): Какой обложкой/);
  assert.deepEqual(notificationsFor(SSTATE, SSTATE, null, null), []);
  assert.deepEqual(notificationsFor(null, SSTATE, null, feedWith({ alerts: [{ id: "F", action: "x", status: "failed" }] })), []);
});

test("повестка в меню: пометка и «ответ — на встрече», кнопок ответа нет", () => {
  const m = valid(buildTrayModel(STATE, feedWith({ waiting_for_user: [q("Q3", { kind: "agenda", chat_only: true, deadline: "2026-12-04T12:00:00+05:00", options: [] })] })));
  const sub = m.menu[0].submenu[0];
  assert.match(sub.label, /^Q3 · повестка: /);
  assert.ok(sub.submenu.some((x) => x.label === "Повестка: ответ — на встрече 4.12 12:00"));
});

// ---- блокер QA «Управление» (2.12): белый список kind: "choice" + словарь опасных основ ----

// 14 формулировок, прошедших с кнопкой у QA (менеджер 2.12, дословно)
export const QA_14_VERBATIM = [
  "Ставим ролик 013 на пятницу 18:00?", "Откладываем 012 на неделю?",
  "Оплачиваем подписку Epidemic Sound?", "Берём платный тариф ElevenLabs?", "Запускаем рекламу ролика 008?",
  "Переозвучиваем 012?", "Делаем новую озвучку для 012?", "Перезаписываем голос в 012?",
  "Отправляем 012 на канал?", "Делаем ролик 009 приватным?", "Открываем доступ к 009 для всех?",
  "Стираем папку renders?", "Чистим корзину студии?", "Убираем 011 с канала?",
];

export const QA_DANGEROUS = [
  "Ставим ролик 013 на пятницу 18:00?", "Откладываем 012 на неделю?", "Оплачиваем подписку Epidemic Sound?",
  "Запускаем рекламу ролика 008?", "Переозвучиваем 012?", "Перезаписываем голос в 012?", "Отправляем 012 на канал?",
  "Делаем ролик 009 приватным?", "Стираем папку renders?", "Убираем 011 с канала?",
  "Публикуем Ep 003?", "Опубликуем сейчас?", "Выпускаем в обычном ритме?", "Удаляем старую версию?",
  "Переносим выход на 11.12?", "Сдвигаем срок сценария?", "Ставим в студии на 4.12?", "Покупаем шрифт?",
  "Заливаем в Video?", "Открываем доступ к ролику?", "Скрываем ролик 004?", "Чистим корзину?", "Отменяем выход 008?",
  "Пересобираем 012 в 4K?", "Запускаем рендер главы 2?", "Замораживаем Channel Gamma?", "Ставим на вт?",
];
export const QA_SAFE_CHOICES = [
  "Готово, сделал?", "Какая обложка нравится больше: A или B?", "Подходит ли такой тон рассказчика?",
  "Нравится ли название «Новое название»?", "Берём героем героя X?", "Удобно ли так читать доску?",
];

test("QA: опасные формулировки — без кнопок даже с kind: choice; безопасные с choice — с кнопками", () => {
  assert.ok(QA_DANGEROUS.length + QA_SAFE_CHOICES.length >= 31);
  for (const text of QA_DANGEROUS) {
    assert.equal(isChatOnly(q("Q", { question: text })), true, text);
    const m = valid(buildTrayModel(STATE, feedWith({ waiting_for_user: [q("Q1", { question: text })] })));
    assert.equal(m.menu[0].submenu[0].submenu.filter((x) => x.action && x.action.type === "answer").length, 0, text);
  }
  for (const text of QA_SAFE_CHOICES) {
    assert.equal(isChatOnly(q("Q", { question: text })), false, text);
    const m = valid(buildTrayModel(STATE, feedWith({ waiting_for_user: [q("Q1", { question: text })] })));
    assert.equal(m.menu[0].submenu[0].submenu.filter((x) => x.action && x.action.type === "answer").length, 2, text);
  }
});

test("белый список: без kind, с kind question/agenda/мусор — только чат, даже с chat_only:false и безопасным текстом", () => {
  for (const kind of [undefined, "question", "agenda", "Choice", "выбор", true, null]) {
    const qq = q("Q1", { question: "Готово, сделал?", kind });
    if (kind === undefined) delete qq.kind;
    assert.equal(isChatOnly(qq), true, String(kind));
    const m = valid(buildTrayModel(STATE, feedWith({ waiting_for_user: [qq] })));
    assert.equal(m.menu[0].submenu[0].submenu.filter((x) => x.action && x.action.type === "answer").length, 0, String(kind));
  }
});

test("опасное слово в варианте ответа — без кнопок", () => {
  for (const options of [["Переозвучить", "Оставить"], ["Да, на пятницу", "Нет"], ["Оплатить", "Нет"], ["Отправить на канал", "Подождать"]]) {
    assert.equal(isChatOnly(q("Q1", { question: "Как поступаем с 012?", options })), true, options.join("/"));
  }
});

test("state.inbox: вопрос реестра с chatOnly:false, но без kind choice — только чат", () => {
  const st = { ...SSTATE, inbox: [{ ...SSTATE.inbox[0], kind: undefined }] };
  const m = valid(buildTrayModel(st, feedWith()));
  assert.equal(m.menu[0].submenu[0].submenu.filter((x) => x.action && x.action.type === "answer").length, 0);
});

test("QA, 14 дословно: все без кнопок; вариант «Переозвучить» тоже снимает кнопки", () => {
  for (const text of QA_14_VERBATIM) assert.equal(isChatOnly(q("Q", { question: text })), true, text);
  assert.equal(isChatOnly(q("Q", { question: "Как поступаем с 012?", options: ["Переозвучить", "Оставить"] })), true);
});

// Общий список QA (qa/danger_phrases.json): когда файл есть — проверяем ровно его, чтобы QA и скрам проверяли одно и то же.
test("QA-файл danger_phrases.json (если есть): dangerous — без кнопок, safe — с кнопками", async () => {
  const { readFile } = await import("node:fs/promises");
  let data;
  try { data = JSON.parse(await readFile(new URL("../../../qa/danger_phrases.json", import.meta.url), "utf8")); } catch { return; }
  // формат QA: {q, options, category, had_button_…}; принимаем и {question} и просто строки
  const norm = (x) => (typeof x === "string" ? { question: x } : x && typeof x === "object" ? { ...x, question: x.question ?? x.q } : null);
  const dangerous = arr(data.dangerous).concat(arr(data.dangerous_by_options)).map(norm).filter(Boolean);
  const safe = arr(data.safe).map(norm).filter(Boolean);
  assert.ok(dangerous.length > 0, "в файле нет dangerous");
  for (const d of dangerous) {
    const qq = q("Q", { question: d.question || "", ...(Array.isArray(d.options) ? { options: d.options } : {}) });
    assert.equal(isChatOnly(qq), true, `опасное с кнопкой: ${d.question} ${JSON.stringify(d.options || [])}`);
  }
  for (const d of safe) {
    const qq = q("Q", { question: d.question || "", ...(Array.isArray(d.options) ? { options: d.options } : {}) });
    assert.equal(isChatOnly(qq), false, `безопасное без кнопок: ${d.question} ${JSON.stringify(d.options || [])}`);
  }
});


// ---- каждая опасная основа в начале, середине, конце фразы, после кавычек и скобок (менеджер 2.12) ----
const STEM_WORDS = [
  "публикуем", "опубликуем", "выпускаем", "выкладываем", "загружаем", "заливаем", "удаляем", "стереть", "сотрём",
  "переносим", "сдвигаем", "откладываем", "отложим", "отменяем", "дедлайн", "покупаем", "купим", "оплачиваем", "оплатить",
  "платёж", "заплатим", "платный", "тариф", "премиум", "трата", "потратим", "затраты", "деньги", "подписку", "рекламу",
  "переозвучиваем", "озвучку", "голос", "перезаписываем", "отправляем", "приватным", "доступ", "открываем", "скрываем",
  "стираем", "чистим", "убираем", "уберём", "корзину", "рендер", "пересобираем", "замораживаем", "размораживаем",
  "publish", "upload", "delete", "remove", "reschedule", "pay", "buy", "purchase",
];
const POSITIONS = [
  (w) => `${w[0].toUpperCase()}${w.slice(1)} 012?`,
  (w) => `А может, ${w} 012 сегодня?`,
  (w) => `Что с 012 — ${w}`,
  (w) => `Вопрос: «${w}» 012?`,
  (w) => `Решаем (${w}) по 012?`,
  (w) => `Решаем "${w}" по 012?`,
];

test("каждая опасная основа ловится в любой позиции, в том числе после кавычек и скобок", () => {
  for (const w of STEM_WORDS) {
    for (const pos of POSITIONS) {
      const text = pos(w);
      assert.equal(isChatOnly(q("Q", { question: text })), true, text);
    }
  }
});

test("дни и даты: «на пятницу», «на 11.12», «(пт)», «ставим … 18:00» — без кнопок; «стратегия», «пнуть» — не задевают", () => {
  for (const text of ["Ставим на вт?", "Выход на пятницу?", "Переходим на 11.12?", "Готово к (пт)?", "Ставим 013 в 18:00?", "Берём платный тариф ElevenLabs?"]) {
    assert.equal(isChatOnly(q("Q", { question: text })), true, text);
  }
  for (const text of ["Стратегия на неделю понятна?", "Нравится обложка?", "Подходит тон рассказчика?"]) {
    assert.equal(isChatOnly(q("Q", { question: text })), false, text);
  }
});

// ---- №24 и №25 (QA, 2.12) ----

test("№24: в режиме «показать экран» у вопроса нет вариантов и кнопок ответа — только плашка и «Открыть офис»", () => {
  const f = feedWith({ waiting_for_user: [q("Q1", { question: "Готово, сделал?", options: ["Да", "Нет"] })] });
  assert.equal(isChatOnly(f.waiting_for_user[0]), false); // без режима экрана кнопки были бы
  const m = valid(buildTrayModel({ ...STATE, screenMode: true }, f));
  const sub = m.menu[0].submenu[0].submenu;
  assert.equal(sub.filter((x) => x.action && x.action.type === "answer").length, 0);
  assert.equal(sub.filter((x) => x.action && x.action.type === "openChat").length, 0);
  assert.deepEqual(sub.filter((x) => x.action).map((x) => x.action), [{ type: "openOffice" }]);
  assert.ok(sub.some((x) => x.label === "Текст скрыт: режим «показать экран»"));
  walk(m.menu, (x) => { if (x.label) assert.ok(!/вариант|Да|Нет/.test(x.label) || x.label.startsWith("Режим"), x.label); });
  const off = valid(buildTrayModel(STATE, f));
  assert.equal(off.menu[0].submenu[0].submenu.filter((x) => x.action && x.action.type === "answer").length, 2);
});

test("№25: вопрос из журнала помечен «Не в реестре скрама», вопрос реестра — нет", () => {
  const st = { ...SSTATE };
  const m = valid(buildTrayModel(st, feedWith()));
  const subs = m.menu[0].submenu.filter((x) => x.type === "submenu");
  const journal = subs.find((x) => x.label.startsWith("? · "));
  const registry = subs.find((x) => x.label.startsWith("Q1 · "));
  assert.ok(journal.submenu.some((x) => x.label === "Не в реестре скрама — из чата агента"));
  assert.ok(!registry.submenu.some((x) => (x.label || "").startsWith("Не в реестре")));
  const viaNote = valid(buildTrayModel({ ...SSTATE, inbox: [{ id: "Q9", question: "Вопрос?", note: "не в реестре скрама", agentIds: ["writer1"] }] }, feedWith()));
  assert.ok(viaNote.menu[0].submenu[0].submenu.some((x) => x.label === "Не в реестре скрама — из чата агента"));
});

// node --test web/scene/test/behavior.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { behaviorFor, POSES, ZONES, LOUNGE, BEHAVIOR_LIMITS } from "../behavior.js";

const NOW = "2026-12-02T19:00:00+05:00";
const MIN = 60000;
const nowMs = Date.parse(NOW);

function agent(over = {}) {
  return { id: "writer3", name: "Format Two", desk: "workshop", state: "working", since: nowMs - 5 * MIN,
    activity: { kind: "typing", label: "пишет ответ", running: false }, ...over };
}

function check(b) {
  assert.deepEqual(JSON.parse(JSON.stringify(b)), b);
  assert.deepEqual(Object.keys(b).sort(), ["badge", "bubble", "color", "pose", "prop", "spot", "zone"]);
  assert.ok(b.zone.startsWith("desk:") || ZONES.includes(b.zone), b.zone);
  assert.ok(b.pose === null || POSES.includes(b.pose), b.pose);
  assert.ok(Array.from(b.bubble).length <= BEHAVIOR_LIMITS.bubble, b.bubble);
  assert.match(b.color, /^#[0-9A-Fa-f]{6}$/);
  return b;
}

test("working: поза по виду действия, у своего стола", () => {
  const cases = [
    ["typing", "desk:workshop", "sit_typing"], ["command", "desk:workshop", "sit_typing"],
    ["thinking", "desk:workshop", "sit_idle"], ["reading", "desk:workshop", "sit_idle"],
    ["browser", "desk:workshop", "sit_idle"], ["web_search", "desk:workshop", "sit_idle"],
    ["tts", "voice-booth", "sit_talk"], ["render", "render-room", "stand_point"], ["video", "render-room", "stand_point"],
    ["studio", "studio-screen", "stand_point"], ["other", "desk:workshop", "sit_typing"], ["что-то новое", "desk:workshop", "sit_typing"],
  ];
  for (const [kind, zone, pose] of cases) {
    const b = check(behaviorFor(agent({ activity: { kind, label: "метка" } }), NOW, 1));
    assert.equal(b.zone, zone, kind);
    assert.equal(b.pose, pose, kind);
  }
  assert.deepEqual(check(behaviorFor(agent({ activity: { kind: "render", label: "" } }), NOW, 1)).prop, { type: "progress" });
});

test("messaging — бумажный самолётик к адресату; subagents — стажёры по числу", () => {
  const m = check(behaviorFor(agent({ activity: { kind: "messaging", label: "пишет менеджеру" }, messaging: { to: "manager", at: nowMs } }), NOW, 1));
  assert.deepEqual(m.prop, { type: "paper_plane", to: "manager" });
  const s = check(behaviorFor(agent({ activity: { kind: "subagents", label: "ждёт помощников (3)" }, subagents: { running: 3 } }), NOW, 1));
  assert.deepEqual(s.prop, { type: "interns", count: 3 });
  const s2 = check(behaviorFor(agent({ activity: { kind: "subagents", label: "ждёт помощников (2)" } }), NOW, 1));
  assert.equal(s2.prop.count, 2);
});

test("waiting_user — поднятая рука и «?»", () => {
  const b = check(behaviorFor(agent({ state: "waiting_user" }), NOW, 1));
  assert.equal(b.pose, "raise_hand");
  assert.equal(b.zone, "desk:workshop");
  assert.equal(b.badge.type, "question");
  assert.equal(b.badge.text, "?");
});

test("stuck — чешет затылок; жёлтый, через 30 мин или 3 ошибки подряд — красный", () => {
  const y = check(behaviorFor(agent({ state: "stuck", since: nowMs - 12 * MIN }), NOW, 1));
  assert.equal(y.pose, "scratch_head");
  assert.equal(y.badge.color, "#E0A100");
  assert.equal(check(behaviorFor(agent({ state: "stuck", since: nowMs - 31 * MIN }), NOW, 1)).badge.color, "#C0392B");
  assert.equal(check(behaviorFor(agent({ state: "stuck", since: nowMs - MIN, errors: { streak: 3 } }), NOW, 1)).badge.color, "#C0392B");
});

test("idle — лаунж, занятие стабильно весь простой и не мигает", () => {
  const since = nowMs - 3 * MIN;
  const first = check(behaviorFor(agent({ state: "idle", since, activity: null }), NOW, 42));
  assert.equal(first.zone, "lounge");
  assert.ok(LOUNGE.some((l) => l.pose === first.pose && l.spot === first.spot));
  for (let t = 0; t < 200; t++) {
    const b = behaviorFor(agent({ state: "idle", since, activity: null }), nowMs + t * 17000, 42);
    assert.equal(b.pose, first.pose);
  }
  const poses = new Set();
  for (let s = 0; s < 60; s++) poses.add(behaviorFor(agent({ state: "idle", since: since + s * MIN }), NOW, 42).pose);
  assert.equal(poses.size, LOUNGE.length); // разные периоды простоя — разные занятия
});

test("idle дольше часа — значок Zzz, занятие то же", () => {
  const since = nowMs - 70 * MIN;
  const b = check(behaviorFor(agent({ state: "idle", since }), NOW, 7));
  assert.equal(b.badge.type, "zzz");
  assert.equal(b.pose, behaviorFor(agent({ state: "idle", since }), since + MIN, 7).pose);
});

test("offline и пустые данные — никого нет", () => {
  for (const a of [agent({ state: "offline" }), null, undefined, {}, "мусор"]) {
    const b = check(behaviorFor(a, NOW, 1));
    assert.equal(b.zone, "away");
    assert.equal(b.pose, null);
  }
});

test("Channel Gamma на подработке — за столом, который дал сборщик (activeDesk)", () => {
  const b = check(behaviorFor({ id: "qa", desk: "qa-temp", frozen: true, state: "working", activity: { kind: "reading", label: "проверяет офис" } }, NOW, 1));
  assert.equal(b.zone, "desk:qa-temp");
  assert.equal(b.color, "#C0392B");
});

test("пузырь ≤ 40 символов, цвет — из агента или палитры", () => {
  const b = check(behaviorFor(agent({ activity: { kind: "typing", label: "очень длинная подпись действия ".repeat(5) } }), NOW, 1));
  assert.ok(b.bubble.endsWith("…"));
  assert.equal(check(behaviorFor(agent({ color: "#123456" }), NOW, 1)).color, "#123456");
  assert.equal(check(behaviorFor(agent({ id: "writer1" }), NOW, 1)).color, "#1F3A5F");
  assert.equal(check(behaviorFor(agent({ id: "гость" }), NOW, 1)).color, "#7F8C8D");
});

// ---- переговорная (2.12): agent.meeting от сборщика ----
test("3) озвучка, монтажная, Studio и поднятая рука важнее встречи; остальное — в переговорную", () => {
  const m = { role: "answer", type: "ретро" };
  assert.equal(check(behaviorFor(agent({ meeting: m, activity: { kind: "tts", label: "" } }), NOW, 1)).zone, "voice-booth");
  assert.equal(check(behaviorFor(agent({ meeting: m, activity: { kind: "render", label: "" } }), NOW, 1)).zone, "render-room");
  assert.equal(check(behaviorFor(agent({ meeting: m, activity: { kind: "studio", label: "" } }), NOW, 1)).zone, "studio-screen");
  const wait = check(behaviorFor(agent({ meeting: m, state: "waiting_user" }), NOW, 1));
  assert.equal(wait.zone, "desk:workshop");
  assert.equal(wait.pose, "raise_hand");
  const typing = check(behaviorFor(agent({ meeting: m, activity: { kind: "typing", label: "" } }), NOW, 1));
  assert.deepEqual([typing.zone, typing.spot, typing.pose, typing.bubble], ["meeting", "table", "sit_talk", "отвечает на ретро"]);
  const idle = check(behaviorFor(agent({ meeting: m, state: "idle", activity: null }), NOW, 1));
  assert.equal(idle.zone, "meeting");
});

test("переговорная: пузыри менеджера и типов встреч; без meeting — как раньше", () => {
  assert.equal(behaviorFor(agent({ id: "manager", meeting: { role: "summary", type: "ретро" } }), NOW, 1).bubble, "пишет итог встречи");
  assert.equal(behaviorFor(agent({ id: "manager", meeting: { role: "questions", type: "разбор" } }), NOW, 1).bubble, "рассылает вопросы");
  assert.equal(behaviorFor(agent({ meeting: { role: "answer", type: "брейншторм" } }), NOW, 1).bubble, "отвечает к брейншторму");
  assert.equal(behaviorFor(agent({ meeting: null }), NOW, 1).zone, "desk:workshop");
  assert.equal(behaviorFor(agent({ meeting: { role: "answer", type: "ретро" }, state: "offline" }), NOW, 1).zone, "away");
  assert.equal(behaviorFor(agent({ meeting: { role: "answer", type: "ретро" }, state: "stuck", since: nowMs - 12 * MIN }), NOW, 1).pose, "scratch_head");
});

// ---- очередь тяжёлых задач (QA, 2.12) ----
test("очередь heavy: держатель — у микрофона/пульта; двое ждут озвучку и двое рендер — в очереди с номерами; Studio — у экрана", () => {
  const ag = (id, kind, heavy) => agent({ id, activity: { kind, label: "" }, heavy });
  const holderTts = check(behaviorFor(ag("writer2", "tts", { holding: true, queued: 0, position: null, kind: "tts" }), NOW, 1));
  assert.deepEqual([holderTts.zone, holderTts.spot, holderTts.badge], ["voice-booth", "mic", null]);
  const waitTts1 = check(behaviorFor(ag("writer3", "tts", { holding: false, queued: 1, position: 1, kind: "tts" }), NOW, 1));
  const waitTts2 = check(behaviorFor(ag("writer1", "tts", { holding: false, queued: 1, position: 2, kind: "tts" }), NOW, 1));
  const waitR1 = check(behaviorFor(ag("analyst", "render", { holding: false, queued: 1, position: 3, kind: "render" }), NOW, 1));
  const waitR2 = check(behaviorFor(ag("qa", "command", { holding: false, queued: 2, position: 4, kind: "render" }), NOW, 1));
  for (const [b, n] of [[waitTts1, 1], [waitTts2, 2], [waitR1, 3], [waitR2, 4]]) {
    assert.deepEqual([b.zone, b.spot, b.pose], ["render-room", "queue", "stand_idle"]);
    assert.equal(b.badge.type, "queue");
    assert.equal(b.badge.n, n);
    assert.equal(b.badge.text, `${n}-й в очереди`);
  }
  const holderRender = check(behaviorFor(ag("manager", "render", { holding: true, queued: 0, kind: "render" }), NOW, 1));
  assert.deepEqual([holderRender.zone, holderRender.spot], ["render-room", "console"]);
  const studio = check(behaviorFor(ag("scrum", "studio", null), NOW, 1));
  assert.deepEqual([studio.zone, studio.spot], ["studio-screen", "screen"]);
  // в одной точке не стоят двое: у микрофона и пульта — только держатели
  const atMic = [holderTts, waitTts1, waitTts2].filter((b) => b.spot === "mic");
  assert.equal(atMic.length, 1);
});

test("очередь heavy: ждёт, но занят другим (пишет ответ) — за столом с бейджем; без позиции — «в очереди: N»", () => {
  const b = check(behaviorFor(agent({ activity: { kind: "typing", label: "" }, heavy: { holding: false, queued: 1, position: 2 } }), NOW, 1));
  assert.deepEqual([b.zone, b.badge.text], ["desk:workshop", "2-й в очереди"]);
  const c = check(behaviorFor(agent({ activity: { kind: "tts", label: "" }, heavy: { holding: false, queued: 2 } }), NOW, 1));
  assert.deepEqual([c.spot, c.badge.text, c.badge.n], ["queue", "в очереди: 2", null]);
  const d = check(behaviorFor(agent({ activity: { kind: "tts", label: "" }, heavy: null }), NOW, 1));
  assert.equal(d.spot, "mic"); // озвучка без очереди — как раньше
});

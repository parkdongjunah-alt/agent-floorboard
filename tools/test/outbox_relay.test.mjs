// node --test tools/test/outbox_relay.test.mjs — во временных папках, настоящий outbox не трогает
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { relay, decide, checkRecord, messageFor, dedupKey } from "../outbox_relay.mjs";
import { configureLocale } from "../../web/data/locale.js";
configureLocale({ utcOffsetH: 5 }); // тестовые данные — в поясе UTC+5 (вымышленный город, без координат)

const NOW = Date.parse("2026-12-02T19:00:00+05:00");
const FEED = { generated_at: "2026-12-02T18:55:00+05:00", waiting_for_user: [
  { id: "Q1", question: "«Готово, сделал?»", owner: "менеджер", asked_by: ["менеджер"], options: ["Готово, сделал", "Не сейчас"], chat_only: false, kind: "choice", status: "waiting" },
  { id: "Q2", question: "«Публикуем Ep 003?»", owner: "менеджер", options: ["Да", "Нет"], chat_only: false, kind: "choice", status: "waiting" },
  { id: "Q5", question: "«Готово?»", owner: "менеджер", options: ["Да", "Нет"], chat_only: false, status: "waiting" },
  { id: "Q3", question: "«Брейншторм в пятницу»", owner: "менеджер", options: [], chat_only: true, status: "waiting" },
  { id: "Q4", question: "«Уже ответили»", owner: "W3", options: ["Да"], chat_only: false, kind: "choice", status: "answered" },
] };

let n = 0;
function rec(type, args, over = {}) {
  n++;
  const id = `${String(n).padStart(8, "0")}-aaaa-4bbb-8ccc-${String(n).padStart(12, "0")}`;
  return { schema: 1, id, createdAt: new Date(NOW - 30000 + n * 1000).toISOString(), from: "office", marker: "из офиса",
    source: "tray", dryRun: false, type, args, ...over };
}
const fname = (r, i = 0) => `20261202-185${i}00-000-${r.type}-${r.id.slice(0, 8)}.json`;

test("белый список: answer только по ленте, chat_only:false, без опасных слов, вариантом", () => {
  assert.equal(checkRecord(rec("answer", { qid: "Q1", option: "Не сейчас" }), FEED, NOW).ok, true);
  const bad = [
    [rec("answer", { qid: "Q2", option: "Да" }), /опасное/],
    [rec("answer", { qid: "Q3", option: "Да" }), /только в чате/],
    [rec("answer", { qid: "Q4", option: "Да" }), /уже не ждёт/],
    [rec("answer", { qid: "Q9", option: "Да" }), /нет в ленте/],
    [rec("answer", { qid: "Q1", option: "Удалить всё" }), /нет варианта/],
    [rec("answer", { qid: "Q1", option: "Не сейчас", extra: 1 }), /ровно qid и option/],
    [rec("openChat", { hostSessionId: "local_x" }), /не в белом списке/],
    [rec("publish", {}), /не в белом списке/],
    [rec("focusAgent", { role: "hacker" }), /неизвестный агент/],
    [rec("toggleScreenMode", { x: 1 }), /нет аргументов/],
    [rec("answer", { qid: "Q1", option: "Не сейчас" }, { from: "web" }), /не из офиса/],
    [rec("answer", { qid: "Q1", option: "Не сейчас" }, { dryRun: true }), /dryRun/],
    [rec("answer", { qid: "Q1", option: "Не сейчас" }, { createdAt: "2026-11-30T10:00:00Z" }), /старше суток/],
    [rec("answer", { qid: "Q1", option: "Не сейчас" }, { createdAt: "2026-12-03T10:00:00Z" }), /в будущем/],
    [rec("answer", { qid: "Q1", option: "Не сейчас" }, { schema: 2 }), /schema/],
  ];
  for (const [r, re] of bad) {
    const c = checkRecord(r, FEED, NOW);
    assert.equal(c.ok, false, JSON.stringify(r.args));
    assert.match(c.reason, re);
  }
  assert.match(checkRecord(rec("answer", { qid: "Q1", option: "Не сейчас" }), null, NOW).reason, /лента скрама недоступна/);
  assert.equal(checkRecord(rec("focusAgent", { role: "writer3" }), FEED, NOW).kind, "ui");
  assert.equal(checkRecord(rec("toggleScreenMode", {}), FEED, NOW).kind, "ui");
});

test("текст для менеджера: дословно вопрос и вариант, время по местному времени", () => {
  const r = rec("answer", { qid: "Q1", option: "Готово, сделал" }, { createdAt: "2026-12-02T13:55:00Z" });
  assert.equal(messageFor(r, FEED.waiting_for_user[0]),
    "Ответ пользователя из офиса на Q1 («Готово, сделал?»): «Готово, сделал» (кнопка, 18:55). Ждёт ответа: менеджер.");
});

test("дубль за 60 с отбрасывается, через 61 с — нет; между проходами тоже", () => {
  const a = rec("answer", { qid: "Q1", option: "Не сейчас" });
  const b = { ...rec("answer", { qid: "Q1", option: "Не сейчас" }), createdAt: new Date(Date.parse(a.createdAt) + 30000).toISOString() };
  const c = { ...rec("answer", { qid: "Q1", option: "Не сейчас" }), createdAt: new Date(Date.parse(a.createdAt) + 91000).toISOString() };
  const r1 = decide([{ name: "a", rec: a }, { name: "b", rec: b }, { name: "c", rec: c }], FEED, NOW + 60000);
  assert.deepEqual(r1.decisions.map((d) => d.to), ["ready", "rejected", "rejected"]);
  assert.match(r1.decisions[1].reason, /дубль/);
  assert.match(r1.decisions[2].reason, /уже отвечено/); // через 91 с тот же ответ — один ответ на вопрос
  const r2 = decide([{ name: "b2", rec: b }], FEED, NOW + 600000, r1.seen);
  assert.equal(r2.decisions[0].to, "rejected");
  assert.equal(dedupKey(a), "answer|option=Не сейчас&qid=Q1");
});

test("проход по папке: ready, done, rejected с причиной; служебное не трогает", { skip: process.platform === "win32" && "symlink на Windows требует прав администратора" }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "relay-"));
  const outbox = path.join(dir, "outbox");
  await fs.mkdir(outbox);
  const feedPath = path.join(dir, "feed.json");
  await fs.writeFile(feedPath, JSON.stringify(FEED));
  const ok = rec("answer", { qid: "Q1", option: "Готово, сделал" });
  const ui = rec("focusAgent", { role: "writer1" });
  const danger = rec("answer", { qid: "Q2", option: "Да" });
  for (const [r, i] of [[ok, 1], [ui, 2], [danger, 3]]) await fs.writeFile(path.join(outbox, fname(r, i)), JSON.stringify(r));
  await fs.writeFile(path.join(outbox, "оборванный.json"), "{не json");
  await fs.writeFile(path.join(outbox, ".20261202-185900-000-answer-deadbeef.json.tmp"), "{}");
  await fs.symlink("/etc/hosts", path.join(outbox, "20261202-185900-000-answer-0000beef.json"));

  const dry = await relay({ outboxDir: outbox, feedPath, nowMs: NOW, dryRun: true });
  assert.equal(dry.ready, 1);
  assert.ok((await fs.readdir(outbox)).includes(fname(ok, 1)), "в пробном проходе ничего не двигается");

  const res = await relay({ outboxDir: outbox, feedPath, nowMs: NOW });
  assert.deepEqual([res.ready, res.done, res.rejected, res.skipped], [1, 1, 2, 1]);
  const ready = JSON.parse(await fs.readFile(path.join(outbox, "ready", fname(ok, 1)), "utf8"));
  assert.match(ready.text, /^Ответ пользователя из офиса на Q1 \(«Готово, сделал\?»\): «Готово, сделал» \(кнопка, \d\d:\d\d\)\./);
  assert.equal(ready.to, "manager");
  const done = await fs.readdir(path.join(outbox, "done"));
  assert.deepEqual(done.sort(), [fname(ok, 1), fname(ui, 2)].sort());
  const rej = await fs.readdir(path.join(outbox, "rejected"));
  assert.ok(rej.includes(fname(danger, 3)) && rej.includes(fname(danger, 3).replace(".json", ".reason.txt")));
  assert.match(await fs.readFile(path.join(outbox, "rejected", fname(danger, 3).replace(".json", ".reason.txt")), "utf8"), /опасное/);
  assert.ok(rej.includes("оборванный.json"));
  const left = await fs.readdir(outbox);
  assert.ok(left.includes(".20261202-185900-000-answer-deadbeef.json.tmp"), ".tmp не трогаем");
  assert.ok(left.includes("20261202-185900-000-answer-0000beef.json"), "ссылку не трогаем");
  assert.equal((await fs.stat(path.join(outbox, "ready", fname(ok, 1)))).mode & 0o777, 0o600);

  // повторная записка того же ответа через 20 с — дубль, даже в следующем проходе
  const again = { ...rec("answer", { qid: "Q1", option: "Готово, сделал" }), createdAt: new Date(Date.parse(ok.createdAt) + 20000).toISOString() };
  await fs.writeFile(path.join(outbox, fname(again, 4)), JSON.stringify(again));
  const res2 = await relay({ outboxDir: outbox, feedPath, nowMs: NOW + 5 * 60000 });
  assert.equal(res2.rejected, 1);
  await fs.rm(dir, { recursive: true, force: true });
});

test("нет папки outbox — пустой итог, без ошибки", async () => {
  const r = await relay({ outboxDir: path.join(os.tmpdir(), "нет-такой-папки-" + Date.now()), feedPath: "/нет", nowMs: NOW });
  assert.deepEqual([r.ready, r.done, r.rejected], [0, 0, 0]);
});

test("белый список: вопрос без пометки «выбор» — отказ, даже если chat_only:false", () => {
  const c = checkRecord(rec("answer", { qid: "Q5", option: "Да" }), FEED, NOW);
  assert.equal(c.ok, false);
  assert.match(c.reason, /нет пометки «выбор»/);
});

test("один ответ на вопрос: второй (тот же или противоречащий) — «уже отвечено, менять — в чате», и между проходами", async () => {
  const first = rec("answer", { qid: "Q1", option: "Готово, сделал" });
  const contra = { ...rec("answer", { qid: "Q1", option: "Не сейчас" }), createdAt: new Date(Date.parse(first.createdAt) + 5 * 60000).toISOString() };
  const r1 = decide([{ name: "1", rec: first }, { name: "2", rec: contra }], FEED, NOW + 10 * 60000);
  assert.deepEqual(r1.decisions.map((d) => d.to), ["ready", "rejected"]);
  assert.match(r1.decisions[1].reason, /^уже отвечено \(«Готово, сделал»\), менять — в чате$/);
  const r2 = decide([{ name: "3", rec: { ...contra, id: "99999999-aaaa-4bbb-8ccc-999999999999" } }], FEED, NOW + 10 * 60000, r1.seen, r1.answered);
  assert.equal(r2.decisions[0].to, "rejected");
  assert.match(r2.decisions[0].reason, /уже отвечено/);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "relay2-"));
  const outbox = path.join(dir, "outbox");
  await fs.mkdir(outbox);
  const feedPath = path.join(dir, "feed.json");
  await fs.writeFile(feedPath, JSON.stringify(FEED));
  await fs.writeFile(path.join(outbox, fname(first, 1)), JSON.stringify(first));
  assert.equal((await relay({ outboxDir: outbox, feedPath, nowMs: NOW })).ready, 1);
  await fs.writeFile(path.join(outbox, fname(contra, 2)), JSON.stringify(contra));
  const res = await relay({ outboxDir: outbox, feedPath, nowMs: NOW + 10 * 60000 });
  assert.equal(res.rejected, 1);
  assert.match(res.decisions[0].reason, /уже отвечено/);
  const st = JSON.parse(await fs.readFile(path.join(outbox, ".relay-state.json"), "utf8"));
  assert.equal(st.answered.Q1.option, "Готово, сделал");
  await fs.rm(dir, { recursive: true, force: true });
});


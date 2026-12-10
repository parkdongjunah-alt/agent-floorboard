#!/usr/bin/env node
// Пересыльщик действий из офиса — ТЗ п. 12.11 («исходящие записки»). Автор — скрам-мастер, 2.12.2026.
//
// Что делает: читает ~/office-agents/outbox/*.json (формат пишет server/actions.mjs, schema 1),
// проверяет каждую записку и раскладывает:
//   outbox/ready/<имя>.json    — готовый текст сообщения для менеджера (только для answer);
//   outbox/done/<имя>.json     — обработанная записка (answer после ready; focusAgent/toggleScreenMode — сразу:
//                                 это только интерфейс офиса, агентам ничего передавать не нужно);
//   outbox/rejected/<имя>.json — отклонённая записка + <имя>.reason.txt с причиной.
// Ничего никуда не отправляет: сообщения агентам шлёт менеджер сам, из outbox/ready/.
//
// Белый список: answer — только на вопрос, который сейчас ждёт в ленте скрама (office-feed.json), с пометкой
// kind: "choice" и явным chat_only === false, без «опасных» слов (isChatOnly из web/ui/traymenu.js), одним из его
// вариантов и только один раз на вопрос (второй ответ — rejected «уже отвечено, менять — в чате»);
// focusAgent — только известный агент; toggleScreenMode. Всё остальное — rejected.
// Дубль: то же действие (тип + аргументы) в пределах 60 с по времени записки — rejected «дубль».
//
// Запуск:  node tools/outbox_relay.mjs [--outbox DIR] [--feed FILE] [--dry-run]
//   по умолчанию DIR = <дом>/office-agents/outbox, FILE = <дом>/.office-agents/signals/office-feed.json;
//   <дом> = $OFFICE_HOME или домашняя папка. --dry-run — только печатает решения, ничего не двигает.
// Код выхода: 0 — всё разобрано (в том числе с отказами), 1 — ошибка ввода-вывода.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isChatOnly } from "../web/ui/traymenu.js";
import { offsetMs } from "../web/data/locale.js";

export const RELAY_LIMITS = Object.freeze({ fileBytes: 8192, dupWindowMs: 60000, maxAgeMs: 24 * 3600 * 1000, futureSkewMs: 5 * 60000, questionChars: 140 });
const KNOWN_ROLES = new Set(["manager", "writer1", "writer2", "writer3", "analyst", "scrum", "qa"]);
const NAME_RE = /^[0-9]{8}-[0-9]{6}-[0-9]{3}-(answer|focusAgent|toggleScreenMode)-[0-9a-f]{8}\.json$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const QID_RE = /^Q\d{1,6}$/;
const CTRL_RE = new RegExp("[\\u0000-\\u0008\\u000b-\\u001f\\u007f\\u2028\\u2029]");
const isObj = (x) => Boolean(x) && typeof x === "object" && !Array.isArray(x);
const arr = (x) => (Array.isArray(x) ? x : []);

// ───────────────────────── чистые функции (тесты: tools/test/outbox_relay.test.mjs) ─────────────────────────

export function clip(s, n) {
  const c = Array.from(String(s ?? "").replace(/\s+/g, " ").trim());
  return c.length <= n ? c.join("") : c.slice(0, n - 1).join("").trimEnd() + "…";
}

export function hhmmLocal(iso) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const d = new Date(t + offsetMs(t));
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

/** Ключ для поиска дублей: тип + аргументы в постоянном порядке. */
export function dedupKey(rec) {
  const a = isObj(rec && rec.args) ? rec.args : {};
  return `${rec && rec.type}|${Object.keys(a).sort().map((k) => `${k}=${a[k]}`).join("&")}`;
}

/**
 * Проверка записки. Возвращает {ok:true, kind:"answer"|"ui", question?} или {ok:false, reason}.
 * feed — office-feed.json (или null), nowMs — «сейчас».
 */
export function checkRecord(rec, feed, nowMs) {
  if (!isObj(rec)) return { ok: false, reason: "не объект JSON" };
  if (rec.schema !== 1) return { ok: false, reason: "schema не 1" };
  if (typeof rec.id !== "string" || !UUID_RE.test(rec.id)) return { ok: false, reason: "id не UUID" };
  if (rec.from !== "office" || rec.marker !== "из офиса") return { ok: false, reason: "записка не из офиса" };
  if (rec.dryRun === true) return { ok: false, reason: "записка пробного режима (dryRun)" };
  const created = Date.parse(rec.createdAt);
  if (Number.isNaN(created)) return { ok: false, reason: "нет времени createdAt" };
  if (created - nowMs > RELAY_LIMITS.futureSkewMs) return { ok: false, reason: "время записки в будущем" };
  if (nowMs - created > RELAY_LIMITS.maxAgeMs) return { ok: false, reason: "записка старше суток — ответ мог устареть" };
  const a = rec.args;
  if (rec.type === "toggleScreenMode") {
    if (a !== undefined && !(isObj(a) && Object.keys(a).length === 0)) return { ok: false, reason: "у toggleScreenMode нет аргументов" };
    return { ok: true, kind: "ui" };
  }
  if (rec.type === "focusAgent") {
    if (!isObj(a) || Object.keys(a).length !== 1 || !KNOWN_ROLES.has(a.role)) return { ok: false, reason: "focusAgent: неизвестный агент" };
    return { ok: true, kind: "ui" };
  }
  if (rec.type !== "answer") return { ok: false, reason: `действие «${clip(rec.type, 20)}» не в белом списке` };
  if (!isObj(a) || Object.keys(a).sort().join(",") !== "option,qid") return { ok: false, reason: "answer: нужны ровно qid и option" };
  if (typeof a.qid !== "string" || !QID_RE.test(a.qid)) return { ok: false, reason: "answer: qid не вида Q<n>" };
  if (typeof a.option !== "string" || !a.option.trim() || Array.from(a.option).length > 300 || CTRL_RE.test(a.option)) return { ok: false, reason: "answer: плохой вариант" };
  if (!isObj(feed)) return { ok: false, reason: "лента скрама недоступна — ответ только в чате" };
  const q = arr(feed.waiting_for_user).find((x) => isObj(x) && x.id === a.qid);
  if (!q) return { ok: false, reason: `вопроса ${a.qid} нет в ленте скрама` };
  if ((q.status || "waiting") !== "waiting") return { ok: false, reason: `вопрос ${a.qid} уже не ждёт ответа` };
  // белый список (блокер QA «Управление», 2.12): кнопкой — только вопрос с явной пометкой kind: "choice"
  if (q.kind !== "choice") return { ok: false, reason: `на ${a.qid} — только в чате (нет пометки «выбор»)` };
  if (q.chat_only !== false) return { ok: false, reason: `на ${a.qid} — только в чате (chat_only)` };
  if (isChatOnly(q)) return { ok: false, reason: `на ${a.qid} — только в чате (опасное действие)` };
  if (!arr(q.options).includes(a.option)) return { ok: false, reason: `у ${a.qid} нет варианта «${clip(a.option, 40)}»` };
  return { ok: true, kind: "answer", question: q };
}

/** Готовый текст для менеджера. */
export function messageFor(rec, question) {
  const q = clip(question && question.question ? String(question.question).replace(/^«|»$/g, "") : "", RELAY_LIMITS.questionChars);
  const owner = question && question.owner ? ` Ждёт ответа: ${question.owner}.` : "";
  return `Ответ пользователя из офиса на ${rec.args.qid} («${q}»): «${rec.args.option}» (кнопка, ${hhmmLocal(rec.createdAt)}).${owner}`;
}

/**
 * Решения по пачке записок (без ввода-вывода). items: [{name, rec, parseError?}], seen: [{key, at}] — уже обработанные.
 * Возвращает {decisions: [{name, to: "ready"|"done"|"rejected", reason?, message?}], seen}.
 */
export function decide(items, feed, nowMs, seen = [], answered = {}) {
  // Один ответ на вопрос: второй (даже противоречащий) — rejected «уже отвечено, менять — в чате». Помним в .relay-state.json.
  const done = isObj(answered) ? { ...answered } : {};
  // Память о сделанных действиях держим сутки (по времени записок), не больше 500 — дубль ловится и между проходами.
  const recent = arr(seen).filter((s) => isObj(s) && typeof s.key === "string" && Number.isFinite(s.at) && nowMs - s.at <= RELAY_LIMITS.maxAgeMs).slice(-500);
  const decisions = [];
  const sorted = [...items].sort((x, y) => String(x.rec && x.rec.createdAt).localeCompare(String(y.rec && y.rec.createdAt)) || x.name.localeCompare(y.name));
  for (const it of sorted) {
    if (it.parseError) { decisions.push({ name: it.name, to: "rejected", reason: it.parseError }); continue; }
    const chk = checkRecord(it.rec, feed, nowMs);
    if (!chk.ok) { decisions.push({ name: it.name, to: "rejected", reason: chk.reason }); continue; }
    const key = dedupKey(it.rec);
    const at = Date.parse(it.rec.createdAt);
    if (recent.some((s) => s.key === key && Math.abs(at - s.at) <= RELAY_LIMITS.dupWindowMs)) {
      decisions.push({ name: it.name, to: "rejected", reason: "дубль: то же действие меньше чем за 60 с" });
      continue;
    }
    if (chk.kind === "answer") {
      const qid = it.rec.args.qid;
      if (done[qid]) {
        decisions.push({ name: it.name, to: "rejected", reason: `уже отвечено («${clip(done[qid].option, 40)}»), менять — в чате` });
        continue;
      }
      done[qid] = { option: it.rec.args.option, at, recordId: it.rec.id };
    }
    recent.push({ key, at });
    if (chk.kind === "answer") decisions.push({ name: it.name, to: "ready", message: messageFor(it.rec, chk.question), question: chk.question });
    else decisions.push({ name: it.name, to: "done", reason: "только интерфейс офиса — агентам передавать нечего" });
  }
  return { decisions, seen: recent.slice(-500), answered: done };
}

// ───────────────────────── ввод-вывод ─────────────────────────

function homeDir() {
  return process.env.OFFICE_HOME || os.homedir();
}

async function readJsonSafe(file) {
  try { return JSON.parse(await fs.readFile(file, "utf8")); } catch { return null; }
}

async function ensureDir(dir) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
}

async function moveTo(dir, src, name) {
  await ensureDir(dir);
  let dest = path.join(dir, name);
  try { await fs.access(dest); dest = path.join(dir, name.replace(/\.json$/, `-${Date.now()}.json`)); } catch { /* свободно */ }
  await fs.rename(src, dest);
  return dest;
}

async function writeExclusive(file, text) {
  let dest = file;
  try { await fs.access(dest); dest = file.replace(/\.json$/, `-${Date.now()}.json`); } catch { /* свободно */ }
  const tmp = path.join(path.dirname(dest), `.${path.basename(dest)}.tmp`);
  await fs.writeFile(tmp, text, { mode: 0o600, flag: "w" });
  await fs.rename(tmp, dest);
}

/** Один проход по outbox. Возвращает сводку {ready, done, rejected, skipped, decisions}. */
export async function relay({ outboxDir, feedPath, nowMs = Date.now(), dryRun = false } = {}) {
  const home = homeDir();
  outboxDir = outboxDir || path.join(home, "office-agents/outbox");
  feedPath = feedPath || path.join(home, ".office-agents/signals/office-feed.json");
  const statePath = path.join(outboxDir, ".relay-state.json");
  const feed = await readJsonSafe(feedPath);
  const state = (await readJsonSafe(statePath)) || { seen: [], answered: {} };

  let names = [];
  try { names = await fs.readdir(outboxDir); } catch (e) { if (e.code === "ENOENT") return { ready: 0, done: 0, rejected: 0, skipped: 0, decisions: [] }; throw e; }
  const items = [];
  let skipped = 0;
  for (const name of names) {
    if (name.startsWith(".") || !name.endsWith(".json")) continue; // .tmp, служебные, подпапки
    const file = path.join(outboxDir, name);
    const st = await fs.lstat(file);
    if (!st.isFile()) { skipped++; continue; } // ссылки и папки не трогаем
    if (!NAME_RE.test(name)) { items.push({ name, parseError: "имя файла не по формату server/actions.mjs" }); continue; }
    if (st.size > RELAY_LIMITS.fileBytes) { items.push({ name, parseError: "файл больше 8 КБ" }); continue; }
    try { items.push({ name, rec: JSON.parse(await fs.readFile(file, "utf8")) }); }
    catch { items.push({ name, parseError: "не JSON" }); }
  }

  const { decisions, seen, answered } = decide(items, feed, nowMs, state.seen, state.answered);
  const counts = { ready: 0, done: 0, rejected: 0, skipped, decisions };
  for (const d of decisions) {
    counts[d.to]++;
    if (dryRun) continue;
    const src = path.join(outboxDir, d.name);
    if (d.to === "ready") {
      const rec = items.find((i) => i.name === d.name).rec;
      const out = { schema: 1, relayedAt: new Date(nowMs).toISOString(), to: "manager", text: d.message,
        type: rec.type, qid: rec.args.qid, option: rec.args.option, owner: d.question.owner || null,
        askedBy: arr(d.question.asked_by), recordId: rec.id, createdAt: rec.createdAt, sourceFile: `done/${d.name}` };
      await ensureDir(path.join(outboxDir, "ready"));
      await writeExclusive(path.join(outboxDir, "ready", d.name), JSON.stringify(out, null, 2) + "\n");
      await moveTo(path.join(outboxDir, "done"), src, d.name);
    } else if (d.to === "done") {
      await moveTo(path.join(outboxDir, "done"), src, d.name);
    } else {
      const dest = await moveTo(path.join(outboxDir, "rejected"), src, d.name);
      await fs.writeFile(dest.replace(/\.json$/, ".reason.txt"), `${new Date(nowMs).toISOString()} ${d.reason}\n`, { mode: 0o600 });
    }
  }
  if (!dryRun) {
    await ensureDir(outboxDir);
    await fs.writeFile(statePath, JSON.stringify({ seen, answered }, null, 0) + "\n", { mode: 0o600 });
  }
  return counts;
}

// ───────────────────────── запуск из командной строки ─────────────────────────

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  relay({ outboxDir: opt("--outbox"), feedPath: opt("--feed"), dryRun: args.includes("--dry-run") })
    .then((r) => {
      for (const d of r.decisions) console.log(`${d.to.padEnd(8)} ${d.name}${d.reason ? " — " + d.reason : ""}${d.message ? "\n         " + d.message : ""}`);
      console.log(`итог: ready ${r.ready}, done ${r.done}, rejected ${r.rejected}, пропущено ${r.skipped}${args.includes("--dry-run") ? " (пробный проход, ничего не двигал)" : ""}`);
    })
    .catch((e) => { console.error("ошибка:", e && e.message ? e.message : e); process.exit(1); });
}

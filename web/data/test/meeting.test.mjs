// Переговорная (скрам-мастер, 2.12): shared.meeting по файлам встречи — только имена и время, без содержимого.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { J, CANARY, mkRoot, rmRoot, writeJournal, writeSession, writeTeam, makeCollector, agentOf, procStartOf, NO_PS } from './helpers.mjs';
import { meetingFromListing, makeExactAgent } from '../collector.js';
import { configureLocale } from "../locale.js";
configureLocale({ utcOffsetH: 5 }); // тестовые данные — в поясе UTC+5 (вымышленный город, без координат)

const MIN = 60000;
const at = (s) => Date.parse(s);
const TEAM = { agents: [
  { id: 'manager', name: 'Менеджер', shortName: 'Менеджер', aliases: ['менеджер', 'Менеджер'] },
  { id: 'writer2', name: 'Format One', shortName: 'Format One', aliases: ['W2', 'Channel Alpha: Format One'] },
  { id: 'writer3', name: 'Format Two', shortName: 'W3', aliases: ['W3'] },
  { id: 'writer1', name: 'Channel Beta', shortName: 'W1', aliases: ['W1'] },
  { id: 'analyst', name: 'Аналитик', aliases: ['аналитик'] },
] };
const exact = makeExactAgent(TEAM);
const folder = (name, files) => ({ name, files: files.map(([n, t]) => ({ name: n, mtimeMs: at(t) })) });

test('1) 09:35, рассылка, W2 ответил 3 мин назад → встреча активна, W2 пишет; W3 без файла — не ответил', () => {
  const now = at('2026-12-03T09:35:00+05:00');
  const { meeting, errors } = meetingFromListing([folder('2026-12-03 Разбор', [['Вопросы.md', '2026-12-03T09:30:00+05:00'], ['W2.md', '2026-12-03T09:32:00+05:00']])], now, exact);
  assert.equal(meeting.active, true);
  assert.equal(meeting.type, 'разбор');
  assert.deepEqual(meeting.answered, ['writer2']);
  assert.ok(meeting.writing.includes('writer2'));
  assert.ok(!meeting.answered.includes('writer3'));
  assert.equal(meeting.roles.manager, 'questions'); // рассылка свежая — менеджер в переговорной
  assert.equal(meeting.late, false);
  assert.equal(meeting.dueAt, '2026-12-03T06:00:00.000Z');
  assert.deepEqual(errors, []);
});

test('2) 11:20, W2 ответил в 09:40 → ответил, но уже не пишет; после срока — missing', () => {
  const now = at('2026-12-03T11:20:00+05:00');
  const { meeting } = meetingFromListing([folder('2026-12-03 Ретро', [['Вопросы.md', '2026-12-03T09:30:00+05:00'], ['W2.md', '2026-12-03T09:40:00+05:00'], ['W1.md', '2026-12-03T10:10:00+05:00']])], now, exact);
  assert.equal(meeting.active, true);
  assert.deepEqual(meeting.answered.sort(), ['writer1', 'writer2']);
  assert.deepEqual(meeting.writing, []);
  assert.equal(meeting.late, true);
  assert.deepEqual(meeting.missing, ['writer3', 'analyst']);
});

test('4) суббота без папки, вчерашняя папка, вне окна — встречи нет', () => {
  assert.deepEqual(meetingFromListing([], at('2026-12-05T10:00:00+05:00'), exact).meeting, { active: false });
  const yesterday = folder('2026-12-04 Статус', [['Вопросы.md', '2026-12-04T09:30:00+05:00'], ['W2.md', '2026-12-04T09:40:00+05:00']]);
  assert.deepEqual(meetingFromListing([yesterday], at('2026-12-05T10:00:00+05:00'), exact).meeting, { active: false });
  const evening = meetingFromListing([folder('2026-12-03 Ретро', [['Вопросы.md', '2026-12-03T09:30:00+05:00'], ['W2.md', '2026-12-03T19:58:00+05:00']])], at('2026-12-03T20:00:00+05:00'), exact).meeting;
  assert.equal(evening.active, false);
  const noQuestions = meetingFromListing([folder('2026-12-03 Ретро', [['W2.md', '2026-12-03T09:40:00+05:00']])], at('2026-12-03T09:45:00+05:00'), exact).meeting;
  assert.deepEqual(noQuestions, { active: false }); // нет рассылки — не встреча
});

test('5) чужие имена файлов игнорируются без ошибки; к сроку ни одного опознанного — ошибка «проверьте имена»', () => {
  const files = [['Вопросы.md', '2026-12-03T09:30:00+05:00'], ['Сюжеты W2 — тезисы менеджера.md', '2026-12-03T09:31:00+05:00'], ['ответ ИФ.md', '2026-12-03T10:00:00+05:00']];
  const early = meetingFromListing([folder('2026-12-03 Разбор', files)], at('2026-12-03T10:05:00+05:00'), exact);
  assert.deepEqual(early.meeting.answered, []); // «Сюжеты W2 — тезисы…» — не ответ W2 (только точное совпадение)
  assert.deepEqual(early.errors, []);
  const late = meetingFromListing([folder('2026-12-03 Разбор', files)], at('2026-12-03T11:05:00+05:00'), exact);
  assert.equal(late.errors.length, 1);
  assert.match(late.errors[0], /проверьте имена файлов/);
});

test('6) свежий Итог.md → менеджер «пишет итог»; итог старше 15 мин → встреча закончилась', () => {
  const base = [['Вопросы.md', '2026-12-03T09:30:00+05:00'], ['W2.md', '2026-12-03T09:40:00+05:00'], ['Итог.md', '2026-12-03T11:30:00+05:00']];
  const fresh = meetingFromListing([folder('2026-12-03 Ретро', base)], at('2026-12-03T11:35:00+05:00'), exact).meeting;
  assert.equal(fresh.active, true);
  assert.equal(fresh.roles.manager, 'summary');
  assert.ok(fresh.writing.includes('manager'));
  const done = meetingFromListing([folder('2026-12-03 Ретро', base)], at('2026-12-03T11:50:00+05:00'), exact).meeting;
  assert.equal(done.active, false);
});

test('брейншторм: своё окно 11:45–13:30 и срок 11:45; две встречи в день — берётся активная', () => {
  const brain = folder('2026-12-04 Брейншторм', [['Повестка.md', '2026-12-04T09:31:00+05:00'], ['Аналитик.md', '2026-12-04T11:40:00+05:00']]);
  const status = folder('2026-12-04 Статус', [['Вопросы.md', '2026-12-04T09:30:00+05:00'], ['Итог.md', '2026-12-04T11:00:00+05:00']]);
  const m = meetingFromListing([status, brain], at('2026-12-04T11:50:00+05:00'), exact).meeting;
  assert.equal(m.type, 'брейншторм');
  assert.equal(m.active, true);
  assert.deepEqual(m.expected, ['analyst']);
  assert.deepEqual(m.missing, []);
  assert.equal(m.dueAt, '2026-12-04T06:45:00.000Z');
  assert.ok(m.writing.includes('analyst'));
});

// ── на настоящей файловой системе: содержимое файлов встречи не открывается и в state не попадает ──

test('приватность: приманка в теле файлов встречи не попадает в state, файлы встречи только stat, агент получает meeting', async (t) => {
  const root = mkRoot(); t.after(() => rmRoot(root));
  const NOW = at('2026-12-03T09:35:00+05:00');
  writeTeam(root, [{ id: 'writer2', name: 'Format One', hostSessionId: 'local_writer2-1', aliases: ['W2'] }, { id: 'manager', name: 'Менеджер', hostSessionId: 'local_mg-1', aliases: ['менеджер'] }]);
  writeSession(root, { pid: process.pid, procStart: procStartOf(process.pid), sid: 'sif', host: 'local_writer2-1', status: 'busy', statusUpdatedAt: NOW - 1000, updatedAt: NOW - 1000, startedAt: NOW - 3600e3 });
  const j = new J('sif'); j.title('Channel Alpha: Format One'); j.text(NOW - 60e3, 'работаю'); writeJournal(root, j);
  const dir = path.join(root, '.office-agents/signals/meetings/2026-12-03 Ретро');
  fs.mkdirSync(dir, { recursive: true });
  for (const [n, body, tt] of [['Вопросы.md', 'вопросы ' + CANARY, NOW - 5 * 60e3], ['W2.md', 'ответ W2 ' + CANARY, NOW - 2 * 60e3], ['Чужое имя.md', 'другое ' + CANARY, NOW - 60e3]]) {
    const f = path.join(dir, n);
    fs.writeFileSync(f, body);
    fs.utimesSync(f, tt / 1000, tt / 1000);
  }
  const { io, col } = makeCollector(root, { ioPatch: { now: () => NOW } });
  const s = await col.cycle();
  const dump = JSON.stringify(s);
  assert.ok(!dump.includes('CANARY'), 'приманка из файлов встречи попала в state');
  assert.equal(s.shared.meeting.active, true);
  assert.deepEqual(s.shared.meeting.answered, ['writer2']);
  const opened = io.touched.filter((x) => x[0] !== 'readdir' && x[0] !== 'stat' && String(x[1]).includes('/Встречи/'));
  assert.deepEqual(opened, [], 'файлы встречи открывались не только stat: ' + JSON.stringify(opened));
  assert.deepEqual(agentOf(s, 'writer2').meeting, { role: 'answer', type: 'ретро' });
});

test('без team.json встречи нет (гостям переговорная не положена)', async (t) => {
  const root = mkRoot(); t.after(() => rmRoot(root));
  const NOW = at('2026-12-03T09:35:00+05:00');
  const dir = path.join(root, '.office-agents/signals/meetings/2026-12-03 Ретро');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'Вопросы.md'), 'x'); fs.utimesSync(path.join(dir, 'Вопросы.md'), (NOW - 60e3) / 1000, (NOW - 60e3) / 1000);
  const { col } = makeCollector(root, { ioPatch: { now: () => NOW }, cfg: { teamPath: path.join(root, 'нет-team.json') } });
  const s = await col.cycle();
  assert.deepEqual(s.shared.meeting, { active: false });
});

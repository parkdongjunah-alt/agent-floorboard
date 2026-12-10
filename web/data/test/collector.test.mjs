// Сборщик целиком на тестовой домашней папке: смещения, обрывы строк, процессы, замки, приватность, адаптер exec.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { exec as execCb, execFileSync } from 'node:child_process';
import { J, CANARY, iso, mkRoot, rmRoot, writeJournal, appendJournal, journalPath, writeSession, writeTeam, makeCollector, spawnSleeper, agentOf, procStartOf, NO_PS } from './helpers.mjs';
import { createCollector } from '../collector.js';
import { createExecIO, shq } from '../exec-io.js';
import { createNodeIO } from '../../../server/node-io.mjs';

const NOW = Date.now();
const small = { initialTailBytes: 64 * 1024, forwardCapBytes: 128 * 1024, backfillChunkBytes: 64 * 1024, backfillBudgetBytes: 64 * 1024,
  backfillMaxDepthBytes: 1024 * 1024, maxCarryBytes: 32 * 1024, cronScanCycleBytes: 0 /* проход заданий проверяется отдельно */ };
const MY_START = procStartOf(process.pid);

function filler(j, n, t, text = 'Ш') {
  for (let i = 0; i < n; i++) j.text(t + i, text.repeat(700) + ' №' + i, { stop: null });
}

test('большой журнал: хвост, только новые байты, незаконченная строка, разрыв, догрузка истории без дублей', async (t) => {
  const root = mkRoot(); t.after(() => rmRoot(root));
  const host = 'local_big-1';
  writeTeam(root, [{ id: 'a', name: 'Агент', hostSessionId: host }]);
  writeSession(root, { pid: process.pid, procStart: MY_START, sid: 'big', host, status: 'busy', statusUpdatedAt: NOW - 1000 });
  const j = new J('big');
  // в начале — план (дальше хвоста первого чтения), потом ~1,5 МБ строк с кириллицей (многобайтные знаки на границах кусков)
  j.call(NOW - 3600e3, 'mcp__ccd_turn__update_plan', { items: [{ content: 'Шаг 1', status: 'in_progress' }, { content: 'Шаг 2', status: 'pending' }] });
  filler(j, 1000, NOW - 3500e3);
  for (let i = 0; i < 40; i++) j.call(NOW - 3000e3 + i, 'mcp__marker__m' + i, { i });
  filler(j, 50, NOW - 2000e3);
  j.tool(NOW - 5000, 'Bash', { command: 'ffmpeg -i a.mp4 b.mp4' });
  writeJournal(root, j);
  const file = journalPath(root, 'big');
  const size0 = fs.statSync(file).size;
  assert.ok(size0 > 1.4e6);
  const { col, io } = makeCollector(root, { cfg: small });

  let s = await col.cycle();
  let a = agentOf(s, 'a');
  assert.equal(a.state, 'working'); assert.equal(a.activity.kind, 'video');
  const r = col._debug.readers.get(file);
  assert.equal(r.offset, size0, 'дочитано до конца');
  const journalReads = io.touched.filter((x) => x[0] === 'readRange' && x[1] === file);
  assert.equal(journalReads.length, 3, 'хвост + кусок догрузки истории + перечитанная строка на стыке');
  assert.deepEqual(journalReads[0].slice(2), [size0 - 64 * 1024, 64 * 1024], 'первый раз — только хвост');
  assert.deepEqual(journalReads[1].slice(2), [size0 - 128 * 1024, 64 * 1024], 'догрузка — кусок прямо перед хвостом');
  const [, , js, jl] = journalReads[2];
  assert.ok(js > size0 - 128 * 1024 && js < size0 - 64 * 1024 && js + jl > size0 - 64 * 1024 && jl < 8 * 1024, 'строка на стыке перечитана, а не хранится в памяти');
  assert.ok(![...col._debug.readers.values()].some((x) => Object.values(x).some((v) => v instanceof Uint8Array)), 'сырых байтов в памяти нет');
  assert.equal(a.plan, null, 'план ещё далеко позади');

  // незаконченная строка: дописано полстроки — не читается, смещение не двигается дальше её начала
  const k = new J('big');
  const wid = k.tool(NOW - 1000, 'WebSearch', { query: 'q' });
  const line = k.lines[0] + '\n';
  appendJournal(root, 'big', line.slice(0, 50));
  io.touched.length = 0;
  s = await col.cycle();
  assert.equal(col._debug.readers.get(file).offset, size0, 'смещение стоит на начале незаконченной строки');
  assert.equal(agentOf(s, 'a').activity.kind, 'video');
  appendJournal(root, 'big', line.slice(50));
  io.touched.length = 0;
  s = await col.cycle();
  a = agentOf(s, 'a');
  assert.equal(a.activity.kind, 'web_search', 'строка дочитана целиком');
  const rr = io.touched.filter((x) => x[0] === 'readRange' && x[1] === file);
  assert.equal(rr[0][2], size0, 'читается с начала незаконченной строки'); assert.equal(rr[0][3], Buffer.byteLength(line));
  const evs = () => col._debug.hosts.get(host).events;
  assert.equal(evs().filter((e) => e.id === wid).length, 1, 'без дублей');

  // разрыв: дописано больше предела за цикл — читается только последний кусок
  const big = new J('big'); filler(big, 300, NOW - 900); const fin = big.tool(NOW - 500, 'Read', { file_path: '/x' });
  appendJournal(root, 'big', big.toString());
  s = await col.cycle();
  assert.equal(agentOf(s, 'a').activity.kind, 'reading');
  assert.ok(col._debug.readers.get(file).gapBytes > 0);
  assert.equal(evs().filter((e) => e.id === fin).length, 1);

  // догрузка истории: кусками назад до глубины 1 МБ; маркеры — ровно по одному
  let guard = 0;
  while ((await col.cycle()).cycle.backfillPending && guard++ < 100);
  const markers = evs().filter((e) => e.k === 'tool' && /^mcp__marker__m/.test(e.name));
  assert.equal(markers.length, 40, 'каждый маркер ровно один раз');
  assert.equal(new Set(markers.map((e) => e.name)).size, 40);
  const pos = markers.map((e) => e.pos); assert.deepEqual(pos, [...pos].sort((x, y) => x - y), 'порядок по позиции в файле');
  // план лежит глубже 1 МБ от конца — не найден, и это честно
  assert.equal(agentOf(await col.cycle(), 'a').plan, null);
  // с большей глубиной — найден
  const { col: col2 } = makeCollector(root, { cfg: { ...small, backfillMaxDepthBytes: 8 * 1024 * 1024, backfillBudgetBytes: 512 * 1024, backfillChunkBytes: 256 * 1024 } });
  let s2; guard = 0;
  do { s2 = await col2.cycle(); } while (s2.cycle.backfillPending && guard++ < 50);
  assert.equal(agentOf(s2, 'a').plan.current, 'Шаг 1');
});

test('строка длиннее предела пропускается целиком, соседние читаются', async (t) => {
  const root = mkRoot(); t.after(() => rmRoot(root));
  writeTeam(root, [{ id: 'a', name: 'А', hostSessionId: 'local_h1' }]);
  writeSession(root, { pid: process.pid, procStart: MY_START, sid: 'huge', host: 'local_h1', status: 'busy' });
  const j = new J('huge');
  j.call(NOW - 9000, 'mcp__ccd_turn__update_plan', { items: [{ content: 'до', status: 'in_progress' }] });
  const id = j.tool(NOW - 8000, 'mcp__claude-in-chrome__computer', { action: 'screenshot' });
  j.result(NOW - 7000, id, { content: [{ type: 'image', source: { data: 'A'.repeat(300 * 1024) + CANARY } }] });
  j.call(NOW - 6000, 'Grep', { pattern: 'x' });
  writeJournal(root, j);
  const { col } = makeCollector(root, { cfg: { ...small, initialTailBytes: 100 * 1024 } });
  let s; let guard = 0;
  do { s = await col.cycle(); } while (s.cycle.backfillPending && guard++ < 30);
  const a = agentOf(s, 'a');
  assert.equal(a.activity.kind, 'reading');
  assert.equal(a.plan.current, 'до', 'строка до гигантской найдена догрузкой');
  assert.ok(!JSON.stringify(s).includes('CANARY'));
});

test('процессы: мёртвый pid, чужой процесс под тем же номером, дубли сессий, битый файл', { skip: NO_PS }, async (t) => {
  const root = mkRoot(); t.after(() => rmRoot(root));
  const sl = spawnSleeper(); t.after(() => { try { process.kill(sl.pid); } catch { /* */ } });
  await new Promise((r) => setTimeout(r, 100));
  writeTeam(root, [{ id: 'dead', name: 'Мёртвый', hostSessionId: 'local_dead' }, { id: 'reused', name: 'Чужой pid', hostSessionId: 'local_reused' },
    { id: 'ok', name: 'Живой', hostSessionId: 'local_ok' }, { id: 'dup', name: 'Дубли', hostSessionId: 'local_dup' }, { id: 'none', name: 'Без сессии', hostSessionId: 'local_none' }]);
  const dead = 99990 + Math.floor(Math.random() * 9);
  writeSession(root, { pid: dead, sid: 'd1', host: 'local_dead', status: 'busy', updatedAt: NOW - 3600e3 });
  writeSession(root, { pid: sl.pid, sid: 'r1', host: 'local_reused', status: 'busy', procStart: 'Mon Jan  1 00:00:00 2001' });
  writeSession(root, { pid: process.pid, sid: 'o1', host: 'local_ok', status: 'idle', procStart: MY_START });
  // две записи одного агента: свежая — от мёртвого процесса, живая — постарше
  writeSession(root, { pid: dead + 1 < 99999 ? dead + 1 : dead - 1, sid: 'x1', host: 'local_dup', status: 'busy', updatedAt: NOW });
  writeSession(root, { pid: sl.pid + 0, sid: 'x2', host: 'local_dup', status: 'idle', updatedAt: NOW - 60e3, procStart: procStartOf(sl.pid) });
  fs.writeFileSync(path.join(root, '.claude/sessions/99998.json'), '{"pid": 99998, "sessionId": "trunc');
  const { col } = makeCollector(root);
  const s = await col.cycle();
  assert.equal(agentOf(s, 'dead').state, 'offline');
  assert.equal(agentOf(s, 'reused').state, 'offline', 'procStart не совпал — номер занят чужим процессом');
  assert.equal(agentOf(s, 'ok').state, 'idle');
  assert.equal(agentOf(s, 'dup').state, 'idle', 'берётся живая запись');
  assert.equal(agentOf(s, 'none').state, 'offline');
  assert.equal(s.agents.length, 5, 'битый файл не даёт «призрака»');
});

test('смена sessionId: новый журнал подхватывается, смещение старого сброшено, задания по времени не теряются', async (t) => {
  const root = mkRoot(); t.after(() => rmRoot(root));
  writeTeam(root, [{ id: 'qa', name: 'Channel Gamma', hostSessionId: 'local_qa' }]);
  const a = new J('old');
  a.call(NOW - 3 * 3600e3, 'mcp__ccd_turn__update_plan', { items: [{ content: 'СТАРЫЙ ПЛАН', status: 'in_progress' }] });
  a.call(NOW - 3 * 3600e3, 'CronCreate', { cron: '0 0 * * *', recurring: true, prompt: '[Ночная сверка]' }, { tur: { id: 'n1n1n1n1', recurring: true, nextFireAt: NOW + 3600e3 } });
  writeJournal(root, a);
  writeSession(root, { pid: process.pid, procStart: MY_START, sid: 'old', host: 'local_qa', status: 'busy', startedAt: NOW - 86400e3 });
  const { col } = makeCollector(root);
  let s = await col.cycle();
  assert.equal(agentOf(s, 'qa').plan.current, 'СТАРЫЙ ПЛАН');
  const b = new J('new');
  b.call(NOW - 4 * 60e3, 'mcp__ccd_turn__update_plan', { items: [{ content: 'Собрать тестовую копию', status: 'completed' }, { content: 'Прогон', status: 'in_progress' }, { content: 'Баги', status: 'pending' }, { content: 'Сдать', status: 'pending' }] });
  b.tool(NOW - 10e3, 'SendMessage', { to: 'Менеджер', message: CANARY });
  writeJournal(root, b);
  writeSession(root, { pid: process.pid, procStart: MY_START, sid: 'new', host: 'local_qa', status: 'busy', startedAt: NOW - 86400e3 });
  s = await col.cycle();
  const qa = agentOf(s, 'qa');
  assert.equal(qa.plan.done, 1); assert.equal(qa.plan.total, 4); assert.equal(qa.plan.current, 'Прогон');
  assert.deepEqual(qa.scheduled.map((x) => x.title), ['Ночная сверка']);
  assert.ok(!col._debug.readers.has(journalPath(root, 'old')), 'смещение старого журнала сброшено');
  assert.equal(qa.activity.kind, 'messaging');
});

test('режим «авто»: без team.json каждая живая сессия садится за стол под своим заголовком; с team.json — только с autoSeat', async (t) => {
  const root = mkRoot(); t.after(() => rmRoot(root));
  const j = new J('g'); j.call(NOW - 60e3, 'mcp__ccd_turn__update_plan', { items: [{ content: 'свой план', status: 'in_progress' }] });
  writeJournal(root, j);
  writeSession(root, { pid: process.pid, procStart: MY_START, sid: 'g', host: 'local_guest', name: 'Анализ записи встречи и очень длинный заголовок', status: 'busy' });
  let { col } = makeCollector(root);
  let s = await col.cycle();
  assert.equal(s.team.loaded, false);
  assert.equal(s.agents.length, 1); assert.equal(s.agents[0].guest, false);
  assert.equal(s.agents[0].name.length <= 24, true, s.agents[0].name); assert.match(s.agents[0].name, /^Анализ записи встречи/);
  assert.equal(s.agents[0].desk, 'manager-glass', 'первый свободный стол');
  assert.equal(s.agents[0].plan && s.agents[0].plan.current, 'свой план', 'свои агенты — с планом');
  // без заголовка — «Agent N»
  writeSession(root, { pid: process.pid, procStart: MY_START, sid: 'g', host: 'local_guest', name: ' ', status: 'busy' });
  ({ col } = makeCollector(root));
  s = await col.cycle();
  assert.equal(s.agents[0].name, 'Agent 1');
  // Claude Code в терминале: hostSessionId нет — сессия всё равно за столом, без ссылки «открыть чат»
  writeSession(root, { pid: process.pid, procStart: MY_START, sid: 'g', name: 'Терминал', status: 'busy' });
  ({ col } = makeCollector(root));
  s = await col.cycle();
  assert.deepEqual([s.agents.length, s.agents[0].name, s.agents[0].openChat, s.agents[0].plan && s.agents[0].plan.current], [1, 'Терминал', null, 'свой план']);
  writeTeam(root, [{ id: 'm', name: 'Менеджер', hostSessionId: 'local_m', desk: 'manager-glass' }], { autoSeat: true });
  ({ col } = makeCollector(root));
  s = await col.cycle();
  assert.deepEqual(s.agents.map((a) => [a.id, a.desk]), [['m', 'manager-glass'], ['auto-1', 'detective']], 'стол из team.json занят — авто садится за следующий');
  writeSession(root, { pid: process.pid, procStart: MY_START, sid: 'g', host: 'local_guest', name: 'Анализ записи встречи', status: 'busy' });
  writeTeam(root, [{ id: 'm', name: 'Менеджер', hostSessionId: 'local_m' }]);
  ({ col } = makeCollector(root));
  s = await col.cycle();
  assert.deepEqual(s.agents.map((a) => a.id), ['m']);
  assert.ok(!JSON.stringify(s).includes('Анализ записи'), 'имени посторонней сессии нет');
  writeTeam(root, [{ id: 'm', name: 'Менеджер', hostSessionId: 'local_m' }], { showGuests: true });
  ({ col } = makeCollector(root));
  s = await col.cycle();
  assert.equal(s.agents.length, 2);
});

test('общие комнаты: замок озвучки + журнал heavy, очередь талонов, Studio; лента и team.json битые', async (t) => {
  const root = mkRoot(); t.after(() => rmRoot(root));
  writeTeam(root, [{ id: 'writer1', name: 'Channel Beta', hostSessionId: 'local_writer1', aliases: ['W1'] }, { id: 'writer2', name: 'Format One', hostSessionId: 'local_writer2', aliases: ['W2'] }]);
  const j = new J('writer1'); j.call(NOW - 20e3, 'mcp__claude-in-chrome__computer', { action: 'screenshot' }); writeJournal(root, j);
  writeSession(root, { pid: process.pid, procStart: MY_START, sid: 'writer1', host: 'local_writer1', name: 'Канал B', status: 'busy' });
  const mgr = path.join(root, '.office-agents/signals');
  fs.mkdirSync(path.join(root, '.office-agents/signals/tts.lock'));
  const d = new Date(Date.now() + 1000);
  const p2 = (n) => String(n).padStart(2, '0');
  const stamp = (x) => `${p2(x.getDate())}.${p2(x.getMonth() + 1)} ${p2(x.getHours())}:${p2(x.getMinutes())}:${p2(x.getSeconds())}`;
  fs.writeFileSync(path.join(mgr, 'heavy_queue.log'), `${stamp(new Date(Date.now() - 3600e3))} start  [p5] W2: пилот, глава 1\n${stamp(new Date(Date.now() - 3000e3))} done   W2: пилот, глава 1 rc=0\n${stamp(d)} start  [p2] W1: рендер ролика 006\n`);
  fs.writeFileSync(path.join(mgr, 'heavy_queue', `5-${(Date.now() / 1000).toFixed(6)}-${process.pid}`), 'Channel Alpha / W2: озвучка главы 2\n');
  fs.writeFileSync(path.join(mgr, 'heavy_queue', `5-${(Date.now() / 1000 - 100).toFixed(6)}-99997`), 'МЁРТВЫЙ ТАЛОН\n');
  fs.mkdirSync(path.join(root, '.office-agents/signals/browser.lock'));
  fs.writeFileSync(path.join(root, '.office-agents/signals/browser.lock/owner'), 'Канал B\n');
  fs.writeFileSync(path.join(root, '.office-agents/signals/office-feed.json'), '{"generated_at": "2026-12-01T10:00:00+05:00", "waiting_for_user": [');
  const { col } = makeCollector(root);
  let s = await col.cycle();
  assert.equal(s.shared.ttsBooth.busy, true); assert.equal(s.shared.ttsBooth.label, 'W1: рендер ролика 006');
  assert.equal(s.shared.ttsBooth.kind, 'render'); assert.equal(s.shared.ttsBooth.who, 'writer1');
  assert.deepEqual(s.shared.heavyQueue.items.map((x) => [x.label, x.kind, x.who]), [['Channel Alpha / W2: озвучка главы 2', 'tts', 'writer2']]);
  assert.equal(s.shared.studio.owner, 'writer1'); assert.equal(s.shared.studio.ownerLabel, 'Канал B');
  const writer1 = agentOf(s, 'writer1');
  assert.equal(writer1.inStudio, true); assert.equal(writer1.activity.kind, 'studio');
  assert.equal(writer1.heavy.holding, true);
  assert.equal(agentOf(s, 'writer2').state, 'offline');
  assert.equal(s.registry.available, false); assert.match(s.registry.error, /недоступна/);
  // замок снят — кабина свободна, даже если в журнале остался start без done
  fs.rmdirSync(path.join(root, '.office-agents/signals/tts.lock'));
  s = await col.cycle();
  assert.equal(s.shared.ttsBooth.busy, false);
  // team.json сломан после хорошего — остаётся прошлый, ошибка видна
  const tp = path.join(root, 'office-agents/web/data/team.example.json');
  fs.writeFileSync(tp, '{ это не JSON'); const later = new Date(Date.now() + 5000); fs.utimesSync(tp, later, later);
  s = await col.cycle();
  assert.equal(s.agents.length, 2); assert.ok(s.errors.some((e) => /team\.json/.test(e)));
  // битый с самого начала — не падаем
  const { col: c2 } = makeCollector(root);
  const s2 = await c2.cycle();
  assert.equal(s2.team.loaded, false); assert.match(s2.team.error, /team\.json повреждён/);
  assert.equal(s2.agents.length, 0, 'битый team.json без прошлого разбора — никого, гостей нет');
  assert.ok(s2.errors.some((e) => /team\.json повреждён/.test(e)));
});

test('приватность: приманки не попадают в состояние, *.key и tool-results не открываются', async (t) => {
  const root = mkRoot(); t.after(() => rmRoot(root));
  writeTeam(root, [{ id: 'a', name: 'А', hostSessionId: 'local_a' }]);
  const j = new J('p');
  j.noise(NOW - 60e3); j.peer(NOW - 50e3, 'local_a'); j.think(NOW - 40e3);
  j.call(NOW - 30e3, 'Bash', { command: 'echo ' + CANARY + ' && curl https://x.y/z?token=' + CANARY }, { content: CANARY });
  j.call(NOW - 25e3, 'mcp__ccd_turn__wrap_up', { recap: 'Итог: почта qa.canary@example.invalid, ключ sk-ant-CANARYFAKE0000', ask: 'Ок? ghp_CANARYFAKE0000' });
  j.tool(NOW - 20e3, 'SendMessage', { to: 'local_a', message: CANARY, summary: CANARY });
  j.text(NOW - 10e3, 'Текст ' + CANARY, { stop: null });
  writeJournal(root, j);
  fs.mkdirSync(path.join(root, '.claude/projects/-Users-me-Claude-project/p/tool-results'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude/projects/-Users-me-Claude-project/p/tool-results/x.txt'), CANARY);
  writeSession(root, { pid: process.pid, procStart: MY_START, sid: 'p', host: 'local_a', status: 'busy' });
  const { col, io } = makeCollector(root);
  const s = await col.cycle();
  const dump = JSON.stringify(s);
  for (const bad of ['CANARY', 'canary', 'sk-ant', 'ghp_', 'messagingSocketPath', 'bridge', '.sock']) assert.ok(!dump.includes(bad), 'утекло: ' + bad);
  assert.ok(!io.touched.some((x) => /\.key$/.test(x[1])), '*.key не открывались');
  assert.ok(!io.touched.some((x) => /tool-results/.test(x[1])), 'tool-results не читались');
  assert.match(agentOf(s, 'a').recap.text, /\[почта\]/);
});

test('помощники из папки subagents: живой пишет, закончивший (end_turn) уходит, найденный только по свежести', async (t) => {
  const root = mkRoot(); t.after(() => rmRoot(root));
  writeTeam(root, [{ id: 'm', name: 'Менеджер', hostSessionId: 'local_m' }]);
  const j = new J('mm');
  const l1 = j.tool(NOW - 120e3, 'Agent', { description: 'Сборщик', prompt: CANARY, run_in_background: true });
  j.result(NOW - 119e3, l1, { tur: { isAsync: true, status: 'async_launched', agentId: 'a1a1a1a1a1a1a1a1a' } });
  j.text(NOW - 118e3, 'Запустил.');
  writeJournal(root, j);
  writeSession(root, { pid: process.pid, procStart: MY_START, sid: 'mm', host: 'local_m', status: 'busy', startedAt: NOW - 3600e3 });
  const sd = path.join(root, '.claude/projects/-Users-me-Claude-project/mm/subagents');
  fs.mkdirSync(sd, { recursive: true });
  const h1 = new J('mm'); h1.call(NOW - 5e3, 'Bash', { command: 'node --test test/' }); h1.tool(NOW - 2e3, 'Read', { file_path: '/x' });
  fs.writeFileSync(path.join(sd, 'agent-a1a1a1a1a1a1a1a1a.jsonl'), h1.toString());
  fs.writeFileSync(path.join(sd, 'agent-a1a1a1a1a1a1a1a1a.meta.json'), JSON.stringify({ agentType: 'general-purpose', description: 'Сборщик', toolUseId: l1, requestShape: 'background' }));
  // второй: о его запуске в журнале ничего нет, но журнал свежий
  const h2 = new J('mm'); h2.tool(NOW - 1e3, 'WebSearch', { query: CANARY });
  fs.writeFileSync(path.join(sd, 'agent-b2b2b2b2b2b2b2b2b.jsonl'), h2.toString());
  fs.writeFileSync(path.join(sd, 'agent-b2b2b2b2b2b2b2b2b.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'Поиск', toolUseId: 'toolu_old', requestShape: 'background' }));
  // третий: старый, давно закончил
  const h3 = new J('mm'); h3.text(NOW - 7200e3, 'Готово.');
  const p3 = path.join(sd, 'agent-c3c3c3c3c3c3c3c3c.jsonl'); fs.writeFileSync(p3, h3.toString());
  const old = new Date(NOW - 7200e3); fs.utimesSync(p3, old, old);
  const { col } = makeCollector(root);
  let s = await col.cycle();
  let m = agentOf(s, 'm');
  assert.equal(m.subagents.running, 2);
  assert.deepEqual(m.subagents.items.map((h) => [h.agentId, h.description, h.activity && h.activity.kind]),
    [['a1a1a1a1a1a1a1a1a', null, 'reading'], ['b2b2b2b2b2b2b2b2b', null, 'web_search']], 'описания задач помощников по умолчанию не показываются');
  assert.equal(m.activity.label, 'ждёт помощников (2)');
  // включено в team.json (если белый список ТЗ 12.3 расширят) — описания из meta.json
  const { col: colD } = makeCollector(root, { cfg: { showAgentDescriptions: true } });
  assert.deepEqual(agentOf(await colD.cycle(), 'm').subagents.items.map((h) => h.description), ['Сборщик', 'Поиск']);
  assert.equal(m.activity.kind, 'subagents'); assert.equal(m.state, 'working');
  // первый закончил ход
  fs.appendFileSync(path.join(sd, 'agent-a1a1a1a1a1a1a1a1a.jsonl'), (() => { const x = new J('mm'); x.text(NOW, 'Итог ' + CANARY); return x.toString(); })());
  s = await col.cycle();
  m = agentOf(s, 'm');
  assert.deepEqual(m.subagents.items.map((h) => h.agentId), ['b2b2b2b2b2b2b2b2b']);
  assert.ok(!JSON.stringify(s).includes('CANARY'));
});

test('адаптер exec (tail -c | base64) читает те же байты и даёт то же состояние', { skip: process.platform === 'win32' && 'нужны sh, tail и base64' }, async (t) => {
  const root = mkRoot(); t.after(() => rmRoot(root));
  // путь с кириллицей, пробелом и одинарной кавычкой
  const weird = path.join(root, "папка с 'кавычкой'"); fs.mkdirSync(weird);
  const f = path.join(weird, 'журнал.jsonl');
  const text = 'Привет, мир — ✓ 😊\n'.repeat(5000);
  fs.writeFileSync(f, text);
  const execP = (cmd) => new Promise((res) => execCb(cmd, { shell: '/bin/sh', maxBuffer: 64 << 20 }, (err, stdout) => res({ stdout, code: err ? err.code || 1 : 0 })));
  const api = { readFile: (p, e) => fs.promises.readFile(p, e), readdir: (p) => fs.promises.readdir(p), stat: (p) => fs.promises.stat(p), exec: execP };
  const xio = createExecIO(api);
  const nio = createNodeIO({ logFile: null });
  for (const [start, len] of [[0, 100], [7, 33], [12345, 4096], [Buffer.byteLength(text) - 50, 50]]) {
    const a = Buffer.from(await xio.readRange(f, start, len)), b = Buffer.from(await nio.readRange(f, start, len));
    assert.ok(a.equals(b), `байты ${start}+${len}`);
  }
  assert.equal(shq("a'b"), "'a'\\''b'");
  assert.deepEqual([...(await xio.pidsAlive([process.pid, 99996]))], [process.pid]);
  assert.equal((await xio.procStarts([process.pid])).get(process.pid), MY_START);
  // полный цикл через exec-адаптер = через Node
  writeTeam(root, [{ id: 'a', name: 'А', hostSessionId: 'local_a' }]);
  const j = new J('e'); j.call(NOW - 9e3, 'mcp__ccd_turn__update_plan', { items: [{ content: 'Шаг ✓', status: 'in_progress' }] }); j.tool(NOW - 1e3, 'Bash', { command: 'ffmpeg -i x y' });
  writeJournal(root, j);
  writeSession(root, { pid: process.pid, procStart: MY_START, sid: 'e', host: 'local_a', status: 'busy' });
  const tp = path.join(root, 'office-agents/web/data/team.example.json');
  const sx = await createCollector(xio, { home: root, teamPath: tp }).cycle();
  const sn = await createCollector(nio, { home: root, teamPath: tp }).cycle();
  const pick = (s) => s.agents.map((a) => [a.id, a.state, a.activity && a.activity.kind, a.plan && a.plan.current]);
  assert.deepEqual(pick(sx), pick(sn));
  assert.deepEqual(pick(sx), [['a', 'working', 'video', 'Шаг ✓']]);
});

test('журнал заменён на месте (новый inode) — старые события выброшены; текст после смены журнала — «пишет»', async (t) => {
  const root = mkRoot(); t.after(() => rmRoot(root));
  writeTeam(root, [{ id: 'a', name: 'А', hostSessionId: 'local_a' }]);
  writeSession(root, { pid: process.pid, procStart: MY_START, sid: 'r', host: 'local_a', status: 'busy' });
  const a = new J('r'); a.call(NOW - 9e3, 'mcp__ccd_turn__update_plan', { items: [{ content: 'СТАРЫЙ', status: 'in_progress' }] }); a.tool(NOW - 8e3, 'Bash', { command: 'ffmpeg -i a b' });
  writeJournal(root, a);
  const { col } = makeCollector(root);
  let s = await col.cycle();
  assert.equal(agentOf(s, 'a').plan.current, 'СТАРЫЙ');
  const b = new J('r'); b.call(NOW - 5e3, 'mcp__ccd_turn__update_plan', { items: [{ content: 'НОВЫЙ', status: 'in_progress' }] });
  filler(b, 20, NOW - 4e3); b.call(NOW - 2e3, 'Grep', { pattern: 'x' });
  const p = journalPath(root, 'r'); fs.writeFileSync(p + '.tmp', b.toString()); fs.renameSync(p + '.tmp', p);
  s = await col.cycle();
  const ag = agentOf(s, 'a');
  assert.equal(ag.plan.current, 'НОВЫЙ'); assert.equal(ag.activity.kind, 'reading');
  assert.ok(!col._debug.hosts.get('local_a').events.some((e) => e.name === 'Bash'), 'события старого файла выброшены');
  // смена sessionId: в новом журнале агент пишет текст после инструментов старого — «пишет ответ»
  const c = new J('r2'); c.text(NOW - 1e3, 'Пишу итог.', { stop: null }); writeJournal(root, c);
  writeSession(root, { pid: process.pid, procStart: MY_START, sid: 'r2', host: 'local_a', status: 'busy' });
  s = await col.cycle();
  assert.equal(agentOf(s, 'a').activity.kind, 'typing');
});


test('указатель заданий: весь участок после старта процесса, байтовый фильтр, кэш между запусками', async (t) => {
  const root = mkRoot(); t.after(() => rmRoot(root));
  const cacheDir = path.join(root, 'cache');
  writeTeam(root, [{ id: 'a', name: 'А', hostSessionId: 'local_a' }]);
  const start = NOW - 3600e3;
  const j = new J('cr');
  const tomorrow = new Date(NOW + 86400e3);
  const expr = `5 7 ${tomorrow.getDate()} ${tomorrow.getMonth() + 1} *`;
  j.call(start - 3600e3, 'CronCreate', { cron: '0 23 * * *', recurring: true, prompt: '[Из прошлого процесса]' }, { tur: { id: 'old00001', recurring: true } });
  filler(j, 900, start + 1000);
  j.call(start + 60e3, 'CronCreate', { cron: expr, recurring: false, prompt: '[Глубокое задание]' }, { content: 'Scheduled one-shot task deadbee1.', tur: [{ type: 'text', text: 'x' }] });
  j.call(start + 61e3, 'CronCreate', { cron: '30 23 * * *', recurring: true, prompt: '[Удалим]' }, { content: 'Scheduled recurring job dddd1111 (every day).' });
  filler(j, 900, start + 70e3);
  j.call(start + 120e3, 'CronDelete', { id: 'dddd1111' }, { content: 'ok' });
  filler(j, 1500, start + 130e3);
  j.tool(NOW - 1000, 'Read', { file_path: '/x' });
  writeJournal(root, j);
  assert.ok(fs.statSync(journalPath(root, 'cr')).size > 2.4e6);
  writeSession(root, { pid: process.pid, procStart: MY_START, sid: 'cr', host: 'local_a', status: 'busy', startedAt: start });
  const cfg = { ...small, backfillMaxDepthBytes: 256 * 1024, cronCache: true, cronScanCycleBytes: 0, cronScanChunkBytes: 256 * 1024 };
  const { col, io } = makeCollector(root, { cfg, cacheDir });
  let s = await col.cycle();
  assert.deepEqual(agentOf(s, 'a').scheduled, [], 'хвост и догрузка задания не видят');
  assert.equal(agentOf(s, 'a').scheduledComplete, false);
  const stats = await col.cronScanAll();
  assert.ok(stats.bytes > 2e6);
  s = await col.cycle();
  const a = agentOf(s, 'a');
  assert.deepEqual(a.scheduled.map((x) => x.title), ['Глубокое задание'], 'старое (до старта) и удалённое не показываются');
  assert.equal(a.scheduled[0].id, 'deadbee1'); assert.equal(a.scheduledComplete, true);
  assert.ok(fs.readdirSync(cacheDir).some((f) => /^cron-index-[0-9a-f]{8}\.json$/.test(f)));
  // новый запуск: указатель из кэша, старый участок не перечитывается
  const { col: col2, io: io2 } = makeCollector(root, { cfg: { ...cfg, cronScanCycleBytes: 64 * 1024 }, cacheDir });
  const s2 = await col2.cycle();
  assert.deepEqual(agentOf(s2, 'a').scheduled.map((x) => x.title), ['Глубокое задание']);
  assert.equal(col2.cronStatus()[0].fromCache, true);
  const reads = io2.touched.filter((x) => x[0] === 'readRange' && x[1] === journalPath(root, 'cr'));
  assert.ok(reads.every((x) => x[2] >= fs.statSync(journalPath(root, 'cr')).size - 512 * 1024), 'из кэша — без повторного прохода');
  void io;
});

test('пропуск больше предела за цикл догружается: план и задания из него не теряются', async (t) => {
  const root = mkRoot(); t.after(() => rmRoot(root));
  writeTeam(root, [{ id: 'sc', name: 'Скрам', hostSessionId: 'local_sc' }]);
  const j = new J('gp'); j.text(NOW - 600e3, 'Начал.'); writeJournal(root, j);
  writeSession(root, { pid: process.pid, procStart: MY_START, sid: 'gp', host: 'local_sc', status: 'busy', startedAt: NOW - 3600e3 });
  const { col } = makeCollector(root, { cfg: { cronScanCycleBytes: 0 } });
  await col.cycle();
  const k = new J('gp');
  k.call(NOW - 500e3, 'mcp__ccd_turn__update_plan', { items: [{ content: 'шаг 1', status: 'in_progress' }, { content: 'шаг 2', status: 'pending' }] });
  const tomorrow = new Date(NOW + 86400e3);
  k.call(NOW - 499e3, 'CronCreate', { cron: `0 9 ${tomorrow.getDate()} ${tomorrow.getMonth() + 1} *`, recurring: false, prompt: '[Задание ДО разрыва]' }, { tur: { id: 'gap00001', recurring: false } });
  filler(k, 1500, NOW - 400e3);   // ~2 МБ
  k.call(NOW - 100e3, 'mcp__ccd_turn__update_plan', { advance: true });
  k.tool(NOW - 5e3, 'WebFetch', { url: 'https://x.y/z' });
  appendJournal(root, 'gp', k.toString());
  let s; let guard = 0;
  do { s = await col.cycle(); } while (s.cycle.backfillPending && guard++ < 20);
  const a = agentOf(s, 'sc');
  assert.equal(a.activity.kind, 'web_search');
  assert.equal(a.plan.current, 'шаг 2'); assert.equal(a.plan.done, 1);
  assert.deepEqual(a.scheduled.map((x) => x.title), ['Задание ДО разрыва']);
});

test('кабина: задача взяла замок и ждёт память — подпись из исчезнувшего талона; прямой mkdir — его агент', { skip: NO_PS }, async (t) => {
  const root = mkRoot(); t.after(() => rmRoot(root));
  const sl = spawnSleeper(); t.after(() => { try { process.kill(sl.pid); } catch { /* */ } });
  writeTeam(root, [{ id: 'qa', name: 'Channel Gamma', hostSessionId: 'local_qa', aliases: ['Channel Gamma'] }, { id: 'writer2', name: 'Format One', hostSessionId: 'local_writer2', aliases: ['W2'] }]);
  const j = new J('qa'); j.tool(NOW - 2000, 'Bash', { command: 'sh ~/.office-agents/bin/heavy.sh "Channel Gamma QA: тестовый журнал" python3 x.py' });
  writeJournal(root, j);
  writeSession(root, { pid: process.pid, procStart: MY_START, sid: 'qa', host: 'local_qa', status: 'busy' });
  const q = path.join(root, '.office-agents/signals/heavy_queue');
  const ticket = path.join(q, `3-${(Date.now() / 1000).toFixed(6)}-${sl.pid}`);
  fs.writeFileSync(ticket, 'Channel Gamma QA: тестовый журнал\n');
  const { col } = makeCollector(root);
  let s = await col.cycle();
  assert.equal(s.shared.ttsBooth.busy, false);
  assert.match(agentOf(s, 'qa').activity.label, /^ждёт очередь heavy: Channel Gamma QA/); assert.equal(agentOf(s, 'qa').activity.kind, 'command');
  // талон исчез, замок взят, строки start ещё нет
  fs.rmSync(ticket); fs.mkdirSync(path.join(root, '.office-agents/signals/tts.lock'));
  s = await col.cycle();
  const b = s.shared.ttsBooth;
  assert.equal(b.phase, 'waiting_memory'); assert.equal(b.display, 'очередь: ждёт память — Channel Gamma QA: тестовый журнал');
  assert.equal(b.kind, 'check'); assert.equal(b.who, 'qa');
  assert.match(agentOf(s, 'qa').activity.label, /^очередь: ждёт память/);
  // пошла строка start — задача работает
  const p2 = (n) => String(n).padStart(2, '0'); const d = new Date(Date.now() + 1000);
  fs.writeFileSync(path.join(root, '.office-agents/signals/heavy_queue.log'), `${p2(d.getDate())}.${p2(d.getMonth() + 1)} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())} start  [p3] Channel Gamma QA: тестовый журнал\n`);
  s = await col.cycle();
  assert.equal(s.shared.ttsBooth.phase, 'running'); assert.equal(agentOf(s, 'qa').activity.label, 'проверка: Channel Gamma QA: тестовый журнал');
  // прямой mkdir замка агентом (без heavy.sh)
  const root2 = mkRoot(); t.after(() => rmRoot(root2));
  writeTeam(root2, [{ id: 'writer2', name: 'Format One', hostSessionId: 'local_writer2' }]);
  fs.mkdirSync(path.join(root2, '.office-agents/signals/tts.lock'));
  const k = new J('writer2'); k.tool(Date.now() + 500, 'Bash', { command: 'mkdir ~/.office-agents/signals/tts.lock && bash tools/tts_run.sh l.json out' }); writeJournal(root2, k);
  writeSession(root2, { pid: process.pid, procStart: MY_START, sid: 'writer2', host: 'local_writer2', status: 'busy' });
  const s3 = await makeCollector(root2).col.cycle();
  assert.deepEqual([s3.shared.ttsBooth.phase, s3.shared.ttsBooth.who, s3.shared.ttsBooth.label], ['running', 'writer2', 'озвучка (замок напрямую)']);
});

test('приватность I/O: авто без team.json, ошибки JSON без цитат, _debug только по флагу', async (t) => {
  const root = mkRoot(); t.after(() => rmRoot(root));
  const j = new J('gs'); j.tool(NOW - 2000, 'Agent', { description: 'SECRET_AGENT_DESC', prompt: 'x' }); writeJournal(root, j);
  writeSession(root, { pid: process.pid, procStart: MY_START, sid: 'gs', host: 'local_gs', name: 'Гостевая', status: 'waiting', waitingFor: 'SECRET_WAITING_FOR' });
  fs.writeFileSync(path.join(root, '.claude/sessions/99991.json'), '{"pid":99991,"x":"SECRET_TRUNC' + "'" + ' x');
  const logs = [];
  const io = createNodeIO({ logFile: null, cacheDir: null }); io.log = (l) => logs.push(l);
  const col = createCollector(io, { home: root, teamPath: path.join(root, 'нет-team.json') });
  const s = await col.cycle();
  assert.equal(s.agents.length, 1); assert.equal(s.agents[0].guest, false); assert.equal(s.agents[0].name, 'Гостевая');
  assert.ok(!JSON.stringify(s).includes('SECRET'), JSON.stringify(s).match(/.{60}SECRET.{40}/)); assert.ok(!logs.join('\n').includes('SECRET'), logs.join('\n'));
  assert.equal(col._debug, undefined, '_debug нет без явного флага');
  // битый team.json с приманкой: в ошибках и журнале — без цитаты
  fs.writeFileSync(path.join(root, 'team.json'), '{"agents": [SECRET_TEAM_TOKEN');
  const col2 = createCollector(io, { home: root, teamPath: path.join(root, 'team.json') });
  const s2 = await col2.cycle();
  assert.ok(!JSON.stringify(s2).includes('SECRET')); assert.ok(!logs.join('\n').includes('SECRET'));
  assert.equal(s2.agents.length, 0);
});

test('кэш времени старта сбрасывается, когда процесс умер (№15); журнал и кэш при OFFICE_DATA_ROOT — в копии (№16); номер сборки — хэш файла (№17)', async (t) => {
  const root = mkRoot(); t.after(() => rmRoot(root));
  writeTeam(root, [{ id: 'a', name: 'А', hostSessionId: 'local_a' }]);
  writeSession(root, { pid: 4242, procStart: 'Mon Jan  1 00:00:00 2001', sid: 'p', host: 'local_a', status: 'idle' });
  let alive = true, calls = 0;
  const { col } = makeCollector(root, { ioPatch: { pidsAlive: (pids) => new Set(alive ? pids : []), procStarts: async (pids) => { calls++; return new Map(pids.map((p) => [p, 'Mon Jan  1 00:00:00 2001'])); } } });
  assert.equal(agentOf(await col.cycle(), 'a').state, 'idle'); assert.equal(calls, 1);
  alive = false; assert.equal(agentOf(await col.cycle(), 'a').state, 'offline');
  alive = true; await col.cycle();
  assert.equal(calls, 2, 'после смерти процесса время старта спрашивается заново');
  // журнал ошибок и кэш
  const logDir = path.join(root, 'logs-qa');
  const io1 = createNodeIO({ env: { OFFICE_LOG_DIR: logDir } }); io1.log('проверка');
  assert.ok(fs.existsSync(path.join(logDir, 'collector.log')));
  const io2 = createNodeIO({ env: { OFFICE_DATA_ROOT: root } }); io2.log('проверка');
  assert.ok(fs.existsSync(path.join(root, 'office-agents/logs/collector.log')));
  await io2.writeCache('x-test.json', '{}');
  assert.ok(fs.existsSync(path.join(root, 'office-agents/cache/x-test.json')));
  // номер сборки
  const io3 = createNodeIO({ logFile: null, cacheDir: null });
  assert.match(io3.buildId, /^collector-[0-9a-f]{10}$/);
  const s = await createCollector(io3, { home: root, teamPath: path.join(root, 'office-agents/web/data/team.example.json') }).cycle();
  assert.equal(s.buildId, io3.buildId);
});


/** Журнал, в который во время «закрытого офиса» дописан пропуск gapMB: новый полный план, задание, наполнитель, advance. */
async function gapScenario(t, gapMB, extraCfg = {}, ioPatch) {
  const root = mkRoot(); t.after(() => rmRoot(root));
  writeTeam(root, [{ id: 'm', name: 'Менеджер', hostSessionId: 'local_m' }]);
  const j = new J('gm');
  j.call(NOW - 7200e3, 'mcp__ccd_turn__update_plan', { items: [{ content: 'Сверить с ТЗ', status: 'in_progress' }, { content: 'Сдать', status: 'pending' }] });
  j.text(NOW - 7100e3, 'Работаю.');
  writeJournal(root, j);
  writeSession(root, { pid: process.pid, procStart: MY_START, sid: 'gm', host: 'local_m', status: 'busy', startedAt: NOW - 86400e3 });
  const cfg = { cronScanCycleBytes: 0, cronScanChunkBytes: 3 * 1024 * 1024, ...extraCfg };
  const { col } = makeCollector(root, { cfg, ioPatch: ioPatch && ioPatch(root) });
  await col.cycle(); await col.cronScanAll();
  // офис закрыт; агент работает
  const k = new J('gm');
  k.call(NOW - 3000e3, 'mcp__ccd_turn__update_plan', { items: [{ content: 'шаг 1', status: 'in_progress' }, { content: 'шаг 2', status: 'pending' }] });
  const tomorrow = new Date(NOW + 86400e3);
  k.call(NOW - 2999e3, 'CronCreate', { cron: `0 9 ${tomorrow.getDate()} ${tomorrow.getMonth() + 1} *`, recurring: false, prompt: '[Задание из пропуска]' }, { tur: { id: 'gapc0001', recurring: false } });
  const p = journalPath(root, 'gm');
  fs.appendFileSync(p, k.toString());
  const fillLine = JSON.stringify({ type: 'assistant', timestamp: iso(NOW - 2000e3), sessionId: 'gm', uuid: '00000000-0000-4000-8000-000000000000',
    message: { id: 'msg_fill', role: 'assistant', content: [{ type: 'text', text: 'Ш'.repeat(4000) }], stop_reason: null } }) + '\n';
  const per = Buffer.byteLength(fillLine), n = Math.ceil(gapMB * 1024 * 1024 / per), block = fillLine.repeat(Math.min(n, 2000));
  for (let left = n; left > 0; left -= 2000) fs.appendFileSync(p, left >= 2000 ? block : fillLine.repeat(left));
  const z = new J('gm');
  z.call(NOW - 100e3, 'mcp__ccd_turn__update_plan', { advance: true });
  z.tool(NOW - 5e3, 'WebFetch', { url: 'https://x.y' });
  fs.appendFileSync(p, z.toString());
  let s; let guard = 0;
  do { s = await col.cycle(); } while (s.cycle.backfillPending && guard++ < 60);
  const before = agentOf(s, 'm');
  const w0 = Date.now(); const c0 = process.cpuUsage();
  await col.cronScanAll();
  const cpu = process.cpuUsage(c0);
  const after = agentOf(await col.cycle(), 'm');
  return { before, after, passMs: Date.now() - w0, passCpuMs: Math.round((cpu.user + cpu.system) / 1000) };
}

for (const mb of [7, 9, 12, 100]) {
  test(`пропуск ${mb} МБ: новый план из начала пропуска не теряется, старый не продвигается`, async (t) => {
    const r = await gapScenario(t, mb);
    if (mb <= 7) { // догрузка назад (8 МБ) дочитала пропуск целиком
      assert.equal(r.before.plan.current, 'шаг 2'); assert.equal(r.before.plan.stale, false);
    } else {        // указатель ещё не прошёл пропуск: старый план не продвинут и помечен
      assert.equal(r.before.plan.current, 'Сверить с ТЗ'); assert.equal(r.before.plan.done, 0); assert.equal(r.before.plan.stale, true);
    }
    assert.equal(r.after.plan.current, 'шаг 2'); assert.equal(r.after.plan.done, 1); assert.equal(r.after.plan.stale, false);
    assert.deepEqual(r.after.scheduled.map((x) => x.title), ['Задание из пропуска']);
    assert.equal(r.after.activity.kind, 'web_search');
    t.diagnostic(`проход указателя по пропуску ${mb} МБ: ${r.passMs} мс, процессор ${r.passCpuMs} мс`);
  });
}

for (const [from, expected] of [[1000, 'Сверить с ТЗ'], [100000, 'шаг 1']]) {
  test(`пропуск не удалось прочитать с ${from} байта (ошибка чтения) — «могли устареть», advance не применяется`, async (t) => {
    const r = await gapScenario(t, 12, {}, () => {
      const real = createNodeIO({ logFile: null }).readRange;
      return { readRange: async (p, start, len) => { if (len === 3 * 1024 * 1024 && start > from) throw Object.assign(new Error('EIO'), { code: 'EIO' }); return real(p, start, len); } };
    });
    // виден самый новый полный план, который удалось прочитать; advance из-за непрочитанного участка к нему не применён
    assert.equal(r.after.plan.current, expected); assert.equal(r.after.plan.done, 0); assert.equal(r.after.plan.stale, true);
  });
}

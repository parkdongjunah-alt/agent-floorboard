// Чистые функции: классификация, приватность, cron, план, вопросы, помощники, очередь, лента.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyBash, classifyTool, redact, label, clip, bracketTitle, chatLink, encodeCwd, parseCron, nextCronFire, fireLabel,
  splitChunk, extractEvents, parseLineBytes, scanEvents, buildAgentState, scheduledFromScan, subagentCandidates,
  parseHeavyLog, parseTicketName, parseFeed, buildInbox, normalizeTeam, guessRecurring, lightExtract, trimEvents, stateFingerprint,
  waitingForLabel, planSummary, scanCronLines, mergeCronEvents, textHash, stripHeredocs, applyGapStaleness, mergeIndexEvents, compactIndex,
} from '../collector.js';
import { J, CANARY } from './helpers.mjs';

const enc = new TextEncoder();
const T0 = Date.UTC(2026, 11, 2, 12, 0, 0); // 17:00 по UTC+5

/** Журнал J → события (как в сборщике). */
function eventsOf(j) {
  const out = [];
  let pos = 0;
  for (const line of j.lines) { for (const e of parseLineBytes(enc.encode(line), pos)) out.push(e); pos += enc.encode(line).length + 1; }
  return out;
}
const member = { id: 'x', name: 'Икс', hostSessionId: 'local_abc-1', desk: 'd' };
const sess = (over = {}) => ({ status: 'busy', statusUpdatedAt: T0 - 60000, updatedAt: T0 - 60000, startedAt: T0 - 86400e3, name: 'Икс', ...over });
function stateOf(j, sOver = {}, now = T0, extra = {}) {
  const scan = scanEvents(eventsOf(j), { startedAt: sess(sOver).startedAt });
  return buildAgentState({ member, session: sess(sOver), alive: true, scan, now, resolveTarget: (to) => ({ id: to === 'local_mgr' ? 'manager' : null, label: to === 'local_mgr' ? 'Менеджер' : 'другая сессия' }), ...extra });
}

test('классификация Bash: правила по порядку', () => {
  const cases = [
    ['sh ~/.office-agents/bin/heavy.sh "W2: озвучка главы 2" python3 x.py', 'tts', /очередь heavy: W2: озвучка главы 2/],
    ['HEAVY_PRIO=0 sh tools/heavy.sh "W1: рендер Ep 006" blender -b x.blend', 'render', /очередь heavy: W1: рендер Ep 006/],
    ['mkdir ~/.office-agents/signals/browser.lock && echo ok', 'studio', /занимает студию/],
    ['rmdir ~/.office-agents/signals/browser.lock', 'studio', /освобождает/],
    ['bash tools/tts_run.sh lines.json out', 'tts', /озвучка/],
    ['python3 tools/qa_check.py --vo x.mp4', 'render', /whisper\/QA/],
    ['cd /tmp && ffmpeg -y -i a.mp4 -c:v libx264 b.mp4', 'video', /ffmpeg/],
    ['/Applications/Blender.app/Contents/MacOS/blender -b scene.blend -f 1', 'render', /Blender/],
    ['"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless --screenshot x.html', 'render', /headless/],
    ['ffprobe -v error -show_streams a.mp4', 'reading', /ffprobe/],
    ['curl -s "https://api.example.com/x?token=SECRET123"', 'web_search', /запрос в сеть/],
    ['git status', 'command', /^git$/],
    ['sleep 30', 'command', /ждёт/],
    ['date', 'command', /время/],
    ['python3 tools/yt_stats.py --channel x', 'command', /скрипт: yt_stats\.py/],
    ['python3 - <<\'EOF\'\nprint(1)\nEOF', 'command', /python-скрипт/],
    ['cd ~/Claude && ls -la && cat a.md | head', 'reading', /читает файлы/],
    ['X=1 Y=2 grep -rn foo .', 'reading', /читает файлы/],
    ['rm -rf /tmp/x', 'command', /файловые/],
    ['pgrep -f heavy', 'command', /процессы/],
    ['osascript -e \'tell application "Safari" to activate\'', 'browser', /браузер/],
    ['some-unknown-binary --flag', 'command', /команда в терминале/],
  ];
  for (const [cmd, kind, rx] of cases) {
    const r = classifyBash(cmd);
    assert.equal(r.kind, kind, cmd);
    assert.match(r.label, rx, cmd);
    assert.ok(r.label.length <= 80);
    assert.ok(!/SECRET|api\.example|\/Users\//.test(r.label), 'в подписи нет хвостов команды: ' + cmd);
  }
});

test('классификация прочих инструментов', () => {
  assert.equal(classifyTool('Read', {}).kind, 'reading');
  assert.equal(classifyTool('Edit', {}).kind, 'typing');
  assert.equal(classifyTool('WebSearch', { query: 'x' }).kind, 'web_search');
  assert.equal(classifyTool('mcp__claude-in-chrome__navigate', { url: 'https://studio.example.com/x?y=1' }).label, 'браузер: открывает страницу');
  assert.equal(classifyTool('mcp__Claude_Browser__computer', {}).kind, 'browser');
  assert.equal(classifyTool('Agent', { description: 'Ресерч героев', prompt: CANARY }).kind, 'subagents');
  assert.ok(!classifyTool('Agent', { description: 'Ресерч', prompt: CANARY }).label.includes('CANARY'));
  assert.equal(classifyTool('mcp__ccd_session_mgmt__send_message', { session_id: 'local_x', message: CANARY }).kind, 'messaging');
  assert.equal(classifyTool('SendMessage', { to: 'x', message: CANARY }).kind, 'messaging');
  assert.equal(classifyTool('mcp__1a59c906-04da-521d-bda7-7f71b9f9e01c__batch', {}).label, 'внешний сервис');
  assert.equal(classifyTool('mcp__PDF_Tools__render_pdf_page', {}).kind, 'reading');
});

test('приватность: redact убирает почту, ключи, токены, пароли, телефоны, хвосты ссылок, пути', () => {
  const s = redact('пиши на a.b@example.com, ключ sk-ant-api03-AAAAAAAAAAAAAAAAAAAA и ghp_0123456789abcdefABCD, ' +
    'AKIAABCDEFGHIJKLMNOP, Bearer abc.def.ghi, пароль: hunter22, token=abc123def, +7 700 123 45 67, ' +
    'https://studio.example.com/video/X/edit?token=zzz, /Users/me/Documents/Private/финансы.md, ' +
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcdefghijk, 0123456789abcdef0123456789abcdef');
  for (const bad of ['a.b@example.com', 'sk-ant', 'ghp_0123', 'AKIAABCD', 'abc.def.ghi', 'hunter22', 'abc123def', '700 123',
    'token=zzz', '/video/X', 'Private', '/Users/me', 'eyJhbGci', '0123456789abcdef0123']) {
    assert.ok(!s.includes(bad), 'утекло: ' + bad + ' → ' + s);
  }
  assert.ok(s.includes('studio.example.com'), 'хост ссылки остаётся');
  assert.ok(s.includes('финансы.md'), 'имя файла без пути остаётся');
  // обычный текст не ломается
  assert.equal(redact('Ставим Ep 007 на четверг 22:00? «Да» — ставлю 😊'), 'Ставим Ep 007 на четверг 22:00? «Да» — ставлю 😊');
  assert.equal(label('x'.repeat(200)).length, 80);
  assert.equal(clip('😊'.repeat(100), 10), '😊'.repeat(9) + '…'); // не режет эмодзи пополам
});

test('ссылка «открыть чат» — только для правильного hostSessionId', () => {
  assert.equal(chatLink('local_00000000-0000-0000-0000-000000000008'), 'claude://code/continue?session=local_00000000-0000-0000-0000-000000000008');
  for (const bad of ['local_' + 'a'.repeat(65), 'local_абв-кириллица', 'local_x;open -a Calculator', 'local_../../etc', 'local_ok&x=1', '', 'local_ ok', null, 42]) {
    assert.equal(chatLink(bad), null, String(bad));
  }
  assert.equal(encodeCwd('/Users/me/Claude/project'), '-Users-me-Claude-project');
});

test('cron: разбор и ближайшее срабатывание (местное время)', () => {
  const base = new Date(2026, 11, 2, 17, 0, 0).getTime();
  assert.equal(nextCronFire('4 22 2 12 *', base), new Date(2026, 11, 2, 22, 4).getTime());
  assert.equal(nextCronFire('47 * * * *', base), new Date(2026, 11, 2, 17, 47).getTime());
  assert.equal(nextCronFire('*/15 9-10 * * 1-5', base), new Date(2026, 11, 3, 9, 0).getTime()); // 2.12.2026 — среда, 3.12 — четверг
  assert.equal(nextCronFire('0 11 * * 0', base), new Date(2026, 11, 6, 11, 0).getTime()); // воскресенье
  assert.equal(nextCronFire('0 11 * * 7', base), new Date(2026, 11, 6, 11, 0).getTime());
  assert.equal(nextCronFire('bad cron', base), null);
  assert.equal(parseCron('61 * * * *'), null);
  assert.equal(fireLabel(new Date(2026, 11, 2, 22, 4).getTime(), base), '22:04');
  assert.equal(fireLabel(new Date(2026, 11, 3, 6, 13).getTime(), base), 'завтра 06:13');
  assert.equal(fireLabel(new Date(2026, 11, 7, 9, 47).getTime(), base), '7.12 09:47');
  assert.equal(guessRecurring('4 22 2 12 *'), false);
  assert.equal(guessRecurring('30 23 * * *'), true);
  assert.equal(bracketTitle('[Проверка заставки Ep 001] шаги ' + CANARY), 'Проверка заставки Ep 001');
  assert.equal(bracketTitle('без скобок ' + CANARY), null);
  assert.ok(bracketTitle('[' + 'Очень длинный заголовок задания '.repeat(4) + '] x').length <= 60);
});

test('splitChunk: обрезанная первая строка и незаконченная последняя', () => {
  const b = enc.encode('хвост чужой строки\n{"a":1}\n{"b":2}\n{"c":');
  const r = splitChunk(b, true);
  assert.deepEqual(r.head, [0, enc.encode('хвост чужой строки').length]);
  assert.equal(r.lines.length, 2);
  assert.ok(r.tail);
  assert.equal(new TextDecoder().decode(b.subarray(r.tail[0], r.tail[1])), '{"c":');
  const n = splitChunk(enc.encode('без перевода строки'), true);
  assert.equal(n.noNewline, true);
  const z = splitChunk(enc.encode('{"a":1}\n'), false);
  assert.equal(z.lines.length, 1); assert.equal(z.tail, null);
  const p = splitChunk(enc.encode('{"a":'), false);
  assert.equal(p.noNewline, true); assert.equal(p.lines.length, 0);
});

test('белый список: приватные поля не попадают в события', () => {
  const j = new J('s1');
  j.noise(T0);
  j.peer(T0, 'local_mgr');
  j.think(T0, 'мысли ' + CANARY);
  j.text(T0, 'Текст агента ' + CANARY);
  const id = j.tool(T0, 'Bash', { command: 'echo ' + CANARY, description: 'описание ' + CANARY });
  j.result(T0 + 1, id, { content: CANARY, tur: { stdout: CANARY } });
  j.tool(T0, 'SendMessage', { to: 'Менеджер', message: CANARY, summary: CANARY });
  j.tool(T0, 'CronCreate', { cron: '4 22 2 12 *', recurring: false, prompt: '[Заголовок] ' + CANARY });
  j.tool(T0, 'Agent', { description: 'Ресерч', prompt: CANARY, subagent_type: 'general-purpose' });
  j.tool(T0, 'AskUserQuestion', { questions: [{ question: 'Какую обложку?', header: 'Обложка', options: [{ label: 'A', description: CANARY, preview: CANARY }] }] });
  j.taskNote(T0, 'a123456789abcdef0', 'toolu_x');
  const evs = eventsOf(j);
  const dump = JSON.stringify(evs);
  assert.ok(!dump.includes('CANARY'), 'утекло: ' + dump.slice(dump.indexOf('CANARY') - 80, dump.indexOf('CANARY') + 20));
  assert.ok(evs.some((e) => e.k === 'peer' && e.from === 'local_mgr'));
  assert.ok(evs.some((e) => e.k === 'task' && e.taskId === 'a123456789abcdef0' && e.status === 'completed'));
  // api-request даже не разбирается
  assert.deepEqual(parseLineBytes(enc.encode(JSON.stringify({ type: 'api-request', params: CANARY })), 0), []);
  assert.deepEqual(extractEvents({ type: 'last-prompt', lastPrompt: CANARY }, 0), []);
});

test('план: полный список → advance → advance → done/start; wrap_up закрывает', () => {
  const j = new J('s');
  const items = ['Снять кадры', 'Собрать черновик', 'Проверить звук', 'Сверить с ТЗ', 'Сдать менеджеру'].map((c, i) => ({ content: c, status: i ? 'pending' : 'in_progress' }));
  j.call(T0 - 50 * 60e3, 'mcp__ccd_turn__wrap_up', { recap: 'Прошлый итог.' });
  j.call(T0 - 40 * 60e3, 'mcp__ccd_turn__update_plan', { items, scope: 'continuation' });
  j.call(T0 - 35 * 60e3, 'mcp__ccd_turn__update_plan', { advance: true });
  j.call(T0 - 30 * 60e3, 'mcp__ccd_turn__update_plan', { advance: true });
  j.call(T0 - 25 * 60e3, 'mcp__ccd_turn__update_plan', { done: [3], start: 4 });
  let a = stateOf(j);
  assert.equal(a.plan.done, 3); assert.equal(a.plan.total, 5); assert.equal(a.plan.current, 'Сверить с ТЗ');
  assert.deepEqual(a.plan.items.map((x) => x.status), ['completed', 'completed', 'completed', 'in_progress', 'pending']);
  assert.equal(a.recap.text, 'Прошлый итог.');
  // частичная правка без полного списка игнорируется
  const j2 = new J('s2'); j2.call(T0, 'mcp__ccd_turn__update_plan', { advance: true });
  assert.equal(stateOf(j2).plan, null);
  // {done, start} не по порядку: старый «в работе» возвращается в «ждёт»
  const j3 = new J('s3');
  j3.call(T0 - 3000, 'mcp__ccd_turn__update_plan', { items: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }, { content: 'c', status: 'pending' }, { content: 'd', status: 'pending' }] });
  j3.call(T0 - 2000, 'mcp__ccd_turn__update_plan', { done: [1], start: 4 });
  assert.deepEqual(stateOf(j3).plan.items.map((x) => x.status), ['completed', 'pending', 'pending', 'in_progress']);
  // wrap_up отмечает текущий шаг выполненным и закрывает план
  j3.call(T0 - 1000, 'mcp__ccd_turn__wrap_up', { recap: 'Готово' });
  const p3 = stateOf(j3).plan;
  assert.equal(p3.closed, true); assert.equal(p3.items[3].status, 'completed');
  // TodoWrite тоже считается планом
  const j4 = new J('s4'); j4.call(T0, 'TodoWrite', { todos: [{ content: 'x', status: 'completed', activeForm: 'x' }, { content: 'y', status: 'in_progress', activeForm: 'y' }] });
  assert.equal(stateOf(j4).plan.done, 1);
});

test('wrap_up с вопросом: ждёт пользователя, пока он не ответит', () => {
  const j = new J('s');
  j.call(T0 - 25 * 60e3, 'mcp__ccd_turn__wrap_up', { recap: 'Ролик #12 пересобран.', ask: 'Перезаливаем W3 #12?', blocked: true, actions: [{ label: 'Да, перезалить' }, { action: 'commit' }] });
  j.text(T0 - 25 * 60e3 + 2000, 'Жду решения.');
  let a = stateOf(j, { status: 'idle' });
  assert.equal(a.state, 'waiting_user');
  assert.equal(a.question.source, 'wrap_up');
  assert.equal(a.question.questions[0].question, 'Перезаливаем W3 #12?');
  assert.deepEqual(a.question.questions[0].options, ['Да, перезалить', 'commit']);
  // агент занят (пришло письмо от другого) — фигура работает, вопрос остаётся
  j.peer(T0 - 60000, 'local_mgr'); j.call(T0 - 50000, 'Read', { file_path: '/x' });
  a = stateOf(j, { status: 'busy' });
  assert.equal(a.state, 'working'); assert.ok(a.question);
  // пользователь ответил — вопроса нет
  j.human(T0 - 30000, 'Да');
  a = stateOf(j, { status: 'idle' });
  assert.equal(a.state, 'idle'); assert.equal(a.question, null);
  // новый wrap_up без вопроса снимает старый вопрос
  const k = new J('k');
  k.call(T0 - 9000, 'mcp__ccd_turn__wrap_up', { recap: 'r', ask: 'Q?' });
  k.call(T0 - 1000, 'mcp__ccd_turn__wrap_up', { recap: 'r2' });
  assert.equal(stateOf(k, { status: 'idle' }).question, null);
});

test('AskUserQuestion: открытый — ждёт; с ответом — нет', () => {
  const j = new J('s');
  const qid = j.tool(T0 - 3 * 60e3, 'AskUserQuestion', { questions: [{ question: 'Какую обложку ставим на выпуск 12?', header: 'Обложка', multiSelect: false,
    options: [{ label: 'Вариант A', description: 'тёмная' }, { label: 'Вариант B', description: 'светлая' }] }] });
  let a = stateOf(j, { status: 'busy' });
  assert.equal(a.state, 'waiting_user');
  assert.equal(a.question.source, 'ask_tool');
  assert.deepEqual(a.question.questions[0].options, ['Вариант A', 'Вариант B']);
  assert.equal(a.since, T0 - 3 * 60e3);
  j.result(T0 - 60e3, qid, { content: 'The user answered ' + CANARY, tur: { answers: CANARY } });
  a = stateOf(j, { status: 'busy' });
  assert.notEqual(a.state, 'waiting_user'); assert.equal(a.question, null);
  // приложение само говорит «waiting» (разрешение)
  const k = new J('k'); k.tool(T0 - 1000, 'Bash', { command: 'rm -rf x' });
  a = stateOf(k, { status: 'waiting', waitingFor: 'permission' });
  assert.equal(a.state, 'waiting_user'); assert.match(a.stateReason, /разрешение/); assert.equal(a.waitingFor, 'разрешение');
});

test('помощники: фоновые до уведомления, продолжение через SendMessage; обычные — пока нет результата', () => {
  const j = new J('s');
  const a1 = j.tool(T0 - 600e3, 'Agent', { description: 'Ресерч героев', prompt: CANARY, run_in_background: true });
  j.result(T0 - 599e3, a1, { tur: { isAsync: true, status: 'async_launched', agentId: 'a1111111111111111', description: 'x', prompt: CANARY } });
  const a2 = j.tool(T0 - 500e3, 'Agent', { description: 'QA ролика', prompt: CANARY, run_in_background: true });
  j.result(T0 - 499e3, a2, { tur: { isAsync: true, status: 'async_launched', agentId: 'a2222222222222222' } });
  j.taskNote(T0 - 300e3, 'a2222222222222222', a2, 'completed');
  let scan = scanEvents(eventsOf(j), { startedAt: T0 - 86400e3 });
  let c = subagentCandidates(scan, T0);
  assert.deepEqual(c.map((x) => x.agentId), ['a1111111111111111']);
  assert.equal(c[0].descH, textHash('Ресерч героев')); assert.equal(c[0].description, undefined, 'описание помощника не хранится текстом');
  // продолжение закончившего помощника
  j.call(T0 - 200e3, 'SendMessage', { to: 'a2222222222222222', message: CANARY });
  scan = scanEvents(eventsOf(j), { startedAt: T0 - 86400e3 });
  assert.equal(subagentCandidates(scan, T0).length, 2);
  // запуск до старта процесса — не живой
  scan = scanEvents(eventsOf(j), { startedAt: T0 - 100e3 });
  assert.equal(subagentCandidates(scan, T0).filter((x) => x.background).length, 0);
  // обычный (не фоновый) запуск в последнем сообщении без результата
  const k = new J('k');
  const f1 = k.tool(T0 - 60e3, 'Agent', { description: 'Поиск фото', prompt: CANARY });
  scan = scanEvents(eventsOf(k), {});
  c = subagentCandidates(scan, T0);
  assert.equal(c.length, 1); assert.equal(c[0].background, false); assert.equal(c[0].latest, true);
  k.result(T0 - 1000, f1, { content: CANARY });
  assert.equal(subagentCandidates(scanEvents(eventsOf(k), {}), T0).length, 0);
  // активность «ждёт помощников», когда ход закончен, а сессия busy
  const w = new J('w');
  const b1 = w.tool(T0 - 60e3, 'Agent', { description: 'Фон', prompt: 'x', run_in_background: true });
  w.result(T0 - 59e3, b1, { tur: { isAsync: true, agentId: 'a3333333333333333' } });
  w.text(T0 - 58e3, 'Запустил помощника.');
  const st = buildAgentState({ member, session: sess({ status: 'busy' }), alive: true, scan: scanEvents(eventsOf(w), {}), now: T0,
    helpers: [{ agentId: 'a3333333333333333', running: true, lastEventAt: T0 - 5000, activity: { kind: 'command', label: 'git' } }] });
  assert.equal(st.activity.kind, 'subagents'); assert.match(st.activity.label, /ждёт помощников \(1\)/);
  assert.equal(st.subagents.running, 1);
});

test('задания по времени: CronCreate/CronDelete/CronList, разовые в прошлом, повторы', () => {
  const now = new Date(2026, 11, 2, 17, 0).getTime();
  const j = new J('s');
  j.call(now - 30 * 60e3, 'CronCreate', { cron: '4 22 2 12 *', recurring: false, prompt: '[Проверка заставки Ep 001] ' + CANARY },
    { content: 'Scheduled one-shot task c51c1976 (4 22 2 12 *).', tur: { id: 'c51c1976', humanSchedule: '4 22 2 12 *', recurring: false, durable: false, nextFireAt: new Date(2026, 11, 2, 22, 4).getTime() } });
  // без структурного результата (как в тестовой копии QA): id берётся из текста ответа
  j.call(now - 29 * 60e3, 'CronCreate', { cron: '47 * * * *', recurring: true, prompt: '[Удалённое] ' + CANARY }, { content: 'Scheduled recurring job cc33dd44 (Every hour at :47).', tur: [{ type: 'text', text: 'x' }] });
  j.call(now - 28 * 60e3, 'CronDelete', { id: 'cc33dd44' }, { content: 'Deleted' });
  j.call(now - 27 * 60e3, 'CronCreate', { cron: '30 23 * * *', recurring: true, prompt: '[' + 'Очень длинный заголовок задания для проверки обрезки до шестидесяти знаков и не больше' + '] ' + CANARY }, { content: 'Scheduled recurring job ee55ff66.' });
  j.call(now - 26 * 60e3, 'CronCreate', { cron: '0 15 2 12 *', recurring: false, prompt: '[Прошедшее разовое]' }, { content: 'Scheduled one-shot job 77889900.' });
  j.call(now - 25 * 60e3, 'CronCreate', { cron: '0 16 2 12 *', recurring: false, prompt: '[Сработавшее]' }, { content: 'Scheduled one-shot job 12345678.' });
  const scan = scanEvents(eventsOf(j), { startedAt: now - 86400e3 });
  const jobs = scheduledFromScan(scan, now);
  assert.deepEqual(jobs.map((x) => x.nextLabel), ['22:04', '23:30 (повтор)']);
  assert.equal(jobs[0].title, 'Проверка заставки Ep 001'); assert.equal(jobs[0].id, 'c51c1976');
  assert.ok(jobs[1].title.length <= 60);
  assert.ok(!JSON.stringify(jobs).includes('CANARY'));
  // задания из прошлого процесса не показываются
  assert.equal(scheduledFromScan(scanEvents(eventsOf(j), { startedAt: now - 60e3 }), now).length, 0);
  // CronList заменяет известный список; session_cron_carry — тоже
  const k = new J('k');
  k.call(now - 10e3, 'CronCreate', { cron: '0 20 2 12 *', recurring: false, prompt: '[Старое]' }, { tur: { id: 'aaaa1111', nextFireAt: new Date(2026, 11, 2, 20, 0).getTime() } });
  k.call(now - 8e3, 'CronCreate', { cron: '4 22 2 12 *', recurring: false, prompt: '[Выход Ep 001] шаги' }, { tur: { id: '7a5b3c03', recurring: false, nextFireAt: new Date(2026, 11, 2, 22, 4).getTime() } });
  k.call(now - 5e3, 'CronList', {}, { tur: { jobs: [{ id: '7a5b3c03', cron: '4 22 2 12 *', humanSchedule: '4 22 2 12 *', prompt: '[SECRET_CRONLIST_TITLE] ' + CANARY, durable: false, nextFireAt: new Date(2026, 11, 2, 22, 4).getTime() },
    { id: 'bbbb2222', cron: '0 11 * * 1-5', humanSchedule: '0 11 * * 1-5', prompt: '[SECRET_CRONLIST_TITLE2]', nextFireAt: null }] } });
  const kj = scheduledFromScan(scanEvents(eventsOf(k), { startedAt: now - 86400e3 }), now);
  // заголовок — только из входа CronCreate (по id); из результата CronList не берётся ничего, кроме id и времени
  assert.deepEqual(kj.map((x) => x.title), ['Выход Ep 001', 'задание по времени']);
  assert.ok(!JSON.stringify(kj).includes('SECRET'));
  assert.equal(kj[1].recurring, true);
  // снимок списка до старта процесса не учитывается
  assert.equal(scheduledFromScan(scanEvents(eventsOf(k), { startedAt: now - 1e3 }), now).length, 0);
  const c = new J('c');
  c.raw({ type: 'attachment', attachment: { type: 'session_cron_carry', tasks: [{ id: '5f3a1a29', cron: '13 6 4 12 *', prompt: '[W1: проверка голоса] ' + CANARY, createdAt: now - 3600e3, recurring: false }] }, timestamp: iso(now - 1000), uuid: 'x' });
  const cj = scheduledFromScan(scanEvents(eventsOf(c), { startedAt: now - 60e3 }), now);
  assert.equal(cj.length, 1); assert.equal(cj[0].nextLabel, '4.12 06:13');
});

test('незакрытые инструменты: последний запрос; прерывание; результат в обрезанной строке', () => {
  const j = new J('s');
  const id1 = j.tool(T0 - 120e3, 'Bash', { command: 'ffmpeg -i a b' });
  // следующее сообщение ассистента = старый инструмент закрыт, даже если строки с результатом нет
  j.call(T0 - 60e3, 'Read', { file_path: '/x' });
  const id3 = j.tool(T0 - 30e3, 'Bash', { command: 'python3 render.py' });
  let scan = scanEvents(eventsOf(j), {});
  assert.deepEqual(scan.pending.map((e) => e.id), [id3]);
  void id1;
  // результат пришёл в слишком длинной строке: видна только sourceToolAssistantUUID в хвосте
  const tailBytes = enc.encode('…"toolUseResult":{"x":1},"sourceToolAssistantUUID":"' + j._lastUuid + '","timestamp":"' + iso(T0 - 20e3) + '"}');
  const evs = eventsOf(j).concat(lightExtract(tailBytes, 99999));
  scan = scanEvents(evs, {});
  assert.equal(scan.pending.length, 0);
  // прерывание пользователем
  const k = new J('k'); k.tool(T0 - 10e3, 'Bash', { command: 'sleep 100' });
  const d = k.base('user', T0 - 5e3); d.message = { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] }; k.raw(d);
  assert.equal(scanEvents(eventsOf(k), {}).pending.length, 0);
});

test('состояния: застрял через 10 мин без событий; не застрял на 9 мин и пока идёт долгая команда', () => {
  const a = new J('a'); a.tool(T0 - 11 * 60e3, 'Bash', { command: 'python3 report.py' });
  let s = stateOf(a, { status: 'busy' });
  assert.equal(s.state, 'stuck'); assert.equal(s.since, T0 - 11 * 60e3);
  const b = new J('b'); b.tool(T0 - 9 * 60e3, 'WebSearch', { query: 'x' });
  s = stateOf(b, { status: 'busy' });
  assert.equal(s.state, 'working'); assert.equal(s.activity.kind, 'web_search');
  const c = new J('c'); c.tool(T0 - 10.5 * 60e3, 'Bash', { command: 'ffmpeg -i a b', timeout: 600000 });
  assert.equal(stateOf(c, { status: 'busy' }).state, 'working', 'Bash с таймаутом 10 мин ещё в пределах');
  // помощник пишет — не застрял
  const d = new J('d'); d.tool(T0 - 30 * 60e3, 'Agent', { description: 'долгий', prompt: 'x' });
  s = stateOf(d, { status: 'busy' }, T0, { helpers: [{ agentId: 'a9', running: true, lastEventAt: T0 - 60e3 }] });
  assert.equal(s.state, 'working'); assert.equal(s.activity.kind, 'subagents');
  // idle / offline
  assert.equal(stateOf(new J('e'), { status: 'idle' }).state, 'idle');
  const off = buildAgentState({ member, session: sess(), alive: false, scan: null, now: T0 });
  assert.equal(off.state, 'offline');
  assert.equal(buildAgentState({ member, session: null, alive: false, scan: null, now: T0 }).state, 'offline');
});

test('действие: печатает / инструмент / сообщение другому агенту (адресат без текста)', () => {
  const j = new J('s');
  j.call(T0 - 20e3, 'mcp__claude-in-chrome__computer', { action: 'screenshot' });
  let a = stateOf(j);
  assert.equal(a.activity.kind, 'browser'); assert.equal(a.activity.running, false);
  j.text(T0 - 10e3, 'Пишу ' + CANARY, { stop: null });
  a = stateOf(j);
  assert.equal(a.activity.kind, 'typing'); assert.equal(a.activity.label, 'пишет ответ');
  j.tool(T0 - 5e3, 'mcp__ccd_session_mgmt__send_message', { session_id: 'local_mgr', message: 'текст ' + CANARY });
  a = stateOf(j);
  assert.equal(a.activity.kind, 'messaging'); assert.equal(a.activity.label, 'сообщение → Менеджер');
  assert.equal(a.messaging.to, 'manager');
  assert.ok(!JSON.stringify(a).includes('CANARY'));
  // контекст из usage
  const u = new J('u'); u.asst(T0, [{ type: 'text', text: 'x' }], { usage: { input_tokens: 50, cache_read_input_tokens: 60000, cache_creation_input_tokens: 500, output_tokens: 3 } });
  assert.equal(stateOf(u).context.tokens, 60550);
});

test('heavy_queue.log: текущая задача — последний start без done', () => {
  const now = new Date(2026, 11, 2, 17, 0).getTime();
  const log = ['02.12 15:43:28 start  [p3] W2: пилот, глава 1 (сборка)', '02.12 16:01:30 done   W2: пилот, глава 1 (сборка) rc=0',
    '02.12 16:04:24 start  [p3] W2: пилот, глава 1 (сборка v2)', '02.12 16:07:00 start  [p3] W2: пилот, глава 1 (сборка v2)',
    '02.12 16:26:42 done   W2: пилот, глава 1 (сборка v2) rc=0'].join('\n');
  assert.equal(parseHeavyLog(log, now).current, null, 'оборванный запуск с тем же ярлыком не висит');
  const log2 = log + '\n02.12 16:50:00 start  [p5] W1: рендер ролика 006\n02.12 16:51:00 start  [p5] W1: вложенная озвучка\n02.12 16:52:00 done   W1: вложенная озвучка rc=0';
  const cur = parseHeavyLog(log2, now).current;
  assert.equal(cur.label, 'W1: рендер ролика 006'); assert.equal(cur.prio, 5);
  assert.deepEqual(parseTicketName('5-1796215200.123456-4242'), { prio: 5, at: 1796215200123, pid: 4242 });
  assert.equal(parseTicketName('мусор'), null);
});

test('лента скрама и лоток «Ждёт вас»: одна строка на вопрос, пометка «не в реестре»', () => {
  const feed = parseFeed({ _schema: { x: CANARY }, generated_at: '2026-12-02T17:58:30+05:00',
    waiting_for_user: [
      { id: 'Q1', question: 'Перезаливаем W3 #12 с новой озвучкой?', owner: 'Format Two', asked_by: ['Format Two', 'Менеджер'], status: 'waiting', options: [] },
      { id: 'Q2', question: 'Отвеченный', owner: 'Менеджер', status: 'answered' },
      { id: 'Q3', question: 'Снятый', owner: 'Менеджер', status: 'withdrawn' },
      { id: 'Q4', question: 'Ставим Channel Beta 007 на четверг 22:00? «Да» — ставлю 😊', owner: 'Менеджер', status: 'waiting' }],
    blockers: [{ id: 'Б1', title: 'Нет лицензии' }], alerts: [], actions: [], releases: { today: [] }, user_decisions: [{ id: 'UD1', quote: 'Да, заморозить' }] });
  assert.deepEqual(feed.waiting.map((q) => q.id), ['Q1', 'Q4']);
  assert.equal(feed.waiting[1].question, 'Ставим Channel Beta 007 на четверг 22:00? «Да» — ставлю 😊');
  assert.ok(!JSON.stringify(feed).includes('CANARY'), '_schema не копируется');
  const agents = [
    { id: 'writer3', name: 'Format Two', question: { source: 'wrap_up', at: 1, questions: [{ question: 'Перезаливаем W3 #12 с новой озвучкой?', options: ['Да', 'Нет'] }] } },
    { id: 'writer2', name: 'Format One', question: { source: 'ask_tool', at: 2, questions: [{ question: 'Какую обложку ставим на выпуск 12?', options: ['Вариант A', 'Вариант B'] }] } },
    { id: 'g', name: 'Гость', guest: true, question: { questions: [{ question: 'чужой' }] } },
  ];
  const inbox = buildInbox(agents, feed, (x) => ({ 'format two': 'writer3', 'менеджер': 'manager' })[String(x).toLowerCase()] || null);
  assert.equal(inbox.length, 3);
  assert.deepEqual(inbox[0].agentIds, ['writer3']); assert.deepEqual(inbox[0].options, ['Да', 'Нет']);
  assert.equal(inbox[2].note, 'не в реестре скрама'); assert.deepEqual(inbox[2].options, ['Вариант A', 'Вариант B']);
  assert.throws(() => parseFeed('{"waiting_for_user": ['));
});

test('team.json: своя схема и догадка QA; битый — понятная ошибка', () => {
  const t = normalizeTeam({ agents: [{ hostSessionId: 'local_1', agent: 'Менеджер', desk: 'manager-glass', channel: 'all' },
    { id: 'writer1', name: 'Channel Beta', hostSessionId: 'local_2', aliases: ['W1'] }, { hostSessionId: 'local_3', agent: 'Менеджер' }] });
  assert.deepEqual(t.agents.map((a) => a.id), ['manager-glass', 'writer1', 'менеджер']);
  assert.equal(t.agents[0].name, 'Менеджер'); assert.equal(t.showGuests, false);
  assert.throws(() => normalizeTeam('{ это не JSON'));
  assert.throws(() => normalizeTeam({ nope: 1 }), /agents/);
});

test('ограничение памяти: важные события переживают обрезку', () => {
  const evs = [{ k: 'tool', name: 'mcp__ccd_turn__update_plan', plan: { items: [] } }];
  for (let i = 0; i < 100; i++) evs.push({ k: 'text', pos: i });
  const tr = trimEvents(evs, 50, 10);
  assert.equal(tr.length, 11); assert.equal(tr[0].name, 'mcp__ccd_turn__update_plan');
});

test('отпечаток состояния не зависит от времени цикла', () => {
  const a = { generatedAt: '1', generatedAtMs: 1, cycle: { ms: 1 }, shared: { mac: { loadavg1: 1 }, studio: {} }, agents: [] };
  const b = { generatedAt: '2', generatedAtMs: 2, cycle: { ms: 9 }, shared: { mac: { loadavg1: 3 }, studio: {} }, agents: [] };
  assert.equal(stateFingerprint(a), stateFingerprint(b));
});

function iso(ms) { return new Date(ms).toISOString(); }

test('задания: время по cron, даже если приложение сработает чуть раньше (разброс)', () => {
  const now = new Date(2026, 11, 2, 18, 30).getTime();
  const j = new J('s');
  j.call(now - 60e3, 'CronCreate', { cron: '30 9 3 12 *', recurring: false, prompt: '[Встреча агентов — рассылка 09:30]' },
    { tur: { id: '2f45486e', recurring: false, nextFireAt: new Date(2026, 11, 3, 9, 29, 12).getTime() } });
  const jobs = scheduledFromScan(scanEvents(eventsOf(j), { startedAt: now - 86400e3 }), now);
  assert.equal(jobs[0].nextLabel, 'завтра 09:30');
  assert.equal(jobs[0].fireAt, new Date(2026, 11, 3, 9, 29, 12).getTime());
  // время прошло, срабатывания не видно (сессия была занята) — «ждёт свободной минуты», но не дольше 2 ч
  let late = scheduledFromScan(scanEvents(eventsOf(j), { startedAt: now - 86400e3 }), new Date(2026, 11, 3, 9, 45).getTime());
  assert.equal(late.length, 1); assert.equal(late[0].overdue, true); assert.match(late[0].nextLabel, /ждёт свободной минуты/);
  assert.equal(scheduledFromScan(scanEvents(eventsOf(j), { startedAt: now - 86400e3 }), new Date(2026, 11, 3, 11, 40).getTime()).length, 0);
  // сработало (запись с тем же текстом задания) — не показывается
  j.cronFire(new Date(2026, 11, 3, 9, 29, 12).getTime(), '[Встреча агентов — рассылка 09:30]');
  late = scheduledFromScan(scanEvents(eventsOf(j), { startedAt: now - 86400e3 }), new Date(2026, 11, 3, 9, 45).getTime());
  assert.equal(late.length, 0);
});


test('redact: 22 вида приватного (таблица QA) и обычный текст без искажений', () => {
  const cases = [
    ['Отправить на qa.canary@example.invalid?', /example\.invalid/], ['адрес <ivan.petrov+yt@gmail.com>', /gmail/],
    ['ключ sk-ant-api03-AbCdEf0123456789xyzXYZ', /sk-ant/], ['токен ghp_0123456789abcdefABCDEF0123456789abcd', /ghp_/],
    ['xoxb-123456789012-abcdefghij', /xoxb/], ['AKIAIOSFODNN7EXAMPLE', /AKIA/], ['AIza' + 'SyA-0123456789abcdefghijklmnopqrstu', /AIza/] /* фейк, склеен, чтобы сканер GitHub не принимал за ключ */,
    ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcDEF123_-xyz', /eyJ/], ['Authorization: Bearer abc.def-123', /abc\.def/],
    ['пароль: Qwerty123', /Qwerty/], ['код: 482915', /482915/], ['код подтверждения 482915', /482915/], ['your code is 482915', /482915/],
    ['звоните +7 701 234 56 78', /701/], ['тел. 8 (701) 234-56-78', /234-56/], ['карта 4111 1111 1111 1111', /4111 1111/],
    ['см. https://studio.example.com/video/AbC123/edit?token=xyz', /AbC123|token=xyz/],
    ['файл /Users/me/Documents/Private/notes.xlsx', /\/Users\/me\/|Личные/], ['файл ~/Documents/Private/notes.xlsx', /Личные/],
    ['id 0123456789abcdef0123456789abcdef', /0123456789abcdef0123/], ['ИИН 900101300123', /900101300123/], ['счёт KZ86125KZT5004100100', /KZ86125/],
  ];
  assert.equal(cases.length, 22);
  for (const [txt, leak] of cases) assert.ok(!leak.test(redact(txt)), 'утечка: ' + txt + ' → ' + redact(txt));
  for (const ok of ['Ставим Ep 007 на четверг 22:00? «Да» — ставлю 😊', 'Q1 2027: цели 130/180/230, часы 800/1 200/1 650',
    'Сравнение кодеков HEVC 2026 и h264', 'Episode 6, package 15.12', 'W2: пилот, глава 1 (сборка v2)', 'пишите me']) {
    assert.equal(redact(ok), ok, 'испорчено: ' + ok);
  }
});

test('Bash: тела heredoc и строки в кавычках не дают ложных «рендер/ffmpeg»', () => {
  assert.equal(stripHeredocs("python3 - <<'EOF'\nrender ffmpeg\nEOF\necho ok"), "python3 - <<'EOF'\necho ok");
  const cases = [
    ["python3 - <<'EOF'\nx = {\"shared.ttsBooth.kind\": \"render\"}\nEOF", 'command', /python-скрипт/],
    ['cat > gen.py <<EOF\nimport whisper; ffmpeg_render()\nEOF\npython3 gen.py', 'reading', /читает файлы/],
    ['echo "ffmpeg render blender" | grep render', 'command', /команда в терминале/],
    ['git commit -m "render ffmpeg"', 'command', /^git$/],
    ['bash -c "ffmpeg -i a.mp4 b.mp4"', 'video', /ffmpeg/],
    ['python3 tools/render_frames.py --all', 'render', /рендер/],
    ['mkdir "$HOME/.office-agents/signals/tts.lock" && tts_run.sh l.json out', 'tts', /замок напрямую/],
    ['rmdir ~/.office-agents/signals/tts.lock', 'tts', /освобождает/],
    ['nice -n 10 /Applications/Blender.app/Contents/MacOS/Blender -b x.blend', 'render', /Blender/],
    ['HEAVY_PRIO=0 sh ~/.office-agents/bin/heavy.sh "Channel Gamma QA: тестовый журнал" python3 x.py', 'render', /очередь heavy: Channel Gamma QA/],
    ["osascript -e 'tell application \"Safari\" to activate'", 'browser', /браузер/],
  ];
  for (const [cmd, kind, rx] of cases) { const r = classifyBash(cmd); assert.equal(r.kind, kind, cmd); assert.match(r.label, rx, cmd); }
  assert.equal(classifyBash('mkdir ~/.office-agents/signals/tts.lock').ttsLock, 'take');
  assert.equal(classifyBash('sh tools/heavy.sh "W2: озвучка главы 2" x').heavyLabel, 'W2: озвучка главы 2');
});

test('гость: только постоянная подпись по виду действия; waitingFor — белый список', () => {
  const j = new J('g');
  j.tool(T0 - 5000, 'Agent', { description: 'SECRET_AGENT_DESC', prompt: 'x' });
  const scan = scanEvents(eventsOf(j), {});
  const g = buildAgentState({ member: { id: 'guest-1', name: 'Гость' }, session: sess({ status: 'waiting', waitingFor: 'SECRET_WAITING_FOR' }), alive: true, scan, now: T0, guest: true });
  assert.ok(!JSON.stringify(g).includes('SECRET'), JSON.stringify(g));
  assert.equal(g.activity.label, 'запустил помощника'); assert.equal(g.activity.tool, null); assert.equal(g.waitingFor, null);
  for (const [cmd, k] of [['sh tools/heavy.sh "SECRET_HEAVY: x" y', 'рендер'], ['python3 SECRET_SCRIPT.py', 'команда']]) {
    const k2 = new J('h'); k2.tool(T0 - 1000, 'Bash', { command: cmd });
    const gg = buildAgentState({ member: { id: 'g', name: 'Г' }, session: sess(), alive: true, scan: scanEvents(eventsOf(k2), {}), now: T0, guest: true });
    assert.equal(gg.activity.label, k); assert.ok(!JSON.stringify(gg).includes('SECRET'));
  }
  assert.equal(waitingForLabel('SECRET_WAITING_FOR'), 'другое'); assert.equal(waitingForLabel('permission prompt'), 'разрешение');
  assert.equal(waitingForLabel('input needed'), 'нужен ввод'); assert.equal(waitingForLabel(''), null);
  const t = buildAgentState({ member, session: sess({ status: 'waiting', waitingFor: 'SECRET_WAITING_FOR' }), alive: true, scan: scanEvents([], {}), now: T0 });
  assert.equal(t.waitingFor, 'другое'); assert.ok(!JSON.stringify(t).includes('SECRET'));
});

test('адресат по имени хранится только хэшем, но узнаётся', () => {
  const j = new J('m'); j.tool(T0 - 1000, 'SendMessage', { to: 'Менеджер', message: 'x' });
  const evs = eventsOf(j);
  assert.ok(!JSON.stringify(evs).includes('Менеджер'));
  assert.equal(evs.find((e) => e.k === 'tool').msgTo, '#' + textHash('менеджер'));
});

test('план: wrap_up при работающих помощниках шаг не закрывает', () => {
  const j = new J('s');
  j.call(T0 - 9000, 'mcp__ccd_turn__update_plan', { items: [{ content: 'Ответить скраму', status: 'completed' }, { content: '3D-концепты (помощник)', status: 'in_progress' }] });
  j.call(T0 - 5000, 'mcp__ccd_turn__wrap_up', { recap: 'Помощники работают' });
  const scan = scanEvents(eventsOf(j), {});
  const p1 = planSummary(scan.plan, 1);
  assert.equal(p1.items[1].status, 'in_progress'); assert.equal(p1.closed, false); assert.equal(p1.note, 'итог подведён, помощники работают');
  const p0 = planSummary(scan.plan, 0);
  assert.equal(p0.items[1].status, 'completed'); assert.equal(p0.closed, true);
  const a = stateOf(j, { status: 'busy' }, T0, { helpers: [{ agentId: 'a9', running: true, lastEventAt: T0 - 1000 }] });
  assert.equal(a.plan.done, 1); assert.equal(a.plan.note, 'итог подведён, помощники работают');
});

test('своя задача heavy: идёт / ждёт память / ждёт очередь — по подписи «кто: что»', () => {
  const mk = () => { const j = new J('h'); j.tool(T0 - 1000, 'Bash', { command: 'sh tools/heavy.sh "Channel Gamma QA: тестовый журнал" python3 x.py' }); return scanEvents(eventsOf(j), {}); };
  const hl = 'Channel Gamma QA: тестовый журнал';
  const st = (heavyInfo) => buildAgentState({ member, session: sess(), alive: true, scan: mk(), now: T0, heavyInfo }).activity;
  assert.deepEqual([st({ phase: 'running', raw: hl, queueRaw: new Set() }).kind, st({ phase: 'running', raw: hl, queueRaw: new Set() }).label], ['render', 'проверка: Channel Gamma QA: тестовый журнал']);
  assert.match(st({ phase: 'waiting_memory', raw: hl, queueRaw: new Set() }).label, /^очередь: ждёт память — Channel Gamma QA/);
  const q = st({ phase: 'running', raw: 'W1: рендер', queueRaw: new Set([hl]) });
  assert.equal(q.kind, 'command'); assert.match(q.label, /^ждёт очередь heavy: Channel Gamma QA/);
});

test('лоток: вид записи из реестра (question | agenda), по умолчанию question', () => {
  const feed = parseFeed({ waiting_for_user: [{ id: 'Q1', question: 'Вопрос?', status: 'waiting' }, { id: 'Q3', question: 'Повестка на 4.12', status: 'waiting', kind: 'agenda' },
    { id: 'Q5', question: 'Странный вид', status: 'waiting', kind: 'x' }] });
  const inbox = buildInbox([], feed, () => null);
  assert.deepEqual(inbox.map((q) => q.kind), ['question', 'agenda', 'question']);
  const j = buildInbox([{ id: 'a', name: 'А', question: { at: 1, questions: [{ question: 'Из журнала?', options: [] }] } }], feed, () => null);
  assert.equal(j[3].kind, 'question');
});

test('указатель заданий: байтовый фильтр находит CronCreate/CronDelete/CronList/срабатывания, без дублей при слиянии', () => {
  const j = new J('c');
  filler0(j);
  const c1 = j.call(T0 - 9000, 'CronCreate', { cron: '4 22 2 12 *', recurring: false, prompt: '[Выход Ep 001] x' }, { content: 'Scheduled one-shot task c51c1976.', tur: { id: 'c51c1976', nextFireAt: 1 } });
  j.call(T0 - 8000, 'CronDelete', { id: 'c51c1976' }, { content: 'Deleted' });
  j.cronFire(T0 - 7000, '[Встреча] шаги');
  j.call(T0 - 6000, 'Read', { file_path: '/x' });
  const bytes = enc.encode(j.toString());
  const evs = scanCronLines(bytes, 0, bytes.length, 0);
  assert.deepEqual(evs.map((e) => e.k + (e.name ? ':' + e.name : '')), ['tool:CronCreate', 'result', 'tool:CronDelete', 'cronFire']);
  assert.equal(evs[1].cronId, 'c51c1976'); assert.ok(!JSON.stringify(evs).includes('Scheduled'));
  assert.equal(mergeCronEvents(evs, evs).length, 4);
  void c1;
  function filler0(x) { for (let i = 0; i < 5; i++) x.text(T0 - 10000, 'обычный текст ' + i); }
});


test('пропуск, который ещё не прочитан: advance к плану из-до пропуска не применяется, план и вопрос «могли устареть»', () => {
  const plan = (pos, items) => ({ k: 'tool', pos, name: 'mcp__ccd_turn__update_plan', plan: items ? { items } : { advance: true } });
  const evs = [plan(10, [{ content: 'старый 1', status: 'in_progress' }, { content: 'старый 2', status: 'pending' }]),
    { k: 'tool', pos: 20, name: 'mcp__ccd_turn__wrap_up', wrap: { recap: 'r', ask: 'Q?' } }, plan(5000, null)];
  const g = applyGapStaleness(evs, [[100, 4000]]);
  assert.equal(g.planStale, true); assert.equal(g.questionStale, true);
  assert.equal(g.events.length, 2, 'advance после пропуска выброшен');
  const sc = scanEvents(g.events, {});
  assert.equal(planSummary(sc.plan).current, 'старый 1', 'старый план не продвинут');
  // полный план после пропуска — не устарел, advance применяется
  const evs2 = [...evs.slice(0, 2), plan(4500, [{ content: 'новый 1', status: 'in_progress' }, { content: 'новый 2', status: 'pending' }]), plan(5000, null)];
  const g2 = applyGapStaleness(evs2, [[100, 4000]]);
  assert.equal(g2.planStale, false); assert.equal(planSummary(scanEvents(g2.events, {}).plan).current, 'новый 2');
  assert.equal(applyGapStaleness(evs, []).planStale, false);
  // слияние с указателем: прочитанные события главнее, без дублей
  const main = [{ k: 'tool', pos: 5, bi: 0, id: 'a', mid: 'm1' }];
  const merged = mergeIndexEvents(main, [{ k: 'tool', pos: 5, bi: 0, id: 'a' }, { k: 'human', pos: 1 }]);
  assert.deepEqual(merged.map((e) => [e.pos, e.mid || null]), [[1, null], [5, 'm1']]);
  // указатель сжимается: план — с последнего полного списка, задания — все
  const many = [plan(1, [{ content: 'a', status: 'pending' }]), ...Array.from({ length: 50 }, (_, i) => plan(2 + i, null)),
    plan(100, [{ content: 'b', status: 'pending' }]), plan(101, null), { k: 'tool', pos: 3, name: 'CronCreate', cron: { expr: '* * * * *' } }];
  const c = compactIndex(many);
  assert.deepEqual(c.map((e) => e.pos), [100, 101, 3]);
});

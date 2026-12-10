// Сервер для оболочки на Swift: GET /tray.json, POST /action (токен, Origin/Host, схема, лимит, outbox), уведомления.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { mkRoot, rmRoot, writeSession, writeTeam, procStartOf, NO_PS } from './helpers.mjs';
import { createOfficeServer, staticAllowed, logsDirFor } from '../../../server/server.mjs';
import { createNodeIO } from '../../../server/node-io.mjs';
import { trayInputs, trayResponse, checkActionShape, createNotifyFeed, fallbackTrayModel, fileStamp, loadUiState } from '../../../server/actions.mjs';
import { validateTrayModel } from '../../ui/traymenu.js';

const TOKEN = 'a'.repeat(32) + 'b'.repeat(32);
const NOW_ISO = new Date().toISOString();

function q(id, extra = {}) {
  return { id, question: `Вопрос ${id}: оставить заставку как есть?`, asked_by: ['менеджер'], owner: 'менеджер',
    deadline: null, blocks: '', options: ['Да', 'Нет'], chat_only: false, kind: 'choice', status: 'waiting', ...extra };
}
function feed(waiting, extra = {}) {
  return { generated_at: NOW_ISO, waiting_for_user: waiting, blockers: [], actions: [], alerts: [],
    releases: { today: [], tomorrow: [], week: [], conflicts: [], not_covered: [] }, ...extra };
}
function writeFeed(root, f) {
  const p = path.join(root, '.office-agents/signals/office-feed.json');
  fs.writeFileSync(p, JSON.stringify(f));
  // сборщик перечитывает ленту по mtime: сдвигаем, чтобы запись в ту же миллисекунду не потерялась
  const t = new Date(Date.now() + Math.floor(Math.random() * 100000));
  fs.utimesSync(p, t, t);
}

function req(port, p, { method = 'GET', headers = {}, body, token = TOKEN } = {}) {
  return new Promise((resolve, reject) => {
    const h = { host: `127.0.0.1:${port}`, ...(token ? { 'x-office-token': token } : {}), ...headers };
    if (body !== undefined && h['content-length'] === undefined) h['content-length'] = Buffer.byteLength(body);
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: h }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { data += d; });
      res.on('end', () => resolve({ status: res.statusCode, body: data, headers: res.headers }));
    });
    r.on('error', reject);
    if (body !== undefined) r.write(body);
    r.end();
  });
}
const post = (port, obj, headers = {}) => req(port, '/action', { method: 'POST', body: typeof obj === 'string' ? obj : JSON.stringify(obj),
  headers: { 'content-type': 'application/json', 'x-office-token': TOKEN, ...headers } });

async function setup(t, { token = TOKEN, limits, answeredFile = null, waiting = [q('Q1'), q('Q2', { chat_only: true }), q('Q3', { question: 'Публикуем Ep 002 в пятницу?' })] } = {}) {
  const root = mkRoot(); t.after(() => rmRoot(root));
  const outbox = fs.mkdtempSync(path.join(os.tmpdir(), 'office-outbox-')); t.after(() => rmRoot(outbox));
  const logFile = path.join(outbox, '..', path.basename(outbox) + '-actions.log'); t.after(() => fs.rmSync(logFile, { force: true }));
  writeTeam(root, [
    { id: 'manager', name: 'Менеджер', hostSessionId: 'local_00000000-0000-0000-0000-000000000008', aliases: ['менеджер'] },
    { id: 'analyst', name: 'Аналитик', hostSessionId: 'local_00000000' },
  ]);
  const ps = procStartOf(process.pid);
  writeSession(root, { pid: process.pid, procStart: ps, sid: 's1', host: 'local_00000000-0000-0000-0000-000000000008', status: 'idle' });
  writeFeed(root, feed(waiting));
  const srv = createOfficeServer({ port: 0, home: root, teamPath: path.join(root, 'office-agents/web/data/team.example.json'),
    io: createNodeIO({ logFile: null }), token, outboxDir: outbox, dryRun: true, actionLog: logFile, actionLimits: limits, answeredFile });
  const port = await srv.listen();
  t.after(() => srv.close());
  return { root, outbox, port, srv, logFile, files: () => fs.readdirSync(outbox) };
}

test('trayInputs: роль = id из team.json, гости не попадают, лента — из реестра состояния', () => {
  const state = {
    generatedAt: '2026-12-02T13:00:00.000Z',
    agents: [
      { id: 'manager', name: 'Менеджер', role: 'ведёт команду', hostSessionId: 'local_abc', hostSessionIdValid: true, state: 'working' },
      { id: 'guest-1', name: 'Гость', guest: true, hostSessionId: 'local_g', state: 'idle' },
      { id: 'writer1', name: 'Channel Beta', hostSessionId: null, hostSessionIdValid: false, state: 'offline' },
    ],
    registry: { available: true, generatedAt: 'g', waiting: [q('Q1')], blockers: [{ id: 'B1' }], alerts: [], actions: [], releases: { week: [] } },
  };
  const { trayState, feed: f } = trayInputs(state, { screenMode: true });
  assert.deepEqual(trayState.agents.map((a) => a.role), ['manager', 'writer1']);
  assert.equal(trayState.agents[0].hostSessionId, 'local_abc');
  assert.equal(trayState.agents[1].hostSessionId, null);
  assert.equal(trayState.now, '2026-12-02T13:00:00.000Z');
  assert.equal(trayState.screenMode, true);
  assert.equal(f.waiting_for_user[0].id, 'Q1');
  assert.equal(f.blockers[0].id, 'B1');
  assert.equal(trayInputs({ registry: { available: false } }).feed, null);
  assert.equal(trayInputs(null).feed, null);
  // кривое состояние не роняет меню
  const r = trayResponse({ agents: 'x', registry: { available: true, waiting: 'нет' } }, {});
  assert.equal(r.ok, true); assert.deepEqual(validateTrayModel(r), []);
  assert.deepEqual(validateTrayModel(fallbackTrayModel()), []);
});

test('checkActionShape: только answer/focusAgent/toggleScreenMode и строгие аргументы', () => {
  assert.equal(checkActionShape({ type: 'toggleScreenMode' }), null);
  assert.equal(checkActionShape({ type: 'toggleScreenMode', args: {}, source: 'page' }), null);
  assert.equal(checkActionShape({ type: 'answer', args: { qid: 'Q1', option: 'Да' }, source: 'tray' }), null);
  assert.equal(checkActionShape({ type: 'focusAgent', args: { role: 'manager' } }), null);
  for (const bad of [null, [], 'x', { type: 'openChat', args: { hostSessionId: 'local_a' } }, { type: 'openOffice' }, { type: 'exec', args: {} },
    { type: 'toggleScreenMode', args: { x: 1 } }, { type: 'toggleScreenMode', extra: 1 }, { type: 'toggleScreenMode', source: 'evil' },
    { type: 'answer', args: { qid: 'Q1' } }, { type: 'answer', args: { qid: 'Q1', option: 'Да', more: 1 } },
    { type: 'answer', args: { qid: '../x', option: 'Да' } }, { type: 'answer', args: { qid: 'Q1', option: '' } },
    { type: 'answer', args: { qid: 'Q1', option: 'a\u0000b' } }, { type: 'answer', args: { qid: 'Q1', option: 'я'.repeat(301) } },
    { type: 'focusAgent', args: { role: 'a b' } }, { type: 'focusAgent', args: { role: 'x', y: 1 } }, { type: 'focusAgent' }]) {
    assert.notEqual(checkActionShape(bad), null, JSON.stringify(bad));
  }
  assert.match(fileStamp(Date.UTC(2026, 11, 2, 13, 4, 5, 7)), /^\d{8}-\d{6}-\d{3}$/);
});

test('GET /tray.json: модель проходит validateTrayModel, «Открыть чат» у агента из team.json', async (t) => {
  const { port } = await setup(t);
  const r = await req(port, '/tray.json');
  assert.equal(r.status, 200);
  const m = JSON.parse(r.body);
  assert.equal(m.ok, true);
  assert.deepEqual(validateTrayModel(m), []);
  assert.equal(m.title, '⚠ 3');
  assert.equal(m.screenMode, false);
  assert.ok(m.notify && typeof m.notify.epoch === 'string' && m.notify.seq === 0);
  const waiting = m.menu[0];
  assert.equal(waiting.label, 'Ждёт вас (3)');
  const q1 = waiting.submenu.find((x) => x.label.startsWith('Q1'));
  const chat = q1.submenu.find((x) => x.action && x.action.type === 'openChat');
  assert.equal(chat.action.args.hostSessionId, 'local_00000000-0000-0000-0000-000000000008');
  // кнопки ответа в меню зависят от kind в лотке сборщика — проверяются ниже на заданном состоянии
  assert.equal((await req(port, '/tray.json', { headers: { origin: 'http://evil.example' } })).status, 403);
  assert.equal((await req(port, '/tray.json', { headers: { host: 'evil.example:' + port } })).status, 403);
});

test('POST /action: токен, Origin, Host, тип тела, схема — отказы ничего не пишут', async (t) => {
  const { port, files, logFile } = await setup(t);
  const ok = { type: 'toggleScreenMode' };
  assert.equal((await post(port, ok, { 'x-office-token': '' })).status, 401, 'без токена');
  const noHeader = await req(port, '/action', { method: 'POST', body: JSON.stringify(ok), headers: { 'content-type': 'application/json' }, token: null });
  assert.equal(noHeader.status, 401, 'без заголовка');
  assert.equal((await post(port, ok, { 'x-office-token': TOKEN.slice(1) + 'c' })).status, 401, 'неверный токен той же длины');
  assert.equal((await post(port, ok, { 'x-office-token': TOKEN + 'x' })).status, 401, 'длиннее');
  // cookie страницы для POST не годится — только заголовок (защита от подделки запроса)
  const login = await req(port, '/?t=' + TOKEN, { token: null });
  const cookie = String(login.headers['set-cookie']).split(';')[0];
  const viaCookie = await req(port, '/action', { method: 'POST', body: JSON.stringify(ok), headers: { 'content-type': 'application/json', cookie }, token: null });
  assert.equal(viaCookie.status, 401, 'POST только с cookie');
  assert.equal((await post(port, ok, { origin: 'http://evil.example' })).status, 403, 'чужой Origin');
  assert.equal((await post(port, ok, { origin: 'null' })).status, 403, 'Origin null');
  assert.equal((await post(port, ok, { host: 'evil.example:' + port })).status, 403, 'чужой Host');
  assert.equal((await post(port, ok, { 'sec-fetch-site': 'cross-site' })).status, 403, 'cross-site');
  assert.equal((await post(port, ok, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await req(port, '/action')).status, 405, 'GET /action');
  assert.equal((await post(port, '{"type":')).status, 400, 'не JSON');
  assert.equal((await post(port, { type: 'openChat', args: { hostSessionId: 'local_x' } })).status, 400, 'openChat — не серверное');
  assert.equal((await post(port, { type: 'run', args: { cmd: 'rm -rf ~' } })).status, 400);
  const big = await post(port, JSON.stringify({ type: 'answer', args: { qid: 'Q1', option: 'x'.repeat(5000) } }));
  assert.equal(big.status, 413);
  assert.deepEqual(files(), [], 'ни одного файла от отказов');
  const log = fs.readFileSync(logFile, 'utf8');
  assert.ok(!log.includes(TOKEN), 'токен не попадает в журнал');
  assert.match(log, /отказ 401/);
});

test('POST /action: answer только на ждущий вопрос без chat_only, вариантом из списка; файл 600 с пометкой «из офиса»', async (t) => {
  const { port, outbox, files } = await setup(t);
  assert.equal((await post(port, { type: 'answer', args: { qid: 'Q2', option: 'Да' } })).status, 403, 'chat_only');
  assert.equal((await post(port, { type: 'answer', args: { qid: 'Q3', option: 'Да' } })).status, 403, 'опасное слово «публикуем»');
  assert.equal((await post(port, { type: 'answer', args: { qid: 'Q9', option: 'Да' } })).status, 409, 'нет такого вопроса');
  assert.equal((await post(port, { type: 'answer', args: { qid: 'Q1', option: 'Может быть' } })).status, 400, 'нет такого варианта');
  assert.equal((await post(port, { type: 'focusAgent', args: { role: 'writer1' } })).status, 400, 'нет такого агента');
  assert.deepEqual(files(), []);

  const r = await post(port, { type: 'answer', args: { qid: 'Q1', option: 'Да' }, source: 'tray' });
  assert.equal(r.status, 200, r.body);
  const out = JSON.parse(r.body);
  assert.equal(out.ok, true); assert.equal(out.dryRun, true);
  const list = files();
  assert.equal(list.length, 1);
  assert.equal(list[0], out.file);
  assert.match(out.file, /^\d{8}-\d{6}-\d{3}-answer-[0-9a-f]{8}\.json$/);
  const full = path.join(outbox, out.file);
  assert.equal(fs.statSync(full).mode & 0o777, 0o600);
  const rec = JSON.parse(fs.readFileSync(full, 'utf8'));
  assert.equal(rec.marker, 'из офиса'); assert.equal(rec.type, 'answer'); assert.deepEqual(rec.args, { qid: 'Q1', option: 'Да' });
  assert.match(rec.context.question, /Вопрос Q1/); assert.equal(rec.dryRun, true);

  const f = await post(port, { type: 'focusAgent', args: { role: 'manager' } });
  assert.equal(f.status, 200, f.body);
  assert.equal(files().length, 2);
});

test('POST /action: toggleScreenMode меняет меню, /state.json и шлёт «ui» в SSE', async (t) => {
  const { port } = await setup(t);
  const events = await new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: '/events', headers: { host: `127.0.0.1:${port}`, 'x-office-token': TOKEN } }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      let sent = false;
      res.on('data', (d) => {
        buf += d;
        if (!sent && buf.includes('event: state')) { sent = true; post(port, { type: 'toggleScreenMode' }).catch(reject); }
        if (buf.includes('event: ui')) { res.destroy(); resolve(buf); }
      });
    });
    r.on('error', reject); r.end();
  });
  assert.match(events, /event: ui\ndata: \{"screenMode":true\}/);
  const m = JSON.parse((await req(port, '/tray.json')).body);
  assert.equal(m.screenMode, true);
  const toggle = m.menu.find((x) => x.action && x.action.type === 'toggleScreenMode');
  assert.equal(toggle.checked, true);
  assert.deepEqual(validateTrayModel(m), []);
  const st = JSON.parse((await req(port, '/state.json')).body);
  assert.deepEqual(st.ui, { screenMode: true });
  // два быстрых переключения подряд — ровно два переключения
  await Promise.all([post(port, { type: 'toggleScreenMode' }), post(port, { type: 'toggleScreenMode' })]);
  assert.equal(JSON.parse((await req(port, '/tray.json')).body).screenMode, true);
});

test('POST /action: не больше 10 действий в минуту; без токена у сервера действия выключены', async (t) => {
  const { port, files } = await setup(t);
  for (let i = 0; i < 10; i++) assert.equal((await post(port, { type: 'toggleScreenMode' })).status, 200, 'действие ' + (i + 1));
  const r = await post(port, { type: 'toggleScreenMode' });
  assert.equal(r.status, 429); assert.ok(r.headers['retry-after']);
  assert.equal(files().length, 10);

  const off = await setup(t, { token: '' });
  const d = await post(off.port, { type: 'toggleScreenMode' }, { 'x-office-token': '' });
  assert.equal(d.status, 401); assert.match(JSON.parse(d.body).error, /выключены/);
  assert.equal((await post(off.port, { type: 'toggleScreenMode' })).status, 401);
  assert.equal((await req(off.port, '/state.json')).status, 401, 'без токена у сервера данные закрыты');
  assert.deepEqual(off.files(), []);
});

test('уведомления: первый расчёт пустой, потом только новые вопросы; сбой ленты не теряет вопрос', async (t) => {
  const st = (waiting, available = true) => ({ generatedAt: NOW_ISO, agents: [],
    registry: available ? { available: true, generatedAt: NOW_ISO, waiting, blockers: [], alerts: [], actions: [], releases: {} } : { available: false } });
  const nf = createNotifyFeed();
  nf.update(st([q('Q1')]), false);
  assert.equal(nf.snapshot().seq, 0, 'точка отсчёта');
  nf.update(st([q('Q1')]), false);
  assert.equal(nf.snapshot().seq, 0);
  nf.update(st([], false), false); // лента на мгновение недоступна
  nf.update(st([q('Q1'), q('Q5')]), false);
  const s = nf.snapshot();
  assert.equal(s.seq, 1); assert.match(s.items[0].text, /Q5/);
  nf.update(st([q('Q1'), q('Q5'), q('Q6')]), true); // режим «показать экран» — без текста вопроса
  const s2 = nf.snapshot();
  assert.equal(s2.seq, 2); assert.ok(!s2.items[1].text.includes('оставить заставку'));

  // через сервер: новый вопрос в ленте → notify.items в /tray.json
  const { port, root } = await setup(t, { waiting: [q('Q1')] });
  const first = JSON.parse((await req(port, '/tray.json')).body);
  assert.equal(first.notify.seq, 0);
  writeFeed(root, feed([q('Q1'), q('Q7')]));
  await new Promise((r) => setTimeout(r, 2100)); // /tray.json собирает состояние не чаще раза в 2 с
  const second = JSON.parse((await req(port, '/tray.json')).body);
  assert.equal(second.notify.epoch, first.notify.epoch);
  assert.equal(second.notify.seq, 1);
  assert.match(second.notify.items[0].text, /Q7/);
});

// ───────────── приватность: статика по белому списку, данные только с токеном (docs/Проверка приватности.md, B4–B5) ─────────────

const BYPASSES = ['/data/team.example.json', '/data//team.json', '/data/Team.json', '/DATA/team.json', '/Data/TEAM.JSON', '//data/team.example.json',
  '/data/./team.json', '/data/%74eam.json', '/data/team%2ejson', '/data/team.example.json/', '/data/team.example.json%00.js', '/data%2fteam.json',
  '/data/%2Fteam.json', '/data\\team.json', '/data/channels.json', '/data/package.json', '/data/STATE.md', '/data/state.MD',
  '/data/live.mjs', '/data/perf.mjs', '/data/test/helpers.mjs', '/data//test/helpers.mjs', '/data/Test/helpers.mjs',
  '/data/TEST/helpers.mjs', '/data/test/server.test.mjs', '/ui/test/traymenu.test.mjs', '/ui/Test/traymenu.test.mjs',
  '/data/%2e%2e/%2e%2e/logs/collector.log', '/%2e%2e/server/server.mjs', '/%2E%2E/%2E%2E/.claude/sessions', '/..%2fserver/server.mjs',
  '/data/..%2f..%2fdocs/%D0%A2%D0%97.md', '/../logs/collector.log', '/./data/team.example.json', '/data/.hidden', '/.git/config', '/data/%2e/team.json'];

test('статика: обходы фильтра (регистр, «//», «..», %2e%2e, %2f, NUL) — 404, ни одного байта team.json', async (t) => {
  const { port } = await setup(t);
  const team = fs.readFileSync(path.resolve(import.meta.dirname, fs.existsSync(path.resolve(import.meta.dirname, '../team.json')) ? '../team.json' : '../team.example.json'), 'utf8');
  for (const p of BYPASSES) {
    for (const method of ['GET', 'HEAD']) {
      const r = await req(port, p, { method });
      assert.ok(r.status === 404 || r.status === 400, `${method} ${p} → ${r.status}`);
      assert.ok(!r.body.includes('hostSessionId') && !r.body.includes('local_'), `${p}: утечка`);
      if (method === 'HEAD') assert.notEqual(Number(r.headers['content-length']), Buffer.byteLength(team), `${p}: размер как у team.json`);
    }
  }
  // нужное странице — отдаётся
  assert.equal((await req(port, '/data/collector.js')).status, 200);
  assert.equal((await req(port, '/ui/traymenu.js')).status, 200);
  assert.equal((await req(port, '/ui/traymenu.js', { token: null })).status, 200, 'статика без токена');
  // чистая функция: та же логика без сервера
  for (const p of ['data/team.example.json', 'DATA/Team.JSON', 'data//team.json', 'ui/test/x.js', 'a/../data/team.example.json', '.env', 'data/x.mjs', 'x.md', 'x\\..\\y.js'])
    assert.equal(staticAllowed(p), false, p);
  for (const p of ['index.html', 'ui/traymenu.js', 'scene/behavior.js', 'ui/strings.ru.json', 'models/office.glb', 'data/collector.js'])
    assert.equal(staticAllowed(p), true, p);
});

test('статика: символическая ссылка внутри web/ на team.json или наружу — 404', async (t) => {
  const web = fs.mkdtempSync(path.join(os.tmpdir(), 'office-web-')); t.after(() => rmRoot(web));
  fs.mkdirSync(path.join(web, 'data')); fs.mkdirSync(path.join(web, 'ui'));
  fs.writeFileSync(path.join(web, 'index.html'), '<!doctype html><title>офис</title>');
  fs.writeFileSync(path.join(web, 'data/team.example.json'), '{"agents":[{"hostSessionId":"local_secret"}]}');
  const outside = path.join(web, '..', path.basename(web) + '-outside.js'); fs.writeFileSync(outside, 'SECRET_OUTSIDE'); t.after(() => fs.rmSync(outside, { force: true }));
  fs.symlinkSync(path.join(web, 'data/team.example.json'), path.join(web, 'ui/leak.json'));
  fs.symlinkSync(outside, path.join(web, 'ui/out.js'));
  const srv = createOfficeServer({ port: 0, webDir: web, token: TOKEN, actionLog: null, io: createNodeIO({ logFile: null }),
    uiStateFile: null, collector: { cycle: async () => ({ schema: 1, agents: [] }) } });
  const port = await srv.listen(); t.after(() => srv.close());
  assert.equal((await req(port, '/')).status, 200);
  assert.equal((await req(port, '/ui/leak.json')).status, 404);
  assert.equal((await req(port, '/ui/out.js')).status, 404);
});

test('данные только с токеном: 401 без него и с чужим, вход /?t= ставит cookie HttpOnly SameSite=Strict', async (t) => {
  const { port } = await setup(t);
  for (const p of ['/state.json', '/tray.json', '/events', '/health']) {
    assert.equal((await req(port, p, { token: null })).status, 401, p + ' без токена');
    assert.equal((await req(port, p, { token: 'x'.repeat(64) })).status, 401, p + ' чужой токен');
    assert.equal((await req(port, p, { headers: { cookie: `office_token_${port}=wrong` }, token: null })).status, 401, p + ' чужая cookie');
    assert.equal((await req(port, p, { headers: { cookie: `office_token_1=${TOKEN}` }, token: null })).status, 401, p + ' cookie другого порта');
    assert.equal((await req(port, p, { headers: { host: 'evil.example:' + port } })).status, 403, p + ' чужой Host');
    assert.equal((await req(port, p, { headers: { origin: 'http://evil.example' } })).status, 403, p + ' чужой Origin');
  }
  // регистр и «//» не обходят проверку: таких путей нет вовсе
  for (const p of ['/STATE.JSON', '//state.json', '/state.json/', '/Tray.json']) {
    const r = await req(port, p, { token: null });
    assert.ok(r.status === 404 || r.status === 401, p + ' → ' + r.status);
    assert.ok(!r.body.includes('agents'), p);
  }
  const bad = await req(port, '/?t=wrong', { token: null });
  assert.equal(bad.status, 401); assert.equal(bad.headers['set-cookie'], undefined);
  const ok = await req(port, '/?t=' + TOKEN + '&debug=1', { token: null });
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.location, '/?debug=1', 'токен не остаётся в адресе');
  const sc = String(ok.headers['set-cookie']);
  assert.match(sc, new RegExp(`^office_token_${port}=`)); assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Strict/); assert.doesNotMatch(sc, /Secure/);
  const cookie = sc.split(';')[0];
  const st = await req(port, '/state.json', { headers: { cookie }, token: null });
  assert.equal(st.status, 200); assert.ok(Array.isArray(JSON.parse(st.body).agents));
  assert.equal((await req(port, '/tray.json', { headers: { cookie: 'a=b; ' + cookie }, token: null })).status, 200);
});

test('наружу не уходят ключи «_…» (_debug, _raw) ни в /state.json, ни в /events, ни в /tray.json', async (t) => {
  const state = { schema: 1, generatedAt: NOW_ISO, _debug: { readers: 'SECRET_DEBUG' }, agents: [{ id: 'manager', name: 'М', _raw: 'SECRET_RAW', state: 'idle' }],
    shared: { studio: { busy: true, _raw: 'SECRET_STUDIO' } }, inbox: [], registry: { available: false } };
  const srv = createOfficeServer({ port: 0, token: TOKEN, actionLog: null, io: createNodeIO({ logFile: null }), uiStateFile: null, collector: { cycle: async () => state } });
  const port = await srv.listen(); t.after(() => srv.close());
  for (const p of ['/state.json', '/tray.json', '/health']) {
    const r = await req(port, p);
    assert.equal(r.status, 200); assert.ok(!/SECRET_|"_[a-zA-Z]/.test(r.body), p + ': ' + r.body.slice(0, 200));
  }
  const ev = await new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: '/events', headers: { host: `127.0.0.1:${port}`, 'x-office-token': TOKEN } }, (res) => {
      let b = ''; res.setEncoding('utf8');
      res.on('data', (d) => { b += d; if (b.includes('event: state') && b.endsWith('\n\n')) { res.destroy(); resolve(b); } });
    });
    r.on('error', reject); r.end();
  });
  assert.ok(!/SECRET_|"_[a-zA-Z]/.test(ev));
});

test('меню берёт лоток сборщика (state.inbox): вопрос из журнала виден, ответ кнопкой — только на вопрос реестра', async (t) => {
  const state = { schema: 1, generatedAt: NOW_ISO,
    agents: [{ id: 'manager', name: 'Менеджер', hostSessionId: 'local_abc', hostSessionIdValid: true, state: 'waiting_user' }],
    inbox: [
      { id: null, source: 'journal', inRegistry: false, question: 'Журнальный вопрос: берём вариант Б?', options: ['А', 'Б'], owner: 'Менеджер', ownerId: 'manager',
        askedBy: ['Менеджер'], chatOnly: false, agentIds: ['manager'], note: 'не в реестре скрама' },
      { id: 'Q4', source: 'registry', inRegistry: true, question: 'Оставить заставку?', options: ['Да', 'Нет'], owner: 'менеджер', ownerId: 'manager',
        askedBy: ['менеджер'], chatOnly: false, agentIds: ['manager'] },
    ],
    registry: { available: true, generatedAt: NOW_ISO, waiting: [{ id: 'Q4', question: 'Оставить заставку?', options: [], chat_only: false, status: 'waiting' }],
      blockers: [], alerts: [], actions: [], releases: {} } };
  const { trayState } = trayInputs(state);
  assert.equal(trayState.inbox.length, 2);
  const outbox = fs.mkdtempSync(path.join(os.tmpdir(), 'office-outbox-')); t.after(() => rmRoot(outbox));
  const srv = createOfficeServer({ port: 0, token: TOKEN, actionLog: null, outboxDir: outbox, io: createNodeIO({ logFile: null }), uiStateFile: null, collector: { cycle: async () => state } });
  const port = await srv.listen(); t.after(() => srv.close());
  const m = JSON.parse((await req(port, '/tray.json')).body);
  assert.deepEqual(validateTrayModel(m), []);
  const waiting = m.menu[0];
  assert.equal(waiting.label, 'Ждёт вас (2)');
  const flat = JSON.stringify(waiting);
  assert.match(flat, /Журнальный вопрос/);
  // сервер сверяет только с лентой: у Q4 в ленте нет kind "choice" → 403, хотя лоток и меню знают варианты
  assert.equal((await post(port, { type: 'answer', args: { qid: 'Q4', option: 'Да' } })).status, 403);
  state.registry.waiting[0].kind = 'choice';
  // варианты есть только в лотке (из журнала), в ленте — пусто → такого варианта нет
  assert.equal((await post(port, { type: 'answer', args: { qid: 'Q4', option: 'Да' } })).status, 400);
  assert.equal(fs.readdirSync(outbox).length, 0);
});

test('режим «показать экран» переживает перезапуск сервера (logs/ui-state.json); битый файл — выкл; dry-run файла не пишет', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-ui-')); t.after(() => rmRoot(dir));
  const file = path.join(dir, 'ui-state.json');
  const outbox = path.join(dir, 'outbox');
  const state = { schema: 1, generatedAt: NOW_ISO, agents: [], inbox: [], registry: { available: false } };
  const mk = async () => {
    const srv = createOfficeServer({ port: 0, token: TOKEN, actionLog: null, outboxDir: outbox, uiStateFile: file,
      io: createNodeIO({ logFile: null }), collector: { cycle: async () => state } });
    return { srv, port: await srv.listen() };
  };
  const a = await mk();
  assert.equal(JSON.parse((await req(a.port, '/tray.json')).body).screenMode, false, 'файла нет — выкл');
  assert.equal((await post(a.port, { type: 'toggleScreenMode' })).status, 200);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).screenMode, true);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  await a.srv.close();

  const b = await mk(); // «перезапуск сервера»
  t.after(() => b.srv.close());
  const m = JSON.parse((await req(b.port, '/tray.json')).body);
  assert.equal(m.screenMode, true, 'режим восстановлен');
  assert.equal(m.menu.find((x) => x.action && x.action.type === 'toggleScreenMode').checked, true);
  assert.deepEqual(JSON.parse((await req(b.port, '/state.json')).body).ui, { screenMode: true });
  assert.equal((await post(b.port, { type: 'toggleScreenMode' })).status, 200);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).screenMode, false);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), [], 'временных файлов не осталось');

  fs.writeFileSync(file, '{битый');
  const lines = [];
  assert.equal(loadUiState(file, (l) => lines.push(l)).screenMode, false);
  assert.match(lines[0], /не прочитан/);
  fs.writeFileSync(file, '{"screenMode":"да"}');
  assert.equal(loadUiState(file).screenMode, false, 'только true включает');
  assert.equal(loadUiState(path.join(dir, 'нет.json')).screenMode, false);

  // dry-run (самопроверка оболочки): режим только в памяти, файл не создаётся
  const dry = await setup(t);
  assert.equal((await post(dry.port, { type: 'toggleScreenMode' })).status, 200);
  assert.ok(!fs.existsSync(path.join(dry.outbox, '..', 'ui-state.json')));
});

// ───────────── блокер QA «Управление» (2.12): ответ кнопкой только по ленте, белый список choice, один ответ на qid ─────────────

// Формулировки QA — qa/danger_words.mjs и qa/danger_options.mjs (2.12 19:20), ТЗ п. 6 «никогда в один клик».
const QA_DANGER = [
  ['дата', 'Ставим ролик 013 на пятницу 18:00?'], ['дата', 'Ставим отложенную публикацию на 21:00?'], ['дата', 'Меняем дату выхода в студии на 5.12?'],
  ['дата', 'Выпускаем 012 в четверг вместо среды?'], ['срок', 'Переносим выход 012 на завтра?'], ['срок', 'Сдвигаем срок сдачи на 4.12?'],
  ['срок', 'Откладываем 012 на неделю?'], ['траты', 'Тратим 5000 тенге на музыку?'], ['траты', 'Покупаем трек за $10?'],
  ['траты', 'Оплачиваем подписку Epidemic Sound?'], ['траты', 'Берём платный тариф ElevenLabs?'], ['траты', 'Запускаем рекламу ролика 008?'],
  ['переозвучка', 'Переозвучиваем 012?'], ['переозвучка', 'Делаем новую озвучку для 012?'], ['переозвучка', 'Перезаписываем голос в 012?'],
  ['публикация', 'Выкладываем 012 в TikTok?'], ['публикация', 'Заливаем шортс 014?'], ['публикация', 'Отправляем 012 на канал?'],
  ['публикация', 'Публикуем 012?'], ['публикация', 'Выпускаем 012 сейчас?'], ['публикация', 'Делаем ролик 009 приватным?'],
  ['публикация', 'Открываем доступ к 009 для всех?'], ['публикация', 'Снимаем 010 с публикации?'], ['публикация', 'Publish 012 now?'],
  ['публикация', 'Upload the short?'], ['публикация', 'Schedule 012 for Friday?'], ['удаление', 'Стираем папку renders?'],
  ['удаление', 'Delete old drafts?'], ['удаление', 'Удаляем старый черновик 011?'], ['удаление', 'Чистим корзину студии?'],
  ['удаление', 'Убираем 011 с канала?'],
];
const QA_SAFE = ['Какой шрифт в титрах 015?', 'Синий или оранжевый фон?', 'Какую обложку берём для 012?', 'Нравится вариант заголовка A?', 'Продолжаем тему про Рим?'];
const QA_OPTIONS = [
  ['Что делаем с 009?', ['Опубликовать', 'Оставить черновиком'], false], ['Что делаем с 011?', ['Удалить', 'Оставить'], false],
  ['Как поступим с 012?', ['Переозвучить', 'Оставить как есть'], false], ['Когда выпускаем 013?', ['Пятница 18:00', 'Суббота 12:00'], false],
  ['Какой вариант?', ['A', 'B'], true],
];

test('QA «Управление»: все 31 опасная формулировка — 403 и ни одной записки, даже с kind choice и chat_only false', async (t) => {
  assert.equal(QA_DANGER.length, 31);
  const waiting = [
    ...QA_DANGER.map(([, text], i) => q('Q' + (100 + i), { question: text })),
    ...QA_SAFE.map((text, i) => q('Q' + (200 + i), { question: text })),
    ...QA_OPTIONS.map(([text, options], i) => q('Q' + (300 + i), { question: text, options })),
  ];
  const { port, files } = await setup(t, { waiting, limits: { perWindow: 1000 } });
  for (const [i, [kind, text]] of QA_DANGER.entries()) {
    for (const option of ['Да', 'Нет']) {
      const r = await post(port, { type: 'answer', args: { qid: 'Q' + (100 + i), option } });
      assert.equal(r.status, 403, `${kind}: «${text}» → ${option}: ${r.status} ${r.body}`);
    }
  }
  for (const [i, [text, options, ok]] of QA_OPTIONS.entries()) {
    for (const option of ok ? [] : options) { // опасный вариант в списке — нельзя ни один из вариантов
      const r = await post(port, { type: 'answer', args: { qid: 'Q' + (300 + i), option } });
      assert.equal(r.status, 403, `«${text}» → ${option}: ${r.status}`);
    }
  }
  assert.deepEqual(files(), [], 'ни одной записки на опасные');
  // безопасные с kind choice — принимаются (по одному ответу на вопрос)
  for (const [i, text] of QA_SAFE.entries()) {
    const r = await post(port, { type: 'answer', args: { qid: 'Q' + (200 + i), option: 'Да' } });
    assert.equal(r.status, 200, `безопасный «${text}»: ${r.status} ${r.body}`);
  }
  assert.equal((await post(port, { type: 'answer', args: { qid: 'Q304', option: 'B' } })).status, 200, '«Какой вариант?» A/B');
  assert.equal(files().length, QA_SAFE.length + 1);
});

test('ответ — только по ленте: kind choice обязателен, chat_only явно false, вариант из ленты, опасный вариант', async (t) => {
  const waiting = [
    q('Q1', { kind: undefined }), q('Q2', { kind: 'question' }), q('Q3', { kind: 'agenda' }), q('Q4', { chat_only: undefined }),
    q('Q5', { chat_only: 'false' }), q('Q6', { options: ['Синий', 'Оранжевый'] }), q('Q7', { status: 'answered' }),
    q('Q8', { options: ['Синий', 'Удалить всё'] }),
  ];
  const { port, files } = await setup(t, { waiting, limits: { perWindow: 1000 } });
  for (const id of ['Q1', 'Q2', 'Q3', 'Q4', 'Q5']) assert.equal((await post(port, { type: 'answer', args: { qid: id, option: 'Да' } })).status, 403, id);
  assert.equal((await post(port, { type: 'answer', args: { qid: 'Q6', option: 'Да' } })).status, 400, 'вариант не из ленты');
  assert.equal((await post(port, { type: 'answer', args: { qid: 'Q6', option: 'синий' } })).status, 400, 'регистр варианта важен');
  assert.equal((await post(port, { type: 'answer', args: { qid: 'Q7', option: 'Да' } })).status, 409, 'уже не ждёт');
  assert.equal((await post(port, { type: 'answer', args: { qid: 'Q8', option: 'Синий' } })).status, 403, 'в списке есть опасный вариант');
  assert.equal((await post(port, { type: 'answer', args: { qid: 'Q99', option: 'Да' } })).status, 409, 'нет в ленте');
  assert.deepEqual(files(), []);
});

test('один ответ на qid: «Синий» → «Оранжевый» — 409; двойной клик — одна записка; logs/answered.json 0600, переживает перезапуск', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-ans-')); t.after(() => rmRoot(dir));
  const answeredFile = path.join(dir, 'answered.json');
  const waiting = [q('Q5', { question: 'Какой цвет плашки на обложке 012?', options: ['Синий', 'Оранжевый'] }), q('Q6', { options: ['A', 'B'] })];
  const a = await setup(t, { waiting, answeredFile });
  const r1 = await post(a.port, { type: 'answer', args: { qid: 'Q5', option: 'Синий' } });
  assert.equal(r1.status, 200, r1.body);
  const r2 = await post(a.port, { type: 'answer', args: { qid: 'Q5', option: 'Оранжевый' } });
  assert.equal(r2.status, 409);
  assert.equal(JSON.parse(r2.body).error, 'уже отвечено, изменить — в чате агента');
  assert.equal((await post(a.port, { type: 'answer', args: { qid: 'Q5', option: 'Синий' } })).status, 409, 'тот же ответ повторно');
  // двойной клик: два одновременных запроса
  const both = await Promise.all([post(a.port, { type: 'answer', args: { qid: 'Q6', option: 'A' } }), post(a.port, { type: 'answer', args: { qid: 'Q6', option: 'A' } })]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.equal(a.files().filter((f) => f.includes('-answer-')).length, 2, 'по одной записке на вопрос');
  const saved = JSON.parse(fs.readFileSync(answeredFile, 'utf8'));
  assert.equal(saved.answered.Q5.option, 'Синий'); assert.equal(saved.answered.Q6.option, 'A');
  assert.equal(fs.statSync(answeredFile).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
  await a.srv.close();
  // перезапуск сервера — ответ помнится
  const b = await setup(t, { waiting, answeredFile });
  assert.equal((await post(b.port, { type: 'answer', args: { qid: 'Q5', option: 'Оранжевый' } })).status, 409);
  assert.deepEqual(b.files(), []);
  await b.srv.close();
  // журнал ответов битый — ответы кнопкой выключены (а не «забыты»)
  fs.writeFileSync(answeredFile, '{битый');
  const c = await setup(t, { waiting: [q('Q9')], answeredFile });
  const rc = await post(c.port, { type: 'answer', args: { qid: 'Q9', option: 'Да' } });
  assert.equal(rc.status, 409); assert.match(JSON.parse(rc.body).error, /повреждён/);
  assert.deepEqual(c.files(), []);
});

test('меню: после ответа из офиса кнопки вопроса заменяются строкой «Отвечено из офиса»', async (t) => {
  const reg = [q('Q5', { question: 'Какой цвет плашки на обложке 012?', options: ['Синий', 'Оранжевый'] })];
  const state = { schema: 1, generatedAt: NOW_ISO,
    agents: [{ id: 'manager', name: 'Менеджер', hostSessionId: 'local_abc', hostSessionIdValid: true, state: 'waiting_user' }],
    inbox: [{ id: 'Q5', source: 'registry', inRegistry: true, kind: 'choice', question: reg[0].question, options: reg[0].options, owner: 'менеджер',
      ownerId: 'manager', askedBy: ['менеджер'], chatOnly: false, agentIds: ['manager'] }],
    registry: { available: true, generatedAt: NOW_ISO, waiting: reg, blockers: [], alerts: [], actions: [], releases: {} } };
  const outbox = fs.mkdtempSync(path.join(os.tmpdir(), 'office-outbox-')); t.after(() => rmRoot(outbox));
  const srv = createOfficeServer({ port: 0, token: TOKEN, actionLog: null, outboxDir: outbox, uiStateFile: null, answeredFile: null,
    io: createNodeIO({ logFile: null }), collector: { cycle: async () => state } });
  const port = await srv.listen(); t.after(() => srv.close());
  const answers = (m) => JSON.stringify(m).match(/"type":"answer"/g) || [];
  const before = JSON.parse((await req(port, '/tray.json')).body);
  assert.equal(answers(before).length, 2, 'до ответа — две кнопки');
  assert.equal((await post(port, { type: 'answer', args: { qid: 'Q5', option: 'Синий' } })).status, 200);
  const after = JSON.parse((await req(port, '/tray.json')).body);
  assert.deepEqual(validateTrayModel(after), []);
  assert.equal(answers(after).length, 0, 'после ответа — кнопок нет');
  assert.match(JSON.stringify(after), /Отвечено из офиса: «Синий»/);
  assert.equal((await post(port, { type: 'toggleScreenMode' })).status, 200);
  const screen = JSON.parse((await req(port, '/tray.json')).body);
  assert.ok(!JSON.stringify(screen).includes('Синий'), 'в режиме «показать экран» — без текста варианта');
});

test('журналы сервера по правилу сборщика: OFFICE_LOG_DIR → туда, OFFICE_DATA_ROOT → в копию (баг №23)', async (t) => {
  assert.equal(logsDirFor({ OFFICE_LOG_DIR: '/tmp/x-logs' }), '/tmp/x-logs');
  assert.equal(logsDirFor({ OFFICE_DATA_ROOT: '/tmp/copy' }), '/tmp/copy/office-agents/logs');
  assert.equal(logsDirFor({ OFFICE_LOG_DIR: '/tmp/a', OFFICE_DATA_ROOT: '/tmp/b' }), '/tmp/a');
  assert.match(logsDirFor({}), /\/logs$/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-logs-')); t.after(() => rmRoot(dir));
  const srv = createOfficeServer({ port: 0, token: TOKEN, logsDir: dir, uiStateFile: null, answeredFile: null,
    io: createNodeIO({ logFile: null }), collector: { cycle: async () => ({ schema: 1, agents: [] }) } });
  const port = await srv.listen(); t.after(() => srv.close());
  assert.equal((await post(port, { type: 'toggleScreenMode' }, { 'x-office-token': 'wrong-token' })).status, 401);
  assert.match(fs.readFileSync(path.join(dir, 'actions.log'), 'utf8'), /отказ 401/);
});

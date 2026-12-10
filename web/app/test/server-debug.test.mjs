// Рантайм (часть B): POST /fps /snap /trace (права, лимиты, PNG), разбор snap.request и белый список статики app/ assets/ vendor/.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDebug, parseSnapRequest, parseTraceRequest, LIMITS } from '../../../server/debug.mjs';
import { staticAllowed, resolveStatic } from '../../../server/server.mjs';

const TOKEN = 'tok-123';
const PNG = 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(80, 1)]).toString('base64');

function serve(dbg) {
  const srv = http.createServer(async (req, res) => { if (!(await dbg.handle(req, res, req.url))) { res.writeHead(404); res.end(); } });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv)));
}
function post(port, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = typeof body === 'string' ? body : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers: { 'content-type': 'application/json', 'x-office-token': TOKEN, ...headers } }, (res) => {
      let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    r.on('error', reject); r.end(data);
  });
}

test('debug: /fps /snap /trace — права, тип, лимит, PNG, файлы выбирает сервер', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-dbg-'));
  const sent = [];
  const dbg = createDebug({ officeDir: dir, logsDir: path.join(dir, 'logs'), watch: false,
    authed: (req) => req.headers['x-office-token'] === TOKEN, broadcast: (ev, d) => { sent.push([ev, JSON.parse(d)]); return 1; } });
  const srv = await serve(dbg); const port = srv.address().port;
  try {
    assert.equal((await post(port, '/fps', { avg: 30 }, { 'x-office-token': 'wrong' })).status, 401);
    assert.equal((await post(port, '/fps', 'avg=1', { 'content-type': 'text/plain' })).status, 415);
    assert.equal((await post(port, '/fps', '{битый')).status, 400);
    assert.equal((await post(port, '/fps', { avg: 29.96, min: 24, quality: 'evil', visible: true, extra: 'x' })).status, 200);
    const line = JSON.parse(fs.readFileSync(path.join(dir, 'logs/fps.log'), 'utf8').trim());
    assert.deepEqual(Object.keys(line).sort(), ['at', 'avg', 'min', 'quality', 'visible']);
    assert.equal(line.quality, 'high'); assert.equal(line.avg, 30);
    assert.equal((await post(port, '/fps', { pad: 'x'.repeat(LIMITS.fps + 10) })).status, 413);
    assert.equal((await post(port, '/snap', { png: 'data:image/png;base64,AAAA' })).status, 400, 'не PNG');
    const id = dbg.request('snap', parseSnapRequest('show time=21:30 weather=rain camera=lounge'));
    assert.deepEqual(sent.at(-1), ['snap', { id, params: { time: '21:30', weather: 'rain', camera: 'lounge' } }]);
    const r = await post(port, '/snap', { id, png: PNG, labels: [], path: '../../etc/passwd' });
    assert.equal(r.status, 200);
    const out = JSON.parse(r.body).png;
    assert.match(out, /^qa\/snaps\/canvas-\d{8}-\d{6}-\d{3}\.png$/);
    assert.ok(fs.existsSync(path.join(dir, out)));
    const meta = JSON.parse(fs.readFileSync(path.join(dir, out.replace('.png', '.json')), 'utf8'));
    assert.equal(meta.params.weather, 'rain');
    assert.ok(JSON.parse(fs.readFileSync(path.join(dir, 'debug/canvas.result.json'), 'utf8')).png === out);
    const t = await post(port, '/trace', { id: 'trace-x-1', lines: [{ t: 0, agents: [] }, { t: 200, agents: [] }] });
    assert.equal(t.status, 200);
    assert.equal(fs.readFileSync(path.join(dir, JSON.parse(t.body).file), 'utf8').trim().split('\n').length, 2);
    // GET на отладочные пути — 405
    const g = await new Promise((res) => http.get({ host: '127.0.0.1', port, path: '/fps' }, (x) => { x.resume(); res(x.statusCode); }));
    assert.equal(g, 405);
  } finally { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('debug: snap.request и trace.request — только известные ключи и безопасные значения', () => {
  assert.deepEqual(parseSnapRequest('SHOW time=06:10 quality=medium screen=on foo=bar camera=../x weather=<b>'),
    { show: true, params: { time: '06:10', quality: 'medium', screen: 'on' } });
  assert.deepEqual(parseSnapRequest(''), { show: false, params: {} });
  assert.equal(parseTraceRequest('seconds=45').seconds, 45);
  assert.equal(parseTraceRequest('seconds=9999').seconds, 120);
  assert.equal(parseTraceRequest('').seconds, 30);
});

test('статика: app/ assets/ vendor/ раздаются, обход и данные — нет', () => {
  for (const ok of ['app/main.js', 'app/office.css', 'assets/layout.json', 'assets/char_writer1.glb', 'vendor/three/build/three.module.min.js',
    'vendor/three/examples/jsm/loaders/GLTFLoader.js', 'ui/strings.ru.json', 'scene/behavior.js']) assert.equal(staticAllowed(ok), true, ok);
  for (const bad of ['app/../data/team.example.json', 'data/team.example.json', 'data/STATE.md', 'app/test/server-debug.test.mjs', 'assets/.hidden.glb',
    'vendor/three/LICENSE.txt', 'app\\main.js', 'assets/x.glb\0.png', '../server/server.mjs']) assert.equal(staticAllowed(bad), false, bad);
  const web = path.resolve('/x/web');
  assert.equal(resolveStatic(web, '/app/%2e%2e/%2e%2e/server/server.mjs'), null);
  assert.equal(resolveStatic(web, '/assets/..%2f..%2fserver%2fserver.mjs'), null);
  assert.equal(resolveStatic(web, '//app//main.js'), path.join(web, 'app/main.js'));
  assert.equal(resolveStatic(web, '/APP/../DATA/team.json'), null);
});

test('сервер: /fps — заголовок токена всегда; cookie входа — только в dry-run', async (t) => {
  const { mkRoot, rmRoot, writeTeam } = await import('../../data/test/helpers.mjs');
  const { createOfficeServer } = await import('../../../server/server.mjs');
  const { createNodeIO } = await import('../../../server/node-io.mjs');
  for (const dryRun of [false, true]) {
    const root = mkRoot(); t.after(() => rmRoot(root));
    writeTeam(root, [{ id: 'a', name: 'Агент', hostSessionId: 'local_a' }]);
    const logsDir = path.join(root, 'logs');
    const srv = createOfficeServer({ port: 0, home: root, teamPath: path.join(root, 'office-agents/web/data/team.example.json'), io: createNodeIO({ logFile: null }),
      token: TOKEN, actionLog: null, dryRun, logsDir, officeDir: root, outboxDir: path.join(root, 'outbox'), weather: { get: () => ({ status: 'no-data' }) } });
    const port = await srv.listen();
    try {
      const h = { host: `127.0.0.1:${port}` };
      const byCookie = await post(port, '/fps', { avg: 1 }, { ...h, 'x-office-token': '', cookie: `office_token_${port}=${TOKEN}` });
      assert.equal(byCookie.status, dryRun ? 200 : 401, `cookie, dryRun=${dryRun}`);
      assert.equal((await post(port, '/fps', { avg: 1 }, h)).status, 200, 'заголовок');
      assert.equal((await post(port, '/fps', { avg: 1 }, { ...h, origin: 'http://evil.example' })).status, 403, 'чужой Origin');
    } finally { await srv.close(); }
  }
});

// Локальный сервер: только 127.0.0.1, защита от чужого Host/Origin, state.json, SSE, статика без выхода из web/.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { J, mkRoot, rmRoot, writeJournal, writeSession, writeTeam, CANARY, procStartOf, NO_PS } from './helpers.mjs';
import { createOfficeServer, isLoopback } from '../../../server/server.mjs';
import { createNodeIO } from '../../../server/node-io.mjs';
import { execFileSync } from 'node:child_process';

// Данные сервера — только с токеном (ТЗ п. 12.11); тест ходит с ним, отказы без токена — в server-actions.test.mjs.
const TOKEN = 'test-token-0123456789';
function req(port, p, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { host: `127.0.0.1:${port}`, 'x-office-token': TOKEN, ...headers } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { body += d; if (p === '/events' && body.includes('\n\n') && body.includes('event: state')) { res.destroy(); resolve({ status: res.statusCode, body, headers: res.headers }); } });
      res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }));
      res.on('error', () => resolve({ status: res.statusCode, body, headers: res.headers }));
    });
    r.on('error', reject);
    r.end();
  });
}

test('сервер: state.json, SSE, защита', async (t) => {
  const root = mkRoot(); t.after(() => rmRoot(root));
  writeTeam(root, [{ id: 'a', name: 'Агент', hostSessionId: 'local_a' }]);
  const j = new J('s'); j.noise(Date.now()); j.tool(Date.now() - 1000, 'Bash', { command: 'ffmpeg -i ' + CANARY }); writeJournal(root, j);
  const ps = procStartOf(process.pid);
  writeSession(root, { pid: process.pid, procStart: ps, sid: 's', host: 'local_a', status: 'busy' });
  const srv = createOfficeServer({ port: 0, home: root, teamPath: path.join(root, 'office-agents/web/data/team.example.json'), io: createNodeIO({ logFile: null }), token: TOKEN, actionLog: null });
  const port = await srv.listen();
  t.after(() => srv.close());
  assert.equal(srv.server.address().address, '127.0.0.1');

  const s = await req(port, '/state.json');
  assert.equal(s.status, 200);
  const st = JSON.parse(s.body);
  assert.equal(st.agents[0].state, 'working'); assert.equal(st.agents[0].activity.kind, 'video');
  assert.ok(st.buildId && st.generatedAt);
  assert.ok(!s.body.includes('CANARY'));

  assert.equal((await req(port, '/state.json', { headers: { host: 'evil.example:' + port } })).status, 403, 'чужой Host (DNS rebinding)');
  assert.equal((await req(port, '/state.json', { headers: { origin: 'http://evil.example' } })).status, 403, 'чужой Origin');
  assert.equal((await req(port, '/state.json', { headers: { origin: `http://127.0.0.1:${port}` } })).status, 200);
  assert.equal((await req(port, '/state.json', { method: 'POST' })).status, 405);
  assert.equal((await req(port, '/%2e%2e/server/server.mjs')).status, 404, 'выход из web/');
  assert.equal((await req(port, '/data/team.example.json')).status, 404);
  assert.equal((await req(port, '/data/.hidden')).status, 404);
  assert.equal((await req(port, '/data/collector.js')).status, 200);
  const ev = await req(port, '/events');
  assert.equal(ev.status, 200); assert.match(ev.headers['content-type'], /event-stream/);
  assert.match(ev.body, /event: state\ndata: \{/);
  assert.equal(isLoopback('192.168.1.5'), false); assert.equal(isLoopback('::ffff:127.0.0.1'), true);
});

// №35 (W1, 4.12): /fps, /snap, /trace отклоняют Sec-Fetch-Site: cross-site / same-site, как /action.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http';
import { createOfficeServer } from '../../../server/server.mjs';
import { createNodeIO } from '../../../server/node-io.mjs';
const TOKEN = 't'.repeat(40);
const post = (port, p, headers) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers: { 'content-type': 'application/json', 'x-office-token': TOKEN, host: `127.0.0.1:${port}`, ...headers } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
  r.on('error', reject); r.end('{"at":1,"avg":30,"min":25,"quality":"high","visible":true}');
});
test('отладочные POST: чужой Sec-Fetch-Site → 403, свой → не 403 (№35)', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-fs-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const srv = createOfficeServer({ port: 0, token: TOKEN, logsDir: dir, uiStateFile: null, answeredFile: null,
    io: createNodeIO({ logFile: null }), collector: { cycle: async () => ({ schema: 1, agents: [] }) } });
  const port = await srv.listen(); t.after(() => srv.close());
  for (const p of ['/fps', '/snap', '/trace']) {
    assert.equal(await post(port, p, { 'sec-fetch-site': 'cross-site' }), 403, p + ' cross-site');
    assert.equal(await post(port, p, { 'sec-fetch-site': 'same-site' }), 403, p + ' same-site');
  }
  assert.notEqual(await post(port, '/fps', { 'sec-fetch-site': 'same-origin' }), 403);
  assert.notEqual(await post(port, '/fps', {}), 403);
});

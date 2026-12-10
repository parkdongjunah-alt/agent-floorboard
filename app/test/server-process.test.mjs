// Сервер так, как его запускает программа (app/main.cjs): отдельный процесс, PORT/OFFICE_TOKEN/OFFICE_STATE_DIR,
// выход по закрытию stdin. Проверяет и запуск server.mjs из командной строки на каждой ОС в CI.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const { parseTray } = createRequire(import.meta.url)('../traymodel.cjs');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TOKEN = 'app-test-token-0123456789abcdef';
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const get = (port, p) => new Promise((resolve) => {
  const r = http.request({ host: '127.0.0.1', port, path: p, headers: { host: `127.0.0.1:${port}`, 'x-office-token': TOKEN } }, (res) => {
    let b = ''; res.setEncoding('utf8'); res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, body: b }));
  });
  r.on('error', () => resolve({ status: 0, body: '' })); r.end();
});

test('программа: сервер-процесс отдаёт /tray.json по токену, пишет только в OFFICE_STATE_DIR, выходит по закрытию stdin', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'office-app-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const home = path.join(tmp, 'home'); fs.mkdirSync(path.join(home, '.claude', 'sessions'), { recursive: true });
  const state = path.join(tmp, 'state');
  const port = await freePort();
  const before = new Set(fs.readdirSync(ROOT));
  const env = { ...process.env, PORT: String(port), OFFICE_TOKEN: TOKEN, OFFICE_PARENT_PIPE: '1', OFFICE_STATE_DIR: state,
    OFFICE_LOG_DIR: path.join(state, 'logs'), OFFICE_DATA_ROOT: home, HOME: home, USERPROFILE: home };
  delete env.OFFICE_TEAM;
  const p = spawn(process.execPath, [path.join(ROOT, 'server', 'server.mjs')], { cwd: ROOT, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  t.after(() => { try { p.kill(); } catch { /* */ } });
  let r = { status: 0 };
  for (let i = 0; i < 80 && r.status !== 200; i++) { await new Promise((res) => setTimeout(res, 150)); r = await get(port, '/tray.json'); }
  assert.equal(r.status, 200, out);
  const m = parseTray(JSON.parse(r.body));
  assert.ok(m.items.length > 0, 'меню не пустое');
  assert.equal((await new Promise((resolve) => {
    const q = http.request({ host: '127.0.0.1', port, path: '/tray.json', headers: { host: `127.0.0.1:${port}` } }, (res) => { res.resume(); resolve(res.statusCode); });
    q.on('error', () => resolve(0)); q.end();
  })), 401, 'без токена — закрыто');
  assert.ok(!out.includes(TOKEN), 'токен не печатается в журнал');
  const added = fs.readdirSync(ROOT).filter((f) => !before.has(f));
  assert.deepEqual(added, [], 'в папке программы ничего не создано');
  const exited = new Promise((res) => p.once('exit', res));
  p.stdin.end();
  const code = await Promise.race([exited, new Promise((res) => setTimeout(() => res('timeout'), 5000))]);
  assert.notEqual(code, 'timeout', 'сервер вышел после закрытия stdin');
});

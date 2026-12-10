// Windows и другие системы без macOS-команд: на macOS проверяем подменой платформы (настоящая проверка — CI windows-latest).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { J, mkRoot, rmRoot, writeJournal, writeSession } from './helpers.mjs';
import { createCollector } from '../collector.js';
import { createNodeIO, platformCaps } from '../../../server/node-io.mjs';
import { configureLocale, utcOffsetH, timeZone } from '../locale.js';

const NOW = Date.now();

test('платформа: на win32 нет ps и pmset — сборщик работает, батарея «нет данных»', async (t) => {
  assert.deepEqual(platformCaps('win32'), { procStarts: false, battery: null });
  assert.deepEqual(platformCaps('darwin'), { procStarts: true, battery: 'pmset' });
  assert.deepEqual(platformCaps('linux'), { procStarts: true, battery: null });
  const root = mkRoot(); t.after(() => rmRoot(root));
  const j = new J('w'); j.call(NOW - 30e3, 'mcp__ccd_turn__update_plan', { items: [{ content: 'Windows plan', status: 'in_progress' }] });
  writeJournal(root, j);
  writeSession(root, { pid: process.pid, sid: 'w', name: 'Win session', status: 'busy' }); // без procStart и hostSessionId, как в терминале
  const io = createNodeIO({ platform: 'win32', logFile: null, cacheDir: null });
  assert.equal(io.procStarts, undefined, 'на Windows ps не вызывается');
  const sys = await io.sysInfo();
  assert.equal(sys.battery, null); assert.equal(sys.loadavg1, null); assert.ok(sys.cpus > 0);
  // домашняя папка с разделителем на конце (как C:\Users\name\) — не ломает пути
  const col = createCollector(io, { home: root + path.sep, teamPath: path.join(root, 'нет-team.json') });
  const s = await col.cycle();
  assert.equal(s.agents.length, 1); assert.equal(s.agents[0].name, 'Win session');
  assert.equal(s.agents[0].plan && s.agents[0].plan.current, 'Windows plan');
});

test('время: системный пояс через Intl; timeZone и utcOffsetH из настройки — необязательные', () => {
  configureLocale(null);
  assert.equal(typeof timeZone(), 'string');
  assert.equal(utcOffsetH(Date.UTC(2026, 0, 15)), -new Date(Date.UTC(2026, 0, 15)).getTimezoneOffset() / 60);
  configureLocale({ timeZone: 'America/New_York' });
  assert.equal(utcOffsetH(Date.UTC(2026, 6, 1, 12)), -4); assert.equal(utcOffsetH(Date.UTC(2026, 0, 15, 12)), -5);
  configureLocale({ timeZone: 'Asia/Kolkata' }); assert.equal(utcOffsetH(), 5.5);
  configureLocale({ timeZone: 'Not/AZone' }); assert.equal(timeZone(), Intl.DateTimeFormat().resolvedOptions().timeZone, 'неверный пояс — системный');
  configureLocale({ timeZone: 'Asia/Kolkata', utcOffsetH: 3 }); assert.equal(utcOffsetH(), 3, 'utcOffsetH перекрывает timeZone');
  configureLocale(null);
});

test('redact: пути Windows не раскрывают имя пользователя', async () => {
  const { redact } = await import('../collector.js');
  const a = redact('python C:\\Users\\alice\\proj\\run.py --x');
  assert.ok(!a.includes('alice'), a);
  assert.ok(a.includes('run.py'), a);
  const b = redact('open "D:/Work/bob/notes.md"');
  assert.ok(!b.includes('bob'), b);
  const c = redact('copy \\\\srv\\share\\carol\\f.txt');
  assert.ok(!c.includes('carol'), c);
  for (const x of ['python C:\\Users\\Alice Smith\\proj\\run.py', 'python /c/Users/alice/proj/x.py', 'cat /mnt/c/Users/alice/a.txt', 'ls "C:/Users/Alice Smith/Desktop"']) {
    const r = redact(x);
    assert.ok(!/alice/i.test(r), r);
  }
  assert.equal(redact('ratio 3:2 ok'), 'ratio 3:2 ok');
});

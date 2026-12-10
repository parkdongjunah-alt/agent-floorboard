// Долг B (W1, 4.12): debug/canvas.request — запрос снимка холста только для страницы; сервер исполняет его один раз и удаляет файл
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createDebug } from '../../../server/debug.mjs';
test('canvas.request: событие snap страницам, файл удалён, повторного события нет', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-creq-'));
  try {
    const sent = [];
    const dbg = createDebug({ officeDir: dir, logsDir: path.join(dir, 'logs'), watch: false, clientCount: () => 1,
      authed: () => true, broadcast: (ev, d) => { sent.push([ev, JSON.parse(d)]); return 1; } });
    fs.mkdirSync(path.join(dir, 'debug'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'debug/canvas.request'), 'time=21:30 camera=lounge\n');
    await dbg.poll();
    assert.equal(sent.length, 1);
    assert.equal(sent[0][0], 'snap');
    assert.deepEqual(sent[0][1].params, { time: '21:30', camera: 'lounge' });
    assert.equal(fs.existsSync(path.join(dir, 'debug/canvas.request')), false);
    await dbg.poll();
    assert.equal(sent.length, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

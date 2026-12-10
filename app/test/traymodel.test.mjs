// Модель трея оболочки Electron: тот же контракт /tray.json, что у Swift-оболочки.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { parseTray, parseAction, newNotifications, serverBody, chatUrl, langFor } = require('../traymodel.cjs');

const base = (extra = {}) => ({ title: '⏳ 1', toolTip: 'Ждёт вас: 1', menu: [
  { type: 'normal', label: 'Открыть офис', action: { type: 'openOffice' } },
  { type: 'separator' },
  { type: 'submenu', label: 'Ждёт вас (1)', submenu: [
    { type: 'normal', label: 'Да', action: { type: 'answer', args: { qid: 'Q1', option: 'Да' } } },
    { type: 'normal', label: 'Чат', action: { type: 'openChat', args: { hostSessionId: 'local_abc-1' } } },
    { type: 'normal', label: 'Плохо', action: { type: 'openChat', args: { hostSessionId: 'local_abc\n' } } },
    { type: 'normal', label: 'Неизвестно', action: { type: 'rm -rf' } },
  ] },
], notify: { epoch: 'e1', seq: 2, items: [{ seq: 1, text: 'Агент ждёт' }, { seq: 2, text: 'Второй ждёт' }] }, ...extra });

test('трей: разбор меню, неверные и неизвестные действия — пункт выключен', () => {
  const m = parseTray(base());
  assert.equal(m.items.length, 3);
  const sub = m.items[2].submenu;
  assert.deepEqual(sub.map((x) => x.enabled), [true, true, false, false]);
  assert.deepEqual(sub[0].action, { type: 'answer', qid: 'Q1', option: 'Да' });
  assert.throws(() => parseTray({ ...base(), title: 'x'.repeat(31) }));
  assert.throws(() => parseTray({ ...base(), menu: [{ type: 'evil', label: 'x' }] }));
  const deep = (n) => (n ? [{ type: 'submenu', label: 's', submenu: deep(n - 1) }] : []);
  assert.throws(() => parseTray({ ...base(), menu: deep(7) }), /глубоко/);
  assert.throws(() => parseTray({ ...base(), menu: Array.from({ length: 401 }, () => ({ type: 'separator' })) }), /много/);
});

test('трей: уведомления — первый ответ и перезапуск сервера ничего не показывают, дальше только новые', () => {
  const m1 = parseTray(base());
  let r = newNotifications(null, m1);
  assert.deepEqual(r.show, []); assert.deepEqual(r.next, { epoch: 'e1', seq: 2 });
  const m2 = parseTray(base({ notify: { epoch: 'e1', seq: 3, items: [{ seq: 2, text: 'старое' }, { seq: 3, text: 'новое' }] } }));
  r = newNotifications(r.next, m2);
  assert.deepEqual(r.show.map((x) => x.text), ['новое']);
  const m3 = parseTray(base({ notify: { epoch: 'e2', seq: 1, items: [{ seq: 1, text: 'после перезапуска' }] } }));
  r = newNotifications(r.next, m3);
  assert.deepEqual(r.show, []);
});

test('трей: действия сервера, ссылка на чат, язык по системе', () => {
  assert.deepEqual(serverBody({ type: 'answer', qid: 'Q', option: 'Да' }), { type: 'answer', args: { qid: 'Q', option: 'Да' }, source: 'tray' });
  assert.equal(serverBody({ type: 'openChat', hostSessionId: 'local_a' }), null);
  assert.equal(serverBody(parseAction({ type: 'toggleScreenMode' })).type, 'toggleScreenMode');
  assert.equal(chatUrl('local_abc-1'), 'claude://code/continue?session=local_abc-1');
  assert.equal(chatUrl('local_a&x=1'), null);
  assert.equal(chatUrl('javascript:alert(1)'), null);
  assert.deepEqual(['ru-RU', 'kk_KZ', 'en-US', 'de', 'uk', ''].map(langFor), ['ru', 'ru', 'en', 'en', 'ru', 'en']);
});

test('иконки: генератор делает PNG нужных размеров', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const { makeIcons } = await import('../../tools/make_icons.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'icons-'));
  try {
    makeIcons(dir);
    const size = (f) => { const b = fs.readFileSync(path.join(dir, f)); assert.equal(b.toString('latin1', 1, 4), 'PNG'); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
    assert.deepEqual(size('app/icons/trayTemplate.png'), [16, 16]);
    assert.deepEqual(size('app/icons/tray@2x.png'), [32, 32]);
    assert.deepEqual(size('build/icon.png'), [1024, 1024]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

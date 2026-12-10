// Загрузка агента за последний час (4.12.2026): отрезки «ход идёт» по журналу, процент, пауза, метка над головой.
import test from 'node:test';
import assert from 'node:assert/strict';
import { scanEvents, loadPercent, loadOf } from '../collector.js';
import { loadText } from '../../app/labelsdom.js';

const M = 60000;
const NOW = Date.UTC(2026, 11, 4, 12, 0);
const ev = (k, min) => ({ k, t: NOW - min * M });

test('отрезки: ход 40→10 мин назад, конец хода закрывает отрезок → 50 %', () => {
  const s = scanEvents([ev('human', 40), ev('tool', 35), ev('result', 25), ev('text', 12), ev('turnEnd', 10)]);
  assert.equal(s.busy.length, 1);
  assert.equal(loadPercent(s.busy, NOW), 50);
});

test('разрыв больше 20 мин делит отрезок; старше часа не считается', () => {
  const s = scanEvents([ev('human', 120), ev('turnEnd', 100), ev('peer', 50), ev('tool', 45), ev('result', 20), ev('turnEnd', 18)]);
  // 50→45 (5 мин), затем 45→20 разрыв 25 мин → новый отрезок 20→18 (2 мин)
  assert.equal(loadPercent(s.busy, NOW), Math.round(7 / 60 * 100));
});

test('ход идёт сейчас: отрезок тянется до now; без хода — нет', () => {
  const s = scanEvents([ev('human', 30), ev('tool', 15), ev('tool', 5)]);
  assert.equal(loadPercent(s.busy, NOW, true), 50);
  assert.equal(loadPercent(s.busy, NOW, false), Math.round(25 / 60 * 100));
  assert.equal(loadPercent([], NOW, true), 0);
});

test('целый час в работе — 100 %, не больше', () => {
  const evs = []; for (let m = 90; m >= 0; m -= 5) evs.push(ev('tool', m));
  assert.equal(loadPercent(scanEvents(evs).busy, NOW, true), 100);
});

test('пауза — «пауза», а не 0 %; заморозка канала — не пауза агента', () => {
  assert.deepEqual(loadOf({ paused: true }, null, NOW, false), { pct: null, paused: true });
  assert.deepEqual(loadOf({ frozen: true }, null, NOW, false), { pct: 0, paused: false });
  assert.deepEqual(loadOf({}, null, NOW, false), { pct: 0, paused: false });
});

test('метка над головой: цвета по порогам, пустая без данных', () => {
  assert.deepEqual(loadText({ pct: 12 }), { text: '12%', cls: 'calm' });
  assert.deepEqual(loadText({ pct: 30 }), { text: '30%', cls: 'warm' });
  assert.deepEqual(loadText({ pct: 70 }), { text: '70%', cls: 'warm' });
  assert.deepEqual(loadText({ pct: 71 }), { text: '71%', cls: 'hot' });
  assert.deepEqual(loadText({ paused: true }), { text: 'пауза', cls: 'paused' });
  assert.deepEqual(loadText(null), { text: '', cls: '' });
});

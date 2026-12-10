import test from 'node:test';
import assert from 'node:assert/strict';
import { tr, setLang, detectLang, EXACT, PATTERNS } from '../i18n.js';

test('i18n: язык по браузеру и сохранённому выбору', () => {
  assert.equal(detectLang({ languages: ['ru-RU', 'en'] }, null), 'ru');
  assert.equal(detectLang({ languages: ['de-DE'] }, null), 'en');
  assert.equal(detectLang({ language: 'kk-KZ' }, null), 'ru');
  const store = { v: null, getItem() { return this.v; }, setItem(_, v) { this.v = v; } };
  store.v = 'en'; assert.equal(detectLang({ languages: ['ru-RU'] }, store), 'en', 'выбор в меню важнее языка браузера');
});

test('i18n: в русском режиме строки не меняются; в английском — словарь, шаблоны, составные подписи', () => {
  setLang('ru'); assert.equal(tr('работает'), 'работает');
  setLang('en');
  assert.equal(tr('работает'), 'working');
  assert.equal(tr('12 мин назад'), '12 min ago');
  assert.equal(tr('работает · пишет ответ · 5 мин'), 'working · writing a reply · 5 min');
  assert.equal(tr('ждёт помощников (2)'), 'waiting for helpers (2)');
  assert.equal(tr('озвучка: глава [ссылка]'), 'voice-over: глава [link]', 'слова агента остаются, вставки переводятся');
  assert.equal(tr('  Весь офис '), '  Whole office ', 'пробелы по краям сохраняются');
  assert.equal(tr('Plan for today'), 'Plan for today');
  setLang('ru');
});

test('i18n: в английских переводах нет кириллицы', () => {
  for (const [k, v] of Object.entries(EXACT)) if (k !== 'Язык / Language') assert.ok(!/[а-яё]/i.test(v), k + ' → ' + v);
  for (const [rx, rep] of PATTERNS) assert.ok(!/[а-яё]/i.test(rep), String(rx));
});

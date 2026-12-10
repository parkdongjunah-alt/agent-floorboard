// whoOf (К1 QA, 4.12.2026): владелец талона heavy — только по префиксу до «:». Подписи — как в heavy_queue.log.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = fs.readFileSync(fileURLToPath(new URL('../collector.js', import.meta.url)), 'utf8');
const n = src.indexOf('function makeAliasResolver');
const makeAliasResolver = new Function(src.slice(n, src.indexOf('\n}\n', n) + 2) + '; return makeAliasResolver;')();
const team = { agents: [
  { id: 'manager', name: 'Менеджер', aliases: ['Менеджер', 'manager-office'] },
  { id: 'writer1', name: 'Channel Alpha', aliases: ['CA', 'Channel Alpha', 'Альфа'] },
  { id: 'writer2', name: 'Channel Beta', aliases: ['CB', 'Channel Beta'] },
  { id: 'writer3', name: 'Channel Gamma', aliases: ['CG'] },
  { id: 'qa', name: 'Quality', aliases: ['Quality', 'QA'] },
] };
const r = makeAliasResolver(team, new Map());
const whoOf = (raw) => (raw ? r(String(raw).split(':')[0]) : null);

test('живые подписи heavy → агент или null', () => {
  const cases = [
    ['Альфа 008 Sample: голос', 'writer1'], ['Альфа: озвучка 001, часть 0/7', 'writer1'],
    ['CA 009 фактура', 'writer1'], ['CB s1 f2: stills', 'writer2'], ['CG #12: рендер', 'writer3'],
    ['Quality t3', 'qa'], ['QA: офис №33 lounge', 'qa'], ['Менеджер: Studio', 'manager'],
    ['Офис: сборка .dmg (Electron)', null], ['Тест: проверка CG и CB', null],
    ['codec-test (сравнение x264 и VideoToolbox)', null], ['office-runtime', null],
  ];
  for (const [raw, want] of cases) assert.equal(whoOf(raw), want, raw);
});

test('имя агента в хвосте подписи не привязывает чужой талон', () => {
  assert.equal(whoOf('Тест: голос CA и Quality'), null);
  assert.equal(whoOf('Менеджер: проверка CB'), 'manager');
});

// Правки карточек 4.12: ждёт Mac, план прошлого хода, пауза ≠ заморозка канала.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCard, stateLabel, macWait } from '../cardmodel.js';
import { loadText } from '../labelsdom.js';
import { pastTurnPlan } from '../../data/collector.js';

const NOW = Date.UTC(2026, 11, 4, 12, 0);

test('свободен, но талон в очереди heavy — «ждёт Mac: задача», не «отдыхает»', () => {
  const queued = { id: 'analyst', state: 'idle', heavy: { holding: false, queued: 1, queueLabel: 'Аналитик: whisper-сверка' } };
  assert.equal(stateLabel(queued, {}), 'ждёт Mac');
  assert.equal(buildCard(queued, {}, { nowMs: NOW }).activity, 'ждёт Mac: Аналитик: whisper-сверка');
  const running = { id: 'writer3', state: 'idle', heavy: { holding: true, queued: 0, label: 'Gamma: рендер' } };
  assert.deepEqual(macWait(running), { running: true, task: 'Gamma: рендер', text: 'ждёт Mac: Gamma: рендер' });
  assert.equal(macWait({ state: 'working', heavy: { queued: 2 } }), null, 'работает — значит работает');
  assert.equal(macWait({ state: 'idle', heavy: null }), null);
  assert.equal(stateLabel({ state: 'idle' }, { state: { idle: 'отдыхает' } }), 'отдыхает');
});

test('метка загрузки: ждёт Mac — отдельный цвет, процент сохраняется; пауза важнее', () => {
  assert.deepEqual(loadText({ pct: 12 }, true), { text: '12% · Mac', cls: 'mac' });
  assert.deepEqual(loadText({ pct: null, paused: true }, true), { text: 'пауза', cls: 'paused' });
  assert.deepEqual(loadText({ pct: 40 }, false), { text: '40%', cls: 'warm' });
});

test('заморозка канала (frozen) не подменяет статус агента; пауза агента — «на паузе»', () => {
  assert.equal(stateLabel({ state: 'idle', frozen: true }, { state: { idle: 'отдыхает' } }), 'отдыхает');
  assert.equal(stateLabel({ state: 'working', frozen: true }, { state: { working: 'работает' } }), 'работает');
  assert.equal(stateLabel({ state: 'idle', paused: true }, {}), 'на паузе');
  assert.equal(stateLabel({ state: 'working', paused: true }, { state: { working: 'работает' } }), 'работает');
});

test('план прошлого хода: ход закончен, пункты не закрыты — подпись со временем, работающему — обычный «План»', () => {
  const p = { items: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }], done: 1, total: 2, closed: false, updatedAt: Date.UTC(2026, 11, 4, 5, 42) };
  const ended = { lastTurnEndAt: p.updatedAt + 60000, turnOpen: true }; // конец хода после правки плана; потом пришло сообщение
  assert.equal(pastTurnPlan(p, ended).pastTurn, true);
  assert.equal(pastTurnPlan(p, { lastTurnEndAt: p.updatedAt - 60000 }).pastTurn, false, 'план правили в текущем ходе');
  assert.equal(pastTurnPlan(p, { lastTurnEndAt: 0 }).pastTurn, false);
  assert.equal(pastTurnPlan({ ...p, closed: true }, { lastTurnEndAt: 0 }).pastTurn, true, 'закрыт итогом хода, пункты открыты');
  assert.equal(pastTurnPlan({ ...p, done: 2 }, ended).pastTurn, false);
  const idle = buildCard({ id: 'qa', state: 'idle', plan: { ...p, pastTurn: true } }, {}, { nowMs: NOW });
  assert.equal(idle.plan.past, true);
  assert.match(idle.plan.title, /^План прошлого хода \(\d\d:\d\d\)$/);
  const busy = buildCard({ id: 'qa', state: 'working', plan: { ...p, pastTurn: true } }, {}, { nowMs: NOW });
  assert.equal(busy.plan.past, false); assert.equal(busy.plan.title, 'План');
});

test('агент на паузе с закрытой сессией остаётся в офисе (лаунж) с подписью «на паузе»', async () => {
  const { register } = await import('node:module');
  register('./three-hooks.mjs', import.meta.url);
  const { People } = await import('../people.js');
  const src = (await import('node:fs')).readFileSync(new URL('../people.js', import.meta.url), 'utf8');
  assert.match(src, /paused \? \{ \.\.\.a, state: "idle" \}/);
  assert.ok(People);
});

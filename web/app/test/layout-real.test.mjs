// Рантайм (часть B): настоящая раскладка A (web/assets/layout.json) — разбор, связность графа, места без двойной занятости.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { normalizeLayout, allSpots } from '../layout.js';
import { buildGraph, findPath, pathLength, graphReport } from '../pathfind.js';
import { allocateSpots, LOUNGE_ORDER } from '../spots.js';

const raw = JSON.parse(fs.readFileSync(new URL('../../assets/layout.json', import.meta.url), 'utf8'));
const { layout, warnings } = normalizeLayout(raw);

test('layout.json A: разбор без ошибок, скорость клипа walk из anims.walk_speed_mps', () => {
  assert.deepEqual(warnings, []);
  assert.ok(Math.abs(layout.anim.walkSpeed - raw.anims.walk_speed_mps) < 1e-9);
  for (const d of ['manager-glass', 'detective', 'artist', 'workshop', 'monitors', 'kanban', 'qa', 'qa-temp']) assert.ok(layout.desks[d], d);
});

test('layout.json A: к каждому месту есть путь от двери и от каждого стола', () => {
  const g = buildGraph(layout.waypoints);
  assert.equal(graphReport(g).connected, true);
  const door = layout.zones.away.door[0];
  const spots = allSpots(layout);
  assert.ok(spots.length > 30);
  for (const s of spots.filter((x) => Math.hypot(x.point.x - door.x, x.point.z - door.z) > 0.6)) {
    const p = findPath(g, door, s.point);
    assert.ok(!p.direct && p.points.length >= 2 && Number.isFinite(pathLength(p.points)), `нет пути к ${s.key}`);
  }
});

test('allocateSpots: лаунж переполнен — sofa→hookah→coffee→foosball→stand, никогда двое в одной точке', () => {
  const reqs = Array.from({ length: 11 }, (_, i) => ({ id: `a${i}`, zone: 'lounge', spot: 'sofa', pose: 'lie_sofa', order: i }));
  const res = allocateSpots(reqs, layout, new Map());
  const keys = [...res.values()].map((r) => r.key);
  assert.equal(new Set(keys).size, keys.length, 'двое в одной точке');
  const types = [...res.values()].map((r) => r.type);
  const firstIdx = LOUNGE_ORDER.map((t) => types.indexOf(t)).filter((i) => i >= 0);
  assert.deepEqual(firstIdx, [...firstIdx].sort((a, b) => a - b), `порядок заполнения: ${types.join(',')}`);
});

test('allocateSpots: очередь на рендер — по номеру n, без совпадений', () => {
  const reqs = [3, 1, 2].map((n) => ({ id: `q${n}`, zone: 'render-room', spot: 'queue', pose: 'stand_idle', queueN: n, order: 10 - n }));
  const res = allocateSpots(reqs, layout, new Map());
  const q = layout.zones['render-room'].queue;
  for (const n of [1, 2, 3]) {
    const r = res.get(`q${n}`);
    assert.ok(r, `q${n}`);
    assert.ok(Math.hypot(r.point.x - q[n - 1].x, r.point.z - q[n - 1].z) < 1e-6, `q${n} не на ${n}-м месте очереди`);
  }
});

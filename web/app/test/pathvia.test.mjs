// №33 (W1, 4.12): точка подхода via — путь к месту и от него идёт через неё
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildGraph, findPath } from '../pathfind.js';
import { normalizeLayout } from '../layout.js';
const raw = JSON.parse(fs.readFileSync(new URL('../../assets/layout.json', import.meta.url), 'utf8'));
test('диваны лаунжа: путь от двери кончается «узел → via → место», от места — «место → via → узел»', () => {
  const { layout } = normalizeLayout(raw);
  const g = buildGraph(layout.waypoints);
  const door = layout.zones.away.door[0];
  for (const s of layout.zones.lounge.sofa) {
    assert.ok(s.via, 'у дивана есть via');
    const p = findPath(g, door, s).points;
    assert.deepEqual(p.at(-2), s.via);
    assert.deepEqual(p.at(-1), { x: s.x, z: s.z });
    const back = findPath(g, { x: s.x, z: s.z, via: s.via }, door).points;
    assert.deepEqual(back[1], s.via);
  }
});
test('без via — как раньше', () => {
  const g = buildGraph({ nodes: { a: { x: 0, z: 0 }, b: { x: 5, z: 0 } }, edges: [['a', 'b']] });
  const p = findPath(g, { x: 0, z: 1 }, { x: 5, z: 1 }).points;
  assert.equal(p.length, 4);
});

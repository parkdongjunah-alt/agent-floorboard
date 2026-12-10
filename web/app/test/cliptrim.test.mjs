// №32: срез закрывающего ключа sit_enter / sit_exit
import test from 'node:test';
import assert from 'node:assert/strict';
import { trimClosingKey, hasClosingJump } from '../cliptrim.js';
const clip = () => ({ duration: 1.6333, tracks: [
  { times: new Float32Array([0, 0.8, 1.6, 1.6333]), values: new Float32Array([0, 0.875, 0, 0.7, 0.235, 0, 0.553, 0, 0, 0.875, 0.235, 0]) }, // pos y,z,x: прыжок на последнем ключе
  { times: new Float32Array([0, 1.6, 1.6333]), values: new Float32Array([0, 0.1, 0.1]) },
  { times: new Float32Array([0, 1.0]), values: new Float32Array([0, 1]) } ] });
test('срез: последний ключ убран у дорожек до конца клипа, длительность пересчитана, повтор — без изменений', () => {
  const c = clip();
  assert.equal(hasClosingJump(c), true);
  assert.equal(trimClosingKey(c), 2);
  assert.equal(c.tracks[0].times.length, 3);
  assert.equal(c.tracks[0].values.length, 9);
  assert.deepEqual(Array.from(c.tracks[0].values.slice(6)), Array.from(new Float32Array([0.553, 0, 0])));
  assert.ok(Math.abs(c.duration - 1.6) < 1e-6);
  assert.equal(c.tracks[2].times.length, 2, 'дорожка короче клипа не тронута');
  assert.equal(trimClosingKey(c), 0);
});

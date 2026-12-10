// 4.12, баг прокрутки (QA Р3): общий вид ниже стен → тур на высоте глаз; щипок наружу не обрывает перелёт к общему виду (QA-48)
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./three-hooks.mjs', import.meta.url);
const THREE = await import('three');
const { CameraRig } = await import('../camera.js');

function rig(y) {
  const r = Object.create(CameraRig.prototype);
  r.camera = new THREE.PerspectiveCamera(40, 1.5, 0.1, 100);
  r.camera.position.set(2, y, 1);
  r.controls = { target: new THREE.Vector3(2.5, 0, 1), enabled: true };
  r.layout = { bounds: { min: { x: -10, y: 0, z: -6.5 }, max: { x: 10, y: 4, z: 6.5 } } };
  r.mode = 'overview'; r.fly = null; r.backPose = null;
  r.overviewPose = () => ({ pos: new THREE.Vector3(0, 20, 20), target: new THREE.Vector3(0, 0.6, 0), fov: 35 });
  return r;
}

test('общий вид ниже стен → тур в той же точке, глаза 1,5 м, щипок наружу — к общему виду', () => {
  const r = rig(1);
  r._overviewToTour();
  assert.equal(r.mode, 'tour');
  assert.equal(r.controls.enabled, false);
  assert.equal(r.camera.position.y, 1.5);
  assert.equal(r.camera.position.x, 2); assert.equal(r.camera.position.z, 1);
  assert.ok(r.backPose && r.backPose.mode === 'overview');
  assert.ok(r.controls.target.y < 1.5, 'взгляд чуть вниз');
});

test('zoomOut во время перелёта к общему виду ничего не меняет (QA-48)', () => {
  const r = rig(10); r.mode = 'tour';
  const fly = { t: 0.3, d: 0.35, toOverview: true };
  r.fly = fly;
  const pos = r.camera.position.clone(), tgt = r.controls.target.clone();
  r.zoomOut(40, 100, 100);
  assert.equal(r.fly, fly);
  assert.ok(r.camera.position.equals(pos)); assert.ok(r.controls.target.equals(tgt));
});

// 4.12 вечер, баг зума: щипок к доске — в кадр, дальше ближе фронтально до 1 м, без отскока назад
function boardRig(camZ) {
  const r = rig(1.5); r.mode = 'tour'; r.controls.enabled = false;
  r.camera.position.set(0, 1.5, camZ); r.controls.target.set(0, 1.5, camZ - 1);
  r.surfacePose = () => ({ pos: new THREE.Vector3(0, 1.55 + 4 * 0.12, 4), target: new THREE.Vector3(0, 1.55, 0), fov: 40 });
  r.tourTo = (pose) => { r.camera.position.copy(pose.pos); r.controls.target.copy(pose.target); r.fly = { board: true }; };
  return r;
}
test('щипок к доске издалека — в кадр (4 м), а не вплотную', () => {
  const r = boardRig(8);
  r._pinchBoard({}, 0.5);
  assert.ok(Math.abs(r.camera.position.z - 4) < 1e-6);
  assert.ok(r.fly && r.fly.board, 'щипок во время подлёта его не обрывает');
});
test('щипок у доски — ближе фронтально, не ближе 1 м, и не отскакивает назад', () => {
  const r = boardRig(4); r.fly = null;
  let prev = 4;
  for (let i = 0; i < 20; i++) { r.fly = null; r._pinchBoard({}, 0.5); const z = r.camera.position.z; assert.ok(z <= prev + 1e-9, `шаг ${i}: ${z} > ${prev}`); prev = z; }
  assert.ok(Math.abs(prev - 1) < 1e-6, `остановились на ${prev}`);
  assert.equal(r.controls.target.z, 0);
});
test('спуск с общего вида у самой доски — в кадр доски (toFit), а не 0,35 м от стены', () => {
  const r = boardRig(0.35);
  r._pinchBoard({}, 0, true);
  assert.ok(Math.abs(r.camera.position.z - 4) < 1e-6);
});

// QA Ж1–Ж2 (4.12): кадр — по размеру доски и углу обзора: подлёт — доска ≈0,75 кадра, ближе — не дальше «доска целиком» (≈0,97)
test('доска 1,78 × 0,98 м: подлёт в кадр ≈0,75, щипок ближе — доска остаётся целиком в кадре', () => {
  const r = boardRig(8); r.camera.fov = 50; r.camera.aspect = 1.6;
  const board = new THREE.Mesh(new THREE.PlaneGeometry(1.78, 0.98)); board.position.set(0, 1.55, 0); board.updateMatrixWorld(true);
  const tH = Math.tan(THREE.MathUtils.degToRad(25)) * 1.6;
  const frac = () => 1.78 / (2 * r.camera.position.z * tH);
  r._pinchBoard({ focus: board }, 0.5);
  assert.ok(Math.abs(frac() - 0.75) < 0.01, `подлёт: ${frac().toFixed(3)} кадра`);
  for (let i = 0; i < 30; i++) { r.fly = null; r._pinchBoard({ focus: board }, 0.5); }
  assert.ok(frac() <= 0.971 && frac() > 0.9, `ближе всего: ${frac().toFixed(3)} кадра`);
});

// Доска «Итоги встреч» (4.12.2026): разбор ленты, модель доски, место на стене, отрисовка без ошибок на пустой и полной ленте.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./three-hooks.mjs', import.meta.url);
const THREE = await import('three');
const { meetingsModel, drawMeetings, placeMeetingsBoard, MEETINGS_BOARD } = await import('../meetingsboard.js');
const { parseMeetings } = await import('../../data/collector.js');

const feedM = [
  { id: 'a', date: '2026-12-02', type: 'retro', title: 'Ретро 30.11–2.12', points: ['р1', 'р2', 'р3'], source: '~/секрет/путь.md' },
  { id: 'b', date: '2026-12-04', type: 'status', title: 'Статус 4.12', theses: ['с1', 'с2', 'с3', 'с4', 'с5', 'с6'], draft: true },
  { id: 'c', date: '2026-12-04', type: 'weird', points: ['x'] },
  { id: 'd', date: 'вчера', points: [] },
  'мусор',
];

test('parseMeetings: новые сверху, тезисы из points или theses, ≤5, без путей, неизвестный тип → other', () => {
  const m = parseMeetings(feedM);
  assert.deepEqual(m.map((x) => x.date), ['2026-12-04', '2026-12-04', '2026-12-02']);
  assert.equal(m[0].type, 'status'); assert.equal(m[0].points.length, 5); assert.equal(m[0].draft, true);
  assert.equal(m[1].type, 'other');
  assert.ok(!JSON.stringify(m).includes('секрет'));
  assert.deepEqual(parseMeetings(undefined), []);
});

test('meetingsModel: нет ленты или пусто — empty; заголовок без повтора типа; до 4 встреч', () => {
  assert.equal(meetingsModel(null).empty, true);
  assert.equal(meetingsModel({ meetings: [] }).empty, true);
  const md = meetingsModel({ meetings: parseMeetings(feedM) });
  assert.equal(md.items[0].typeRu, 'Статус'); assert.equal(md.items[0].date, '4.12'); assert.equal(md.items[0].title, '');
  const many = meetingsModel({ meetings: Array.from({ length: 6 }, (_, i) => ({ date: '2026-12-01', type: 'review', title: 'Контент ' + i, points: ['p'] })) });
  assert.equal(many.items.length, 4); assert.equal(many.items[0].title, 'Контент 0');
});

function fakeCtx() {
  const calls = [];
  const g = { addColorStop() {} };
  return { calls, createLinearGradient: () => g, measureText: (t) => ({ width: String(t).length * 12 }),
    fillText: (t, x, y) => calls.push([t, x, y]), save() {}, restore() {}, clearRect() {}, fillRect() {}, strokeRect() {},
    beginPath() {}, moveTo() {}, arcTo() {}, arc() {}, closePath() {}, fill() {}, set fillStyle(v) {}, set strokeStyle(v) {}, set lineWidth(v) {}, set font(v) {}, set textBaseline(v) {} };
}

test('drawMeetings: пусто — «итогов пока нет»; полно — тезисы в пределах холста; показ экрана — без тезисов', () => {
  const W = MEETINGS_BOARD.w, H = MEETINGS_BOARD.h;
  let c = fakeCtx(); drawMeetings(c, meetingsModel(null), { w: W, h: H });
  assert.ok(c.calls.some(([t]) => t === 'итогов пока нет'));
  const long = 'очень длинный тезис про то, что решили на встрече и кто за это отвечает до пятницы';
  const md = meetingsModel({ meetings: Array.from({ length: 4 }, (_, i) => ({ date: '2026-12-0' + (4 - i), type: 'review', points: [long, long, long, long, long] })) });
  c = fakeCtx(); drawMeetings(c, md, { w: W, h: H });
  assert.ok(c.calls.length > 10);
  for (const [, x, y] of c.calls) { assert.ok(x >= 0 && x < W, 'x ' + x); assert.ok(y > 0 && y <= H - 20, 'y ' + y); }
  c = fakeCtx(); drawMeetings(c, md, { w: W, h: H, screenMode: true });
  assert.ok(!c.calls.some(([t]) => String(t).includes('длинный')));
});

test('«+ ещё N»: скрытые встречи считаются от всей ленты', () => {
  const W = MEETINGS_BOARD.w, H = MEETINGS_BOARD.h;
  const long = 'тезис, который занимает две строки на доске и ещё немного текста сверху для длины строки';
  const md = meetingsModel({ meetings: Array.from({ length: 6 }, (_, i) => ({ date: '2026-12-0' + (6 - i), type: 'review', points: [long, long, long, long, long] })) });
  assert.equal(md.total, 6); assert.equal(md.items.length, 4);
  const c = fakeCtx(); drawMeetings(c, md, { w: W, h: H });
  const more = c.calls.find(([t]) => /^\+ ещё \d+$/.test(String(t)));
  assert.ok(more, 'есть «+ ещё N»');
  assert.ok(Number(String(more[0]).split(' ').pop()) >= 2);
  const few = fakeCtx(); drawMeetings(few, meetingsModel({ meetings: [{ date: '2026-12-04', type: 'status', points: ['a'] }] }), { w: W, h: H });
  assert.ok(!few.calls.some(([t]) => /ещё/.test(String(t))));
});

test('placeMeetingsBoard (4.12 вечер): секция слева от «Доски задач», экран лицом к залу (+z); без стены — null', () => {
  const group = new THREE.Group();
  const wall = new THREE.Mesh(new THREE.BoxGeometry(3.4, 2.6, 0.16), new THREE.MeshBasicMaterial());
  wall.position.set(1.3, 1.3, -0.09); wall.name = 'env_Kanban_screen_wall'; group.add(wall);
  const env = { group, byName: (n) => (n && n.toLowerCase() === 'env_kanban_screen_wall' ? wall : null) };
  const m = placeMeetingsBoard(env);
  assert.ok(m && m.name === 'screen_meetings' && m.parent === group);
  const sec = m.userData.section;
  assert.ok(sec && sec.name === 'env_Meetings_wall' && sec.parent === group && sec.userData.screen === m, 'секция стены — препятствие, ведёт к экрану');
  const sb = new THREE.Box3().setFromObject(sec), b = new THREE.Box3().setFromObject(m);
  assert.ok(Math.abs(sb.max.x - -0.4) < 1e-6, 'секция вплотную к стене «Доски задач» слева: ' + sb.max.x);
  assert.ok(Math.abs(sb.min.x - (-0.4 - MEETINGS_BOARD.sectionW)) < 1e-6);
  assert.ok(Math.abs(sb.max.y - 2.6) < 1e-6 && Math.abs(sb.min.z - -0.17) < 1e-6 && Math.abs(sb.max.z - -0.01) < 1e-6, 'та же высота и толщина');
  assert.ok(b.min.z > -0.01 && b.min.z < 0.01, 'экран на лицевой стороне: ' + b.min.z);
  assert.ok(b.min.x >= sb.min.x && b.max.x <= sb.max.x && b.max.y <= 2.6 && b.min.y > 0.5, 'экран внутри секции');
  const n = new THREE.Vector3(0, 0, 1).applyQuaternion(m.quaternion);
  assert.ok(n.z > 0.99, 'лицом к +z — к залу и общему виду');
  assert.equal(placeMeetingsBoard({ group, byName: () => null }), null);
  // перенос в другое окружение — те же экран и секция
  const g2 = new THREE.Group(); const w2 = wall.clone(); g2.add(w2);
  assert.equal(placeMeetingsBoard({ group: g2, byName: () => w2 }, m), m); assert.equal(m.parent, g2); assert.equal(sec.parent, g2);
});

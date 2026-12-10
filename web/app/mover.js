// Движение одного человека: встать → идти по пути → развернуться → сесть. Чистый автомат, без DOM и three.js.
// Автор — рантайм (часть B), 2.12.2026. Контракт п. 3: переход между зонами — ходьбой (~1,3 м/с, walk синхронно со скоростью),
// сесть и встать — sit_enter / sit_exit, телепортов нет, кроме первого появления. Уход «нет на месте» — дойти до двери и исчезнуть;
// возвращение — появиться у двери и дойти до места.
//
// Посадка: путь к сиденью кончается за approach (0,45 м) до него — на последнем отрезке пути, который QA проверяет как свободный
// (layout_check: отрезок «ближайший узел → место»). Там человек разворачивается и за sit_enter съезжает в точку сиденья.
// Подъём — наоборот: за sit_exit из сиденья на approach по пути к новой цели, дальше пешком.
//
// const m = createMover(); m.place(target) — первое появление (сразу на месте);
// m.goTo(target, graph) — новая цель; m.update(dt) -> снимок {x, z, rotY, clip, clipSpeed, moving, phase, opacity, visible, seated}
// target = {x, z, rotY, pose, seated, vanish?, door?:{x,z,rotY}}

import { findPath, pathLength, samplePath } from "./pathfind.js";

export const MOVE = Object.freeze({
  speed: 1.3, // м/с
  turnRate: 5.5, // рад/с — разворот на месте и на углах пути
  sitEnter: 1.1, // с — длительность sit_enter (если клип A длиннее/короче — рантайм подставит его длину)
  sitExit: 1.0,
  fadeOut: 0.8,
  fadeIn: 0.6,
  approach: 0.45, // м — где встать перед сиденьем
  samePlace: 0.05, // м — «та же точка»
  maxDt: 0.25, // с — больше за один шаг не двигаем (сон Mac, скрытое окно)
});

const wrap = (a) => {
  let x = (a + Math.PI) % (2 * Math.PI);
  if (x < 0) x += 2 * Math.PI;
  return x - Math.PI;
};
const turnToward = (cur, want, maxStep) => {
  const d = wrap(want - cur);
  if (Math.abs(d) <= maxStep) return { a: wrap(want), done: true };
  return { a: wrap(cur + Math.sign(d) * maxStep), done: false };
};
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const smooth = (t) => t * t * (3 - 2 * t);

export function createMover(opts = {}) {
  const cfg = { ...MOVE, ...opts };
  const st = {
    x: 0, z: 0, rotY: 0, seated: false, pose: "stand_idle", phase: "gone", t: 0,
    path: null, len: 0, stopAt: 0, s: 0, target: null, pending: false, graph: null, opacity: 0, visible: false,
    lerpFrom: null, lerpTo: null,
  };

  function snapshot() {
    let clip = st.pose, clipSpeed = 1;
    switch (st.phase) {
      case "walk": clip = "walk"; clipSpeed = cfg.speed / (cfg.walkClipSpeed || cfg.speed); break;
      case "exit": clip = "sit_exit"; break;
      case "enter": clip = "sit_enter"; break;
      case "align": case "fade": clip = "stand_idle"; break;
      case "gone": clip = null; break;
      default: clip = st.pose;
    }
    return { x: st.x, z: st.z, rotY: st.rotY, clip, clipSpeed, moving: st.phase !== "idle" && st.phase !== "gone", phase: st.phase,
      phaseT: st.t, opacity: st.opacity, visible: st.visible, seated: st.seated, pose: st.pose, target: st.target };
  }

  function place(target) {
    st.x = target.x; st.z = target.z; st.rotY = target.rotY || 0;
    st.pose = target.pose || "stand_idle"; st.seated = Boolean(target.seated);
    st.target = { ...target }; st.pending = false; st.path = null;
    if (target.vanish) { st.phase = "gone"; st.visible = false; st.opacity = 0; }
    else { st.phase = "idle"; st.visible = true; st.opacity = 1; }
    st.t = 0;
    return snapshot();
  }

  // путь от текущего места к цели; s — откуда начинать по нему (после sit_exit — уже пройденный кусок)
  function startWalk(fromS = 0) {
    const tg = st.target;
    const p = findPath(st.graph, { x: st.x, z: st.z }, tg);
    st.path = p.points; st.len = pathLength(st.path);
    st.stopAt = tg.seated && !tg.vanish ? Math.max(0, st.len - cfg.approach) : st.len;
    st.s = Math.min(fromS, st.stopAt);
    st.phase = "walk"; st.t = 0;
    if (st.stopAt - st.s < 1e-3) arrive();
  }

  // Начать движение к st.target из текущего положения (когда закончен текущий переход).
  function begin() {
    const tg = st.target;
    if (!tg) { st.phase = "idle"; return; }
    if (st.phase === "gone") {
      if (tg.vanish) return; // и так нет на месте
      // появление: у двери (или прямо на месте, если двери нет) — проявляется на ходу
      const door = tg.door;
      if (door) { st.x = door.x; st.z = door.z; st.rotY = door.rotY || 0; }
      else { st.x = tg.x; st.z = tg.z; st.rotY = tg.rotY || 0; }
      st.visible = true; st.opacity = 0; st.seated = false; st.pose = "stand_idle";
      startWalk();
      return;
    }
    const here = dist(st, tg) < cfg.samePlace;
    if (here) {
      // та же точка: смена позы на месте; сесть/встать — с переходом
      if (st.seated && !tg.seated) { st.lerpFrom = { x: st.x, z: st.z }; st.lerpTo = { x: st.x, z: st.z }; st.phase = "exit"; st.t = 0; return; }
      if (!st.seated && tg.seated) { st.phase = "align"; st.t = 0; return; }
      st.pose = tg.pose || st.pose;
      st.phase = tg.vanish ? "fade" : "idle"; st.t = 0;
      return;
    }
    if (st.seated) {
      // встать: съехать с сиденья на первые approach метров пути к новой цели
      const p = findPath(st.graph, { x: st.x, z: st.z, via: st.seatVia || null }, tg);
      const len = pathLength(p.points);
      const e = samplePath(p.points, Math.min(cfg.approach, len));
      st.lerpFrom = { x: st.x, z: st.z }; st.lerpTo = { x: e.x, z: e.z };
      st.phase = "exit"; st.t = 0;
      return;
    }
    startWalk();
  }

  function goTo(target, graph) {
    if (graph) st.graph = graph;
    const tg = { ...target };
    const cur = st.target;
    if (cur && st.phase !== "gone" && dist(cur, tg) < cfg.samePlace && Boolean(cur.seated) === Boolean(tg.seated) && Boolean(cur.vanish) === Boolean(tg.vanish)) {
      // та же точка и тот же способ (сидя/стоя): меняется только поза
      st.target = tg;
      if (st.phase === "idle") st.pose = tg.pose || st.pose;
      return snapshot();
    }
    st.target = tg;
    // идёт sit_exit, sit_enter или исчезновение — дать доиграть, потом новая цель
    if (st.phase === "exit" || st.phase === "enter" || st.phase === "fade") { st.pending = true; return snapshot(); }
    if (st.phase === "walk" || st.phase === "align") { startWalk(); return snapshot(); }
    begin();
    return snapshot();
  }

  function arrive() {
    const tg = st.target;
    const p = st.path ? samplePath(st.path, st.stopAt) : { x: tg.x, z: tg.z };
    st.path = null;
    st.x = p.x; st.z = p.z;
    st.phase = "align"; st.t = 0;
  }

  function fadeIn(dt) {
    if (st.visible && st.opacity < 1) st.opacity = Math.min(1, st.opacity + dt / cfg.fadeIn);
  }

  function update(dtIn) {
    const dt = Math.max(0, Math.min(cfg.maxDt, Number(dtIn) || 0));
    st.t += dt;
    const tg = st.target;
    if (st.phase !== "fade" && st.phase !== "gone") fadeIn(dt);
    switch (st.phase) {
      case "exit": {
        const k = smooth(Math.min(1, st.t / cfg.sitExit));
        if (st.lerpFrom) { st.x = st.lerpFrom.x + (st.lerpTo.x - st.lerpFrom.x) * k; st.z = st.lerpFrom.z + (st.lerpTo.z - st.lerpFrom.z) * k; }
        if (st.t >= cfg.sitExit) {
          st.seated = false; st.pose = "stand_idle"; st.phase = "idle"; st.t = 0; st.pending = false;
          st.lerpFrom = st.lerpTo = null;
          if (tg && dist(st, tg) >= cfg.samePlace) startWalk(); else begin();
        }
        break;
      }
      case "walk": {
        st.s = Math.min(st.stopAt, st.s + cfg.speed * dt);
        const p = samplePath(st.path, st.s);
        st.x = p.x; st.z = p.z;
        st.rotY = turnToward(st.rotY, p.heading, cfg.turnRate * dt).a;
        if (st.s >= st.stopAt - 1e-6) arrive();
        break;
      }
      case "align": {
        if (tg && tg.vanish) { st.phase = "fade"; st.t = 0; break; }
        const r = turnToward(st.rotY, tg ? tg.rotY || 0 : st.rotY, cfg.turnRate * dt);
        st.rotY = r.a;
        if (r.done) {
          if (tg && tg.seated) { st.lerpFrom = { x: st.x, z: st.z }; st.lerpTo = { x: tg.x, z: tg.z }; st.phase = "enter"; st.t = 0; }
          else {
            if (tg) { st.x = tg.x; st.z = tg.z; }
            st.pose = (tg && tg.pose) || "stand_idle"; st.phase = "idle"; st.t = 0;
          }
        }
        break;
      }
      case "enter": {
        const k = smooth(Math.min(1, st.t / cfg.sitEnter));
        if (st.lerpFrom) { st.x = st.lerpFrom.x + (st.lerpTo.x - st.lerpFrom.x) * k; st.z = st.lerpFrom.z + (st.lerpTo.z - st.lerpFrom.z) * k; }
        if (st.t >= cfg.sitEnter) {
          st.seated = true; st.seatVia = (tg && tg.via) || null; st.pose = (tg && tg.pose) || "sit_idle"; st.phase = "idle"; st.t = 0;
          st.lerpFrom = st.lerpTo = null;
          if (st.pending) { st.pending = false; begin(); }
        }
        break;
      }
      case "fade": {
        st.opacity = Math.max(0, st.opacity - dt / cfg.fadeOut);
        if (st.opacity <= 0) {
          st.visible = false; st.phase = "gone"; st.t = 0;
          if (st.pending) { st.pending = false; if (tg && !tg.vanish) begin(); }
        }
        break;
      }
      default:
        break;
    }
    return snapshot();
  }

  return { place, goTo, update, snapshot, get state() { return st; }, cfg };
}

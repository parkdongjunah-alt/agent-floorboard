// Люди офиса: из state → поведение (behaviorFor, скрам) → задержка перемен → места → движение → тела и подписи.
// Рантайм (часть B), 2.12.2026.
import * as THREE from "three";
import { behaviorFor } from "../scene/behavior.js";
import { allocateSpots, isSeatedType } from "./spots.js";
import { createDirector, locKey } from "./director.js";
import { createMover } from "./mover.js";
import { MannequinBody } from "./bodies.js";

const MAX_INTERNS = 6;
const STANDING_SUB = Object.freeze({ raise_hand: "stand_point", scratch_head: "stand_idle", sit_typing: "stand_idle", sit_idle: "stand_idle", sit_talk: "stand_idle" });
const SEED = "office"; // постоянное зерно: занятие в лаунже не меняется от перезагрузки страницы
const v3 = new THREE.Vector3();

export class People {
  /**
   * opts: scene, layout, graph, makeBody(agent) -> body, makeIntern(i) -> body, onPick
   */
  constructor({ scene, layout, graph, makeBody, makeIntern }) {
    this.scene = scene;
    this.layout = layout;
    this.graph = graph;
    this.makeBody = makeBody || ((a) => new MannequinBody({ color: a.color, id: a.id }));
    this.makeIntern = makeIntern || ((i, a) => new MannequinBody({ id: `${a.id}#${i}`, intern: true }));
    this.director = createDirector();
    this.persons = new Map();
    this.assign = new Map();
    this.group = new THREE.Group();
    this.group.name = "people";
    scene.add(this.group);
    this.door = (layout.zones.away && layout.zones.away.door && layout.zones.away.door[0]) || null;
    this.order = [];
  }

  /** Новое состояние или тик часов: пересчитать желания, места и цели. */
  reconcile(state, nowMs) {
    const agents = (state && Array.isArray(state.agents) ? state.agents : []).filter((a) => a && a.id);
    const seen = new Set();
    const wants = [];
    agents.forEach((a, i) => {
      seen.add(a.id);
      // 4.12 (QA): агент на паузе (paused в составе) виден в лаунже с подписью «на паузе», а не исчезает, когда его сессия закрыта
      const paused = a.paused && (a.state === "offline" || a.state === "idle");
      const b0 = behaviorFor(paused ? { ...a, state: "idle" } : a, nowMs, SEED);
      const b = paused ? { ...b0, bubble: "на паузе", badge: null } : b0;
      const want = { ...b, loc: locKey(b), agent: a, order: i };
      const committed = this.director.propose(a.id, want, nowMs);
      // в принятом желании — свежие данные агента (подпись, значок), место — принятое
      wants.push({ id: a.id, agent: a, b, committed: { ...committed, bubble: b.bubble, badge: b.badge, color: b.color, prop: b.prop, agent: a }, order: i });
    });
    // ушедшие из state — уходят к двери
    for (const [id, p] of this.persons) if (!seen.has(id)) { p.removed = true; this._target(p, null); }

    // места: столы → комнаты → переговорная → лаунж (очередь — внутри allocateSpots по n)
    const rank = (z) => (z.startsWith("desk:") ? 0 : z === "voice-booth" || z === "studio-screen" ? 1 : z === "render-room" ? 2 : z === "meeting" ? 3 : 4);
    const requests = wants.filter((w) => w.committed.zone !== "away")
      .map((w) => ({ id: w.id, zone: w.committed.zone, spot: w.committed.spot, pose: w.committed.pose, desk: w.agent.desk || null,
        queueN: w.committed.badge && Number.isFinite(w.committed.badge.n) ? w.committed.badge.n : undefined, order: w.order }))
      .sort((x, y) => rank(x.zone) - rank(y.zone) || x.order - y.order);
    this.assign = allocateSpots(requests, this.layout, this.assign);

    for (const w of wants) {
      let p = this.persons.get(w.id);
      if (!p) {
        p = this._create(w.agent);
        this.persons.set(w.id, p);
      }
      p.agent = w.agent;
      p.want = w.committed;
      p.removed = false;
      const asg = w.committed.zone === "away" ? null : this.assign.get(w.id) || null;
      p.assignment = asg;
      this._target(p, asg);
      this._interns(p);
    }
    this.order = wants.map((w) => w.id);
  }

  _create(agent) {
    const body = this.makeBody(agent);
    const mover = createMover({ walkClipSpeed: this.layout.anim.walkSpeed, sitEnter: body.durations.sit_enter, sitExit: body.durations.sit_exit });
    this.group.add(body.root);
    body.root.userData.personId = agent.id;
    body.root.traverse((o) => { o.userData.personId = agent.id; });
    return { id: agent.id, agent, body, mover, placed: false, interns: [], want: null, assignment: null, targetKey: "", snap: null };
  }

  _target(p, asg) {
    const vanish = !asg;
    const pt = asg ? asg.point : (this.door ? { x: this.door.x, z: this.door.z, rotY: this.door.rotY } : null);
    if (!pt) return;
    const tg = { x: pt.x, z: pt.z, via: pt.via || null, rotY: pt.rotY || 0, pose: asg ? asg.pose : "stand_idle", seated: asg ? asg.seated && isSeatedType(asg.type) : false,
      vanish, door: this.door ? { x: this.door.x, z: this.door.z, rotY: (this.door.rotY || 0) + Math.PI } : null };
    const key = `${tg.x.toFixed(3)},${tg.z.toFixed(3)},${tg.pose},${tg.seated},${tg.vanish}`;
    if (!p.placed) {
      p.mover.place(tg);
      p.placed = true;
      p.targetKey = key;
      return;
    }
    if (key === p.targetKey) return;
    p.targetKey = key;
    p.mover.goTo(tg, this.graph);
  }

  _interns(p) {
    const a = p.agent;
    const online = a.state !== "offline" && !p.removed;
    const n = online ? Math.min(MAX_INTERNS, Number(a.subagents && a.subagents.running) || 0) : 0;
    const pts = (a.desk && this.layout.interns[a.desk]) || [];
    // нет точек стажёров у стола — полукругом у агента
    while (p.interns.length < n) {
      const i = p.interns.length;
      const body = this.makeIntern(i, a);
      const pt = pts[i] || null;
      body.root.position.set(pt ? pt.x : 0, 0, pt ? pt.z : 0);
      body.root.rotation.y = pt ? pt.rotY : 0;
      body.play("stand_idle");
      body.setOpacity(0);
      this.group.add(body.root);
      p.interns.push({ body, pt, alive: true, opacity: 0, i });
    }
    p.interns.forEach((it, i) => { it.alive = i < n; });
    p.internCount = n;
    p.internMore = Math.max(0, (Number(a.subagents && a.subagents.running) || 0) - MAX_INTERNS);
  }

  /** Кадр: движение, позы, стажёры. */
  tick(dt) {
    for (const p of this.persons.values()) {
      const s = p.mover.update(dt);
      p.snap = s;
      const b = p.body;
      b.root.position.set(s.x, 0, s.z);
      b.root.rotation.y = s.rotY;
      b.setOpacity(s.visible ? s.opacity : 0);
      // клипы A raise_hand / scratch_head / sit_* — сидячие (сиденье 0,453 м): стоя без стула человек «сидел в воздухе»
      if (s.clip) b.play(!s.seated && STANDING_SUB[s.clip] ? STANDING_SUB[s.clip] : s.clip, { speed: s.clipSpeed });
      const prog = s.phase === "enter" ? Math.min(1, s.phaseT / p.mover.cfg.sitEnter) : s.phase === "exit" ? Math.min(1, s.phaseT / p.mover.cfg.sitExit) : 0;
      b.update(dt, { walkSpeed: s.phase === "walk" ? p.mover.cfg.speed : 0, progress: prog });
      // стажёры: проявляются и тают на своих точках у стола
      const a = p.agent;
      for (const it of p.interns) {
        if (!it.pt) {
          // запасные места: полукругом в 1,1 м перед агентом
          const ang = s.rotY + Math.PI + (it.i - 2.5) * 0.45;
          it.body.root.position.set(s.x + Math.sin(ang) * 1.1, 0, s.z + Math.cos(ang) * 1.1);
          it.body.root.rotation.y = ang + Math.PI;
        }
        it.opacity = it.alive ? Math.min(1, it.opacity + dt / 0.6) : Math.max(0, it.opacity - dt / 0.6);
        it.body.setOpacity(it.opacity);
        it.body.update(dt, {});
      }
      // стажёров, которые растаяли, убираем с конца
      while (p.interns.length && !p.interns[p.interns.length - 1].alive && p.interns[p.interns.length - 1].opacity <= 0) {
        const it = p.interns.pop();
        this.group.remove(it.body.root);
      }
      void a;
    }
    // ушедшие из state и растаявшие — убрать
    for (const [id, p] of this.persons) {
      if (p.removed && p.snap && p.snap.phase === "gone") {
        this.group.remove(p.body.root);
        for (const it of p.interns) this.group.remove(it.body.root);
        this.persons.delete(id);
        this.director.forget(id);
      }
    }
  }

  headScreen(p, camera, w, h) {
    p.body.headWorld(v3);
    const d = v3.clone().sub(camera.position).dot(camera.getWorldDirection(new THREE.Vector3()));
    v3.project(camera);
    return { x: (v3.x * 0.5 + 0.5) * w, y: (-v3.y * 0.5 + 0.5) * h, onScreen: d > 0 && v3.z < 1 && Math.abs(v3.x) < 1.2 && Math.abs(v3.y) < 1.2 };
  }

  worldPos(id) {
    const p = this.persons.get(id);
    if (!p || !p.snap) return null;
    return new THREE.Vector3(p.snap.x, 0, p.snap.z);
  }
}

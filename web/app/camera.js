// Камера: вращение и приближение в пределах, «Весь офис», «К агенту», подлёт по двойному клику. Рантайм (часть B), 2.12.2026.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

const bxC = (v, a) => (Array.isArray(v) ? v[a === "x" ? 0 : a === "y" ? 1 : 2] : v[a]);
const bxY = v => bxC(v, "y");

export class CameraRig {
  constructor(camera, dom, layout) {
    this.camera = camera;
    this.layout = layout;
    const c = new OrbitControls(camera, dom);
    c.enableDamping = true;
    c.dampingFactor = 0.09;
    c.minDistance = 0.7; // 3.12: вплотную к доскам и табличкам
    c.maxDistance = 42;
    c.minPolarAngle = 0.12;
    c.maxPolarAngle = 1.45; // не ниже пола
    c.rotateSpeed = 0.55;
    c.zoomSpeed = 0.9;
    c.panSpeed = 0.8;
    c.screenSpacePanning = false;
    c.zoomToCursor = true; // приближение к точке под курсором
    // 3.12 v2: нажать трекпад и тянуть — двигаться; правая кнопка — вращать; два пальца — облёт (ниже)
    c.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN }; // v3: три пальца (= левая) на общем виде — облёт; правый клик — общий вид (contextmenu)
    this.controls = c;
    this.fly = null;
    this.moving = false;
    c.addEventListener("start", () => { this.fly = null; this.moving = true; });
    c.addEventListener("end", () => { this.moving = false; });
    this._bindInput(dom);
  }

  /** 3.12 v3 — «виртуальный тур» (как трекпад на Mac): касание = клик,
   *  перетаскивание тремя пальцами, естественная прокрутка). Режимы: overview — общий вид (облёт двумя пальцами),
   *  tour — камера стоит в точке и смотрит вокруг. Два пальца / три пальца (drag) — осмотреться, сцена идёт за пальцами;
   *  касание по полу — перейти (main.js), по предмету — подлёт; щипок — шаг к курсору; Esc / правый клик — общий вид. */
  _bindInput(dom) {
    const c = this.controls;
    this.dom = dom;
    this.mode = "overview";
    this.onEscape = null;
    this.lookK = 0.0024 * (0.875 / 0.6875); // чувствительность: trackpad.scaling 0.875 (по умолчанию 0.6875)
    // сцена идёт за пальцами: при естественной прокрутке deltaX/Y — против движения пальцев
    const fingers = (e) => { const inv = e.webkitDirectionInvertedFromDevice; const k = inv === false ? 1 : -1; return [k * e.deltaX, k * e.deltaY]; };
    // 4.12 вечер: щипок и прокрутка над подписью агента (подписи — DOM поверх холста) тоже управляют камерой
    const onScene = (e) => e.target === dom || Boolean(e.target && e.target.closest && e.target.closest("#labels"));
    this._onScene = onScene;
    addEventListener("wheel", (e) => {
      if (!onScene(e)) return;
      if (e.target !== dom) { // над подписью: то же событие — холсту (OrbitControls слушает только его)
        e.preventDefault(); e.stopImmediatePropagation();
        dom.dispatchEvent(new WheelEvent("wheel", { deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey,
          metaKey: e.metaKey, altKey: e.altKey, clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY, bubbles: true, cancelable: true }));
        return;
      }
      const tp = CameraRig.isTrackpadScroll(e);
      // 4.12, баг прокрутки: щипок на общем виде (OrbitControls, к курсору, minDistance 0,7) доводил камеру до пола,
      // и дальше прокрутка крутила её вокруг точки на полу. Ниже верха стен общий вид не держим — встаём в тур в этой точке.
      if (this.mode === "overview" && !this.fly && this.camera.position.y < bxY(this.layout.bounds.max)) this._overviewToTour();
      if (e.ctrlKey || !tp) { // щипок или колесо мыши
        // 3.12 20:00: щипок наружу — всегда заметное движение назад
        if (e.deltaY > 0) {
          e.preventDefault(); e.stopImmediatePropagation();
          this.zoomOut(e.deltaY * (e.ctrlKey ? 1 : 0.25), e.clientX, e.clientY);
          return;
        }
        if (this.mode === "overview") {
          // QA Ж3 (4.12): щипок по доске на общем виде — не «сверху наискось», а фронтально в кадр, когда до неё меньше 10 м
          const bh = this.fly ? null : this._boardUnderCursor(e.clientX, e.clientY);
          if (bh && bh.distance < 10) { e.preventDefault(); e.stopImmediatePropagation(); this._pinchBoard(bh, 0, true); return; }
          return; // OrbitControls: зум к курсору
        }
        e.preventDefault(); e.stopImmediatePropagation();
        this.stepToCursor(e.clientX, e.clientY, Math.min(1.5, Math.max(0.08, -e.deltaY * (e.ctrlKey ? 0.04 : 0.01))));
        return;
      }
      e.preventDefault(); e.stopImmediatePropagation();
      this.fly = null;
      const [fx, fy] = fingers(e);
      if (this.mode === "overview") { // общий вид: облёт за пальцами
        const h = dom.clientHeight || 800;
        if (e.shiftKey) c._pan(fx, fy); else { c._rotateLeft((2 * Math.PI * fx * 0.5) / h); c._rotateUp((2 * Math.PI * fy * 0.5) / h); }
        c.update(); this.stopInertia();
      } else this.lookBy(fx, fy);
    }, { capture: true, passive: false });
    // три пальца (= drag левой кнопкой) — осмотреться в туре; на общем виде — облёт (OrbitControls)
    let drag = null;
    dom.addEventListener("pointerdown", (e) => { if (this.mode !== "overview" && e.button === 0) drag = { x: e.clientX, y: e.clientY }; });
    addEventListener("pointermove", (e) => {
      if (!drag || this.mode === "overview") return;
      if (!(e.buttons & 1)) { drag = null; return; }
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y; drag = { x: e.clientX, y: e.clientY };
      this.fly = null; this.lookBy(dx, dy);
    });
    addEventListener("pointerup", () => { drag = null; });
    // правый клик (касание двумя пальцами) — общий вид
    dom.addEventListener("contextmenu", (e) => { e.preventDefault(); this.toOverview(); });
    // WebKit: щипок как gesture* → wheel с ctrlKey; поворот двумя пальцами — поворот взгляда
    let gScale = 1, gx = 0, gy = 0, gRot = 0, gRot0 = 0;
    const gs = (e) => { if (!onScene(e)) return; e.preventDefault(); gScale = e.scale || 1; gRot = gRot0 = e.rotation || 0; gx = e.clientX; gy = e.clientY; };
    const gc = (e) => {
      if (!onScene(e)) return;
      e.preventDefault();
      // QA 4.12: при настоящем щипке пальцы чуть поворачиваются — поворот считаем только за мёртвой зоной 6° от начала жеста
      // и не во время подлёта к доске (иначе щипок обрывал подлёт)
      const r = e.rotation || 0;
      const turning = Math.abs(r - gRot0) > 6 && !(this.fly && this.fly.board);
      if (!turning) { gRot = gRot0 + Math.max(-6, Math.min(6, r - gRot0)); }   // без скачка на 6° при выходе из мёртвой зоны
      const dr = r - gRot; if (turning) gRot = r;
      if (turning && Number.isFinite(dr) && Math.abs(dr) > 0.3 && Math.abs(dr) < 45) {
        this.fly = null;
        if (this.mode === "overview") { c._rotateLeft(THREE.MathUtils.degToRad(dr)); c.update(); this.stopInertia(); }
        else this.turn(THREE.MathUtils.degToRad(-dr));
      }
      const k = (e.scale || 1) / gScale; gScale = e.scale || 1;
      if (!Number.isFinite(k) || Math.abs(k - 1) < 1e-3) return;
      dom.dispatchEvent(new WheelEvent("wheel", { deltaY: -Math.log(k) * 120, ctrlKey: true, clientX: e.clientX || gx, clientY: e.clientY || gy, bubbles: true, cancelable: true }));
    };
    addEventListener("gesturestart", gs, { passive: false });
    addEventListener("gesturechange", gc, { passive: false });
    addEventListener("gestureend", (e) => { if (onScene(e)) e.preventDefault(); }, { passive: false });
    addEventListener("keydown", (e) => {
      const tag = (e.target && e.target.tagName) || "";
      if (/INPUT|TEXTAREA|SELECT/.test(tag) || (e.target && e.target.isContentEditable) || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key;
      if (k === "Escape") { e.preventDefault(); if (this.onEscape) this.onEscape(); else this.toOverview(); return; }
      const fwd = /^(ArrowUp|w|W|ц|Ц)$/.test(k), back = /^(ArrowDown|s|S|ы|Ы)$/.test(k), left = /^(ArrowLeft|a|A|ф|Ф)$/.test(k), right = /^(ArrowRight|d|D|в|В)$/.test(k);
      const tl = /^(q|Q|й|Й)$/.test(k), tr = /^(e|E|у|У)$/.test(k), zin = k === "+" || k === "=", zout = k === "-" || k === "_";
      if (!(fwd || back || left || right || tl || tr || zin || zout)) return;
      e.preventDefault(); this.fly = null;
      if (this.mode === "overview") {
        if (fwd) c._pan(0, 120); else if (back) c._pan(0, -120); else if (left) c._pan(120, 0); else if (right) c._pan(-120, 0);
        else if (tl) c._rotateLeft(0.26); else if (tr) c._rotateLeft(-0.26);
        else if (zin) this.zoomBy(1 / 1.25); else if (zout) this.zoomBy(1.25);
        c.update(); return;
      }
      if (tl) this.turn(0.26); else if (tr) this.turn(-0.26);
      else if (zin) this.stepToCursor(dom.clientWidth / 2, dom.clientHeight / 2, 0.6);
      else if (zout) this.stepToCursor(dom.clientWidth / 2, dom.clientHeight / 2, -0.6);
      else this.walk(fwd ? 0.8 : back ? -0.8 : 0, left ? -0.8 : right ? 0.8 : 0);
    });
  }

  /** Перейти в тур: OrbitControls выключен, камера смотрит из своей точки на target (точка взгляда в 1 м). */
  _enterTour() {
    if (this.mode === "overview") { this.controls.enabled = false; }
    this.mode = "tour";
  }

  /** Общий вид опустился в зал (ниже стен): тур в этой же точке, глаза на 1,5 м, взгляд в ту же сторону чуть вниз. */
  _overviewToTour() {
    const q = this.camera.position;
    const d = this._dir().setY(0); if (d.lengthSq() < 1e-6) d.set(0, 0, -1); d.normalize(); d.y = -0.12; d.normalize();
    const ov = this.overviewPose();
    this.backPose = { pos: ov.pos.clone(), target: ov.target.clone(), fov: ov.fov, mode: "overview" }; // щипок наружу — назад к общему виду
    this._zoomBackAt = 0; this.stopInertia();
    this._enterTour();
    q.y = 1.5; this.clampCamera();
    this.controls.target.copy(q).add(d);
    this.camera.lookAt(this.controls.target);
    // 4.12 вечер, баг зума: щипок к центру зала опускал камеру в 0,35 м перед стеной «Доски задач», и дальше
    // щипок упирался в неё и стоял. Впереди доска (до 3 м) — встаём напротив неё; просто преграда ближе 1,6 м — отходим назад.
    const ahead = this._obstacleAhead(d.clone().setY(0).normalize(), 3);
    if (ahead && ahead.focus) { this._pinchBoard(ahead, 0, true); return; }
    if (ahead && ahead.distance < 1.6) {
      const back = d.clone().setY(0).normalize().multiplyScalar(-(1.6 - ahead.distance));
      const behind = this._obstacleAhead(back.clone().normalize(), back.length() + 0.35);
      const k = behind ? Math.max(0, behind.distance - 0.35) / back.length() : 1;
      q.addScaledVector(back, Math.min(1, k)); this.clampCamera();
      this.controls.target.copy(q).add(d); this.camera.lookAt(this.controls.target);
    }
  }

  /** Ближайшая преграда по горизонтали от камеры (лучи на 0,9–1,75 м) в пределах far; у досок — focus (предмет для подлёта). */
  _obstacleAhead(dir, far) {
    if (!this.obstacles || !(dir.lengthSq() > 1e-6)) return null;
    const rc = new THREE.Raycaster(); rc.far = far;
    let best = null, focus = null, focusHit = null, high = null; // high — ближайшая преграда выше стульев и столов (1,25 м и выше)
    for (const y of [0.9, 1.25, 1.5, 1.75]) {
      rc.set(new THREE.Vector3(this.camera.position.x, y, this.camera.position.z), dir);
      const h = rc.intersectObject(this.obstacles, true).find((x) => x.object.visible && x.object.isMesh);
      if (!h) continue;
      if (!best || h.distance < best.distance) best = h;
      if (y >= 1.25 && (!high || h.distance < high.distance)) high = h;
      let o = h.object; while (o && !CameraRig.isFocusable(o.name)) o = o.parent;
      if (o && o.userData && o.userData.screen) o = o.userData.screen;
      if (o && o !== this.obstacles && (!focusHit || h.distance < focusHit.distance)) { focus = o; focusHit = h; }
    }
    if (!best) return null;
    // доска — если выше стульев до неё ничего нет (стул или стол перед доской её не загораживает)
    return focusHit && (!high || focusHit.distance <= high.distance + 0.05) ? { ...focusHit, focus } : { ...best, focus: null };
  }

  _dir() { return this.controls.target.clone().sub(this.camera.position).normalize(); }

  /** Осмотреться: пиксели движения пальцев → поворот и наклон взгляда (сцена идёт за пальцами). */
  lookBy(dx, dy) {
    const d = this._dir();
    let yaw = Math.atan2(d.x, d.z), pitch = Math.asin(Math.max(-1, Math.min(1, d.y)));
    yaw += dx * this.lookK;
    pitch = Math.max(-1.35, Math.min(1.2, pitch + dy * this.lookK));
    this._setLook(yaw, pitch);
  }

  turn(a) { const d = this._dir(); this._setLook(Math.atan2(d.x, d.z) + a, Math.asin(Math.max(-1, Math.min(1, d.y)))); }

  _setLook(yaw, pitch) {
    const d = new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    this.controls.target.copy(this.camera.position).add(d);
    this.camera.lookAt(this.controls.target);
  }

  /** Шаг вдоль луча под курсором (щипок в туре): m метров, + вперёд. */
  stepToCursor(x, y, m) {
    if (!Number.isFinite(m) || !m) return;
    if (m > 0 && this.fly && this.fly.board) return; // уже встаём напротив доски — щипок дальше не обрывает подлёт
    this.fly = null;
    this.camera.updateMatrixWorld(); // несколько событий щипка за кадр — луч от текущей позы
    const r = this.dom.getBoundingClientRect();
    const ndc = new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster(); ray.setFromCamera(ndc, this.camera);
    // QA-43: шаг по горизонтали, глаза на прежней высоте
    const hd = ray.ray.direction.clone().setY(0); if (hd.lengthSq() < 1e-6) return; hd.normalize();
    let len = Math.max(-1.5, Math.min(1.5, m));
    // 4.12 вечер: щипок к доске, когда до неё меньше шага (+ 1 м), — камера встаёт напротив доски (как касание), а не упирается
    if (len > 0) {
      const a = this._obstacleAhead(hd, len + 4);
      if (a && a.focus) { this._pinchBoard(a, len); return; }
    }
    // QA-46: шаг (вперёд и назад) не проходит сквозь стены и мебель — стоп за 0,35 м до первого предмета
    if (this.obstacles) {
      const dir = hd.clone().multiplyScalar(Math.sign(len)), rc = new THREE.Raycaster(); rc.far = Math.abs(len) + 0.35;
      let free = Math.abs(len);
      for (const y of [0.9, 1.25, 1.5, 1.75]) {
        rc.set(new THREE.Vector3(this.camera.position.x, y, this.camera.position.z), dir);
        const h = rc.intersectObject(this.obstacles, true).find((h) => h.object.visible && h.object.isMesh); // стёкла дверей тоже (QA-46)
        if (h) free = Math.min(free, Math.max(0, h.distance - 0.35));
      }
      len = Math.sign(len) * free;
      if (free < 0.01) return;
    }
    // QA-46: упёрлись в границу зала — стоим, а не скользим вдоль стены
    {
      const b = this.layout.bounds, q = this.camera.position, mg = 0.25, sx = hd.x * len, sz = hd.z * len;
      const bx = (v, i) => (Array.isArray(v) ? v[i] : v["xyz"[i]]);
      let t = 1;
      if (sx > 1e-6) t = Math.min(t, (bx(b.max, 0) - mg - q.x) / sx); else if (sx < -1e-6) t = Math.min(t, (bx(b.min, 0) + mg - q.x) / sx);
      if (sz > 1e-6) t = Math.min(t, (bx(b.max, 2) - mg - q.z) / sz); else if (sz < -1e-6) t = Math.min(t, (bx(b.min, 2) + mg - q.z) / sz);
      len *= Math.max(0, t);
      if (Math.abs(len) < 0.01) return;
    }
    const step = hd.multiplyScalar(len);
    const d = this._dir();
    this.camera.position.add(step);
    this.clampCamera();
    this.controls.target.copy(this.camera.position).add(d);
    this.camera.lookAt(this.controls.target);
  }

  /** Расстояния до доски (QA Ж1–Ж3, 4.12): fit — доска ≈0,75 кадра (подлёт), near — доска целиком по ширине/высоте ≈0,97 (ближе щипком нельзя). */
  _boardDistances(focus) {
    const box = new THREE.Box3().setFromObject(focus), sz = box.getSize(new THREE.Vector3());
    const bw = Math.max(0.1, Math.max(sz.x, sz.z)), bh = Math.max(0.1, sz.y);
    const tV = Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2), tH = tV * (this.camera.aspect || 1.6);
    const front = Math.min(sz.x, sz.z) / 2;                         // от центра до лицевой стороны (у объёмных досок writer1/writer2 — 0,25 м)
    const at = (k) => front + Math.max(bw / (2 * tH * k), bh / (2 * tV * k));
    return { center: box.getCenter(new THREE.Vector3()), front, fit: Math.min(9, at(0.75)), near: Math.max(0.8, at(0.93)) };
  }

  /** Щипок к доске: дальше кадра — подлёт в кадр (фронтально); в кадре — ближе фронтально до «доска целиком» (near). Без отскока назад.
   *  toFit — спуск с общего вида: всегда в кадр. */
  _pinchBoard(hit, len, toFit = false) {
    const pose = this.surfacePose(hit);
    let n = pose.pos.clone().sub(pose.target).setY(0);
    if (hit.focus) { // QA 4.12: нормаль — по тонкой оси доски (касание по верхней грани объёмной доски давало подлёт под углом)
      const bb = new THREE.Box3().setFromObject(hit.focus), bs = bb.getSize(new THREE.Vector3()), bc = bb.getCenter(new THREE.Vector3());
      const ax = bs.x < bs.z ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
      const side = (n.lengthSq() > 1e-6 ? n.dot(ax) : this.camera.position.clone().sub(bc).dot(ax)) < 0 ? -1 : 1;
      n = ax.multiplyScalar(side);
    }
    if (n.lengthSq() < 1e-6) return; n.normalize();
    const { center: tgt, fit: fit0, near: near0, front = 0 } = hit.focus ? this._boardDistances(hit.focus) : { center: pose.target, fit: pose.pos.clone().sub(pose.target).setY(0).length(), near: 1.0 };
    // QA 4.12: доска writer2 в соседнем зале — точка «в кадр» оказывалась за стеной. Не дальше свободного места перед доской (стена − 0,35 м).
    let room = Infinity;
    if (this.obstacles && hit.focus) {
      const rc = new THREE.Raycaster(); rc.far = 12;
      rc.set(new THREE.Vector3(tgt.x, Math.max(1.2, tgt.y + 0.2), tgt.z).addScaledVector(n, front + 0.05), n);
      const h = rc.intersectObject(this.obstacles, true).find((x) => x.object.visible && x.object.isMesh);
      if (h) room = front + 0.05 + h.distance - 0.35;
    }
    const fit = Math.max(0.8, Math.min(fit0, room)), near = Math.min(near0, fit);
    const now = this.camera.position.clone().sub(tgt).setY(0).dot(n);
    const at = (dist) => { const p = tgt.clone().addScaledVector(n, dist); p.y = tgt.y + Math.min(0.4, dist * 0.06); return p; };
    let dist;
    if (toFit || now > fit + 0.15) dist = fit;                    // далеко (или спуск с общего вида) — в кадр
    else dist = Math.max(near, Math.min(fit, now) - len);         // в кадре — ближе, но доска остаётся целиком
    const pos = at(dist);
    if (pos.distanceTo(this.camera.position) < 0.01) return;
    const lateral = this.camera.position.clone().sub(tgt).setY(0).sub(n.clone().multiplyScalar(now)).length();
    if (!toFit && now <= fit + 0.15 && lateral < 0.05 && this.mode !== "overview") { // уже напротив — шаг без перелёта
      this.camera.position.copy(pos); this.controls.target.copy(tgt); this.camera.lookAt(tgt); return;
    }
    this.tourTo({ pos, target: tgt.clone(), fov: this.camera.fov }, toFit || now > fit + 0.15 ? 0.6 : 0.3);
    if (this.fly) this.fly.board = true;
  }

  /** Доска под курсором (первый непрозрачный предмет по лучу — доска/экран), иначе null. */
  _boardUnderCursor(x, y) {
    if (!this.obstacles) return null;
    this.camera.updateMatrixWorld();
    const r = this.dom.getBoundingClientRect();
    const rc = new THREE.Raycaster(); rc.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), this.camera);
    for (const h of rc.intersectObject(this.obstacles, true)) {
      if (!h.object.visible || !h.object.isMesh) continue;
      let o = h.object; while (o && !CameraRig.isFocusable(o.name)) o = o.parent;
      if (o && o.userData && o.userData.screen) o = o.userData.screen;
      if (o && o !== this.obstacles) return { ...h, focus: o };
      if (!(h.object.material && h.object.material.transparent)) return null;
    }
    return null;
  }

  /** Шаг клавишами: вперёд/вбок по полу, взгляд сохраняется. */
  walk(f, s) {
    this.backPose = null;
    const d = this._dir(); const h = new THREE.Vector3(d.x, 0, d.z); if (h.lengthSq() < 1e-6) h.set(0, 0, -1); h.normalize();
    const side = new THREE.Vector3(-h.z, 0, h.x);
    const pos = this.camera.position.clone().addScaledVector(h, f).addScaledVector(side, s);
    this.flyTo(this._clampPose({ pos, target: pos.clone().add(d) }), 0.25);
  }

  _clampPose(p) { const save = this.camera.position.clone(); this.camera.position.copy(p.pos); this.clampCamera(); const pos = this.camera.position.clone(); this.camera.position.copy(save); return { pos, target: p.target.clone().add(pos.clone().sub(p.pos)), fov: p.fov }; }

  /** Касание по полу: перейти в точку, высота глаз 1,5 м; взгляд сохраняется (с общего вида — в сторону точки, чуть вниз). */
  walkToPose(point) {
    const b = this.layout.bounds, m = 0.45;
    const bx = (v, a) => (Array.isArray(v) ? v[a === "x" ? 0 : a === "y" ? 1 : 2] : v[a]);
    const pos = new THREE.Vector3(Math.min(bx(b.max, "x") - m, Math.max(bx(b.min, "x") + m, point.x)), 1.5, Math.min(bx(b.max, "z") - m, Math.max(bx(b.min, "z") + m, point.z)));
    let d = this._dir();
    if (this.mode === "overview") { d = pos.clone().sub(this.camera.position).setY(0); if (d.lengthSq() < 1e-6) d.set(0, 0, -1); d.normalize(); d.y = -0.12; d.normalize(); }
    return { pos, target: pos.clone().add(d), fov: this.camera.fov };
  }

  /** Перелёт с переходом в тур (касание по полу, предмету, агенту). */
  tourTo(pose, d = 0.8, focus = true) {
    // подлёт к доске/экрану/агенту: запомнить, откуда (щипок наружу вернёт туда)
    if (focus) { if (!this.backPose) this.backPose = { pos: this.camera.position.clone(), target: this.controls.target.clone(), fov: this.camera.fov, mode: this.mode }; }
    else this.backPose = null;
    this._zoomBackAt = 0;   // QA-48: новый подлёт — возврата щипком ещё не было
    this._enterTour(); this.flyTo(pose, d);
  }

  /** Щипок наружу (amount — deltaY, >0). После подлёта — плавно назад к точке, откуда подлетели; в туре — шаг назад; на общем виде — к «всему офису». */
  zoomOut(amount, x, y) {
    if (!(amount > 0)) return;
    if (this.fly && this.fly.toOverview) return; // уже летим к общему виду — дальше щипок наружу ничего не добавляет
    const c = this.controls;
    const k = Math.min(0.6, Math.max(0.12, 1 - Math.exp(-amount * 0.03)));
    const lerpTo = (to, onArrive) => {
      this.fly = null; this.stopInertia();
      this.camera.position.lerp(to.pos, k); c.target.lerp(to.target, k);
      if (to.fov) { this.camera.fov += (to.fov - this.camera.fov) * k; this.camera.updateProjectionMatrix(); }
      if (this.camera.position.distanceTo(to.pos) < 0.12) { this.camera.position.copy(to.pos); c.target.copy(to.target); if (onArrive) onArrive(); }
      this.camera.lookAt(c.target);
      if (this.mode === "overview") c.update();
    };
    if (this.backPose) {
      const bp = this.backPose;
      this._zoomBackAt = performance.now();   // QA-48: идёт возврат щипком — спуск QA-47б не вмешивается
      lerpTo(bp, () => { this.backPose = null; if (bp.mode === "overview") { this.mode = "overview"; c.enabled = true; c.update(); } });
      return;
    }
    if (this.mode === "overview") { lerpTo(this.overviewPose()); return; }
    this.stepToCursor(x, y, -Math.min(1.5, Math.max(0.08, amount * 0.04)));
  }

  toOverview() {
    this.backPose = null;
    const ov = this.overviewPose();
    this.flyTo(ov, 0.9);
    this.fly.onDone = () => { this.mode = "overview"; this.controls.enabled = true; this.controls.update(); };
    this.fly.toOverview = true;
  }

  /** Прокрутка двумя пальцами трекпада, а не колесо мыши. Колесо: строки (deltaMode 1) или шаг ±120 по wheelDeltaY без X. */
  static isTrackpadScroll(e) {
    if (e.deltaMode === 1) return false;
    const wd = e.wheelDeltaY;
    if (e.deltaX === 0 && typeof wd === "number" && wd !== 0 && Math.abs(wd) >= 120 && wd % 120 === 0) return false;
    return true;
  }

  /** Приблизить к цели (k<1) или отдалить (k>1), в пределах min/maxDistance. */
  zoomBy(k) {
    const c = this.controls, t = c.target;
    const off = this.camera.position.clone().sub(t);
    const d = Math.min(c.maxDistance, Math.max(c.minDistance, off.length() * k));
    this.camera.position.copy(t).addScaledVector(off.normalize(), d);
  }

  /** Предметы, к которым подлетаем по клику: экраны, таблички, доски, картины. */
  static isFocusable(name) { return /^(screen_|plate_)|evidence_board|storyboard|kanban_screen|meetings_wall|release_calendar|_monitor_scr|^env_art\d/i.test(name || ""); }

  /** Подлёт к поверхности по двойному клику: доска/экран/табличка — фронтально; пол — к точке. hit = Raycaster-попадание. */
  surfacePose(hit) {
    const p = hit.point.clone();
    let n = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : new THREE.Vector3(0, 1, 0);
    // нормаль к камере (у двусторонних мешей)
    if (n.dot(this.camera.position.clone().sub(p)) < 0) n.negate();
    if (n.y > 0.75) { // пол, стол сверху — подлёт к точке со стороны текущего взгляда
      const from = this.camera.position.clone().sub(this.controls.target).setY(0);
      if (from.lengthSq() < 1e-4) from.set(0, 0, 1);
      from.normalize();
      const tgt = p.clone(); tgt.y = Math.max(0.3, p.y);
      const pos = tgt.clone().addScaledVector(from, 3.2); pos.y = tgt.y + 2.2;
      return { pos, target: tgt, fov: this.camera.fov };
    }
    // вертикальная поверхность: расстояние по размеру предмета, чтобы он занял окно
    const box = new THREE.Box3().setFromObject(hit.focus || hit.object), size = box.getSize(new THREE.Vector3());
    const span = Math.max(0.25, Math.min(4, Math.max(size.x, size.z, size.y * 1.6)));
    const dist = Math.min(4.5, Math.max(0.8, span / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2)) * 1.15));
    n.y = 0;
    if (n.lengthSq() < 1e-4) n.set(0, 0, 1);
    n.normalize();
    const tgt = box.getCenter(new THREE.Vector3());
    // табличку/доску берём по центру предмета, но если предмет огромный (стена) — по точке клика
    if (!hit.focus && Math.max(size.x, size.z) > 4) tgt.copy(p);
    const pos = tgt.clone().addScaledVector(n, dist); pos.y = tgt.y + dist * 0.12;
    return { pos, target: tgt, fov: this.camera.fov };
  }

  /** Камера «весь офис»: направление из layout.cameras.overview, расстояние — чтобы зал целиком влез в окно любой формы. */
  overviewPose() {
    const ov = this.layout.cameras.overview || { pos: { x: -2.6, y: 15.6, z: 18.9 }, target: { x: 0, y: 0.4, z: -0.2 }, fov: 35 };
    const tgt = new THREE.Vector3(ov.target.x, ov.target.y, ov.target.z);
    const dir = new THREE.Vector3(ov.pos.x, ov.pos.y, ov.pos.z).sub(tgt).normalize();
    const b = this.layout.bounds;
    const corners = [];
    for (const x of [b.min.x, b.max.x]) for (const y of [0, b.max.y]) for (const z of [b.min.z, b.max.z]) corners.push(new THREE.Vector3(x, y, z));
    const cam = this.camera.clone();
    cam.fov = ov.fov || 35;
    cam.aspect = this.camera.aspect;
    cam.updateProjectionMatrix();
    let dist = 10;
    for (let i = 0; i < 80; i++) {
      dist = 10 + i * 0.5;
      cam.position.copy(tgt).addScaledVector(dir, dist);
      cam.lookAt(tgt);
      cam.updateMatrixWorld();
      let ok = true;
      for (const p of corners) {
        const q = p.clone().project(cam);
        if (Math.abs(q.x) > 0.96 || Math.abs(q.y) > 0.92) { ok = false; break; }
      }
      if (ok) break;
    }
    return { pos: tgt.clone().addScaledVector(dir, dist), target: tgt, fov: ov.fov || 35 };
  }

  named(name) {
    if (name === "overview") return this.overviewPose();
    const c = this.layout.cameras[name];
    if (!c) return this.overviewPose();
    return { pos: new THREE.Vector3(c.pos.x, c.pos.y, c.pos.z), target: new THREE.Vector3(c.target.x, c.target.y, c.target.z), fov: c.fov || 35 };
  }

  /** Близко к человеку: со стороны текущего взгляда, 5 м, чуть сверху. */
  agentPose(pos) {
    const tgt = new THREE.Vector3(pos.x, 1.0, pos.z);
    const from = this.camera.position.clone().sub(this.controls.target).setY(0);
    if (from.lengthSq() < 1e-4) from.set(0, 0, 1);
    from.normalize();
    // QA Ж5 (4.12): точка «4,2 м назад к общему виду» могла оказаться за стеной (агент writer2 у раскадровки → камера за стеной «Доски задач»).
    // Ищем направление, где путь от агента до камеры свободен; иначе — самое свободное, не доходя 0,35 м до преграды.
    const at = (dir, d) => { const q = tgt.clone().addScaledVector(dir, d); q.y = 1.0 + (3.4 - 1.0) * d / 4.2; return q; };
    if (!this.obstacles) return { pos: at(from, 4.2), target: tgt, fov: this.camera.fov };
    const rc = new THREE.Raycaster();
    let best = null;
    for (const deg of [0, 30, -30, 60, -60, 90, -90, 120, -120, 150, -150, 180]) {
      const dir = from.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(deg));
      const full = at(dir, 4.2), v = full.clone().sub(tgt), len = v.length();
      // тур: передняя стена, потолок и плафоны лаунжа (tourFront) — тоже препятствия (QA Ж5, 6.12)
      const obs = [this.obstacles, this.tourObstacles].filter(Boolean); // tourFront прячется вне зала, но камера встанет в зале — учитываем всегда
      const solid = (x) => x.object.visible && x.object.isMesh && !(x.object.material && x.object.material.transparent);
      rc.set(tgt.clone().setY(1.5).addScaledVector(dir, 0.45), v.clone().normalize()); rc.far = len;   // от головы, не от самого агента
      const h = rc.intersectObjects(obs, true).find(solid);
      // QA Ж5 (6.12): луч вверх к 3,4 м проходил над стеной «Доски задач» (2,6 м) — камера вставала за перегородкой.
      // Второй луч — горизонтально на высоте глаз: камера должна быть в том же зале, что и агент.
      rc.set(tgt.clone().setY(1.6).addScaledVector(dir, 0.45), dir); rc.far = 4.2;
      const hh = rc.intersectObjects(obs, true).find(solid);
      // и сама линия взгляда: от камеры к голове (плафон лаунжа над скрамом не попадал в луч от головы)
      const head = tgt.clone().setY(1.3), sv = head.clone().sub(full), sl = sv.length();
      rc.set(full, sv.normalize()); rc.far = Math.max(0.1, sl - 0.5);
      const hs = rc.intersectObjects(obs, true).find(solid);
      if (!h && !hh && !hs) return { pos: full, target: tgt, fov: this.camera.fov };
      const free = Math.min(h ? (h.distance + 0.45) / len * 4.2 : 4.2, hh ? hh.distance + 0.45 : 4.2, hs ? (sl - hs.distance) / sl * 4.2 : 4.2);
      if (!best || free > best.free) best = { dir, free };
    }
    return { pos: at(best.dir, Math.max(1.2, best.free - 0.35)), target: tgt, fov: this.camera.fov };
  }

  /** Сбросить инерцию OrbitControls (остаток поворота/сдвига/зума иначе «доезжает» после set/flyTo — QA 3.12). */
  stopInertia() {
    const c = this.controls;
    if (c._sphericalDelta) c._sphericalDelta.set(0, 0, 0);
    if (c._panOffset) c._panOffset.set(0, 0, 0);
    c._scale = 1;
  }

  set(pose) {
    this.backPose = null;
    this.fly = null;
    this.stopInertia();
    this.mode = "overview"; this.controls.enabled = true; // именованные позы (snap/камеры) — режим общего вида
    this.camera.position.copy(pose.pos);
    this.controls.target.copy(pose.target);
    if (pose.fov && Math.abs(this.camera.fov - pose.fov) > 0.01) { this.camera.fov = pose.fov; this.camera.updateProjectionMatrix(); }
    this.controls.update();
  }

  flyTo(pose, duration = 1.2) {
    this.stopInertia();
    this.fly = { from: { pos: this.camera.position.clone(), target: this.controls.target.clone(), fov: this.camera.fov }, to: pose, t: 0, d: duration };
  }

  /** Камера не под полом; ниже верха стен — не за стенами (сверху, как «весь офис», можно снаружи). */
  clampCamera() {
    const b = this.layout.bounds, q = this.camera.position, m = 0.25;
    const bx = (v, a) => (Array.isArray(v) ? v[a === "x" ? 0 : a === "y" ? 1 : 2] : v[a]);
    if (q.y < 0.35) q.y = 0.35;
    if (q.y < bx(b.max, "y") - 0.1) {
      q.x = Math.min(bx(b.max, "x") - m, Math.max(bx(b.min, "x") + m, q.x));
      q.z = Math.min(bx(b.max, "z") - m, Math.max(bx(b.min, "z") + m, q.z));
    }
  }

  /** Кадр. Возвращает true, если камера двигалась (нужен кадр). */
  update(dt) {
    let moved = false;
    if (this.fly) {
      const f = this.fly;
      f.t = Math.min(1, f.t + dt / f.d);
      const k = ease(f.t);
      this.camera.position.lerpVectors(f.from.pos, f.to.pos, k);
      this.controls.target.lerpVectors(f.from.target, f.to.target, k);
      if (f.to.fov) { this.camera.fov = f.from.fov + (f.to.fov - f.from.fov) * k; this.camera.updateProjectionMatrix(); }
      if (f.t >= 1) { this.fly = null; if (f.onDone) f.onDone(); }
      this.stopInertia();
      moved = true;
    }
    if (this.mode !== "overview") { // тур: OrbitControls выключен, камера смотрит на target
      // QA-47б (4.12): подлёт оборвали (жест, клик, cam.fly = null), а камера ещё над стенами — в «туре» над залом
      // не висим: мягко опускаемся на высоту прибытия (3,4 м) внутри зала. Выше верха стен «тура» не бывает.
      const zoomingBack = this.backPose && performance.now() - (this._zoomBackAt || 0) < 400;
      if (!this.fly && !zoomingBack && this.camera.position.y > bxY(this.layout.bounds.max) - 0.1 && this.backPose && this.backPose.mode === "overview" && this._zoomBackAt) {
        // QA-48 (4.12): щипок наружу поднял камеру выше стен и остановился — довести возврат к общему виду, а не опускать в зал
        const bp = this.backPose; this.backPose = null; this._zoomBackAt = 0;
        this.flyTo({ pos: bp.pos.clone(), target: bp.target.clone(), fov: bp.fov }, 0.35);
        this.fly.onDone = () => { this.mode = "overview"; this.controls.enabled = true; this.controls.update(); };
        this.fly.toOverview = true; // 4.12: щипок наружу по инерции этот перелёт не обрывает
      } else if (!this.fly && !zoomingBack && this.camera.position.y > bxY(this.layout.bounds.max) - 0.1) {
        const b = this.layout.bounds, q = this.camera.position, m = 0.45;
        const pos = new THREE.Vector3(Math.min(bxC(b.max, "x") - m, Math.max(bxC(b.min, "x") + m, q.x)), 3.4,
                                      Math.min(bxC(b.max, "z") - m, Math.max(bxC(b.min, "z") + m, q.z)));
        this.flyTo({ pos, target: this.controls.target.clone().add(pos.clone().sub(q)) }, 0.35);
      }
      if (this.fly) this.camera.lookAt(this.controls.target);
      const before2 = this.camera.position.clone();
      this.clampCamera();
      if (before2.distanceToSquared(this.camera.position) > 1e-10) moved = true;
      this.camera.lookAt(this.controls.target);
      return true;
    }
    // цель не уходит из зала
    const b = this.layout.bounds, t = this.controls.target;
    t.x = Math.min(b.max.x, Math.max(b.min.x, t.x));
    t.z = Math.min(b.max.z, Math.max(b.min.z, t.z));
    t.y = Math.min(3, Math.max(0, t.y));
    const before = this.camera.position.clone();
    this.controls.update();
    this.clampCamera();
    if (before.distanceToSquared(this.camera.position) > 1e-8) moved = true;
    return moved;
  }
}

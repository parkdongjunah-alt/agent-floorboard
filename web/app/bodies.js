// Тела людей: настоящие персонажи A (glTF + общие клипы anims.glb) или манекен-заглушка. Рантайм (часть B), 2.12.2026.
// Общий интерфейс тела: root, play(name, {speed}), update(dt, {walkSpeed, progress}), setOpacity(o), headWorld(v3), durations.
import * as THREE from "three";
import { MannequinRig, blobTexture } from "./placeholders.js";

// клип, которого нет в anims.glb, заменяется ближайшим (лучше похожая поза, чем Т-поза)
export const CLIP_FALLBACK = Object.freeze({
  sit_typing: "sit_idle", sit_talk: "sit_idle", raise_hand: "sit_idle", scratch_head: "sit_idle", hookah: "sit_idle", lie_sofa: "sit_idle",
  coffee: "stand_idle", foosball: "stand_idle", stand_point: "stand_idle", sit_enter: "sit_idle", sit_exit: "stand_idle", walk: "stand_idle",
});
export const REQUIRED_CLIPS = Object.freeze(["walk", "stand_idle", "sit_idle"]);
const ONCE = new Set(["sit_enter", "sit_exit"]);

export class MannequinBody extends MannequinRig {
  headWorld(v) {
    this.j.neck.getWorldPosition(v);
    v.y += 0.3 * this.root.scale.y;
    return v;
  }
}

export class GltfBody {
  /** scene — сцена glTF человека (своя копия), clips — Map name→AnimationClip из anims.glb */
  constructor(sceneObj, clips, { id = "x" } = {}) {
    this.root = new THREE.Group();
    this.root.name = `person_${id}`;
    this.model = sceneObj;
    this.root.add(sceneObj);
    this.mixer = new THREE.AnimationMixer(sceneObj);
    this.clips = clips;
    this.actions = new Map();
    this.curName = null;
    this.curAction = null;
    this.mats = [];
    sceneObj.traverse((o) => {
      if (o.isMesh || o.isSkinnedMesh) {
        o.castShadow = true;
        o.frustumCulled = false; // у скиннинга рамки устаревают — человек не пропадает у края кадра
        const ms = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of ms) if (m && !this.mats.includes(m)) this.mats.push(m);
      }
    });
    this.head = null;
    sceneObj.traverse((o) => { if (!this.head && o.isBone && /head/i.test(o.name) && !/headtop|end/i.test(o.name)) this.head = o; });
    const blob = new THREE.Mesh(new THREE.CircleGeometry(0.42, 24), new THREE.MeshBasicMaterial({ map: blobTexture(), transparent: true, depthWrite: false, toneMapped: false }));
    blob.rotation.x = -Math.PI / 2; blob.position.y = 0.012; blob.renderOrder = 0.5;
    this.root.add(blob);
    this.blob = blob;
    this.opacity = 1;
    this.durations = { sit_enter: clips.get("sit_enter") ? clips.get("sit_enter").duration : 1.1, sit_exit: clips.get("sit_exit") ? clips.get("sit_exit").duration : 1.0 };
  }

  get clip() { return this.curName; }

  _action(name) {
    let n = name;
    if (!this.clips.has(n)) n = CLIP_FALLBACK[n] || "stand_idle";
    if (!this.clips.has(n)) n = "stand_idle";
    if (!this.actions.has(n)) {
      const a = this.mixer.clipAction(this.clips.get(n));
      if (ONCE.has(n)) { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; }
      this.actions.set(n, a);
    }
    return this.actions.get(n);
  }

  play(name, { speed = 1 } = {}) {
    if (!name) return;
    const a = this._action(name);
    if (this.curAction === a) { a.setEffectiveTimeScale(speed); this.curName = name; return; }
    a.reset();
    a.setEffectiveTimeScale(speed);
    a.setEffectiveWeight(1);
    a.play();
    if (this.curAction) this.curAction.crossFadeTo(a, 0.35, false);
    this.curAction = a;
    this.curName = name;
  }

  update(dt) { this.mixer.update(dt); this.blob.visible = this.curName !== "lie_sofa"; }

  setOpacity(o) {
    if (Math.abs(o - this.opacity) < 1e-3) return;
    this.opacity = o;
    for (const m of this.mats) { m.transparent = o < 0.999; m.opacity = o; m.depthWrite = o >= 0.999; }
    this.blob.material.opacity = o;
    this.root.visible = o > 0.001;
  }

  headWorld(v) {
    if (this.head) { this.head.getWorldPosition(v); v.y += 0.3; return v; }
    this.root.getWorldPosition(v); v.y += 1.95; return v;
  }
}

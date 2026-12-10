// Заглушки до сдачи ассетов A: зал с мебелью из коробок (placeholder-data.js) и человечки-манекены с процедурными позами.
// Рантайм (часть B), 2.12.2026. Имена поз — как клипы anims.glb в контракте; у настоящих людей A позы дают клипы.
import * as THREE from "three";
import { buildProps, ROOM } from "./placeholder-data.js";

// ─────────────── текстуры на холсте (без файлов) ───────────────
function canvasTex(w, h, draw, repeat = [1, 1]) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  draw(c.getContext("2d"), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat[0], repeat[1]);
  t.anisotropy = 4;
  return t;
}
const rnd = (() => { let s = 7; return () => { s = (s * 16807) % 2147483647; return s / 2147483647; }; })();

function floorTex() {
  return canvasTex(1024, 1024, (g, w, h) => {
    const rows = 16, plank = h / rows;
    for (let r = 0; r < rows; r++) {
      let x = -rnd() * 300;
      while (x < w) {
        const len = 180 + rnd() * 260;
        const base = 0.92 + rnd() * 0.16;
        const col = [176 * base, 122 * base, 80 * base].map((v) => Math.round(Math.min(255, v)));
        g.fillStyle = `rgb(${col})`;
        g.fillRect(x, r * plank, len, plank);
        for (let k = 0; k < 6; k++) {
          g.fillStyle = `rgba(90,55,30,${0.05 + rnd() * 0.07})`;
          g.fillRect(x, r * plank + rnd() * plank, len, 1 + rnd() * 2);
        }
        g.fillStyle = "rgba(60,35,20,0.55)";
        g.fillRect(x, r * plank, 2, plank);
        x += len;
      }
      g.fillStyle = "rgba(50,30,18,0.6)";
      g.fillRect(0, r * plank, w, 2);
    }
  }, [5, 3.25]);
}
function brickTex() {
  return canvasTex(512, 512, (g, w, h) => {
    g.fillStyle = "#cbbfae"; g.fillRect(0, 0, w, h);
    const bh = 32, bw = 96;
    for (let r = 0; r < h / bh; r++) {
      for (let x = (r % 2) * -bw / 2; x < w; x += bw) {
        const v = 0.85 + rnd() * 0.25;
        g.fillStyle = `rgb(${Math.round(170 * v)},${Math.round(128 * v)},${Math.round(104 * v)})`;
        g.fillRect(x + 3, r * bh + 3, bw - 6, bh - 6);
      }
    }
  }, [3, 1.2]);
}
function rugTex(color) {
  return canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = color; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 4000; i++) { g.fillStyle = `rgba(255,255,255,${rnd() * 0.05})`; g.fillRect(rnd() * w, rnd() * h, 2, 2); }
    g.strokeStyle = "rgba(0,0,0,0.25)"; g.lineWidth = 6; g.strokeRect(8, 8, w - 16, h - 16);
  });
}
function rackTex() {
  return canvasTex(128, 256, (g, w, h) => {
    g.fillStyle = "#0b0d12"; g.fillRect(0, 0, w, h);
    for (let y = 6; y < h; y += 10) {
      g.fillStyle = "#151a22"; g.fillRect(6, y, w - 12, 7);
      for (let i = 0; i < 6; i++) if (rnd() > 0.45) { g.fillStyle = rnd() > 0.7 ? "#ffb347" : "#4cff8a"; g.fillRect(12 + i * 8, y + 2, 3, 3); }
    }
  });
}
function corkTex() {
  return canvasTex(512, 300, (g, w, h) => {
    g.fillStyle = "#b98a5a"; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 6000; i++) { g.fillStyle = `rgba(${rnd() > 0.5 ? "90,60,30" : "230,200,150"},${rnd() * 0.25})`; g.fillRect(rnd() * w, rnd() * h, 2, 2); }
    const cols = ["#f7f3ea", "#ffe680", "#ffb3b3", "#bde0ff"];
    for (let i = 0; i < 12; i++) { g.fillStyle = cols[i % 4]; g.fillRect(30 + (i % 6) * 78, 40 + Math.floor(i / 6) * 120 + rnd() * 20, 60, 60 + rnd() * 18); }
    g.strokeStyle = "#a01010"; g.lineWidth = 2;
    g.beginPath(); for (let i = 0; i < 8; i++) g.lineTo(60 + rnd() * 400, 60 + rnd() * 180); g.stroke();
  });
}
function storyTex() {
  return canvasTex(512, 320, (g, w, h) => {
    g.fillStyle = "#535a62"; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 8; i++) {
      const x = 22 + (i % 4) * 122, y = 30 + Math.floor(i / 4) * 140;
      g.fillStyle = "#f4f1ea"; g.fillRect(x, y, 104, 74);
      g.fillStyle = ["#e07b39", "#4f8fd6", "#6bbf73", "#d9c45b"][i % 4];
      g.beginPath(); g.arc(x + 30 + rnd() * 40, y + 40, 14 + rnd() * 10, 0, 7); g.fill();
    }
  });
}

// ─────────────── материалы заглушки ───────────────
function materials() {
  const std = (o) => new THREE.MeshStandardMaterial({ roughness: 0.7, metalness: 0, ...o });
  return {
    floor: std({ map: floorTex(), roughness: 0.55 }),
    brick: std({ map: brickTex(), roughness: 0.9 }),
    plaster: std({ color: 0xece9e3, roughness: 0.92 }),
    cap: std({ color: 0x1a1d22, roughness: 0.8 }),
    oak: std({ color: 0xb8864e, roughness: 0.55 }),
    steel: std({ color: 0x141416, roughness: 0.45, metalness: 0.6 }),
    metal: std({ color: 0xc9cbcf, roughness: 0.3, metalness: 0.9 }),
    linen: std({ color: 0xd8d2c6, roughness: 0.95 }),
    fabricDark: std({ color: 0x2a2d33, roughness: 0.9 }),
    fabricWarm: std({ color: 0x8a5a3c, roughness: 0.9 }),
    fabricBlue: std({ color: 0x3a4a62, roughness: 0.92 }),
    leather: std({ color: 0x3b2a20, roughness: 0.55 }),
    screen: std({ color: 0x0b0e14, roughness: 0.15, metalness: 0.2 }),
    white: std({ color: 0xf0eee9, roughness: 0.8 }),
    plate: std({ color: 0xf6f4ef, roughness: 0.6 }),
    cork: std({ map: corkTex(), roughness: 0.95 }),
    felt: std({ map: storyTex(), roughness: 0.95 }),
    grass: std({ color: 0x3f6b2a, roughness: 0.95 }),
    plasticDark: std({ color: 0x15171b, roughness: 0.4 }),
    hookah: std({ color: 0x1f6f66, roughness: 0.15, metalness: 0.2 }),
    woodDark: std({ color: 0x4a2f1d, roughness: 0.6 }),
    foam: std({ color: 0x15161a, roughness: 1 }),
    rack: std({ map: rackTex(), emissive: 0xffffff, emissiveMap: rackTex(), emissiveIntensity: 0.9, roughness: 0.4 }),
    terracotta: std({ color: 0xb4623e, roughness: 0.85 }),
    leaves: std({ color: 0x3d6e35, roughness: 0.8 }),
    onair: new THREE.MeshBasicMaterial({ color: 0xff3020 }),
    glassPart: new THREE.MeshStandardMaterial({ color: 0xd6ece8, transparent: true, opacity: 0.16, roughness: 0.05, depthWrite: false }),
    rugWork: std({ map: rugTex("#8b8e93"), roughness: 1 }),
    rugMeet: std({ map: rugTex("#4a5868"), roughness: 1 }),
    rugLounge: std({ map: rugTex("#5d6168"), roughness: 1 }),
  };
}

/** Зал-заглушка: пол, стены с окнами (стёкла — маска неба), мебель. Возвращает {group, windows[], named: Map name→mesh}. */
export function buildPlaceholderEnv(quality) {
  const M = materials();
  const group = new THREE.Group();
  group.name = "env_placeholder";
  const named = new Map();
  const windows = [];
  const shadows = quality === "high";
  const add = (mesh, name) => {
    mesh.name = name || mesh.name;
    mesh.castShadow = shadows; mesh.receiveShadow = shadows;
    group.add(mesh);
    if (mesh.name && !named.has(mesh.name)) named.set(mesh.name, mesh);
    return mesh;
  };
  const boxG = new THREE.BoxGeometry(1, 1, 1);
  const box = (c, s, mat, name, rotY = 0) => {
    const m = new THREE.Mesh(boxG, mat);
    m.position.set(c[0], c[1], c[2]); m.scale.set(s[0], s[1], s[2]); m.rotation.y = rotY;
    return add(m, name);
  };
  // пол — плита с торцом (срез, как на концептах)
  const floor = box([0, -0.08, 0], [ROOM.w + 0.5, 0.16, ROOM.d + 0.5], [M.cap, M.cap, M.floor, M.cap, M.cap, M.cap], "Floor");
  floor.castShadow = false;
  const { h, t } = ROOM;
  // глухие стены
  for (const w of ROOM.solid) {
    const len = w.a1 - w.a0 + (w.axis === "z" ? t : 0), mid = (w.a0 + w.a1) / 2, off = w.fixed < 0 ? -t / 2 : t / 2;
    const mat = M[w.mat];
    if (w.axis === "x") box([mid, h / 2, w.fixed + off], [len, h, t], mat, w.name);
    else box([w.fixed + off, h / 2, mid], [t, h, len], mat, w.name);
    // тёмный срез сверху
    if (w.axis === "x") box([mid, h + 0.01, w.fixed + off], [len, 0.02, t], M.cap, w.name + "_cap");
    else box([w.fixed + off, h + 0.01, mid], [t, 0.02, len], M.cap, w.name + "_cap");
  }
  // стены с окнами: низ, верх, стойки, перекладины, стекло
  for (const w of ROOM.windows) {
    const len = w.a1 - w.a0, mid = (w.a0 + w.a1) / 2, off = w.fixed < 0 ? -t / 2 : t / 2;
    const B = (y0, y1, c, along, th, mat, name) => (w.axis === "x"
      ? box([c, (y0 + y1) / 2, w.fixed + off], [along, y1 - y0, th], mat, name)
      : box([w.fixed + off, (y0 + y1) / 2, c], [th, y1 - y0, along], mat, name));
    B(0, w.sill, mid, len, t, M.plaster, `${w.name}_below`);
    B(w.top, h, mid, len, t, M.plaster, `${w.name}_above`);
    B(h, h + 0.02, mid, len, t, M.cap, `${w.name}_cap`);
    const n = Math.max(2, Math.round(len / 1.5)), step = len / n;
    for (let i = 0; i <= n; i++) {
      B(w.sill, w.top, w.a0 + i * step, 0.07, 0.12, M.steel, `${w.name}_mull`);
      if (i < n) B(w.sill, w.top, w.a0 + (i + 0.5) * step, 0.03, 0.06, M.steel, `${w.name}_sub`);
    }
    for (const z of [w.sill + 0.03, w.sill + (w.top - w.sill) * 0.36, w.sill + (w.top - w.sill) * 0.72, w.top - 0.03]) {
      B(z - 0.035, z + 0.035, mid, len, 0.12, M.steel, `${w.name}_tr`);
    }
    const g = new THREE.PlaneGeometry(len, w.top - w.sill);
    const glass = new THREE.Mesh(g, new THREE.MeshBasicMaterial());
    glass.name = `${w.name}_glass`;
    if (w.axis === "x") glass.position.set(mid, (w.sill + w.top) / 2, w.fixed);
    else { glass.position.set(w.fixed, (w.sill + w.top) / 2, mid); glass.rotation.y = Math.PI / 2; }
    group.add(glass);
    windows.push(glass);
  }
  // мебель
  for (const p of buildProps()) {
    const mat = M[p.mat] || M.oak;
    if (p.kind === "ellipse") {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 1, 48), mat);
      m.position.set(...p.c); m.scale.set(p.s[0], p.s[1], p.s[2]);
      add(m, p.name);
    } else if (p.kind === "pot") {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.36, 1, 20), mat);
      m.position.set(...p.c); m.scale.set(...p.s);
      add(m, p.name);
    } else if (p.kind === "leaves") {
      const m = new THREE.Mesh(new THREE.IcosahedronGeometry(0.5, 1), mat);
      m.position.set(...p.c); m.scale.set(...p.s); m.rotation.y = p.c[0];
      add(m, p.name);
    } else if (p.kind === "screenplane" || p.kind === "plate") {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(p.s[0], p.s[1]), p.kind === "plate" ? M.plate.clone() : new THREE.MeshBasicMaterial({ color: 0x10141b }));
      m.position.set(...p.c); m.rotation.y = p.rotY || 0;
      add(m, p.name);
      m.castShadow = false;
      if (p.kind === "plate") {
        // подставка таблички
        box([p.c[0], p.c[1] - 0.04, p.c[2]], [0.3, 0.05, 0.06], M.plate, `${p.name}_stand`, p.rotY);
        m.position.y += 0.02;
        m.position.x += Math.sin(p.rotY) * 0.031; m.position.z += Math.cos(p.rotY) * 0.031;
      }
    } else if (p.kind === "rug") {
      const m = box(p.c, p.s, mat, p.name, p.rotY);
      m.castShadow = false;
    } else if (p.kind === "glasswall") {
      const m = box(p.c, p.s, mat, p.name, p.rotY);
      m.castShadow = false; m.receiveShadow = false;
      // чёрная рамка сверху
      box([p.c[0], p.c[1] + p.s[1] / 2, p.c[2]], [Math.max(p.s[0], 0.04), 0.04, Math.max(p.s[2], 0.04)], M.steel, `${p.name}_frame`, p.rotY);
    } else {
      box(p.c, p.s, mat, p.name, p.rotY);
    }
  }
  return { group, windows, named };
}

// ─────────────── человечек-манекен ───────────────
const SKIN = [0xe8b896, 0xc68d6a, 0xf1c9a8, 0x9c6a4a, 0xdca582, 0xb07a58, 0xefc1a0];
let GEO = null;
function geos() {
  if (GEO) return GEO;
  GEO = {
    torso: new THREE.CapsuleGeometry(0.16, 0.3, 4, 12),
    pelvis: new THREE.CapsuleGeometry(0.14, 0.08, 4, 12),
    head: new THREE.SphereGeometry(0.105, 20, 16),
    hair: new THREE.SphereGeometry(0.11, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.55),
    nose: new THREE.ConeGeometry(0.018, 0.05, 8),
    upper: new THREE.CapsuleGeometry(0.048, 0.22, 4, 8),
    fore: new THREE.CapsuleGeometry(0.04, 0.2, 4, 8),
    hand: new THREE.SphereGeometry(0.045, 10, 8),
    thigh: new THREE.CapsuleGeometry(0.07, 0.32, 4, 10),
    shin: new THREE.CapsuleGeometry(0.055, 0.32, 4, 10),
    foot: new THREE.BoxGeometry(0.09, 0.06, 0.22),
    cup: new THREE.CylinderGeometry(0.035, 0.03, 0.09, 12),
    blob: new THREE.CircleGeometry(0.42, 24),
  };
  return GEO;
}
let BLOB_TEX = null;
export function blobTexture() {
  if (BLOB_TEX) return BLOB_TEX;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const rg = g.createRadialGradient(64, 64, 4, 64, 64, 64);
  rg.addColorStop(0, "rgba(0,0,0,0.55)"); rg.addColorStop(0.55, "rgba(0,0,0,0.25)"); rg.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = rg; g.fillRect(0, 0, 128, 128);
  BLOB_TEX = new THREE.CanvasTexture(c);
  return BLOB_TEX;
}

function hashStr(s) { let h = 2166136261; for (const ch of String(s)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; } return h; }

/**
 * Манекен с суставами. Позы — функции времени (как клипы anims.glb): rig.play(name, {speed}); rig.update(dt).
 * Переход между позами — смешивание 0,35 с. sit_enter/sit_exit — по доле перехода (rig.progress 0..1).
 */
export class MannequinRig {
  constructor({ color = "#7f8c8d", id = "x", intern = false } = {}) {
    const G = geos();
    const h = hashStr(id);
    const shirt = new THREE.Color(color);
    // слишком тёмная рубашка (Navy у W1) теряется на тёмном диване: чуть осветляем, тон сохраняем
    const hsl = {}; shirt.getHSL(hsl);
    if (hsl.l < 0.32) shirt.setHSL(hsl.h, Math.min(1, hsl.s * 1.05), 0.36);
    this.mats = {
      shirt: new THREE.MeshStandardMaterial({ color: intern ? 0xb9c0c8 : shirt, roughness: 0.75 }),
      pants: new THREE.MeshStandardMaterial({ color: intern ? 0x5b626b : [0x2b2f36, 0x3a3f47, 0x23272d, 0x4a4136][h % 4], roughness: 0.85 }),
      skin: new THREE.MeshStandardMaterial({ color: SKIN[h % SKIN.length], roughness: 0.6 }),
      hair: new THREE.MeshStandardMaterial({ color: intern ? 0x8a8f96 : [0x2a1d14, 0x4a3020, 0x111111, 0x6b4a2e, 0x8a6a3a][(h >> 3) % 5], roughness: 0.8 }),
      shoe: new THREE.MeshStandardMaterial({ color: 0x1a1a1c, roughness: 0.6 }),
      cup: new THREE.MeshStandardMaterial({ color: 0xf2f2ee, roughness: 0.3 }),
    };
    const s = intern ? 0.92 : 1;
    const root = new THREE.Group();
    root.name = `person_${id}`;
    const hips = new THREE.Group(); hips.position.y = 0.94; root.add(hips);
    const mesh = (g, m, p = [0, 0, 0], r = [0, 0, 0]) => { const x = new THREE.Mesh(g, m); x.position.set(...p); x.rotation.set(...r); x.castShadow = true; return x; };
    hips.add(mesh(G.pelvis, this.mats.pants, [0, 0.02, 0], [0, 0, Math.PI / 2]));
    const spine = new THREE.Group(); spine.position.y = 0.06; hips.add(spine);
    spine.add(mesh(G.torso, this.mats.shirt, [0, 0.25, 0]));
    const neck = new THREE.Group(); neck.position.y = 0.52; spine.add(neck);
    neck.add(mesh(G.head, this.mats.skin, [0, 0.11, 0.0]));
    neck.add(mesh(G.hair, this.mats.hair, [0, 0.13, -0.008], [-0.25, 0, 0]));
    neck.add(mesh(G.nose, this.mats.skin, [0, 0.1, 0.105], [Math.PI / 2, 0, 0]));
    const arm = (side) => {
      const sh = new THREE.Group(); sh.position.set(side * 0.2, 0.44, 0); spine.add(sh);
      sh.add(mesh(G.upper, this.mats.shirt, [0, -0.14, 0]));
      const el = new THREE.Group(); el.position.y = -0.29; sh.add(el);
      el.add(mesh(G.fore, this.mats.skin, [0, -0.13, 0]));
      el.add(mesh(G.hand, this.mats.skin, [0, -0.27, 0]));
      return { sh, el };
    };
    const leg = (side) => {
      const hp = new THREE.Group(); hp.position.set(side * 0.095, -0.02, 0); hips.add(hp);
      hp.add(mesh(G.thigh, this.mats.pants, [0, -0.21, 0]));
      const kn = new THREE.Group(); kn.position.y = -0.43; hp.add(kn);
      kn.add(mesh(G.shin, this.mats.pants, [0, -0.2, 0]));
      kn.add(mesh(G.foot, this.mats.shoe, [0, -0.43, 0.05]));
      return { hp, kn };
    };
    const L = arm(1), R = arm(-1), LL = leg(1), RL = leg(-1);
    // чашка в правой руке (видна только в позе coffee)
    this.cup = mesh(G.cup, this.mats.cup, [0, -0.3, 0.03]);
    this.cup.visible = false;
    R.el.add(this.cup);
    // пятно тени
    const blob = new THREE.Mesh(G.blob, new THREE.MeshBasicMaterial({ map: blobTexture(), transparent: true, depthWrite: false, toneMapped: false }));
    blob.rotation.x = -Math.PI / 2; blob.position.y = 0.012; blob.renderOrder = 0.5;
    root.add(blob);
    root.scale.setScalar(s);
    this.blob = blob;
    this.root = root;
    this.j = { hips, spine, neck, lSh: L.sh, lEl: L.el, rSh: R.sh, rEl: R.el, lHp: LL.hp, lKn: LL.kn, rHp: RL.hp, rKn: RL.kn };
    this.t = (h % 1000) / 100; // разброс фаз между людьми
    this.cur = { name: "stand_idle", t0: 0, speed: 1 };
    this.prev = null;
    this.fade = 1;
    this.progress = 0;
    this.walkPhase = 0;
    this.opacity = 1;
    this.durations = { sit_enter: 1.1, sit_exit: 1.0 };
  }

  get clip() { return this.cur.name; }

  play(name, { speed = 1 } = {}) {
    if (!name) return;
    if (name === this.cur.name) { this.cur.speed = speed; return; }
    this.prev = { ...this.cur, snap: this._pose(this.cur.name, this.t - this.cur.t0) };
    this.cur = { name, t0: this.t, speed };
    this.fade = 0;
  }

  setOpacity(o) {
    if (Math.abs(o - this.opacity) < 1e-3) return;
    this.opacity = o;
    for (const m of Object.values(this.mats)) { m.transparent = o < 0.999; m.opacity = o; m.depthWrite = o >= 0.999; }
    this.blob.material.opacity = o;
    this.root.visible = o > 0.001;
  }

  // поза: {hy (высота таза), hx (наклон таза вперёд), sp (наклон спины), nk (голова: [x,y]), lSh,rSh ([x,y,z]), lEl,rEl (x), lHp,rHp (x), lKn,rKn (x), lie}
  _pose(name, t) {
    const S = Math.sin, base = { hy: 0.94, hz: 0, hx: 0, sp: 0, spy: 0, nk: [0, 0], lSh: [0, 0, 0.08], rSh: [0, 0, -0.08], lEl: -0.15, rEl: -0.15,
      lHp: 0, rHp: 0, lKn: 0, rKn: 0, lie: 0, cup: false };
    const breathe = S(t * 1.7) * 0.012;
    const sitBase = () => ({ ...base, hy: 0.5, hz: -0.04, lHp: -1.5, rHp: -1.5, lKn: 1.5, rKn: 1.5, lSh: [-0.2, 0, 0.1], rSh: [-0.2, 0, -0.1], lEl: -0.5, rEl: -0.5, sp: 0.04 + breathe });
    switch (name) {
      case "walk": {
        const ph = this.walkPhase;
        const sw = 0.55;
        return { ...base, hy: 0.94 + Math.abs(S(ph)) * 0.03 - 0.015, sp: 0.06, lHp: S(ph) * sw, rHp: -S(ph) * sw,
          lKn: Math.max(0, -S(ph + 0.6)) * 0.9 + 0.08, rKn: Math.max(0, S(ph + 0.6)) * 0.9 + 0.08,
          lSh: [-S(ph) * 0.45, 0, 0.1], rSh: [S(ph) * 0.45, 0, -0.1], lEl: -0.35, rEl: -0.35, nk: [0.04, 0] };
      }
      case "sit_typing": { const p = sitBase(); return { ...p, sp: 0.12, lSh: [-0.75, 0.15, 0.12], rSh: [-0.75, -0.15, -0.12], lEl: -1.05 + S(t * 11) * 0.05, rEl: -1.05 + S(t * 13 + 1) * 0.05, nk: [0.18 + S(t * 0.6) * 0.03, S(t * 0.3) * 0.08] }; }
      case "sit_idle": { const p = sitBase(); return { ...p, lSh: [-0.45, 0, 0.12], rSh: [-0.45, 0, -0.12], lEl: -0.9, rEl: -0.9, nk: [0.08 + S(t * 0.5) * 0.04, S(t * 0.23) * 0.25] }; }
      case "sit_talk": { const p = sitBase(); return { ...p, sp: 0.05, lSh: [-0.6 + S(t * 2.1) * 0.25, 0, 0.2], rSh: [-0.7 + S(t * 2.6 + 1) * 0.3, 0, -0.25], lEl: -1.2 + S(t * 3) * 0.2, rEl: -1.0 + S(t * 2.2) * 0.3, nk: [0.02, S(t * 0.9) * 0.2] }; }
      case "raise_hand": { const p = sitBase(); return { ...p, rSh: [-2.95 + S(t * 2.2) * 0.08, 0, -0.15 + S(t * 4.4) * 0.12], rEl: -0.12, lSh: [-0.4, 0, 0.12], lEl: -0.9, nk: [-0.18, 0] }; }
      case "scratch_head": { const p = sitBase(); return { ...p, sp: 0.18, rSh: [-2.4, 0, -0.55], rEl: -2.0 + S(t * 9) * 0.18, lSh: [-0.4, 0, 0.12], lEl: -0.9, nk: [0.22, S(t * 0.7) * 0.15] }; }
      case "lie_sofa": return { ...base, lie: 1, hy: 0.6, lHp: -0.15, rHp: -0.05, lKn: 0.35, rKn: 0.15, lSh: [-0.2, 0, 0.35], rSh: [-2.6, 0, -0.3], rEl: -1.9, lEl: -0.3, nk: [0.1 + breathe * 2, 0] };
      case "hookah": { const p = sitBase(); const pull = Math.max(0, S(t * 0.7)) ** 6; return { ...p, hy: 0.46, sp: -0.05 + breathe, rSh: [-1.2 - pull * 0.6, 0, -0.25], rEl: -1.5 - pull * 0.6, lSh: [-0.35, 0, 0.2], lEl: -0.6, nk: [-0.05 - pull * 0.2, 0] }; }
      case "coffee": { const sip = Math.max(0, S(t * 0.8)) ** 4; return { ...base, sp: breathe, rSh: [-0.7 - sip * 0.6, 0, -0.18], rEl: -1.5 - sip * 0.55, lSh: [-0.1, 0, 0.1], lEl: -0.3, nk: [0.05 - sip * 0.25, S(t * 0.4) * 0.2], cup: true }; }
      case "foosball": { const tw = S(t * 6); return { ...base, hy: 0.9, sp: 0.35, lHp: -0.2, rHp: 0.1, lKn: 0.3, rKn: 0.15, lSh: [-1.0 + tw * 0.1, 0.1, 0.25], rSh: [-1.0 - tw * 0.1, -0.1, -0.25], lEl: -0.5, rEl: -0.5, nk: [0.25, tw * 0.05] }; }
      case "stand_point": return { ...base, sp: breathe, rSh: [-1.45 + S(t * 1.3) * 0.08, 0, -0.25], rEl: -0.12, lSh: [-0.15, 0, 0.1], lEl: -0.4, nk: [0.0, -0.2 + S(t * 0.5) * 0.15] };
      case "sit_enter": case "sit_exit": {
        const k = name === "sit_enter" ? this.progress : 1 - this.progress;
        const st = this._pose("stand_idle", t), si = this._pose("sit_idle", t);
        return lerpPose(st, si, k * k * (3 - 2 * k));
      }
      case "stand_idle":
      default:
        return { ...base, sp: breathe, nk: [0.03, S(t * 0.27) * 0.25], lSh: [S(t * 0.9) * 0.03, 0, 0.1], rSh: [S(t * 0.9 + 1) * 0.03, 0, -0.1] };
    }
  }

  update(dt, { walkSpeed = 0, progress = 0 } = {}) {
    this.t += dt;
    this.progress = progress;
    if (walkSpeed > 0) this.walkPhase += dt * walkSpeed * 5.2; // шаг ~0,6 м: фаза синхронна скорости
    let p = this._pose(this.cur.name, this.t - this.cur.t0);
    if (this.fade < 1 && this.prev) {
      this.fade = Math.min(1, this.fade + dt / 0.35);
      const k = this.fade * this.fade * (3 - 2 * this.fade);
      p = lerpPose(this.prev.snap, p, k);
    }
    const j = this.j;
    j.hips.position.y = p.hy; j.hips.position.z = p.hz || 0;
    j.hips.rotation.set(p.hx || 0, 0, p.lie ? -Math.PI / 2 * p.lie : 0);
    if (p.lie) j.hips.position.y = p.hy;
    j.spine.rotation.set(p.sp, p.spy || 0, 0);
    j.neck.rotation.set(p.nk[0], p.nk[1], 0);
    j.lSh.rotation.set(p.lSh[0], p.lSh[1], p.lSh[2]); j.rSh.rotation.set(p.rSh[0], p.rSh[1], p.rSh[2]);
    j.lEl.rotation.x = p.lEl; j.rEl.rotation.x = p.rEl;
    j.lHp.rotation.x = p.lHp; j.rHp.rotation.x = p.rHp; j.lKn.rotation.x = p.lKn; j.rKn.rotation.x = p.rKn;
    this.cup.visible = Boolean(p.cup) && (this.fade > 0.5 || this.cur.name === "coffee");
    this.blob.visible = !p.lie;
  }
}

function lerpPose(a, b, k) {
  const L = (x, y) => x + (y - x) * k;
  const out = {};
  for (const key of Object.keys(b)) {
    const x = a[key], y = b[key];
    if (Array.isArray(y)) out[key] = y.map((v, i) => L(Array.isArray(x) ? x[i] : v, v));
    else if (typeof y === "number") out[key] = L(typeof x === "number" ? x : y, y);
    else out[key] = k > 0.5 ? y : x;
  }
  return out;
}

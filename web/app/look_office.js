// look_office.js — W3, 3.12.2026. Points 2–3 of docs/«Взгляд W3.md» + contact shadows, as ONE separate module.
// W1 connects it with one line after Stage and People exist (main.js):
//     import { installOfficeLook } from "./look_office.js";   …   installOfficeLook({ stage, people });
// It does not edit stage.js: it wraps two methods of THIS stage instance (applyLighting, render) and adds 3 meshes.
//   1) light: hemisphere ground colour neutral + weaker hemisphere over the baked scene (fewer warm layers → floor/rugs separate);
//   2) contact shadows: soft dark spot under furniture (once, from bounding boxes) and under every person (each frame) — no shadow maps;
//   3) light pools: warm additive spot on the floor under pendants / desk lamp / floor lamp, stronger at dusk and night.
// Cost: 3 InstancedMesh = 3 draw calls, two gradient textures made in code (128², 512²), no shadow maps, no extra passes.
// Switches: ?look=0 — everything off (before/after shots, like the pilot); ?lookoff=light,shadow,pool — single items off.
import * as THREE from "three";

const Q = new URLSearchParams((globalThis.location && globalThis.location.search) || "");
const OFF = new Set((Q.get("lookoff") || "").split(",").map((s) => s.trim()).filter(Boolean));
if (Q.get("look") === "0") ["light", "shadow", "pool"].forEach((k) => OFF.add(k));

const FURN = /(desk|chair|table|sofa|foosball|bench|shelf_side|shelf_small|_pot\d*$|floorlamp_base|server|rack|cabinet|armchair)/i;
const NOT_FURN = /(rug|floor|wall|ceiling|window|screen|board|pendant|cord|globe|leaves|stem|plant$|pebbles|dirt|ground)/i;
const LAMP = /(pendant\w*_globe|_lamp$|floorlamp_shade)/i;

function radialTexture(stops = [[0, 1], [0.45, 0.55], [1, 0]], n = 128) {
  // alphaMap reads the GREEN channel, not canvas alpha: draw a grey gradient on black (an rgba-white gradient gives a hard disc).
  const c = document.createElement("canvas"); c.width = c.height = n;
  const g = c.getContext("2d"), grd = g.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2);
  for (const [o, a] of stops) { const k = Math.round(255 * a); grd.addColorStop(o, `rgb(${k},${k},${k})`); }
  g.fillStyle = "#000"; g.fillRect(0, 0, n, n); g.fillStyle = grd; g.fillRect(0, 0, n, n);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; return t;
}

function decals(tex, count, color, opacity, blending, name) {
  const geo = new THREE.PlaneGeometry(1, 1); geo.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({ color, alphaMap: tex, transparent: true, opacity, depthWrite: false, blending,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, toneMapped: blending !== THREE.AdditiveBlending });
  const m = new THREE.InstancedMesh(geo, mat, Math.max(1, count));
  m.name = name; m.renderOrder = 2; m.frustumCulled = false; m.raycast = () => {}; m.count = 0;
  return m;
}

export function installOfficeLook({ stage, people } = {}) {
  if (!stage || stage.__officeLook) return stage && stage.__officeLook;
  const scene = stage.scene, tex = radialTexture(), M = new THREE.Matrix4(), box = new THREE.Box3(), v = new THREE.Vector3();
  const api = { off: OFF, stats: {} };
  stage.__officeLook = api;

  // floor height: lowest top of the rugs/floor, else 0
  let floorY = 0;
  scene.traverse((o) => { if (o.isMesh && /^env_(floor|rug)/i.test(o.name)) { box.setFromObject(o); floorY = Math.max(floorY, Math.min(box.max.y, 0.05)); } });

  // 1) light — over the baked env: neutral ground colour, weaker hemisphere (applyLighting sets it every change of time/weather)
  if (!OFF.has("light") && stage.hemi && typeof stage.applyLighting === "function") {
    stage.hemi.groundColor.set(0x5a5650);
    const orig = stage.applyLighting.bind(stage);
    stage.applyLighting = (L) => {
      orig(L);
      stage.hemi.intensity = 0.2 + 0.15 * (L.day || 0) + 0.1 * (L.interior || 0);
      api.L = L;
    };
    if (api.L == null) stage.hemi.intensity = Math.min(stage.hemi.intensity, 0.35);
  }

  // 2a) contact shadows under furniture — once
  if (!OFF.has("shadow")) {
    const spots = [];
    scene.traverse((o) => {
      if (!o.isMesh || o.isInstancedMesh || !FURN.test(o.name) || NOT_FURN.test(o.name)) return;
      box.setFromObject(o); if (box.isEmpty() || box.min.y > floorY + 0.25) return; // wall-mounted / on top of something
      const sx = box.max.x - box.min.x, sz = box.max.z - box.min.z; if (sx > 4 || sz > 4 || sx * sz < 0.01) return;
      spots.push([(box.min.x + box.max.x) / 2, (box.min.z + box.max.z) / 2, sx * 1.25 + 0.15, sz * 1.25 + 0.15]);
    });
    const fm = decals(tex, spots.length, 0x000000, 0.5, THREE.NormalBlending, "look_furniture_shadows");
    spots.forEach(([x, z, sx, sz], i) => { M.makeScale(sx, 1, sz).setPosition(x, floorY + 0.004, z); fm.setMatrixAt(i, M); });
    fm.count = spots.length; fm.instanceMatrix.needsUpdate = true; scene.add(fm); api.furniture = fm; api.stats.furniture = spots.length;

    // 2b) under people — follows them every frame
    const pm = decals(tex, 48, 0x000000, 0.6, THREE.NormalBlending, "look_people_shadows");
    scene.add(pm); api.people = pm;
  }

  // 3) light pools under lamps — warm additive, by evening/night
  if (!OFF.has("pool")) {
    const pts = [];
    scene.traverse((o) => { if (o.isMesh && LAMP.test(o.name)) { o.getWorldPosition(v); pts.push([v.x, v.z, /floorlamp|_lamp$/i.test(o.name) ? 1.5 : 2.1]); } });
    const soft = radialTexture([[0, 1], [0.25, 0.6], [0.5, 0.25], [0.75, 0.06], [1, 0]], 256); // gaussian-like, reaches 0 at the rim // pools: no visible rim
    const lm = decals(soft, pts.length, 0xffd2a0, 0.0, THREE.AdditiveBlending, "look_light_pools");
    pts.forEach(([x, z, s], i) => { M.makeScale(s, 1, s).setPosition(x, floorY + 0.006, z); lm.setMatrixAt(i, M); });
    lm.count = pts.length; lm.instanceMatrix.needsUpdate = true; scene.add(lm); api.pools = lm; api.stats.pools = pts.length;
  }

  // per frame: people spots + pool strength (cheap: ≤ 48 matrices)
  const origRender = stage.render.bind(stage);
  stage.render = (...a) => {
    if (api.people && people && people.group) {
      let i = 0;
      for (const b of people.group.children) {
        if (!b.visible || i >= 48) continue;
        M.makeScale(0.85, 1, 0.85).setPosition(b.position.x, floorY + 0.005, b.position.z); api.people.setMatrixAt(i++, M);
      }
      api.people.count = i; api.people.instanceMatrix.needsUpdate = true;
    }
    if (api.pools) {
      const u = stage.skyUniforms || {}, night = u.uNight ? u.uNight.value : 0, dusk = u.uDusk ? u.uDusk.value : 0;
      api.pools.material.opacity = 0.02 + 0.14 * night + 0.08 * dusk;
    }
    return origRender(...a);
  };
  return api;
}

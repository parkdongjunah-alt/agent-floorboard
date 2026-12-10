// Загрузка ассетов A: окружение (env_high / env_medium / env_placeholder.glb) и люди (char_<id>.glb + anims.glb).
import { trimClosingKey } from "./cliptrim.js";
// Рантайм (часть B), 2.12.2026. Пока у A нет людей кроме char_writer1.glb — он у всех, одежда в цвет команды.
// env_placeholder.glb сдан без материалов, нормалей и UV: материалы — по префиксу имени меша, нормали и UV экранов — здесь.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import * as SkeletonUtils from "three/addons/utils/SkeletonUtils.js";
import { GltfBody } from "./bodies.js";
import { isWindowGlass } from "./stage.js";

const loader = new GLTFLoader();
export function loadGltf(url) {
  return new Promise((res, rej) => loader.load(url, res, undefined, rej));
}

// ─── материалы заглушки окружения по имени меша (порядок важен: первое совпадение) ───
const std = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.8, metalness: 0, ...o });
const MAT_RULES = [
  [/^floor/i, () => std(0x9a7656, { roughness: 0.62 })],
  [/^glass_mgr/i, () => std(0xcfe3ee, { transparent: true, opacity: 0.16, roughness: 0.05, depthWrite: false })],
  [/^(wall|winback|winleft|booth_wall|render_wall)/i, () => std(0xe9e4dc, { roughness: 0.93 })],
  [/_(leg|post)\d*$|_legs$|^board_.*_leg/i, () => std(0x2a2d33, { roughness: 0.5, metalness: 0.4 })],
  [/^(desk_.*_top|meeting_table|nook_table|hookah_table|shelf)/i, () => std(0xb48a5e, { roughness: 0.55 })],
  [/^desk_qa_sheet/i, () => std(0xd8d3c8, { roughness: 0.95 })],
  [/^(chair_|stool_booth)/i, () => std(0x343a44, { roughness: 0.75 })],
  [/^(monitor|laptop|rack|inbox_bezel|inbox_console|booth_mic|writer3_printer)/i, () => std(0x16181c, { roughness: 0.4, metalness: 0.3 })],
  [/^(screen_|plate_)/i, () => std(0x22262c)],
  [/^(sofa|stool_pouf)/i, () => std(0x3f6f78, { roughness: 0.9 })],
  [/^plant_leaves/i, () => std(0x4f7d3a, { roughness: 0.85 })],
  [/^plant_pot/i, () => std(0xb5653e)],
  [/^(coffee|hookah)/i, () => std(0x8a8f96, { roughness: 0.35, metalness: 0.6 })],
  [/^foosball/i, () => std(0x2f6b3c)],
  [/^booth_foam/i, () => std(0x3a3d44, { roughness: 1 })],
  [/^booth_onair/i, () => std(0xd03a2f, { emissive: 0xd03a2f, emissiveIntensity: 1.2 })],
  [/^(board_|kanban_wall)/i, () => std(0xf2efe8, { roughness: 0.9 })],
  [/^(cabinet|writer3_diorama)/i, () => std(0x6b5a48)],
];
const matCache = new Map();
function materialFor(name) {
  for (let i = 0; i < MAT_RULES.length; i++) {
    if (MAT_RULES[i][0].test(name)) {
      if (!matCache.has(i)) matCache.set(i, MAT_RULES[i][1]());
      return matCache.get(i);
    }
  }
  if (!matCache.has(-1)) matCache.set(-1, std(0xc9c4bb));
  return matCache.get(-1);
}

/** Плоские UV 0–1 по двум самым длинным осям рамки (экраны и таблички заглушки сданы без UV). */
export function planarUV(geo) {
  geo.computeBoundingBox();
  const b = geo.boundingBox, size = new THREE.Vector3().subVectors(b.max, b.min);
  const ax = ["x", "y", "z"].sort((p, q) => size[q] - size[p]);
  // вертикальная табличка/экран: v — по высоте; лежащая — две длинные оси
  let u = ax[0], v = ax[1];
  if (u === "y") { u = ax[1]; v = "y"; }
  const pos = geo.attributes.position, uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const p = { x: pos.getX(i), y: pos.getY(i), z: pos.getZ(i) };
    uv[i * 2] = (p[u] - b.min[u]) / (size[u] || 1);
    uv[i * 2 + 1] = (p[v] - b.min[v]) / (size[v] || 1);
  }
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
}

/** Окружение: {group, windows[], byName(name)} — поиск меша без учёта регистра. */
export function prepareEnv(gltf, stage) {
  const group = gltf.scene;
  const named = new Map();
  const windows = [];
  group.traverse((o) => {
    if (!o.isMesh) return;
    const key = (o.name || "").toLowerCase();
    if (!named.has(key)) named.set(key, o);
    const g = o.geometry;
    if (!g.attributes.normal) g.computeVertexNormals();
    const bare = !o.material || !o.material.name || o.material.name === "" ;
    if (/^(screen_|plate_)/i.test(o.name) && !g.attributes.uv) planarUV(g);
    if (isWindowGlass(o)) { windows.push(o); return; }
    if (bare && !(o.material && o.material.map)) o.material = materialFor(o.name || "");
    o.receiveShadow = true;
  });
  for (const w of windows) stage.makeWindow(w);
  return { group, windows, byName: (n) => (n ? named.get(String(n).toLowerCase()) || null : null) };
}

// персонаж по id агента, иначе по столу (id в state может отличаться от team.json, например у копий данных QA)
export const CHAR_IDS = Object.freeze(["manager", "writer1", "writer2", "writer3", "analyst", "scrum", "qa"]);
const CHAR_BY_DESK = Object.freeze({ "manager-glass": "manager", detective: "writer1", artist: "writer2", workshop: "writer3", monitors: "analyst", kanban: "scrum", qa: "qa", "qa-temp": "qa" });
export function charFor(agent, have) {
  if (agent && have.has(agent.id)) return agent.id;
  const d = agent && CHAR_BY_DESK[agent.desk];
  return d && have.has(d) ? d : null;
}

/** Люди: общий набор клипов + фабрика тел. Свой char_<id>.glb, если A его сдал; иначе char_writer1.glb в цвет команды. */
export async function loadPeople(base = "assets/", { level = "high" } = {}) {
  const opt = (f) => loadGltf(base + f).catch(() => null);
  // №30 (4.12, W1): на «medium» — люди с текстурами 512 px (W2, chars-m1: ~47 МБ видеопамяти вместо ~261); нет файла — обычный
  const optChar = (id) => (level === "medium" ? opt(`char_${id}_medium.glb`).then((g) => g || opt(`char_${id}.glb`)) : opt(`char_${id}.glb`));
  // QA-37 (4.12, W1): стажёр со своей моделью — одежда отдельным материалом (W2, 3.12 T11). Пока за флагом ?intern=split — до «да» QA/менеджера.
  const SPLIT = new URLSearchParams((globalThis.location && location.search) || "").get("intern") === "split";
  const [anims, intern0, ...chars] = await Promise.all([loadGltf(base + "anims.glb"), opt(SPLIT ? "char_intern_split.glb" : "char_intern.glb"), ...CHAR_IDS.map(optChar)]);
  let splitIntern = false;
  if (intern0) intern0.scene.traverse((o) => { if (o.isMesh && [].concat(o.material).some((m) => m && m.name === "intern_clothes")) splitIntern = true; });
  const intern = intern0;
  const own = new Map();
  CHAR_IDS.forEach((id, i) => { if (chars[i]) own.set(id, chars[i]); });
  const writer1 = own.get("writer1") || [...own.values()][0];
  if (!writer1) throw new Error("нет ни одного char_*.glb");
  const clips = new Map(anims.animations.map((c) => [c.name, c]));
  for (const n of ["sit_enter", "sit_exit"]) if (clips.get(n)) trimClosingKey(clips.get(n)); // №32
  // масштаб: человек ~1,75 м (на случай сдачи в сантиметрах)
  const box = new THREE.Box3().setFromObject(writer1.scene);
  const hgt = box.max.y - box.min.y;
  const scale = hgt > 3 || hgt < 1 ? 1.75 / (hgt || 1.75) : 1;
  const tmpC = new THREE.Color();
  function makeBody(agent, { intern: isIntern = false, idx = 0 } = {}) {
    const cid = isIntern ? null : charFor(agent, own);
    // 3.12 (W1): стажёр — одетый человек из команды (не свой агент), одежда в цвет его агента, чуть ниже ростом.
    // Безликий char_intern.glb выглядел манекеном («белые манекены» на живой сцене); берём его, только если других людей нет.
    const pool = isIntern && !splitIntern ? [...own.keys()].filter((k) => k !== charFor(agent, own)) : [];
    const src = isIntern ? (pool.length ? own.get(pool[idx % pool.length]) : intern || writer1) : cid ? own.get(cid) : writer1;
    const tint = isIntern ? pool.length > 0 : !cid; // чужой персонаж и стажёр — одежда в цвет команды
    const greyIntern = isIntern && !pool.length && !intern;
    const model = SkeletonUtils.clone(src.scene);
    model.scale.multiplyScalar(isIntern && splitIntern ? scale * 0.9 : isIntern && pool.length ? scale * 0.9 : scale);
    const team = new THREE.Color(agent.color || "#7f8c8d");
    model.traverse((o) => {
      if (!o.isMesh) return;
      o.material = Array.isArray(o.material) ? o.material.map((m) => m.clone()) : o.material.clone();
      const ms = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of ms) {
        if (isIntern && splitIntern) { if (m.name === "intern_clothes" && m.color) m.color.copy(team); }
        else if (greyIntern) { m.color && m.color.lerp(tmpC.set(0xb9bec6), 0.75); if (m.map && !/head|hair/i.test(m.name)) m.map = null; }
        else if (tint && /body/i.test(m.name || "") && m.color) { m.color.copy(team).lerp(tmpC.set(0xffffff), 0.12); if (m.map) m.color.multiplyScalar(1.6); }
      }
    });
    const body = new GltfBody(model, clips, { id: isIntern ? `${agent.id}#${idx}` : agent.id });
    body.charId = isIntern ? "intern" : cid || "writer1*";
    return body;
  }
  return { makeBody, clips, scale, chars: [...own.keys()], intern: Boolean(intern) };
}

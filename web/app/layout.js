// Раскладка офиса (layout.json из 3D-контракта, п. 2): разбор и проверка. Чистые функции, без DOM и three.js.
// Автор — рантайм (часть B), 2.12.2026.
//
// normalizeLayout(raw) -> {layout, warnings[]}
//   Точка места на выходе: {x, y, z, rotY, pose?}. Вход — {pos:[x,y,z], rotY} или просто [x,y,z].
//   layout.desks[id] = {seat, stand, plate}; layout.zones[zone][type] = [точки]; layout.waypoints = {nodes:{id:{x,y,z}}, edges:[[a,b]]}
//   Необязательные поля сверх контракта (их может не быть у ассетов A): anim.walkSpeed (м/с клипа walk при timeScale 1).

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

export const SEATED_DEFAULT_HEIGHT = 0.46; // высота сиденья стула, если в pos.y пол

function vec3(v) {
  if (Array.isArray(v) && v.length >= 3 && v.slice(0, 3).every(isNum)) return { x: v[0], y: v[1], z: v[2] };
  if (Array.isArray(v) && v.length === 2 && v.every(isNum)) return { x: v[0], y: 0, z: v[1] };
  return null;
}

export function point(raw) {
  if (Array.isArray(raw)) {
    const p = vec3(raw);
    return p ? { ...p, rotY: 0 } : null;
  }
  if (!isObj(raw)) return null;
  const p = vec3(raw.pos);
  if (!p) return null;
  const out = { ...p, rotY: isNum(raw.rotY) ? raw.rotY : 0 };
  if (typeof raw.pose === "string") out.pose = raw.pose;
  // №33 (4.12, W1): точка подхода к месту спереди — последний отрезок пути идёт через неё, не сквозь мебель
  const via = vec3(raw.via);
  if (via) out.via = { x: via.x, z: via.z };
  return out;
}

function points(list, where, warnings) {
  if (!Array.isArray(list)) {
    if (list !== undefined) warnings.push(`${where}: не список`);
    return [];
  }
  const out = [];
  list.forEach((r, i) => {
    const p = point(r);
    if (p) out.push(p);
    else warnings.push(`${where}[${i}]: нет pos`);
  });
  return out;
}

export function normalizeLayout(raw) {
  const warnings = [];
  const src = isObj(raw) ? raw : {};
  if (!isObj(raw)) warnings.push("раскладка — не объект");
  const b = isObj(src.bounds) ? src.bounds : {};
  const bmin = vec3(b.min), bmax = vec3(b.max);
  const bounds = bmin && bmax ? { min: bmin, max: bmax } : { min: { x: -10, y: 0, z: -6.5 }, max: { x: 10, y: 4, z: 6.5 } };
  if (!(bmin && bmax)) warnings.push("bounds: нет — взяты 20×13 м");

  const cameras = {};
  for (const [k, c] of Object.entries(isObj(src.cameras) ? src.cameras : {})) {
    const pos = vec3(c && c.pos), target = vec3(c && c.target);
    if (pos && target) cameras[k] = { pos, target, fov: isNum(c.fov) ? c.fov : 35 };
    else warnings.push(`cameras.${k}: нет pos/target`);
  }

  const desks = {};
  for (const [id, d] of Object.entries(isObj(src.desks) ? src.desks : {})) {
    if (!isObj(d)) { warnings.push(`desks.${id}: не объект`); continue; }
    const seat = point(d.seat), stand = point(d.stand);
    if (!seat && !stand) warnings.push(`desks.${id}: нет ни seat, ни stand`);
    desks[id] = { seat, stand, plate: typeof d.plate === "string" ? d.plate : null };
  }

  const zones = {};
  for (const [z, zv] of Object.entries(isObj(src.zones) ? src.zones : {})) {
    const spots = isObj(zv) && isObj(zv.spots) ? zv.spots : {};
    zones[z] = {};
    for (const [type, list] of Object.entries(spots)) zones[z][type] = points(list, `zones.${z}.${type}`, warnings);
  }

  const wp = isObj(src.waypoints) ? src.waypoints : {};
  const nodes = {};
  for (const [id, v] of Object.entries(isObj(wp.nodes) ? wp.nodes : {})) {
    const p = vec3(v);
    if (p) nodes[id] = p;
    else warnings.push(`waypoints.nodes.${id}: не точка`);
  }
  const edges = [];
  for (const e of Array.isArray(wp.edges) ? wp.edges : []) {
    if (Array.isArray(e) && e.length === 2 && nodes[e[0]] && nodes[e[1]] && e[0] !== e[1]) edges.push([String(e[0]), String(e[1])]);
    else warnings.push(`waypoints.edges: ребро ${JSON.stringify(e).slice(0, 40)} без узлов`);
  }

  const screens = {};
  for (const [k, v] of Object.entries(isObj(src.screens) ? src.screens : {})) if (typeof v === "string" && v) screens[k] = v;

  const interns = {};
  for (const [d, list] of Object.entries(isObj(src.interns) ? src.interns : {})) interns[d] = points(list, `interns.${d}`, warnings);

  // anim.walkSpeed (рантайм) или anims.walk_speed_mps (сдача A, layout.json) — скорость клипа walk при timeScale 1
  const anim = isObj(src.anim) ? src.anim : isObj(src.anims) && isNum(src.anims.walk_speed_mps) ? { walkSpeed: src.anims.walk_speed_mps } : {};
  return {
    layout: {
      version: isNum(src.version) ? src.version : 1, bounds, cameras, desks, zones,
      waypoints: { nodes, edges }, screens, interns,
      anim: { walkSpeed: isNum(anim.walkSpeed) && anim.walkSpeed > 0.2 ? anim.walkSpeed : 1.3 },
    },
    warnings,
  };
}

/** Все места раскладки одним списком (для проверок и отладки): {key, zone, type, point}. */
export function allSpots(layout) {
  const out = [];
  for (const [id, d] of Object.entries(layout.desks)) {
    if (d.seat) out.push({ key: `desk:${id}/seat/0`, zone: `desk:${id}`, type: "seat", point: d.seat });
    if (d.stand) out.push({ key: `desk:${id}/stand/0`, zone: `desk:${id}`, type: "stand", point: d.stand });
  }
  for (const [z, types] of Object.entries(layout.zones)) {
    for (const [t, list] of Object.entries(types)) list.forEach((p, i) => out.push({ key: `${z}/${t}/${i}`, zone: z, type: t, point: p }));
  }
  for (const [d, list] of Object.entries(layout.interns)) list.forEach((p, i) => out.push({ key: `intern:${d}/${i}`, zone: `desk:${d}`, type: "intern", point: p }));
  return out;
}

// Распределение мест: кто в какой точке раскладки стоит, сидит или лежит. Чистая функция, без DOM и three.js.
// Автор — рантайм (часть B), 2.12.2026. Правила — 3D-контракт п. 2–3 и решения QA (2.12):
//   - двое в одной точке — никогда, что бы ни вернул behaviorFor;
//   - лаунж переполнен — свободное место другого занятия в постоянном порядке sofa → hookah → coffee → foosball → stand;
//     мест нет совсем — стоит в лаунже на свободной точке stand (если и их нет — у своего стола);
//   - очередь heavy: держатель замка у mic/console, ждущие — по точкам render-room/queue в линию по badge.n (1 — ближе всех
//     к пульту, точка 0), без n — в порядке прихода; переполнение очереди — лаунж stand, потом свой стол;
//   - стабильность: агент, чьё желание не изменилось, остаётся на своей точке (не перескакивает при чужих переменах).
//
// allocateSpots(requests, layout, prev?) -> Map id -> Assignment
//   request    = {id, zone, spot, pose, desk?, queueN?, order?}   (zone/spot/pose — из behaviorFor; desk — свой стол агента)
//   Assignment = {key, zone, type, point, pose, seated, wanted, fallback}
//   prev       = Map id -> Assignment прошлого распределения

export const LOUNGE_ORDER = Object.freeze(["sofa", "hookah", "coffee-machine", "foosball-table", "stand"]);
export const SIT_POSES = Object.freeze(["sit_typing", "sit_idle", "sit_talk", "raise_hand", "scratch_head"]);
// виды мест, где человек сидит или лежит (нужны sit_enter / sit_exit)
const SEATED_TYPES = new Set(["seat", "chair", "table", "sofa", "hookah", "mic", "armchair"]);
const POSE_OF_TYPE = { sofa: "lie_sofa", hookah: "hookah", "coffee-machine": "coffee", "foosball-table": "foosball", stand: "stand_idle",
  queue: "stand_idle", door: "stand_idle", screen: "stand_point", console: "stand_point", intern: "stand_idle", hotdesk: "stand_idle" };

/** Поза, которая подходит виду места (для мест «не того» занятия при переполнении). */
export function poseForSpot(type, wantedPose) {
  if (type === "seat" || type === "chair" || type === "table" || type === "armchair") {
    return SIT_POSES.includes(wantedPose) ? wantedPose : "sit_idle";
  }
  if (type === "mic") return wantedPose && SIT_POSES.includes(wantedPose) ? wantedPose : "sit_talk";
  if (type === "stand" || type === "queue" || type === "intern" || type === "hotdesk") {
    // стоя можно поднять руку, почесать затылок, показать; сидячие позы — стоя без дела
    if (["raise_hand", "scratch_head", "stand_point", "stand_idle", "coffee"].includes(wantedPose)) return wantedPose;
    return "stand_idle";
  }
  return POSE_OF_TYPE[type] || wantedPose || "stand_idle";
}

export function isSeatedType(type) {
  return SEATED_TYPES.has(type);
}

const deskOfZone = (zone) => (typeof zone === "string" && zone.startsWith("desk:") ? zone.slice(5) : null);

function zoneSpots(layout, zone, type) {
  const z = layout.zones[zone];
  if (!z) return [];
  if (zone === "meeting" && (type === "table" || type === "chair")) return z.table || z.chair || [];
  return z[type] || [];
}

/** Запасные места «гостевых столов» для агентов, чьего стола нет в раскладке: ряд вдоль передней кромки, по bounds. */
export function hotdesks(layout, n = 24) {
  const { min, max } = layout.bounds;
  const out = [];
  const z = max.z - 0.9;
  for (let i = 0; i < n; i++) {
    const x = min.x + 1.2 + (i % 12) * ((max.x - min.x - 2.4) / 11);
    out.push({ x, y: min.y, z: z - Math.floor(i / 12) * 0.9, rotY: Math.PI });
  }
  return out;
}

/** Список кандидатов (ключ, вид, точка) для одного запроса — по порядку предпочтения. */
export function candidates(req, layout) {
  const out = [];
  const push = (zone, type, list, fallback) => list.forEach((p, i) => out.push({ key: `${zone}/${type}/${i}`, zone, type, point: p, fallback }));
  const ownDesk = req.desk || deskOfZone(req.zone);
  const deskTail = () => {
    const d = ownDesk && layout.desks[ownDesk];
    if (d) {
      if (d.seat) push(`desk:${ownDesk}`, "seat", [d.seat], true);
      if (d.stand) push(`desk:${ownDesk}`, "stand", [d.stand], true);
      push(`desk:${ownDesk}`, "intern", layout.interns[ownDesk] || [], true);
    }
    push("hotdesk", "hotdesk", hotdesks(layout), true);
  };
  const loungeChain = (first) => {
    const order = [first, ...LOUNGE_ORDER.filter((t) => t !== first)];
    order.forEach((t, i) => push("lounge", t, zoneSpots(layout, "lounge", t), i > 0));
    // виды мест лаунжа сверх списка (если они есть в раскладке) — в самом конце
    for (const t of Object.keys(layout.zones.lounge || {})) if (!order.includes(t)) push("lounge", t, layout.zones.lounge[t], true);
  };

  const zone = req.zone || "";
  const desk = deskOfZone(zone);
  if (desk) {
    const d = layout.desks[desk];
    const sitting = SIT_POSES.includes(req.pose);
    if (d) {
      const first = sitting ? "seat" : "stand";
      const second = sitting ? "stand" : "seat";
      if (d[first]) push(zone, first, [d[first]], false);
      if (d[second]) push(zone, second, [d[second]], true);
      push(zone, "intern", layout.interns[desk] || [], true);
    }
    push("hotdesk", "hotdesk", hotdesks(layout), true);
    return out;
  }
  if (zone === "lounge") {
    loungeChain(LOUNGE_ORDER.includes(req.spot) ? req.spot : "stand");
    deskTail();
    return out;
  }
  if (zone === "render-room" && req.spot === "queue") {
    push("render-room", "queue", zoneSpots(layout, "render-room", "queue"), false);
    push("lounge", "stand", zoneSpots(layout, "lounge", "stand"), true);
    deskTail();
    return out;
  }
  if (zone === "voice-booth" || zone === "render-room" || zone === "studio-screen") {
    push(zone, req.spot, zoneSpots(layout, zone, req.spot), false);
    for (const t of Object.keys(layout.zones[zone] || {})) if (t !== req.spot && t !== "queue") push(zone, t, layout.zones[zone][t], true);
    push("render-room", "queue", zoneSpots(layout, "render-room", "queue"), true);
    push("lounge", "stand", zoneSpots(layout, "lounge", "stand"), true);
    deskTail();
    return out;
  }
  if (zone === "meeting") {
    push("meeting", "table", zoneSpots(layout, "meeting", "table"), false);
    for (const t of Object.keys(layout.zones.meeting || {})) if (t !== "table" && t !== "chair") push("meeting", t, layout.zones.meeting[t], true);
    deskTail();
    return out;
  }
  // незнакомая зона — свой стол
  deskTail();
  return out;
}

function assignment(c, req) {
  const pose = c.fallback || !req.pose ? poseForSpot(c.type, req.pose) : (c.point.pose || req.pose);
  return { key: c.key, zone: c.zone, type: c.type, point: c.point, pose, seated: isSeatedType(c.type) && pose !== "stand_idle" && pose !== "stand_point",
    wanted: wantKey(req), fallback: Boolean(c.fallback) };
}

/** Подпись желания: если она не изменилась, агент сохраняет точку. */
export function wantKey(req) {
  return `${req.zone}|${req.spot}|${req.pose}|${req.desk || ""}`;
}

export function allocateSpots(requests, layout, prev) {
  const result = new Map();
  const taken = new Set();
  const reqs = (Array.isArray(requests) ? requests : []).filter((r) => r && r.id && r.zone && r.zone !== "away");
  // очередь: по месту в очереди (n), без n — в порядке прихода (order), потом по id
  const byQueue = (a, b) => {
    const an = Number.isFinite(a.queueN) ? a.queueN : Infinity, bn = Number.isFinite(b.queueN) ? b.queueN : Infinity;
    if (an !== bn) return an - bn;
    const ao = Number.isFinite(a.order) ? a.order : Infinity, bo = Number.isFinite(b.order) ? b.order : Infinity;
    if (ao !== bo) return ao - bo;
    return String(a.id).localeCompare(String(b.id));
  };
  const queue = reqs.filter((r) => r.zone === "render-room" && r.spot === "queue").sort(byQueue);
  const others = reqs.filter((r) => !(r.zone === "render-room" && r.spot === "queue"));

  // 1. стабильность: то же желание и точка свободна — остаётся (кроме очереди: её порядок задаёт n)
  const kept = new Set();
  for (const r of others) {
    const p = prev && prev.get(r.id);
    if (!p || p.wanted !== wantKey(r) || taken.has(p.key)) continue;
    // точка ещё существует в раскладке?
    const c = candidates(r, layout).find((x) => x.key === p.key);
    if (!c) continue;
    // запасную точку тоже держим: освободилось «своё» место у соседа — не перебегаем (спокойнее на экране)
    taken.add(c.key);
    result.set(r.id, assignment(c, r));
    kept.add(r.id);
  }
  // 2. держатели замка и прочие — по порядку запросов; очередь — после всех (держатель у пульта важнее)
  for (const r of [...others.filter((x) => !kept.has(x.id)), ...queue]) {
    const c = candidates(r, layout).find((x) => !taken.has(x.key));
    if (!c) continue; // мест нет вовсе — агента не ставим (рантайм оставит его, где стоит)
    taken.add(c.key);
    result.set(r.id, assignment(c, r));
  }
  return result;
}

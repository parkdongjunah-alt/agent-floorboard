// Пути по графу проходов (layout.waypoints): кратчайший путь A*, длина и точка на пути. Чистые функции.
// Автор — рантайм (часть B), 2.12.2026.
// Работаем в плоскости пола (x, z). Вход и выход с графа — через ближайший узел (так же проверяет QA, layout_check.py:
// «к каждому месту ведёт свободный отрезок от ближайшего узла»).

const d2 = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

export function buildGraph(waypoints) {
  const nodes = new Map();
  const adj = new Map();
  const wp = waypoints || {};
  for (const [id, p] of Object.entries(wp.nodes || {})) {
    nodes.set(id, { x: p.x, z: p.z });
    adj.set(id, []);
  }
  for (const [a, b] of wp.edges || []) {
    if (!nodes.has(a) || !nodes.has(b)) continue;
    const w = d2(nodes.get(a), nodes.get(b));
    adj.get(a).push({ to: b, w });
    adj.get(b).push({ to: a, w });
  }
  return { nodes, adj };
}

export function nearestNode(graph, p) {
  let best = null, bd = Infinity;
  for (const [id, n] of graph.nodes) {
    const d = d2(n, p);
    if (d < bd) { bd = d; best = id; }
  }
  return best;
}

/** A* между узлами. Возвращает список id или null (нет пути). */
export function astar(graph, start, goal) {
  if (!graph.nodes.has(start) || !graph.nodes.has(goal)) return null;
  if (start === goal) return [start];
  const g = new Map([[start, 0]]);
  const came = new Map();
  const open = new Set([start]);
  const f = new Map([[start, d2(graph.nodes.get(start), graph.nodes.get(goal))]]);
  while (open.size) {
    let cur = null, cf = Infinity;
    for (const id of open) { const v = f.get(id); if (v < cf) { cf = v; cur = id; } }
    if (cur === goal) {
      const path = [cur];
      while (came.has(path[0])) path.unshift(came.get(path[0]));
      return path;
    }
    open.delete(cur);
    for (const { to, w } of graph.adj.get(cur)) {
      const t = g.get(cur) + w;
      if (t < (g.has(to) ? g.get(to) : Infinity)) {
        came.set(to, cur);
        g.set(to, t);
        f.set(to, t + d2(graph.nodes.get(to), graph.nodes.get(goal)));
        open.add(to);
      }
    }
  }
  return null;
}

/**
 * Путь из точки в точку: from → ближайший к from узел → … → ближайший к to узел → to.
 * Очень близко (< direct) — напрямую. Нет графа или нет пути — напрямую (лучше, чем стоять; в журнал — рантайму).
 * Возвращает {points:[{x,z}], direct:boolean}.
 */
export function findPath(graph, from, to, { direct = 0.6 } = {}) {
  const a = { x: from.x, z: from.z }, b = { x: to.x, z: to.z };
  if (d2(a, b) < direct || !graph || !graph.nodes.size) return { points: [a, b], direct: true };
  // №33: via у цели (или у места, с которого встаём) — точка подхода спереди; узел графа ищется у неё
  const va = from.via ? { x: from.via.x, z: from.via.z } : null, vb = to.via ? { x: to.via.x, z: to.via.z } : null;
  const s = nearestNode(graph, va || a), e = nearestNode(graph, vb || b);
  const ids = astar(graph, s, e);
  if (!ids) return { points: [a, b], direct: true };
  const pts = [a, ...(va ? [va] : []), ...ids.map((id) => ({ ...graph.nodes.get(id) })), ...(vb ? [vb] : []), b];
  // убрать совпадающие подряд точки
  const out = [pts[0]];
  for (const p of pts.slice(1)) if (d2(p, out[out.length - 1]) > 1e-3) out.push(p);
  if (out.length === 1) out.push({ ...b });
  return { points: out, direct: false };
}

export function pathLength(points) {
  let s = 0;
  for (let i = 1; i < points.length; i++) s += d2(points[i - 1], points[i]);
  return s;
}

/** Точка на пути на расстоянии s от начала: {x, z, heading (рад, как rotY: 0 — к +z), seg, done}. */
export function samplePath(points, s) {
  if (!points.length) return { x: 0, z: 0, heading: 0, seg: 0, done: true };
  let left = Math.max(0, s);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const len = d2(a, b);
    if (left <= len || i === points.length - 1) {
      const t = len > 0 ? Math.min(1, left / len) : 1;
      return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, heading: Math.atan2(b.x - a.x, b.z - a.z), seg: i - 1,
        done: i === points.length - 1 && left >= len };
    }
    left -= len;
  }
  const p = points[points.length - 1];
  return { x: p.x, z: p.z, heading: 0, seg: points.length - 1, done: true };
}

/** Проверка графа: связность и узлы без рёбер (для отладки и тестов раскладки). */
export function graphReport(graph) {
  const ids = [...graph.nodes.keys()];
  if (!ids.length) return { connected: false, unreachable: [], isolated: [] };
  const seen = new Set([ids[0]]);
  const stack = [ids[0]];
  while (stack.length) for (const { to } of graph.adj.get(stack.pop())) if (!seen.has(to)) { seen.add(to); stack.push(to); }
  return { connected: seen.size === ids.length, unreachable: ids.filter((i) => !seen.has(i)), isolated: ids.filter((i) => !graph.adj.get(i).length) };
}

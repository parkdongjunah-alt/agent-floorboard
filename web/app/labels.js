// Подписи над головами: раздвигаем, чтобы не наезжали друг на друга и не уходили за край окна. Чистая функция.
// Автор — рантайм (часть B), 2.12.2026. Приёмка (контракт п. 4, QA 4.3): подписи читаются, не наезжают, раздвигаются.
//
// resolveLabels(items, {viewport:[w,h], gap, maxShift, margin}) -> Map id -> {x, y, w, h, visible, shifted}
//   item = {id, ax, ay, w, h, priority?, onScreen?}
//     ax, ay — якорь на экране (точка над головой), подпись стоит над ним: левый верх = (ax - w/2, ay - h)
//     priority — выше раньше ставится и не двигается (ждёт вас > застрял > остальные)
//   Порядок: по приоритету, потом снизу вверх (ближний к камере ниже на экране — ставится первым).
//   Сдвиг — вверх (столбиком над головой), затем вбок; не влезло в maxShift — подпись прячется (visible:false),
//   а у самого человека остаётся цветная точка (её рисует слой подписей).

const overlap = (a, b, gap) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

export function resolveLabels(items, opts = {}) {
  const [vw, vh] = opts.viewport || [Infinity, Infinity];
  const gap = opts.gap ?? 4;
  const maxShift = opts.maxShift ?? 140;
  const margin = opts.margin ?? 4;
  const out = new Map();
  // 4.12 W1 (правило: ничто не закрывает доски): blockers — экранные рамки досок {x,y,w,h};
  // подпись их не перекрывает: пробуем ещё и ниже якоря (под нижний край доски), не влезло — прячется (остаётся точка).
  const blockers = (opts.blockers || []).filter((b) => b && b.w > 0 && b.h > 0);
  const placed = [];
  const list = (Array.isArray(items) ? items : []).filter((it) => it && it.id != null);
  const order = [...list].sort((a, b) => (b.priority || 0) - (a.priority || 0) || b.ay - a.ay || String(a.id).localeCompare(String(b.id)));

  for (const it of order) {
    const w = Math.max(1, it.w), h = Math.max(1, it.h);
    if (it.onScreen === false || !Number.isFinite(it.ax) || !Number.isFinite(it.ay)) {
      out.set(it.id, { x: it.ax - w / 2, y: it.ay - h, w, h, visible: false, shifted: false });
      continue;
    }
    // базовое место, прижатое к краям окна
    const clampX = (x) => Math.min(Math.max(x, margin), Math.max(margin, vw - margin - w));
    const clampY = (y) => Math.min(Math.max(y, margin), Math.max(margin, vh - margin - h));
    const base = { x: clampX(it.ax - w / 2), y: clampY(it.ay - h), w, h };
    const tries = [];
    // вверх ступеньками по высоте подписи, потом вниз (под ногами нельзя — только чуть ниже якоря), потом вбок
    for (let k = 0; k <= 6; k++) tries.push({ dx: 0, dy: -k * (h + gap) / 2 });
    for (const side of [1, -1]) for (let k = 1; k <= 3; k++) tries.push({ dx: side * k * (w / 2 + gap), dy: 0 }, { dx: side * k * (w / 2 + gap), dy: -(h + gap) });
    if (blockers.length) for (let k = 1; k <= 12; k++) tries.push({ dx: 0, dy: k * (h + gap) / 2 });
    // 4.12 W1: ступеньки вниз «перешагивают» край доски (130 px мало, 162 > maxShift) — ставим вплотную под нижний край
    // доски, что над подписью; для этой попытки предел больше (×1.7), иначе на крупном плане подпись прячется.
    for (const b of blockers) if (overlap(base, b, 0)) tries.push({ dx: 0, dy: b.y + b.h + gap - base.y, under: true });
    let done = null;
    for (const t of tries) {
      if (Math.hypot(t.dx, t.dy) > maxShift * (t.under ? 1.7 : 1)) continue;
      const r = { x: clampX(base.x + t.dx), y: clampY(base.y + t.dy), w, h };
      if (!placed.some((p) => overlap(r, p, gap)) && !blockers.some((b) => overlap(r, b, 0))) { done = { ...r, shifted: t.dx !== 0 || t.dy !== 0 }; break; }
    }
    if (done) {
      placed.push(done);
      out.set(it.id, { ...done, visible: true });
    } else {
      out.set(it.id, { ...base, visible: false, shifted: false });
    }
  }
  return out;
}

/** Плавное приближение показанного места к целевому (без дрожи при мелких переменах). */
export function easeLabel(cur, target, dt, rate = 14) {
  if (!cur) return { x: target.x, y: target.y };
  const k = 1 - Math.exp(-rate * Math.max(0, dt));
  const x = cur.x + (target.x - cur.x) * k, y = cur.y + (target.y - cur.y) * k;
  // меньше полупикселя — встать точно (без бесконечных перерисовок)
  return { x: Math.abs(target.x - x) < 0.5 ? target.x : x, y: Math.abs(target.y - y) < 0.5 ? target.y : y };
}

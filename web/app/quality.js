// Уровень графики и ограничение кадров. Чистые функции, без DOM и three.js.
// Автор — рантайм (часть B), 2.12.2026. Контракт п. 3: «высокий»/«средний» выбираются сами по замеру кадров первых ~10 с;
// ручной переключатель главнее; не больше 30 к/с.

export const FPS_CAP = 30;
export const QUALITY = Object.freeze({
  high: { pixelRatioMax: 2, bloom: true, particles: true, antialias: true, label: "высокий" },
  medium: { pixelRatioMax: 1.25, bloom: false, particles: false, antialias: false, label: "средний" },
});

/** Нужно ли рисовать кадр: прошло не меньше 1/fps (с допуском 2 мс на дрожь rAF). */
export function frameDue(nowMs, lastMs, fps = FPS_CAP) {
  if (!Number.isFinite(lastMs)) return true;
  return nowMs - lastMs >= 1000 / fps - 2;
}

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)))];

/**
 * Решение по замеру. intervals — промежутки между нарисованными кадрами (мс) за окно замера, cost — время самой отрисовки (мс).
 * Высокий держит 30 к/с: медиана промежутков ≤ 36 мс и 90-й процентиль ≤ 45 мс, и отрисовка в среднем ≤ 20 мс.
 * Иначе — средний. Мало кадров (< 60, окно было скрыто) — решения нет (null): мерить дальше.
 */
export function decideQuality({ intervals = [], cost = [], override = null, minFrames = 60, windowDone = false } = {}) {
  if (override === "high" || override === "medium") return { quality: override, reason: "вручную" };
  const iv = intervals.filter((x) => Number.isFinite(x) && x > 0 && x < 1000).sort((a, b) => a - b);
  // 3.12 W1: за полное окно замера меньше minFrames кадров — это и есть медленно (WKWebView на 2560×1600 давал 5 к/с и оставался на «высоком»)
  if (iv.length < minFrames) return windowDone ? { quality: "medium", reason: `мало кадров за окно (${iv.length})` } : { quality: null, reason: `мало кадров (${iv.length})` };
  const p50 = pct(iv, 0.5), p90 = pct(iv, 0.9);
  const c = cost.filter(Number.isFinite);
  const avgCost = c.length ? c.reduce((s, x) => s + x, 0) / c.length : 0;
  const ok = p50 <= 36 && p90 <= 45 && avgCost <= 20;
  return { quality: ok ? "high" : "medium", reason: `медиана ${p50.toFixed(1)} мс, 90% ${p90.toFixed(1)} мс, отрисовка ${avgCost.toFixed(1)} мс`, p50, p90, avgCost };
}

/** Окно замера к/с для журнала: {avg, min} по меткам времени кадров за последние windowMs. */
export function fpsStats(stamps, nowMs, windowMs = 10000) {
  const s = stamps.filter((t) => nowMs - t <= windowMs);
  if (s.length < 2) return { avg: 0, min: 0, frames: s.length };
  const avg = ((s.length - 1) * 1000) / (s[s.length - 1] - s[0]);
  // минимум — по секундам окна (сколько кадров уложилось в худшую полную секунду)
  let min = Infinity;
  const start = s[0];
  for (let t = start; t + 1000 <= s[s.length - 1] + 1; t += 1000) {
    const n = s.filter((x) => x >= t && x < t + 1000).length;
    min = Math.min(min, n);
  }
  if (!Number.isFinite(min)) min = avg;
  return { avg: Math.round(avg * 10) / 10, min: Math.round(min * 10) / 10, frames: s.length };
}

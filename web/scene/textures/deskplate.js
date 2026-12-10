// Табличка на столе: shortName, цвет агента, полоска заполнения контекста (если она есть в state).
// drawDeskPlate(ctx, model, {w, h, dpr, theme, screenMode}) — model: {shortName, color, context?:{tokens}, contextPercent?, contextLimit?}
// contextPercent главнее; иначе tokens / contextLimit (по умолчанию 200 000 — заменить, когда известен размер окна модели).
// Автор — скрам-мастер, 2.12.2026.

import { begin, roundRect, text, font, isColor } from "./common.js";

export const DEFAULT_CONTEXT_LIMIT = 200000;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function contextPercent(model) {
  if (!model || typeof model !== "object") return null;
  // null/undefined/строка — «нет данных», а не 0 %
  if (typeof model.contextPercent === "number" && Number.isFinite(model.contextPercent)) return clamp(model.contextPercent, 0, 100);
  const raw = model.context && model.context.tokens;
  if (typeof raw !== "number") return null;
  const tokens = raw;
  const limit = Number(model.contextLimit) || DEFAULT_CONTEXT_LIMIT;
  if (!Number.isFinite(tokens) || tokens < 0) return null;
  return clamp((tokens / limit) * 100, 0, 100);
}

export function drawDeskPlate(ctx, model, opts = {}) {
  const { w, h, t } = begin(ctx, { ...opts, theme: opts.theme || "paper" });
  const m = model && typeof model === "object" ? model : {};
  const color = isColor(m.color) ? m.color : t.muted;
  const r = Math.min(w, h) * 0.12;
  // корпус таблички
  ctx.fillStyle = t.panel;
  roundRect(ctx, 2, 2, w - 4, h - 4, r);
  ctx.fill();
  ctx.strokeStyle = t.line;
  ctx.lineWidth = 2;
  roundRect(ctx, 2, 2, w - 4, h - 4, r);
  ctx.stroke();
  // цветная полоса агента сверху
  ctx.fillStyle = color;
  roundRect(ctx, 2, 2, w - 4, h * 0.14, r);
  ctx.fill();
  ctx.fillRect(2, 2 + h * 0.07, w - 4, h * 0.07);

  const pct = contextPercent(m);
  // имя крупно; не помещается — уменьшаем кегль (до 40 % от исходного), и только потом обрезаем
  let nameSize = clamp(h * (pct === null ? 0.56 : 0.42), 10, 200); // QA-38 (4.12): крупнее, почти на всю высоту
  const name = String(m.shortName || m.name || "—");
  const minSize = Math.max(8, nameSize * 0.4);
  ctx.font = font(nameSize, 800);
  while (nameSize > minSize && ctx.measureText(name).width > w * 0.88) {
    nameSize -= 1;
    ctx.font = font(nameSize, 800);
  }
  const nameY = pct === null ? h * 0.77 : h * 0.6;
  // QA-38 (3.12): на столе табличка светлая и освещена — текст почти чёрный, иначе «W1» еле читается
  text(ctx, name, w / 2, nameY, w * 0.88, { size: nameSize, weight: 800, color: opts.theme === "paper" || !opts.theme ? "#101418" : t.text, align: "center" });

  if (pct !== null) {
    const bx = w * 0.08, bw = w * 0.84, by = h * 0.72, bh = Math.max(4, h * 0.08);
    ctx.fillStyle = t.bg2;
    roundRect(ctx, bx, by, bw, bh, bh / 2);
    ctx.fill();
    ctx.fillStyle = pct >= 95 ? t.accentRed : pct >= 85 ? t.accentAmber : color;
    roundRect(ctx, bx, by, Math.max(bh, (bw * pct) / 100), bh, bh / 2);
    ctx.fill();
    text(ctx, `контекст ${Math.round(pct)}%`, w / 2, by + bh + h * 0.12, w * 0.9, { size: clamp(h * 0.11, 8, 44), weight: 600, color: opts.theme === "paper" || !opts.theme ? "#2a3038" : t.muted, align: "center" });
  }
}

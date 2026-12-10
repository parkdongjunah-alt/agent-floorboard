import { offsetMs } from "../../data/locale.js";
// Общие помощники 2D-текстур офиса: тема, шрифт, обрезка и перенос текста, скруглённые прямоугольники.
// Чистые функции поверх CanvasRenderingContext2D. Без ввода-вывода, без внешних шрифтов и картинок.
// Автор — скрам-мастер, 2.12.2026.

export const FONT_STACK = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", Helvetica, Arial, sans-serif';
export const ELLIPSIS = "…";

// Две темы: тёмное стекло (экраны, табло) и светлая бумага (доски, таблички).
export const THEMES = Object.freeze({
  glass: Object.freeze({
    bg: "#121821", bg2: "#1A2230", panel: "rgba(255,255,255,0.06)", line: "rgba(255,255,255,0.14)",
    text: "#EEF2F7", muted: "#9AA6B4", faint: "#5F6B7A", accentRed: "#FF6B5E", accentAmber: "#F5B83D",
    accentGreen: "#5BD38A", today: "rgba(91,158,255,0.18)", placeholder: "rgba(255,255,255,0.16)",
  }),
  paper: Object.freeze({
    bg: "#F6F4EF", bg2: "#ECE8DF", panel: "#FFFFFF", line: "#DAD5CA",
    text: "#1E2630", muted: "#5D6773", faint: "#9AA1AA", accentRed: "#D2483B", accentAmber: "#C98A12",
    accentGreen: "#2E8B57", today: "rgba(45,125,210,0.12)", placeholder: "#E3DED3",
  }),
});

export function themeOf(name) {
  return THEMES[name] || THEMES.glass;
}

export function font(size, weight = 400) {
  return `${weight} ${Math.round(size)}px ${FONT_STACK}`;
}

const str = (x) => (typeof x === "string" ? x : x == null ? "" : String(x));

/** Подготовить холст: масштаб под dpr, очистка, фон. Возвращает {w, h, t} в логических пикселях. */
export function begin(ctx, opts = {}) {
  const w = Math.max(1, Number(opts.w) || 512);
  const h = Math.max(1, Number(opts.h) || 512);
  const dpr = Math.max(1, Number(opts.dpr) || 1);
  const t = themeOf(opts.theme);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = t.bg;
  ctx.fillRect(0, 0, w, h);
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  return { w, h, t };
}

export function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + rr, y, rr);
  ctx.closePath();
}

/** Строка, обрезанная по ширине с «…». Шрифт должен быть уже выставлен в ctx.font. */
export function fitText(ctx, text, maxWidth) {
  const s = str(text).replace(/\s+/g, " ").trim();
  if (maxWidth <= 0 || !s) return "";
  if (ctx.measureText(s).width <= maxWidth) return s;
  const chars = Array.from(s);
  let lo = 0, hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const cand = chars.slice(0, mid).join("").trimEnd() + ELLIPSIS;
    if (ctx.measureText(cand).width <= maxWidth) lo = mid; else hi = mid - 1;
  }
  return lo > 0 ? chars.slice(0, lo).join("").trimEnd() + ELLIPSIS : (ctx.measureText(ELLIPSIS).width <= maxWidth ? ELLIPSIS : "");
}

/** Перенос по словам в не больше maxLines строк; если не влезло — последняя строка обрезается «…». Длинное слово режется. */
export function wrapText(ctx, text, maxWidth, maxLines = 2) {
  const m = (x) => ctx.measureText(x).width;
  const words = str(text).replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const lines = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (m(next) <= maxWidth) { cur = next; continue; }
    if (cur) lines.push(cur);
    if (m(w) <= maxWidth) { cur = w; continue; }
    let piece = "";
    for (const ch of Array.from(w)) {
      if (m(piece + ch) <= maxWidth) piece += ch;
      else { if (piece) lines.push(piece); piece = ch; }
    }
    cur = piece;
  }
  if (cur) lines.push(cur);
  const max = Math.max(1, maxLines | 0);
  if (lines.length <= max) return lines;
  const head = lines.slice(0, max - 1);
  let last = fitText(ctx, lines.slice(max - 1).join(" "), maxWidth);
  if (!last.endsWith(ELLIPSIS)) last = fitText(ctx, `${last}${ELLIPSIS}`, maxWidth);
  return [...head, last];
}

/** Текст в одну строку: шрифт, цвет, обрезка по ширине. Возвращает нарисованную строку. */
export function text(ctx, s, x, y, maxWidth, { size = 16, weight = 400, color = "#000", align = "left" } = {}) {
  ctx.font = font(size, weight);
  ctx.fillStyle = color;
  ctx.textAlign = align;
  const out = fitText(ctx, s, maxWidth);
  if (out) ctx.fillText(out, x, y);
  ctx.textAlign = "left";
  return out;
}

/** Плашка-заглушка вместо текста в режиме «показать экран». */
export function placeholder(ctx, x, y, w, h, t) {
  ctx.fillStyle = t.placeholder;
  roundRect(ctx, x, y, Math.max(0, w), Math.max(0, h), Math.min(6, h / 2));
  ctx.fill();
}

const p2 = (n) => String(n).padStart(2, "0");

/** Части даты по местному времени (web/data/locale.js). */
export function localTime(iso) {
  const t = typeof iso === "number" ? iso : Date.parse(str(iso));
  if (Number.isNaN(t)) return null;
  const d = new Date(t + offsetMs(t));
  return { date: `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`, day: d.getUTCDate(),
    month: d.getUTCMonth() + 1, wd: d.getUTCDay(), hhmm: `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}` };
}

export const WEEKDAYS = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];

export function isColor(c) {
  return typeof c === "string" && /^#[0-9A-Fa-f]{6}$/.test(c);
}

/** Цвет, заметный на фоне темы: слишком тёмный на тёмном стекле осветляется (смесь с белым), остальное — как есть. */
export function visibleOn(color, t) {
  if (!isColor(color)) return color;
  const n = parseInt(color.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  if (t !== THEMES.glass || lum >= 0.3) return color;
  const k = 0.45;
  const mix = (c) => Math.round(c + (255 - c) * k).toString(16).padStart(2, "0");
  return `#${mix(r)}${mix(g)}${mix(b)}`.toUpperCase();
}


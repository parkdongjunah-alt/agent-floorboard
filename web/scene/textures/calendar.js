// Стена у менеджера: неделя выходов по каналам из office-feed.json (releases).
// drawCalendar(ctx, model, {w, h, dpr, theme, screenMode}) — model: лента (или {releases, now, generated_at}).
// Конфликты (flags) — красная рамка и «!». Channel Gamma — строка «на паузе».
// Автор — скрам-мастер, 2.12.2026.

import { begin, roundRect, text, localTime, WEEKDAYS, isColor } from "./common.js";

export const CAL_CHANNELS = Object.freeze([
  { id: "Channel Alpha", label: "Channel Alpha" },
  { id: "Channel Beta", label: "Channel Beta" },
  { id: "Channel Gamma", label: "Channel Gamma", frozen: true },
]);
const FORMAT_COLOR = { W2: "#E07B39", W3: "#3C9D5D", W1: "#3E6A9E" }; // W1 светлее Navy — читается на тёмном стекле

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const arr = (x) => (Array.isArray(x) ? x : []);
const isObj = (x) => Boolean(x) && typeof x === "object" && !Array.isArray(x);

export function drawCalendar(ctx, model, opts = {}) {
  const { w, h, t } = begin(ctx, opts);
  const m = isObj(model) ? model : {};
  const screen = Boolean(opts.screenMode || m.screenMode);
  const rel = isObj(m.releases) ? m.releases : {};
  const nowP = localTime(m.now || m.generated_at || (opts.now ?? null));
  const P = clamp(w * 0.02, 14, 40);
  const H1 = clamp(w * 0.024, 18, 44);

  // семь дней начиная с сегодняшнего (по местному времени)
  const baseMs = nowP ? Date.parse(`${nowP.date}T00:00:00Z`) : NaN;
  const days = Number.isNaN(baseMs) ? [] : Array.from({ length: 7 }, (_, i) => {
    const d = new Date(baseMs + i * 86400000);
    return { date: d.toISOString().slice(0, 10), label: `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()}.${String(d.getUTCMonth() + 1).padStart(2, "0")}` };
  });

  const range = days.length ? `${days[0].label.split(" ")[1]}–${days[6].label.split(" ")[1]}` : "нет даты";
  text(ctx, "Выходы на неделю", P, P + H1, w * 0.6, { size: H1, weight: 700, color: t.text });
  text(ctx, range, w - P, P + H1, w * 0.3, { size: H1 * 0.6, color: t.muted, align: "right" });

  const top = P + H1 * 1.7;
  const labelW = clamp(w * 0.13, 90, 220);
  const gridX = P + labelW;
  const cellW = (w - gridX - P) / 7;
  const TS = clamp(cellW * 0.11, 11, 22);
  const headH = TS * 2.2;
  const rows = CAL_CHANNELS;
  const rowH = (h - top - headH - P) / rows.length;

  // шапка дней
  days.forEach((d, i) => {
    const x = gridX + i * cellW;
    if (i === 0) { ctx.fillStyle = t.today; roundRect(ctx, x + 2, top, cellW - 4, h - top - P, TS * 0.5); ctx.fill(); }
    text(ctx, i === 0 ? `сегодня ${d.label.split(" ")[1]}` : d.label, x + cellW / 2, top + TS * 1.4, cellW - 8, { size: TS * 0.95, weight: i === 0 ? 700 : 500, color: i === 0 ? t.text : t.muted, align: "center" });
  });
  if (!days.length) text(ctx, "Нет данных ленты", w / 2, h / 2, w - 2 * P, { size: H1 * 0.8, color: t.faint, align: "center" });

  // все выходы недели без повторов
  const seen = new Set();
  const items = arr(rel.week).concat(arr(rel.conflicts)).filter(isObj).filter((r) => {
    const k = `${r.channel}|${r.at}|${r.number}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  rows.forEach((row, ri) => {
    const y = top + headH + ri * rowH;
    ctx.strokeStyle = t.line;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(P, y); ctx.lineTo(w - P, y); ctx.stroke();
    if (rowH >= TS * 1.8) text(ctx, row.label, P, y + TS * 1.6, labelW - TS, { size: TS * 1.1, weight: 700, color: row.frozen ? t.faint : t.text });
    if (row.frozen && rowH >= TS * 3.4) text(ctx, "на паузе", P, y + TS * 3, labelW - TS, { size: TS * 0.85, color: t.faint });

    days.forEach((d, di) => {
      const cx = gridX + di * cellW + 4, cw = cellW - 8;
      const cellItems = items.filter((r) => r.channel === row.id && localTime(r.at) && localTime(r.at).date === d.date)
        .sort((a, b) => String(a.at).localeCompare(String(b.at)));
      const chipH = TS * (screen ? 1.8 : 3.1);
      const fit = Math.max(0, Math.floor((rowH - TS) / (chipH + 4)));
      const shown = cellItems.slice(0, cellItems.length > fit ? Math.max(0, fit - 1) : fit);
      shown.forEach((r, k) => {
        const yy = y + TS * 0.6 + k * (chipH + 4);
        const bad = arr(r.flags).length > 0;
        ctx.fillStyle = t.panel;
        roundRect(ctx, cx, yy, cw, chipH, TS * 0.4);
        ctx.fill();
        ctx.fillStyle = FORMAT_COLOR[r.format] || (isColor(r.color) ? r.color : t.muted);
        roundRect(ctx, cx, yy, TS * 0.3, chipH, TS * 0.15);
        ctx.fill();
        if (bad) {
          ctx.strokeStyle = t.accentRed; ctx.lineWidth = 2;
          roundRect(ctx, cx + 1, yy + 1, cw - 2, chipH - 2, TS * 0.4); ctx.stroke();
        }
        const tx = cx + TS * 0.3 + TS * 0.5;
        const tw = cw - (tx - cx) - TS * (bad ? 1.6 : 0.4); // место под «!» справа, чтобы его не съела обрезка
        if (bad) text(ctx, "!", cx + cw - TS * 0.5, yy + TS * 1.25, TS, { size: TS * 1.1, weight: 900, color: t.accentRed, align: "right" });
        // формат пишем только там, где в строке канала их несколько (Channel Alpha: W2 и W3); у W1 и Channel Gamma он лишний
        const fmt = row.id === "Channel Alpha" && r.format ? ` ${r.format}` : "";
        const head = `${localTime(r.at).hhmm}${fmt}${r.number ? " " + r.number : ""}`;
        text(ctx, head, tx, yy + TS * 1.25, tw, { size: TS * 0.9, weight: 700, color: bad ? t.accentRed : t.text });
        if (!screen) text(ctx, r.title || "", tx, yy + TS * 2.55, tw, { size: TS * 0.9, color: t.muted });
      });
      if (cellItems.length > shown.length) {
        text(ctx, `+${cellItems.length - shown.length}`, cx + cw / 2, y + TS * 0.6 + shown.length * (chipH + 4) + TS * 1.1, cw, { size: TS * 0.9, color: t.muted, align: "center" });
      }
    });
  });
}

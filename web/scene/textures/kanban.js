// Доска задач в переговорной: 4 колонки из buildBoardModel (web/ui/boardmodel.js).
// drawKanban(ctx, model, {w, h, dpr, theme: "glass"|"paper", screenMode, names?: {ownerId: shortName}}) — чистая функция на Canvas 2D.
// Автор — скрам-мастер, 2.12.2026.

import { begin, roundRect, text, wrapText, font, placeholder, localTime, isColor, visibleOn } from "./common.js";

const EMPTY = { hot: "Ничего не горит", today: "Сегодня тихо", week: "На неделе пусто", waiting: "Никто ничего не ждёт" };
const TITLES = { hot: "Горит", today: "Сегодня", week: "На неделе", waiting: "Ждёт вас" };
const ORDER = ["hot", "today", "week", "waiting"];

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const arr = (x) => (Array.isArray(x) ? x : []);

export function drawKanban(ctx, model, opts = {}) {
  const { w, h, t } = begin(ctx, opts);
  const screen = Boolean(opts.screenMode || (model && model.screenMode));
  const cols = arr(model && model.columns);
  const P = clamp(w * 0.022, 14, 40);
  const H1 = clamp(w * 0.026, 20, 46);

  // шапка
  text(ctx, "Доска задач", P, P + H1, w * 0.6, { size: H1, weight: 700, color: t.text });
  const now = localTime(model && model.now);
  if (now) text(ctx, `обновлено ${now.hhmm}`, w - P, P + H1, w * 0.3, { size: H1 * 0.55, color: t.muted, align: "right" });
  // строка встречи (переговорная): «Ретро · ответили 3 из 4 · срок 11:00», после срока — «нет ответа: W1» красным
  const mt = model && model.meeting;
  if (mt && (mt.text || mt.alert)) {
    const mx = P + w * 0.24, mw = w * 0.42;
    // «нет ответа» — первым: при обрезке «…» теряется менее важный хвост, а не красная часть
    const line = mt.alert ? `${mt.alert} · ${mt.text}` : mt.text;
    text(ctx, line, mx, P + H1, mw, { size: H1 * 0.55, weight: mt.alert ? 700 : 500, color: mt.alert ? t.accentRed : t.text });
  }

  const G = P * 0.6;
  const top = P + H1 * 1.7;
  const colW = (w - 2 * P - 3 * G) / 4;
  const TS = clamp(colW * 0.062, 12, 24);           // текст карточки
  const pad = TS * 0.7;
  const cardH = Math.round(pad * 2 + TS * 1.25 * 2 + TS * 0.85 * 1.5);
  const headH = TS * 2.4;
  const moreH = TS * 1.8;

  ORDER.forEach((id, ci) => {
    const col = cols.find((c) => c && c.id === id) || { id, title: TITLES[id], total: 0, more: 0, cards: [] };
    const x = P + ci * (colW + G);
    // фон колонки
    ctx.fillStyle = t.bg2;
    roundRect(ctx, x, top, colW, h - top - P, TS * 0.8);
    ctx.fill();
    // заголовок колонки
    const qa = id === "hot" ? t.accentRed : id === "waiting" ? t.accentAmber : t.text;
    text(ctx, col.title || TITLES[id], x + pad, top + TS * 1.6, colW - pad * 2 - TS * 2.5, { size: TS * 1.15, weight: 700, color: qa });
    text(ctx, String(Number(col.total) || 0), x + colW - pad, top + TS * 1.6, TS * 2.5, { size: TS * 1.15, weight: 600, color: t.muted, align: "right" });

    const cards = arr(col.cards).filter((c) => c && typeof c === "object");
    const areaTop = top + headH;
    const areaH = h - P - areaTop - moreH;
    const fit = Math.max(0, Math.floor((areaH + G * 0.6) / (cardH + G * 0.6)));
    const shown = cards.slice(0, fit);
    const more = (Number(col.more) || 0) + (cards.length - shown.length);

    if (!cards.length) {
      text(ctx, EMPTY[id], x + colW / 2, areaTop + areaH * 0.35, colW - pad * 2, { size: TS, color: t.faint, align: "center" });
    }
    shown.forEach((c, i) => {
      const y = areaTop + i * (cardH + G * 0.6);
      const cx = x + pad * 0.6, cw = colW - pad * 1.2;
      ctx.fillStyle = t.panel;
      roundRect(ctx, cx, y, cw, cardH, TS * 0.6);
      ctx.fill();
      if (c.severity && c.severity !== "normal" && isColor(c.accent)) {
        ctx.strokeStyle = c.accent;
        ctx.lineWidth = 2;
        roundRect(ctx, cx + 1, y + 1, cw - 2, cardH - 2, TS * 0.6);
        ctx.stroke();
      }
      ctx.fillStyle = isColor(c.color) ? visibleOn(c.color, t) : t.muted;
      roundRect(ctx, cx, y, TS * 0.35, cardH, TS * 0.18);
      ctx.fill();
      const tx = cx + TS * 0.35 + pad * 0.8, tw = cw - (tx - cx) - pad * 0.8;
      if (screen) {
        placeholder(ctx, tx, y + pad, tw * 0.9, TS * 0.9, t);
        placeholder(ctx, tx, y + pad + TS * 1.25, tw * 0.6, TS * 0.9, t);
      } else {
        ctx.font = font(TS, 600);
        ctx.fillStyle = t.text;
        wrapText(ctx, c.text, tw, 2).forEach((ln, li) => ctx.fillText(ln, tx, y + pad + TS + li * TS * 1.25));
      }
      const fy = y + cardH - pad;
      const late = /^просрочено/.test(String(c.deadlineLabel || ""));
      // подпись владельца: короткое имя из opts.names[ownerId] (shortName из team.json), иначе часть до «→ ; ( ,»
      const owner = (opts.names && c.ownerId && opts.names[c.ownerId]) || String(c.owner || "").split(/→|;|\(|,/)[0].trim();
      text(ctx, owner, tx, fy, tw * 0.45, { size: TS * 0.85, color: t.muted });
      text(ctx, String(c.deadlineLabel || ""), tx + tw, fy, tw * 0.55, { size: TS * 0.85, weight: late ? 700 : 400, color: late ? t.accentRed : t.muted, align: "right" });
    });
    if (more > 0) text(ctx, `+ ещё ${more}`, x + colW / 2, h - P - moreH * 0.35, colW - pad * 2, { size: TS * 0.9, color: t.muted, align: "center" });
  });
}

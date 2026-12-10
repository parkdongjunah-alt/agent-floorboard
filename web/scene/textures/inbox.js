// Большой экран «Ждёт вас»: вопросы к пользователю дословно, кто ждёт, срок. Пусто — «Никто ничего не ждёт».
// drawInboxScreen(ctx, model, {w, h, dpr, theme, screenMode}) — model: {items, now} или массив вопросов.
// inboxModel(state, feed) — готовит model из state.inbox / ленты (тот же список, что в меню).
// Автор — скрам-мастер, 2.12.2026.

import { begin, roundRect, text, wrapText, font, placeholder } from "./common.js";
import { waitingList, ddmm, displayQuestion } from "../../ui/traymenu.js";

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const arr = (x) => (Array.isArray(x) ? x : []);

export function inboxModel(state, feed) {
  const list = waitingList(state, feed);
  const now = (state && (state.now || state.generatedAt)) || (feed && feed.generated_at) || null;
  return {
    available: list !== null,
    now,
    items: (list || []).map((q) => ({ label: q.label || q.id || "?", question: displayQuestion(q.question),
      owner: q.owner || (q.agentIds && q.agentIds[0]) || "", deadline: q.deadline || null, kind: q.kind === "agenda" ? "agenda" : "question" })),
  };
}

export function drawInboxScreen(ctx, model, opts = {}) {
  const { w, h, t } = begin(ctx, opts);
  const m = Array.isArray(model) ? { items: model } : (model && typeof model === "object" ? model : {});
  const screen = Boolean(opts.screenMode || m.screenMode);
  const items = arr(m.items).filter((q) => q && typeof q === "object");
  const P = clamp(w * 0.035, 16, 64);
  const H1 = clamp(w * 0.045, 22, 72);
  const TS = clamp(w * 0.027, 13, 40);

  text(ctx, "Ждёт вас", P, P + H1, w * 0.6, { size: H1, weight: 800, color: items.length ? t.accentAmber : t.text });
  if (items.length) text(ctx, String(items.length), w - P, P + H1, w * 0.3, { size: H1, weight: 800, color: t.accentAmber, align: "right" });

  if (m.available === false) {
    text(ctx, "Нет данных от сборщика", w / 2, h / 2, w - 2 * P, { size: TS * 1.1, color: t.faint, align: "center" });
    return;
  }
  if (!items.length) {
    text(ctx, "Никто ничего не ждёт", w / 2, h / 2, w - 2 * P, { size: TS * 1.4, weight: 600, color: t.muted, align: "center" });
    text(ctx, "можно выдохнуть", w / 2, h / 2 + TS * 1.8, w - 2 * P, { size: TS * 0.9, color: t.faint, align: "center" });
    return;
  }

  const top = P + H1 * 1.6;
  const lineH = TS * 1.3;
  const blockPad = TS * 0.6;
  const metaH = TS * 1.2;
  const gap = TS * 0.5;
  const moreH = TS * 1.6;
  const badgeW = TS * 3;
  const tx = P + blockPad * 2 + badgeW, tw = w - P - blockPad - tx;

  // высота блока — по числу строк вопроса (до 3), блоки идут, пока помещаются
  ctx.font = font(TS, 600);
  const blocks = items.map((q) => {
    const lines = screen ? ["", ""] : wrapText(ctx, q.question, tw, 3);
    return { q, lines, h: blockPad * 2 + Math.max(1, lines.length) * lineH + metaH };
  });
  const bottom = h - P - moreH;
  let y = top;
  const shown = [];
  for (const b of blocks) {
    const reserve = shown.length + 1 < blocks.length ? 0 : moreH; // последнему блоку место «ещё» не нужно
    if (y + b.h > bottom + reserve) break;
    shown.push({ ...b, y });
    y += b.h + gap;
  }
  if (!shown.length) {
    // экран слишком мал для карточек — только число, честно
    if (h - top - P >= TS) text(ctx, `${items.length} — откройте меню офиса`, w / 2, Math.min(h - P, top + TS * 1.2), w - 2 * P, { size: TS, weight: 600, color: t.text, align: "center" });
    return;
  }

  for (const { q, lines, h: bh, y: by } of shown) {
    ctx.fillStyle = t.panel;
    roundRect(ctx, P, by, w - 2 * P, bh, TS * 0.6);
    ctx.fill();
    const agenda = q.kind === "agenda";
    ctx.fillStyle = agenda ? t.muted : t.accentAmber;
    roundRect(ctx, P + blockPad, by + blockPad, badgeW, TS * 1.5, TS * 0.75);
    ctx.fill();
    text(ctx, String(q.label || "?"), P + blockPad + badgeW / 2, by + blockPad + TS * 1.1, badgeW - 6, { size: TS * 0.9, weight: 800, color: "#1B1F24", align: "center" });
    if (screen) {
      placeholder(ctx, tx, by + blockPad + TS * 0.2, tw * 0.95, TS, t);
      placeholder(ctx, tx, by + blockPad + lineH + TS * 0.2, tw * 0.7, TS, t);
    } else {
      ctx.font = font(TS, 600);
      ctx.fillStyle = t.text;
      lines.forEach((ln, li) => ctx.fillText(ln, tx, by + blockPad + TS + li * lineH));
    }
    const meta = agenda
      ? [`повестка · ответ — на встрече${q.deadline ? " " + ddmm(q.deadline) : ""}`]
      : [`ждёт: ${q.owner || "—"}`].concat(q.deadline ? [`срок ${ddmm(q.deadline)}`] : []);
    text(ctx, meta.join(" · "), tx, by + bh - blockPad, tw, { size: TS * 0.8, color: t.muted });
  }
  if (items.length > shown.length) {
    text(ctx, `+ ещё ${items.length - shown.length} — в меню офиса`, w / 2, h - P, w - 2 * P, { size: TS * 0.85, color: t.muted, align: "center" });
  }
}


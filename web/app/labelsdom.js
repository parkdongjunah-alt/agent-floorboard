// Слой подписей над головами (HTML поверх холста, как 05_overview_ui.png): точка цвета канала + короткое имя, пузырь задачи,
// значки «?», «застрял», Zzz, очередь. Элементы создаются один раз на человека и не пересоздаются при обновлении данных (QA 4.4).
// Раздвигание — resolveLabels (labels.js). Режим «показать экран» прячет тексты задач. Рантайм (часть B), 2.12.2026.
import { resolveLabels, easeLabel } from "./labels.js";

/** Метка загрузки над головой: {pct, paused} → текст и класс цвета (<30 спокойный, 30–70 жёлтый, >70 красный). */
export function loadText(load, mac = false) {
  if (!load || typeof load !== "object") return { text: "", cls: "" };
  if (load.paused) return { text: "пауза", cls: "paused" };
  // ждёт Mac (очередь heavy): это время в процент не входит — показываем отдельным цветом
  if (mac) { const q = Number(load.pct); return { text: (Number.isFinite(q) ? Math.round(q) + "% · " : "") + "Mac", cls: "mac" }; }
  const p = Number(load.pct);
  if (!Number.isFinite(p)) return { text: "", cls: "" };
  const v = Math.max(0, Math.min(100, Math.round(p)));
  return { text: v + "%", cls: v > 70 ? "hot" : v >= 30 ? "warm" : "calm" };
}

const PRIORITY = { waiting_user: 3, stuck: 2, working: 1, idle: 0, offline: -1 };

export class LabelLayer {
  constructor(root, { onClick } = {}) {
    this.root = root;
    this.items = new Map();
    this.onClick = onClick;
    this.screenMode = false;
    this.last = new Map(); // id -> итоговый прямоугольник (для трассы и снимков)
  }

  _make(id) {
    const el = document.createElement("div");
    el.className = "lbl";
    el.innerHTML = '<div class="bubble"></div><div class="name"><span class="dot"></span><span class="nm"></span><span class="load"></span><span class="badge"></span></div><div class="stem"></div>';
    el.addEventListener("click", (e) => { e.stopPropagation(); if (this.onClick) this.onClick(id, false); });
    el.addEventListener("dblclick", (e) => { e.stopPropagation(); if (this.onClick) this.onClick(id, true); });
    this.root.appendChild(el);
    // выноска: тонкая линия от подписи к человеку, когда подпись отодвинута (как штрих на 05_overview_ui.png)
    const lead = document.createElement("div");
    lead.className = "lead hidden";
    this.root.insertBefore(lead, this.root.firstChild);
    const it = { id, el, lead, bubble: el.querySelector(".bubble"), nm: el.querySelector(".nm"), dot: el.querySelector(".dot"), badge: el.querySelector(".badge"), load: el.querySelector(".load"),
      key: "", w: 0, h: 0, dirty: true, shown: null, cls: "" };
    this.items.set(id, it);
    return it;
  }

  /** Данные подписи: {id, name, color, bubble, badge, state, selected}. Меняет DOM, только если что-то изменилось. */
  set(id, d) {
    const it = this.items.get(id) || this._make(id);
    const bubble = this.screenMode ? "" : d.bubble || "";
    const badge = d.badge ? (d.badge.type === "queue" && this.screenMode ? "…" : d.badge.text || "") : "";
    const ld = loadText(d.load, Boolean(d.mac));
    const key = JSON.stringify([ld.text, ld.cls, d.intern ? 1 : 0, d.name, d.color, bubble, badge, d.badge && d.badge.color, d.state, d.selected, this.screenMode]);
    it.state = d.state;
    it.priority = PRIORITY[d.state] ?? 0;
    if (key === it.key) return;
    it.key = key;
    it.nm.textContent = d.name;
    it.load.textContent = ld.text;
    it.load.className = "load" + (ld.cls ? " " + ld.cls : "");
    it.dot.style.background = d.color || "#7f8c8d";
    it.bubble.textContent = bubble;
    it.bubble.className = "bubble" + (d.badge && d.badge.type === "question" ? " ask" : d.badge && d.badge.type === "stuck" ? " stuck" : d.badge && d.badge.type === "zzz" ? " zzz" : "");
    if (d.badge && d.badge.type === "question" && bubble) it.bubble.textContent = `? ${bubble}`;
    if (d.badge && d.badge.type === "zzz" && !this.screenMode) it.bubble.textContent = bubble ? `Zzz · ${bubble}` : "Zzz · отдыхает";
    it.badge.textContent = d.badge && d.badge.type !== "zzz" ? badge : "";
    it.badge.style.background = d.badge ? d.badge.color : "";
    it.el.classList.toggle("ask", d.state === "waiting_user");
    it.el.classList.toggle("sel", Boolean(d.selected));
    it.el.classList.toggle("intern", Boolean(d.intern)); // QA-37: метка «стажёр» мельче и бледнее
    it.dirty = true;
  }

  remove(id) {
    const it = this.items.get(id);
    if (!it) return;
    it.el.remove();
    if (it.lead) it.lead.remove();
    this.items.delete(id);
    this.last.delete(id);
  }

  setScreenMode(on) {
    if (this.screenMode === on) return;
    this.screenMode = on;
    for (const it of this.items.values()) it.key = ""; // перерисовать тексты при следующем set
  }

  /** Кадр: anchors — Map id -> {x, y, onScreen, visible}. Раздвигает и ставит подписи. */
  layout(anchors, vw, vh, dt, blockers) {
    const req = [];
    for (const [id, it] of this.items) {
      const a = anchors.get(id);
      if (!a || !a.visible) { this._hide(it); continue; }
      if (it.dirty) { it.w = it.el.offsetWidth; it.h = it.el.offsetHeight; it.dirty = false; }
      req.push({ id, ax: a.x, ay: a.y, w: it.w, h: it.h, priority: it.priority, onScreen: a.onScreen });
    }
    const res = resolveLabels(req, { viewport: [vw, vh], gap: 3, maxShift: 150, blockers });
    for (const [id, r] of res) {
      const it = this.items.get(id);
      if (!r.visible) { this._hide(it); this.last.set(id, { ...r, visible: false }); continue; }
      it.shown = easeLabel(it.shown, r, dt);
      const x = Math.round(it.shown.x), y = Math.round(it.shown.y);
      const tr = `translate3d(${x}px, ${y}px, 0)`;
      if (it.tr !== tr) { it.el.style.transform = tr; it.tr = tr; }
      if (it.hidden !== false) { it.el.classList.remove("hidden"); it.hidden = false; }
      this.last.set(id, { x, y, w: it.w, h: it.h, visible: true });
      this._lead(it, x + it.w / 2, y + it.h, anchors.get(id));
    }
  }

  /** Выноска от низа подписи (x0, y0) к якорю над головой; короче 14 px — не нужна, хватает штриха .stem. */
  _lead(it, x0, y0, a) {
    const dx = a ? a.x - x0 : 0, dy = a ? a.y - y0 : 0;
    const len = Math.hypot(dx, dy);
    const show = Boolean(a) && len > 14;
    if (show) {
      const tr = `translate3d(${Math.round(x0)}px, ${Math.round(y0)}px, 0) rotate(${Math.atan2(dy, dx)}rad)`;
      const wpx = `${Math.round(len)}px`;
      if (it.leadTr !== tr) { it.lead.style.transform = tr; it.leadTr = tr; }
      if (it.leadW !== wpx) { it.lead.style.width = wpx; it.leadW = wpx; }
    }
    if (it.leadShown !== show) { it.lead.classList.toggle("hidden", !show); it.leadShown = show; }
  }

  _hide(it) {
    if (it.lead && it.leadShown !== false) { it.lead.classList.add("hidden"); it.leadShown = false; }
    if (it.hidden !== true) { it.el.classList.add("hidden"); it.hidden = true; }
    this.last.set(it.id, { x: 0, y: 0, w: it.w, h: it.h, visible: false });
  }

  /** Для снимка холста: что нарисовано (прямоугольники + тексты). */
  snapshot() {
    const out = [];
    for (const [id, it] of this.items) {
      const r = this.last.get(id);
      if (!r || !r.visible) continue;
      out.push({ id, ...r, name: it.nm.textContent, bubble: it.bubble.textContent, bubbleClass: it.bubble.className,
        badge: it.badge.textContent, badgeColor: it.badge.style.background, color: it.dot.style.background });
    }
    return out;
  }
}

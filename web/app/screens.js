// Экраны и таблички из живых данных: доска задач, «Ждёт вас», календарь выходов, таблички на столах.
// Рисуют функции скрама (web/scene/textures); здесь — только холсты, текстуры на мешах и «перерисовка только при изменении».
// Рантайм (часть B), 2.12.2026.
import * as THREE from "three";
import { drawKanban, drawCalendar, drawInboxScreen, drawDeskPlate, inboxModel } from "../scene/textures/index.js";
import { buildBoardModel } from "../ui/boardmodel.js";
import { meetingsModel, drawMeetings } from "./meetingsboard.js";

/** Лента скрама из state.registry — те же поля, что в office-feed.json (как trayInputs на сервере). */
export function feedFromState(state) {
  const reg = state && state.registry;
  if (!reg || typeof reg !== "object" || !reg.available) return null;
  return { generated_at: reg.generatedAt || null, waiting_for_user: reg.waiting || [], blockers: reg.blockers || [], alerts: reg.alerts || [],
    actions: reg.actions || [], releases: reg.releases || {}, decisions: reg.decisions || [], meetings: reg.meetings || [] };
}

export class Screens {
  constructor(renderer) {
    this.aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    this.slots = new Map(); // ключ → {mesh, canvas, ctx, tex, key, w, h}
  }

  /** Привязать холст к мешу (по имени из layout.screens или табличке стола). */
  bind(key, mesh, { w, h, lit = false, flipY } = {}) {
    if (!mesh) return;
    // QA-36: UV мешей из glTF идут сверху вниз — холст без переворота; у PlaneGeometry (заглушки) — как в three по умолчанию
    if (flipY === undefined) flipY = Boolean(mesh.geometry && mesh.geometry.type === "PlaneGeometry");
    const canvas = document.createElement("canvas");
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext("2d");
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.aniso;
    tex.flipY = flipY;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    const mat = lit
      ? new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7, metalness: 0 })
      : new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(0.8, 0.8, 0.8), toneMapped: false });
    if (mesh.material && mesh.material.side !== undefined) mat.side = mesh.material.side;
    mesh.material = mat;
    this.slots.set(key, { mesh, canvas, ctx, tex, key: "", w, h });
  }

  /** Таблички столов, за которыми сейчас никого из команды: подпись места («QA офиса», «в отпуске»). */
  initPlates(labels) {
    for (const [key, s] of this.slots) {
      if (!key.startsWith("plate:") || s.key) continue;
      const desk = key.slice(6);
      const name = labels[desk] || "";
      this._draw(key, `init:${name}`, (ctx, w, h) => drawDeskPlate(ctx, { shortName: name || " ", color: "#9AA1AA", context: null }, { w, h, dpr: 1, theme: "paper" }));
    }
  }

  _draw(slotKey, modelKey, fn) {
    const s = this.slots.get(slotKey);
    if (!s || s.key === modelKey) return false;
    s.key = modelKey;
    fn(s.ctx, s.w, s.h);
    s.tex.needsUpdate = true;
    return true;
  }

  /** Обновить все экраны по состоянию. Перерисовывает только те, чьи данные изменились. */
  update(state, { screenMode = false, nowIso } = {}) {
    if (!state) return;
    const feed = feedFromState(state);
    const now = nowIso || state.generatedAt || new Date().toISOString();
    const agents = (state.agents || []).filter((a) => a && !a.guest);
    const team = { agents: agents.map((a) => ({ id: a.id, color: a.color })) };
    const names = Object.fromEntries(agents.map((a) => [a.id, a.shortName || a.name]));
    const meeting = state.shared && state.shared.meeting ? state.shared.meeting : null;
    // минута «сейчас» — часть ключа: сроки «сегодня/завтра/просрочено» меняются со временем
    const minute = String(now).slice(0, 16);
    if (this.slots.has("kanban")) {
      const model = buildBoardModel(feed, now, team, meeting);
      const { now: _n, generatedAt: _g, ...rest } = model;
      const k = JSON.stringify([rest, screenMode, minute, names]);
      this._draw("kanban", k, (ctx, w, h) => drawKanban(ctx, model, { w, h, dpr: 1, theme: "glass", screenMode, names }));
    }
    if (this.slots.has("inbox")) {
      const model = inboxModel(state, feed);
      const k = JSON.stringify([model.items, model.available, screenMode]);
      this._draw("inbox", k, (ctx, w, h) => drawInboxScreen(ctx, model, { w, h, dpr: 1, theme: "glass", screenMode }));
    }
    if (this.slots.has("calendar")) {
      const model = { releases: feed ? feed.releases : {}, now, generated_at: feed ? feed.generated_at : null };
      const k = JSON.stringify([model.releases, minute.slice(0, 10), screenMode]);
      this._draw("calendar", k, (ctx, w, h) => drawCalendar(ctx, model, { w, h, dpr: 1, theme: "paper", screenMode }));
    }
    if (this.slots.has("meetings")) {
      const model = meetingsModel(feed);
      const k = JSON.stringify([model.items, model.empty, screenMode]);
      this._draw("meetings", k, (ctx, w, h) => drawMeetings(ctx, model, { w, h, screenMode }));
    }
    for (const a of agents) {
      const key = `plate:${a.desk}`;
      if (!this.slots.has(key)) continue;
      const model = { shortName: a.shortName || a.name, color: a.color, context: a.context || null };
      const k = JSON.stringify([model.shortName, model.color, a.context && Math.round((a.context.tokens || 0) / 2000), screenMode]);
      this._draw(key, k, (ctx, w, h) => drawDeskPlate(ctx, model, { w, h, dpr: 1, theme: "paper", screenMode }));
    }
  }
}

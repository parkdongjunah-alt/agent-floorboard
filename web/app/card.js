// Карточка агента: DOM по модели buildCard (cardmodel.js). Рантайм (часть B), 2.12.2026.
// Текст из данных — только textContent (никакого innerHTML с данными агентов).
import { buildCard } from "./cardmodel.js";

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

export class Card {
  constructor(root, { strings, onAction }) {
    this.root = root;
    this.strings = strings;
    this.onAction = onAction;
    this.id = null;
    this.key = "";
    root.addEventListener("click", (e) => e.stopPropagation());
    root.addEventListener("dblclick", (e) => e.stopPropagation());
  }

  open(id) { this.id = id; this.key = ""; this.root.hidden = false; }
  close() { this.id = null; this.key = ""; this.root.hidden = true; this.root.textContent = ""; }
  get isOpen() { return this.id !== null; }

  /** Перерисовать, если модель изменилась. */
  update(state, { nowMs, screenMode, pending = null }) {
    if (!this.id) return;
    const agent = (state && state.agents || []).find((a) => a && a.id === this.id);
    if (!agent) { this.close(); return; }
    const m = buildCard(agent, state, { strings: this.strings, nowMs, screenMode });
    const key = JSON.stringify([m, pending]);
    if (key === this.key) return;
    this.key = key;
    this.render(m, pending);
  }

  render(m, pending) {
    const r = this.root;
    r.textContent = "";
    const close = el("button", "close", "×");
    close.title = "Закрыть";
    close.addEventListener("click", () => this.close());
    r.appendChild(close);
    const h = el("h2");
    const dot = el("span", "dot"); dot.style.background = m.color;
    h.append(dot, el("span", null, m.guest ? `${m.name} (гость)` : m.name));
    r.appendChild(h);
    const st = el("div", "state");
    st.append(el("b", null, m.stateLabel), document.createTextNode(m.since ? ` · ${m.since}` : ""));
    if (m.subagents) st.append(document.createTextNode(` · помощников: ${m.subagents}`));
    r.appendChild(st);

    if (m.activity) {
      const s = el("section"); s.append(el("h3", null, "Сейчас"), el("div", "now", m.activity)); r.appendChild(s);
    }
    if (m.question) {
      const s = el("section"); s.appendChild(el("h3", null, "Ждёт от вас"));
      const q = el("div", "question", m.question.hidden ? "Есть вопрос (тексты скрыты)" : m.question.text);
      if (m.question.stale) q.appendChild(el("div", "stale-note", "мог устареть"));
      if (m.answer && !m.screenMode) {
        const opts = el("div", "opts");
        for (const o of m.answer.options) {
          const b = el("button", null, o);
          b.title = "Ответить — уйдёт с пометкой «из офиса», 30 с на отмену";
          b.disabled = Boolean(pending);
          b.addEventListener("click", () => this.onAction({ type: "answer", qid: m.answer.qid, option: o, agentId: m.id }));
          opts.appendChild(b);
        }
        q.appendChild(opts);
      } else if (m.question.options && m.question.options.length) {
        const opts = el("div", "opts");
        for (const o of m.question.options) opts.appendChild(el("span", null, o));
        q.appendChild(opts);
        q.appendChild(el("div", "note", "Ответ на этот вопрос — в чате агента."));
      }
      s.appendChild(q); r.appendChild(s);
    }
    if (m.plan && m.plan.items.length) {
      const s = el("section");
      s.appendChild(el("h3", null, `${m.plan.title || "План"} · ${m.plan.progress}`));
      const bar = el("div", "bar"); const fill = el("i"); fill.style.width = `${m.plan.total ? Math.round((100 * m.plan.done) / m.plan.total) : 0}%`; bar.appendChild(fill);
      s.appendChild(bar);
      const ol = el("ol", "plan" + (m.plan.stale || m.plan.past ? " stale" : ""));
      for (const it of m.plan.items) {
        const li = el("li", it.status);
        li.append(el("span", "m", it.mark), el("span", null, it.text || `шаг ${it.n}`));
        ol.appendChild(li);
      }
      s.appendChild(ol);
      if (m.plan.stale) s.appendChild(el("div", "stale-note", "план мог устареть (журнал дочитывается)"));
      if (m.plan.note) s.appendChild(el("div", "note", m.plan.note));
      r.appendChild(s);
    }
    if (m.recap) {
      const s = el("section"); s.appendChild(el("h3", null, `Последний итог${m.recap.at ? ` · ${m.recap.at}` : ""}`));
      s.appendChild(el("div", "recap" + (m.recap.stale ? " stale" : ""), m.recap.text)); r.appendChild(s);
    }
    if (m.scheduled.length) {
      const s = el("section"); s.appendChild(el("h3", null, "Задания по времени"));
      const ul = el("ul", "jobs");
      for (const j of m.scheduled) { const li = el("li"); li.append(el("span", "t", j.when), document.createTextNode(j.title || "задание")); ul.appendChild(li); }
      s.appendChild(ul); r.appendChild(s);
    }
    // кнопки по уровням
    const s = el("section");
    s.appendChild(el("h3", null, "Действия"));
    const b0 = el("div", "buttons");
    for (const b of m.buttons.filter((x) => x.tier === 0)) b0.appendChild(this._btn(b, m, b.id === "openChat"));
    s.appendChild(b0);
    const t1 = m.buttons.filter((x) => x.tier === 1), t2 = m.buttons.filter((x) => x.tier === 2);
    if (t1.length) { s.appendChild(el("div", "tier", "Спросить (в один клик)")); const d = el("div", "buttons"); t1.forEach((b) => d.appendChild(this._btn(b, m))); s.appendChild(d); }
    if (t2.length) { s.appendChild(el("div", "tier", "Порядок работы (30 с на отмену)")); const d = el("div", "buttons"); t2.forEach((b) => d.appendChild(this._btn(b, m))); s.appendChild(d); }
    if (t1.length && t1.every((b) => !b.enabled)) s.appendChild(el("div", "note", "Кнопки-просьбы пока выключены: их ещё не принимают сервер и пересыльщик скрама. Сейчас — через «Открыть чат»."));
    for (const n of m.notes) s.appendChild(el("div", "note", n));
    r.appendChild(s);
    if (m.freshness && m.freshness.text) r.appendChild(el("div", "fresh" + (m.freshness.stale ? " stale" : ""), m.freshness.text));
  }

  _btn(b, m, primary = false) {
    const x = el("button", primary ? "primary" : null, b.label);
    x.disabled = !b.enabled;
    if (b.reason) x.title = b.reason;
    x.addEventListener("click", () => this.onAction({ type: b.id, agentId: m.id }));
    return x;
  }
}

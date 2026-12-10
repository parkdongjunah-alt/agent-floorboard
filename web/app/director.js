// Задержка перемен (QA 4.2: «дёрганье туда-сюда, когда состояние быстро меняется»). Чистая функция, без DOM.
// Автор — рантайм (часть B), 2.12.2026.
// Смена места (зона/место) принимается, только если новое желание продержалось holdMs подряд. Смена позы, пузыря и значка
// на том же месте — сразу. Первое появление — сразу.
//
// const d = createDirector({holdMs}); d.propose(id, want, nowMs) -> принятое желание (want = {loc, ...что угодно})

export const HOLD_MS = 3500;

export function locKey(b) {
  return `${b.zone}|${b.spot}`;
}

export function createDirector({ holdMs = HOLD_MS } = {}) {
  const recs = new Map();
  return {
    propose(id, want, nowMs) {
      let r = recs.get(id);
      if (!r) {
        r = { committed: want, pending: null, since: nowMs };
        recs.set(id, r);
        return want;
      }
      if (want.loc === r.committed.loc) {
        r.committed = want;
        r.pending = null;
        return want;
      }
      if (!r.pending || r.pending.loc !== want.loc) {
        r.pending = want;
        r.since = nowMs;
      } else {
        r.pending = want; // свежие данные того же желания
      }
      if (nowMs - r.since >= holdMs) {
        r.committed = want;
        r.pending = null;
      }
      return r.committed;
    },
    /** Ждёт ли смена (для отладки и трассы). */
    pending(id) {
      const r = recs.get(id);
      return r && r.pending ? r.pending.loc : null;
    },
    forget(id) { recs.delete(id); },
    ids() { return [...recs.keys()]; },
  };
}

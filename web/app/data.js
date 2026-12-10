// Данные офиса: GET /state.json, потом SSE /events (cookie ставит вход /?t=<токен>). Рантайм (часть B), 2.12.2026.
// События сервера: state (состояние), ui ({screenMode, focusAgent?}), snap ({id, params}), trace ({id, seconds}).
// Действия — POST /action с заголовком X-Office-Token (window.__OFFICE_TOKEN от оболочки); cookie для записи не годится.

export function officeToken() {
  try { return typeof window.__OFFICE_TOKEN === "string" ? window.__OFFICE_TOKEN : ""; } catch { return ""; }
}

export function connect({ onState, onUi, onSnap, onTrace, onStatus }) {
  let es = null, closed = false, lastAt = 0, retry = null;
  const status = (s) => { if (onStatus) onStatus(s); };

  async function first() {
    try {
      const r = await fetch("/state.json", { cache: "no-store", credentials: "same-origin" });
      if (r.status === 401) { status({ ok: false, code: 401, text: "нет доступа: откройте офис из приложения «Офис агентов»" }); return false; }
      if (!r.ok) { status({ ok: false, code: r.status, text: `сервер ответил ${r.status}` }); return false; }
      const s = await r.json();
      lastAt = Date.now();
      onState(s);
      status({ ok: true });
      return true;
    } catch (e) {
      status({ ok: false, code: 0, text: "сервер офиса не отвечает" });
      return false;
    }
  }

  function open() {
    if (closed) return;
    es = new EventSource("/events", { withCredentials: true });
    es.addEventListener("state", (ev) => {
      try { const s = JSON.parse(ev.data); lastAt = Date.now(); onState(s); status({ ok: true }); } catch { /* битое событие — пропуск */ }
    });
    es.addEventListener("ui", (ev) => { try { if (onUi) onUi(JSON.parse(ev.data)); } catch { /* */ } });
    es.addEventListener("snap", (ev) => { try { if (onSnap) onSnap(JSON.parse(ev.data)); } catch { /* */ } });
    es.addEventListener("trace", (ev) => { try { if (onTrace) onTrace(JSON.parse(ev.data)); } catch { /* */ } });
    es.onopen = () => status({ ok: true });
    es.onerror = () => {
      status({ ok: false, code: 0, text: "связь с сервером офиса прервалась — переподключаюсь" });
      // EventSource сам переподключается (retry: 3000); если сервер ответил 401 — закрыт навсегда, пробуем заново через 10 с
      if (es && es.readyState === EventSource.CLOSED) {
        es = null;
        clearTimeout(retry);
        retry = setTimeout(async () => { if (await first()) open(); else retry = setTimeout(() => open(), 10000); }, 5000);
      }
    };
  }

  (async () => { await first(); open(); })();
  return {
    get lastAt() { return lastAt; },
    close() { closed = true; if (es) es.close(); clearTimeout(retry); },
  };
}

/** POST с токеном оболочки. Возвращает {ok, status, body}. */
export async function post(path, body, contentType = "application/json") {
  const token = officeToken();
  if (!token) return { ok: false, status: 0, body: { error: "нет токена оболочки (страница открыта не из приложения)" } };
  try {
    const r = await fetch(path, {
      method: "POST", credentials: "same-origin", cache: "no-store",
      headers: { "content-type": contentType, "x-office-token": token },
      body: contentType === "application/json" ? JSON.stringify(body) : body,
    });
    let b = null;
    try { b = await r.json(); } catch { /* */ }
    return { ok: r.ok, status: r.status, body: b };
  } catch (e) {
    return { ok: false, status: 0, body: { error: "сервер не отвечает" } };
  }
}

/** «Открыть чат»: только через мост оболочки (никаких переходов на claude:// со страницы). */
export function openChat(hostSessionId) {
  const h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.office;
  if (!h || typeof h.postMessage !== "function") return { ok: false, text: "Чат открывается из приложения «Офис агентов»" };
  if (!/^local_[A-Za-z0-9-]{1,64}$/.test(String(hostSessionId || ""))) return { ok: false, text: "Ссылка на чат не прошла проверку" };
  try { h.postMessage({ type: "openChat", args: { hostSessionId } }); return { ok: true }; }
  catch { return { ok: false, text: "Чат не открылся — откройте Claude" }; }
}

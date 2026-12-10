// Погода для окна офиса: Open-Meteo, только координаты города из настройки locale (team.json), не чаще раза в час.
// Без сети или при ошибке — {status:"no-data"} (страница считает время суток сама). Никаких данных пользователя в запросе.
// Рантайм (часть B), 2.12.2026.
import { weatherKindFromCode } from '../web/app/timeofday.js';

/** Адрес Open-Meteo для города {lat, lon} или null (города нет — запросов нет). */
export function weatherUrl(c) {
  if (!c || !Number.isFinite(c.lat) || !Number.isFinite(c.lon)) return null;
  return `https://api.open-meteo.com/v1/forecast?latitude=${c.lat}&longitude=${c.lon}&current=temperature_2m,weather_code&timezone=auto`;
}
export const WEATHER_EVERY_MS = 60 * 60 * 1000;

/** Ответ Open-Meteo → {status, kind, code, temperature, at}. */
export function parseWeather(j, nowMs = Date.now()) {
  const c = j && j.current;
  const code = c && Number.isFinite(c.weather_code) ? c.weather_code : null;
  const kind = code === null ? null : weatherKindFromCode(code);
  if (!kind) return { status: 'no-data', at: new Date(nowMs).toISOString() };
  return { status: 'ok', kind, code, temperature: Number.isFinite(c.temperature_2m) ? Math.round(c.temperature_2m * 10) / 10 : null, at: new Date(nowMs).toISOString() };
}

export function createWeather({ fetchImpl = globalThis.fetch, enabled = true, city = null, now = () => Date.now(), timeoutMs = 8000 } = {}) {
  const url = weatherUrl(city);
  if (!url) enabled = false; // города нет — погоды нет, сеть не трогаем
  let cur = { status: 'no-data' }, lastTry = 0, okAt = 0, inflight = null;
  async function refresh() {
    if (!enabled || inflight || now() - lastTry < WEATHER_EVERY_MS) return cur;
    lastTry = now();
    inflight = (async () => {
      try {
        const ac = new AbortController();
        const t = setTimeout(() => ac.abort(), timeoutMs);
        const r = await fetchImpl(url, { signal: ac.signal, headers: { accept: 'application/json' } });
        clearTimeout(t);
        const w = r && r.ok ? parseWeather(await r.json(), now()) : { status: 'no-data' };
        if (w.status === 'ok') { cur = w; okAt = now(); }
        else if (!okAt) cur = w;
      } catch { if (!okAt) cur = { status: 'no-data' }; }
      finally { inflight = null; }
    })();
    await inflight;
    return cur;
  }
  return {
    refresh,
    /** Текущая погода; старше 3 ч — с пометкой stale. */
    get() {
      if (!enabled) return { status: 'no-data' };
      refresh();
      return okAt && now() - okAt > 3 * WEATHER_EVERY_MS ? { ...cur, stale: true } : cur;
    },
  };
}

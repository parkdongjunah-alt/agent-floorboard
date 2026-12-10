import { offsetMs, utcOffsetH, city } from "../data/locale.js";
// Время суток и погода (город — необязательная настройка, web/data/locale.js): солнце, смешение неба, свет. Чистые функции, без DOM и three.js.
// Автор — рантайм (часть B), 2.12.2026. ТЗ п. 12.12: без сети время суток, восход и закат считаются на месте.

export const WEATHER_KINDS = Object.freeze(["clear", "cloud", "rain", "snow", "fog"]);

const rad = Math.PI / 180;

/** Код погоды WMO (Open-Meteo weather_code) → clear | cloud | rain | snow | fog. Неизвестное — null. */
export function weatherKindFromCode(code) {
  const c = Number(code);
  if (!Number.isFinite(c)) return null;
  if (c === 0 || c === 1) return "clear";
  if (c === 2 || c === 3) return "cloud";
  if (c === 45 || c === 48) return "fog";
  if ((c >= 51 && c <= 67) || (c >= 80 && c <= 82) || (c >= 95 && c <= 99)) return "rain";
  if ((c >= 71 && c <= 77) || c === 85 || c === 86) return "snow";
  return null;
}

/** «HH:MM» → минуты от полуночи или null. */
export function parseHHMM(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || "").trim());
  if (!m) return null;
  const h = Number(m[1]), mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}

/** Момент «сейчас» по местному времени; override «HH:MM» — то же число, но это время суток (для ?time=). Возвращает мс UTC. */
export function localInstant(nowMs, override) {
  const mins = parseHHMM(override);
  if (mins === null) return nowMs;
  const off = offsetMs(nowMs);
  const local = new Date(nowMs + off);
  const dayStartLocal = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  return dayStartLocal + mins * 60000 - off;
}

export function localClock(ms) {
  const d = new Date(ms + offsetMs(ms));
  const p = (n) => String(n).padStart(2, "0");
  return { h: d.getUTCHours(), m: d.getUTCMinutes(), text: `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}` };
}

/** Высота солнца над горизонтом, градусы (алгоритм NOAA, точность ~0,5° — для света достаточно). */
// без города — средние широты (45° с. ш.), долгота по поясу: солнце встаёт и садится примерно по местным часам
export function solarElevation(ms, lat = (city() ? city().lat : 45), lon = (city() ? city().lon : utcOffsetH(ms) * 15)) {
  const jd = ms / 86400000 + 2440587.5;
  const n = jd - 2451545.0;
  const L = (280.46 + 0.9856474 * n) % 360;
  const g = ((357.528 + 0.9856003 * n) % 360) * rad;
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad;
  const eps = (23.439 - 0.0000004 * n) * rad;
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
  const gmst = (18.697374558 + 24.06570982441908 * n) % 24;
  const lst = (gmst * 15 + lon) * rad;
  const ha = lst - ra;
  const el = Math.asin(Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(ha));
  return el / rad;
}

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

/**
 * Смешение неба и свет по высоте солнца и погоде.
 * {day, dusk, night} — веса трёх видов неба (сумма 1); exposure — экспозиция; windowGlow — яркость вида за окном;
 * interior — насколько светят лампы (ночью сильнее); tint — цвет света из окон [r,g,b].
 */
export function lightingFor(elevDeg, kind = "clear") {
  const e = Number.isFinite(elevDeg) ? elevDeg : 20;
  const dayW = smooth(-2, 12, e);
  const nightW = 1 - smooth(-12, -2, e);
  const duskW = Math.max(0, 1 - dayW - nightW);
  const k = WEATHER_KINDS.includes(kind) ? kind : "clear";
  const overcast = { clear: 0, cloud: 0.55, rain: 0.8, snow: 0.6, fog: 0.7 }[k];
  const windowGlow = Math.max(0.4, (0.25 + 0.75 * dayW + 0.45 * duskW) * (1 - overcast * 0.35)); // W3 3.12: не ниже 0,4
  const interior = 0.55 + 0.45 * (1 - dayW); // лампы всегда горят, вечером заметнее
  const exposure = 1.0 - 0.06 * nightW + 0.04 * dayW * (1 - overcast);
  const warm = [1.0, 0.72, 0.5], cool = [0.62, 0.74, 1.0], white = [1.0, 0.97, 0.92], grey = [0.82, 0.85, 0.9];
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
  let tint = mix(mix(cool, warm, duskW / Math.max(1e-6, duskW + nightW) || 0), white, dayW);
  tint = mix(tint, grey, overcast * 0.6);
  return { day: dayW, dusk: duskW, night: nightW, overcast, windowGlow, interior, exposure, tint, elevation: e, kind: k };
}

/** Погода для сцены: ?weather= главнее, потом state.weather (status ok), иначе null (без погоды). */
export function pickWeather(override, stateWeather) {
  if (WEATHER_KINDS.includes(override)) return { kind: override, source: "override" };
  const w = stateWeather && typeof stateWeather === "object" ? stateWeather : null;
  if (w && w.status === "ok" && WEATHER_KINDS.includes(w.kind)) return { kind: w.kind, source: "open-meteo", temperature: w.temperature, stale: Boolean(w.stale) };
  return { kind: null, source: "no-data" };
}

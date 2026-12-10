// Местное время и (необязательно) город для погоды. Без зависимостей: страница, сервер и инструменты.
// По умолчанию — часовой пояс системы (Intl), города нет (погода «нет данных», внешних запросов нет).
// Настройка — поле "locale" в web/data/team.json, всё необязательно:
//   { "timeZone": "Europe/Berlin", "utcOffsetH": 3, "city": { "name": "…", "lat": 0, "lon": 0 } }
// timeZone — имя пояса IANA (с переходом на летнее время); utcOffsetH — постоянное смещение, перекрывает timeZone.
const L = { utcOffsetH: null, timeZone: null, city: null };

function validZone(z) {
  if (typeof z !== "string" || !z || z.length > 64) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: z }); return true; } catch { return false; }
}

/** Применить настройку (неверные поля игнорируются). Возвращает итоговую настройку. */
export function configureLocale(cfg) {
  const c = cfg && typeof cfg === "object" ? cfg : {};
  L.utcOffsetH = Number.isFinite(c.utcOffsetH) && Math.abs(c.utcOffsetH) <= 14 ? c.utcOffsetH : null;
  L.timeZone = validZone(c.timeZone) ? c.timeZone : null;
  const ct = c.city;
  L.city = ct && Number.isFinite(ct.lat) && Number.isFinite(ct.lon) && Math.abs(ct.lat) <= 90 && Math.abs(ct.lon) <= 180
    ? { name: typeof ct.name === "string" ? ct.name.slice(0, 40) : "", lat: ct.lat, lon: ct.lon } : null;
  return localeConfig();
}
export function localeConfig() { return { utcOffsetH: L.utcOffsetH, timeZone: L.timeZone, city: L.city ? { ...L.city } : null }; }

/** Имя пояса: из настройки, иначе системное (Intl), иначе null. */
export function timeZone() {
  if (L.timeZone) return L.timeZone;
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { return null; }
}

const fmtCache = new Map();
/** Смещение пояса zone от UTC в минутах на момент ms (через Intl.formatToParts). */
function zoneOffsetMin(zone, ms) {
  let f = fmtCache.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    fmtCache.set(zone, f);
  }
  const p = {};
  for (const x of f.formatToParts(new Date(ms))) p[x.type] = x.value;
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}

/** Смещение от UTC в часах: utcOffsetH из настройки → timeZone из настройки → системный пояс. */
export function utcOffsetH(ms = Date.now()) {
  if (L.utcOffsetH != null) return L.utcOffsetH;
  if (L.timeZone) { try { return zoneOffsetMin(L.timeZone, ms) / 60; } catch { /* ниже — системный */ } }
  return -new Date(ms).getTimezoneOffset() / 60;
}
export function offsetMs(ms = Date.now()) { return utcOffsetH(ms) * 3600000; }
/** Город для погоды и солнца или null. */
export function city() { return L.city; }

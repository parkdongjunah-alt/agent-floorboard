// Рантайм (часть B): погода — разбор Open-Meteo, не чаще раза в час, без сети — «нет данных».
import test from 'node:test';
import assert from 'node:assert/strict';
import { createWeather, parseWeather, weatherUrl } from '../../../server/weather.mjs';

test('погода: без города — нет адреса и нет запросов; с городом — только его координаты', async () => {
  assert.equal(weatherUrl(null), null);
  let calls = 0;
  const none = createWeather({ fetchImpl: async () => { calls++; return { ok: false }; } });
  await none.refresh(); assert.equal(calls, 0); assert.equal(none.get().status, 'no-data');
  const u = new URL(weatherUrl({ name: 'Testville', lat: 12.5, lon: 10.5 }));
  assert.equal(u.hostname, 'api.open-meteo.com');
  assert.deepEqual([...u.searchParams.keys()].sort(), ['current', 'latitude', 'longitude', 'timezone']);
  assert.equal(u.searchParams.get('latitude'), '12.5');
});

test('погода: разбор кода WMO', () => {
  assert.equal(parseWeather({ current: { weather_code: 71, temperature_2m: -3.26 } }).kind, 'snow');
  assert.equal(parseWeather({ current: { weather_code: 71, temperature_2m: -3.26 } }).temperature, -3.3);
  assert.equal(parseWeather({}).status, 'no-data');
});

test('погода: раз в час, ошибка сети — нет данных, прошлое ок сохраняется', async () => {
  let t = 0, calls = 0, fail = false;
  const fetchImpl = async () => { calls++; if (fail) throw new Error('offline'); return { ok: true, json: async () => ({ current: { weather_code: 61, temperature_2m: 4 } }) }; };
  const w = createWeather({ fetchImpl, now: () => t, city: { lat: 1, lon: 2 } });
  t = 1e9; await w.refresh(); assert.equal(calls, 1);
  assert.equal(w.get().kind, 'rain');
  t += 30 * 60e3; await w.refresh(); assert.equal(calls, 1, 'не чаще раза в час');
  fail = true; t += 31 * 60e3; await w.refresh(); await new Promise((r) => setTimeout(r, 5));
  assert.equal(calls, 2); assert.equal(w.get().kind, 'rain');
  const off = createWeather({ fetchImpl: async () => { throw new Error('x'); }, now: () => 5e9, city: { lat: 1, lon: 2 } });
  await off.refresh(); await new Promise((r) => setTimeout(r, 5));
  assert.equal(off.get().status, 'no-data');
  assert.equal(createWeather({ enabled: false }).get().status, 'no-data');
});

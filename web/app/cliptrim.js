// №32 (W1, 4.12): у sit_enter / sit_exit последний ключ — «закрывающий кадр» цикла от экспортёра (снова начальная поза).
// Клипы играются один раз и держат последний кадр, поэтому таз прыгает. Срезаем последний ключ у дорожек, где он стоит
// на самом конце клипа и заметно отличается от предпоследнего. .glb не трогаем. Без зависимостей — проверяется в node.

/** Наибольшая разница между последним и предпоследним ключом дорожки (по всем компонентам). */
function lastJump(track) {
  const n = track.times.length;
  if (n < 2) return 0;
  const k = track.values.length / n;
  let d = 0;
  for (let i = 0; i < k; i++) d = Math.max(d, Math.abs(track.values[(n - 1) * k + i] - track.values[(n - 2) * k + i]));
  return d;
}

/** Срезать закрывающий ключ. Возвращает число изменённых дорожек. clip: {tracks:[{times, values}], duration, resetDuration?}. */
export function trimClosingKey(clip, { eps = 1e-4 } = {}) {
  if (!clip || !Array.isArray(clip.tracks) || clip.__trimmed) return 0;
  const end = Math.max(0, ...clip.tracks.map((t) => (t.times.length ? t.times[t.times.length - 1] : 0)));
  let changed = 0;
  for (const t of clip.tracks) {
    const n = t.times.length;
    if (n < 3 || Math.abs(t.times[n - 1] - end) > 1e-6) continue;
    const k = t.values.length / n;
    // режем у всех дорожек, доходящих до конца: иначе у «спокойных» дорожек клип длиннее на кадр, и рывок вернётся
    t.times = t.times.slice(0, n - 1);
    t.values = t.values.slice(0, (n - 1) * k);
    changed++;
  }
  if (changed) {
    if (typeof clip.resetDuration === "function") clip.resetDuration();
    else clip.duration = Math.max(0, ...clip.tracks.map((t) => (t.times.length ? t.times[t.times.length - 1] : 0)));
  }
  clip.__trimmed = true;
  return changed;
}

/** Есть ли у клипа рывок на последнем ключе (для проверки и журнала). */
export function hasClosingJump(clip, threshold = 0.05) {
  return Boolean(clip && clip.tracks && clip.tracks.some((t) => lastJump(t) > threshold));
}

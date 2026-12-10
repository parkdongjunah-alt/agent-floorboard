// Запасной адаптер ввода-вывода: для среды, где есть только fs.readFile/readdir/stat и exec
// (страница приложения Claude). Частичное чтение — через `tail -c +N | head -c LEN | base64`,
// живость процессов — `kill -0`, время старта — `TZ=UTC ps -o lstart=`. Только чтение.

/** Безопасная подстановка пути в sh: одинарные кавычки, ' → '\''. Кириллица и пробелы — как есть. */
export function shq(s) {
  return "'" + String(s).replace(/'/g, "'\\''") + "'";
}

function b64ToBytes(b64) {
  const clean = String(b64 || '').replace(/[^A-Za-z0-9+/=]/g, '');
  if (typeof atob === 'function') {
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  throw new Error('нет atob');
}

/**
 * api: {readFile(path,'utf8'), readdir(path), stat(path), exec(cmd) → {stdout, code} | string}
 */
export function createExecIO(api) {
  const run = async (cmd) => {
    const r = await api.exec(cmd);
    if (typeof r === 'string') return { stdout: r, code: 0 };
    return { stdout: String(r && r.stdout != null ? r.stdout : ''), code: r && r.code != null ? r.code : 0 };
  };
  return {
    readFile: (p) => api.readFile(p, 'utf8'),
    readdir: (p) => api.readdir(p),
    async stat(p) {
      const s = await api.stat(p);
      return { size: Number(s.size), mtimeMs: Number(s.mtimeMs ?? (s.mtime ? +new Date(s.mtime) : 0)),
        birthtimeMs: Number(s.birthtimeMs ?? 0), ino: s.ino != null ? Number(s.ino) : null, isDirectory: typeof s.isDirectory === 'function' ? s.isDirectory() : !!s.isDirectory };
    },
    async readRange(p, start, length) {
      if (!(Number.isInteger(start) && start >= 0 && Number.isInteger(length) && length > 0)) return new Uint8Array(0);
      const { stdout, code } = await run('tail -c +' + (start + 1) + ' ' + shq(p) + ' | head -c ' + length + ' | base64');
      if (code) throw new Error('tail: код ' + code);
      return b64ToBytes(stdout);
    },
    async pidsAlive(pids) {
      const ok = pids.filter((x) => Number.isInteger(x) && x > 0);
      if (!ok.length) return new Set();
      const { stdout } = await run('for p in ' + ok.join(' ') + '; do kill -0 "$p" 2>/dev/null && echo "$p"; done; true');
      return new Set(stdout.split(/\s+/).filter(Boolean).map(Number));
    },
    async procStarts(pids) {
      const ok = pids.filter((x) => Number.isInteger(x) && x > 0);
      const m = new Map();
      if (!ok.length) return m;
      const { stdout } = await run('TZ=UTC LC_ALL=C ps -o pid=,lstart= -p ' + ok.join(',') + ' 2>/dev/null; true');
      for (const line of stdout.split('\n')) {
        const mm = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
        if (mm) m.set(+mm[1], mm[2]);
      }
      return m;
    },
    now: () => Date.now(),
  };
}

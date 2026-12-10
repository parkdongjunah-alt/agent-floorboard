// Адаптер ввода-вывода сборщика для Node: позиционное чтение (fs.promises.open + read), без tail/exec.
// Используется сервером, live.mjs и тестами. Только чтение (кроме журнала ошибок офиса).
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const OFFICE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Корень данных: OFFICE_DATA_ROOT (тестовая копия) или домашняя папка. */
export function dataRoot(env = process.env) {
  return env.OFFICE_DATA_ROOT ? path.resolve(env.OFFICE_DATA_ROOT) : os.homedir();
}

/** Где искать team.json: рядом с данными (тестовая копия) или в папке офиса. */
export function teamPath(env = process.env) {
  if (env.OFFICE_TEAM) return path.resolve(env.OFFICE_TEAM);
  if (env.OFFICE_STATE_DIR) return path.join(path.resolve(env.OFFICE_STATE_DIR), 'team.json'); // программа: team.json необязателен, рядом с её данными
  if (env.OFFICE_DATA_ROOT) {
    const p = path.join(dataRoot(env), 'office-agents/web/data/team.json');
    return p;
  }
  return path.join(OFFICE_DIR, 'web/data/team.json');
}

function execFileP(cmd, args, opts) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 3000, maxBuffer: 1 << 20, ...opts }, (err, stdout) => resolve({ err, stdout: String(stdout || '') }));
  });
}

/** Папка офиса для служебных файлов: при OFFICE_DATA_ROOT — внутри тестовой копии, не в боевой. */
// OFFICE_STATE_DIR — папка для записи у установленной программы (Electron: userData), сама программа — только чтение.
export function officeDirFor(env = process.env) {
  if (env.OFFICE_STATE_DIR) return path.resolve(env.OFFICE_STATE_DIR);
  return env.OFFICE_DATA_ROOT ? path.join(dataRoot(env), 'office-agents') : OFFICE_DIR;
}

/** Номер сборки: короткий хэш содержимого collector.js (меняется при любой правке). */
export function collectorBuildId() {
  try {
    const src = fsSync.readFileSync(path.join(OFFICE_DIR, 'web/data/collector.js'));
    return 'collector-' + createHash('sha256').update(src).digest('hex').slice(0, 10);
  } catch { return null; }
}

/** Что умеет система: ps -o lstart (macOS, Linux) и pmset (только macOS). На Windows — без внешних команд. */
export function platformCaps(platform = process.platform) {
  return { procStarts: platform === 'darwin' || platform === 'linux', battery: platform === 'darwin' ? 'pmset' : null };
}

export function createNodeIO(opts = {}) {
  const env = opts.env || process.env;
  const caps = platformCaps(opts.platform || process.platform);
  // журнал ошибок: OFFICE_LOG_DIR → туда; OFFICE_DATA_ROOT → в тестовую копию; иначе боевой logs/collector.log
  const logFile = opts.logFile !== undefined ? opts.logFile
    : env.OFFICE_LOG_DIR ? path.join(path.resolve(env.OFFICE_LOG_DIR), 'collector.log')
      : path.join(officeDirFor(env), 'logs/collector.log');
  const touched = opts.trace ? [] : null; // для тестов: какие пути открывались
  // кэш сборщика (указатель заданий по времени) — только в папке офиса; null — без кэша
  const cacheDir = opts.cacheDir === undefined ? path.join(officeDirFor(env), 'cache') : opts.cacheDir;
  const cacheFile = (name) => { if (!/^[a-z0-9.-]{1,80}$/.test(name)) throw new Error('имя кэша'); return path.join(cacheDir, name); };
  let battCache = null;
  const io = {
    touched,
    buildId: collectorBuildId(),
    async readFile(p) { touched && touched.push(['readFile', p]); return fs.readFile(p, 'utf8'); },
    async readdir(p) { touched && touched.push(['readdir', p]); return fs.readdir(p); },
    async stat(p) {
      const s = await fs.stat(p);
      return { size: s.size, mtimeMs: s.mtimeMs, birthtimeMs: s.birthtimeMs, ino: s.ino, isDirectory: s.isDirectory() };
    },
    async readRange(p, start, length) {
      touched && touched.push(['readRange', p, start, length]);
      if (length <= 0) return new Uint8Array(0);
      const fh = await fs.open(p, 'r');
      try {
        const buf = Buffer.allocUnsafe(length);
        let off = 0;
        while (off < length) {
          const { bytesRead } = await fh.read(buf, off, length - off, start + off);
          if (!bytesRead) break;
          off += bytesRead;
        }
        return buf.subarray(0, off);
      } finally { await fh.close(); }
    },
    pidsAlive(pids) {
      const alive = new Set();
      for (const pid of pids) {
        if (!Number.isInteger(pid) || pid <= 0) continue;
        try { process.kill(pid, 0); alive.add(pid); } catch (e) { if (e.code === 'EPERM') alive.add(pid); }
      }
      return alive;
    },
    /** Время старта процессов в UTC, как в <pid>.json: «Fri Nov 27 07:44:23 2026». Только macOS и Linux;
     *  на Windows метода нет — сборщик тогда сверяет живость одним process.kill(pid, 0). */
    ...(caps.procStarts ? { async procStarts(pids) {
      const ok = pids.filter((p) => Number.isInteger(p) && p > 0);
      const m = new Map();
      if (!ok.length) return m;
      const { err, stdout } = await execFileP(fsSync.existsSync('/bin/ps') ? '/bin/ps' : 'ps', ['-o', 'pid=,lstart=', '-p', ok.join(',')], { env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' } });
      if (err && !stdout) { if (err.code === 1) return m; throw err; } // код 1: ни одного процесса
      for (const line of stdout.split('\n')) {
        const mm = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
        if (mm) m.set(+mm[1], mm[2]);
      }
      return m;
    } } : {}),
    ...(cacheDir ? {
      async readCache(name) { return fs.readFile(cacheFile(name), 'utf8'); },
      async writeCache(name, text) {
        const f = cacheFile(name);
        await fs.mkdir(cacheDir, { recursive: true });
        await fs.writeFile(f + '.tmp', text, { mode: 0o600 });
        await fs.rename(f + '.tmp', f);
      },
    } : {}),
    now: () => Date.now(),
    log(line) {
      if (!logFile) return;
      try {
        fsSync.mkdirSync(path.dirname(logFile), { recursive: true });
        // журнал не растёт бесконечно: больше 1 МБ — начинаем заново
        try { if (fsSync.statSync(logFile).size > 1 << 20) fsSync.renameSync(logFile, logFile + '.1'); } catch { /* нет файла */ }
        fsSync.appendFileSync(logFile, line + '\n');
      } catch { /* журнал ошибок не должен ронять сборщик */ }
    },
    /** Процессор и зарядка (pmset раз в минуту, только macOS; иначе батарея — «нет данных»).
     *  Свободную память не показываем: os.freemem() на macOS почти всегда ~0. На Windows loadavg нет — null. */
    async sysInfo() {
      const t = Date.now();
      const load = os.loadavg()[0];
      if (!caps.battery) return { loadavg1: caps.procStarts ? Math.round(load * 100) / 100 : null, cpus: os.cpus().length, battery: null };
      if (!battCache || t - battCache.at > 60000) {
        battCache = { at: t, v: null };
        const { stdout } = await execFileP('/usr/bin/pmset', ['-g', 'batt']);
        const pct = /(\d{1,3})%/.exec(stdout);
        if (pct) battCache.v = { percent: +pct[1], onAC: /AC Power/.test(stdout), charging: /;\s*charging/.test(stdout) };
      }
      return { loadavg1: Math.round(load * 100) / 100, cpus: os.cpus().length, battery: battCache.v };
    },
  };
  return io;
}

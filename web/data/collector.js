import { offsetMs } from './locale.js';
// Офис агентов — сборщик состояния агентов (слой данных). Только чтение.
//
// Модуль без зависимостей и без импортов Node: весь ввод-вывод идёт через адаптер `io`
// (см. createCollector). Работает в Node (server/node-io.mjs) и в странице (web/data/exec-io.js).
// Схема состояния и правила классификации — STATE.md рядом.
//
// Приватность: из журналов берутся только поля из белого списка (ТЗ п. 12.3) —
// имена инструментов, update_plan, wrap_up (recap/ask), AskUserQuestion (вопрос и варианты),
// CronCreate/CronDelete/CronList (расписание и заголовок в [скобках]), адресат SendMessage/send_message,
// описание запуска Agent, служебные id. Тексты результатов инструментов, мысли, письма, запросы
// пользователя, api-request*, last-prompt, queue-operation не извлекаются никогда.

export const BUILD_ID = 'collector-2026-12-02.5'; // в Node номер сборки — хэш файла (io.buildId)

export const DEFAULTS = Object.freeze({
  initialTailBytes: 320 * 1024,      // первый взгляд на журнал — хвост
  forwardCapBytes: 512 * 1024,       // максимум новых байт с одного журнала за цикл
  backfillChunkBytes: 512 * 1024,    // догрузка истории назад, кусками
  backfillBudgetBytes: 1024 * 1024,  // на все журналы за цикл
  backfillMaxDepthBytes: 8 * 1024 * 1024, // глубже не смотрим
  subagentTailBytes: 64 * 1024,
  subagentCapBytes: 128 * 1024,
  maxCarryBytes: 256 * 1024,         // строка длиннее — пропускается целиком
  stuckMs: 10 * 60 * 1000,           // «застрял»: busy и нет новых событий 10 мин
  staleMs: 2 * 60 * 60 * 1000,       // свежесть: старше 2 ч — серым
  bgAgentStaleMs: 30 * 60 * 1000,    // фоновый помощник без записей 30 мин считается закончившим
  fgAgentFreshMs: 15 * 60 * 1000,
  subActiveMs: 5 * 60 * 1000,        // журнал помощника писался за 5 мин — помощник считается живым (если его ход не закончен)
  oneShotMaxAheadMs: 180 * 24 * 3600 * 1000, // разовое задание дальше полугода = дата в прошлом
  maxEvents: 6000,
  keepRecentEvents: 2000,
  procStartCacheMs: 5 * 60 * 1000,
  // режим «авто» (без team.json или с "autoSeat": true): живые сессии сами садятся за свободные столы — в этом порядке;
  // столов не хватило — без своего стола (свободные места). Сервер передаёт сюда столы из web/assets/layout.json.
  autoDesks: ['manager-glass', 'detective', 'artist', 'workshop', 'monitors', 'kanban', 'qa', 'qa-temp'],
  autoNameMax: 24,
  // указатель заданий по времени: разовый проход по журналу от старта процесса (байтовый фильтр), дальше — новые байты
  cronScanChunkBytes: 4 * 1024 * 1024,   // кусок прохода
  cronScanCycleBytes: 2 * 1024 * 1024,   // сколько прохода делает каждый цикл
  cronBackground: false,                 // фоновый проход с паузами (сервер включает)
  cronBackgroundPauseMs: 100,
  cronCache: false,                      // хранить указатель между запусками (io.readCache/writeCache)
  cronMaxEvents: 5000,
  feedStringMax: 1500,
});

const LABEL_MAX = 80;
const TITLE_MAX = 60;

// ───────────────────────── строки, приватность ─────────────────────────

export function clip(s, n) {
  if (s == null) return '';
  s = String(s).replace(/\s+/g, ' ').trim();
  if (s.length <= n) return s;
  const cps = Array.from(s);
  if (cps.length <= n) return s;
  return cps.slice(0, Math.max(1, n - 1)).join('').trimEnd() + '…';
}

const RX_EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const RX_URL = /\b(?:https?|ftp|file|wss?):\/\/([^\s/?#"'<>`]*)[^\s"'<>`]*/gi;
const RX_CLAUDE_URL = /\bclaude:\/\/[^\s"'<>`]*/gi;
const RX_KEYS = [
  /\b(?:sk|pk|rk)-(?:ant-|live-|test-|proj-)?[A-Za-z0-9_-]{8,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{8,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{10,}/g,
  /\bxox[abposr]-[A-Za-z0-9-]{8,}/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{8,}/g,
  /\bAIza[0-9A-Za-z_-]{10,}/g,
  /\bya29\.[0-9A-Za-z_-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g,
];
const RX_BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]{4,}/gi;
const RX_SECRET_KV = /(?<![\p{L}\p{N}_])(token|api[_-]?key|apikey|secret|password|passwd|pwd|пароль|токен|код|code|otp|pin)(\s*[:=]\s*|\s+)(?=[^\s]*\d)[^\s,;]+/giu;
const RX_LONG_HEX = /\b[A-Fa-f0-9]{32,}\b/g;
const RX_LONG_B64 = /(?<![\p{L}\p{N}_/-])(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[A-Za-z])[A-Za-z0-9+/_-]{40,}={0,2}/gu;
const RX_PHONE = /(?<![\p{L}\p{N}])\+\d[\d\s().-]{8,}\d/gu;
const RX_PHONE_KZ = /(?<![\p{N}])8[\s-]?\(?7\d{2}\)?[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}(?!\d)/gu;   // 8 (701) 234-56-78
const RX_CODE_NEAR = /(?<![\p{L}\p{N}_])(код|кода|коду|кодом|code|pin|otp|пароль|пароля|password|passcode)(?![\p{L}])([^\n\d]{0,40}?)(\d{4,8})(?!\d)/giu; // «код подтверждения 482915», «your code is 482915»
const RX_IIN = /(?<![\p{N}])\d{12}(?![\p{N}])/gu;                                                   // ИИН/БИН
const RX_IBAN = /\b[A-Z]{2}\d{2}[A-Z0-9]{10,30}\b/g;
const RX_CARD = /\b\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{1,7}\b/g;
// абсолютный путь; папки с пробелами («project/…») поглощаются, если дальше снова идёт «/»
// Windows: C:\Users\name\… или \\server\share\… — оставляем только последнее имя.
const RX_WIN_PATH = /(^|[\s"'`(=:,])((?:[A-Za-z]:|\\\\[^\s\\"'`<>]+)(?:[\\/][^\s\\/"'`<>)]+)+[\\/]?)/g;
// Папка пользователя (в том числе имя с пробелом): C:\Users\Имя Фамилия\, /c/Users/x/ (Git Bash), /mnt/c/Users/x/ (WSL), /home/x/.
const RX_USER_DIR = /((?:^|[\\/])(?:Users|home)[\\/])[^\\/\n"'`<>|]{1,64}?(?=[\\/])/g;
const RX_ABS_PATH = /(^|[\s"'`(=:,])((?:~|\/(?:Users|home|mnt|[a-z](?=\/)|private|tmp|var|Volumes|etc|opt|Library|Applications|System))(?:\/[^\s"'`<>)]+)+(?:(?:\s[^\s"'`<>)/]+){1,3}(?:\/[^\s"'`<>)]+)+)*)/g;

/** Убирает почту, ключи, токены, пароли, телефоны, номера карт, хвосты ссылок и полные пути. */
export function redact(s) {
  if (s == null) return '';
  s = String(s);
  s = s.replace(RX_CLAUDE_URL, '[ссылка]');
  s = s.replace(RX_URL, (m, host) => (host ? host.replace(/^[^@]*@/, '') : '[ссылка]'));
  s = s.replace(RX_EMAIL, '[почта]');
  for (const rx of RX_KEYS) s = s.replace(rx, '[ключ]');
  s = s.replace(RX_BEARER, 'Bearer [скрыто]');
  s = s.replace(RX_SECRET_KV, (m, k, sep) => k + (sep.trim() ? sep.trim() + ' ' : ' ') + '[скрыто]');
  s = s.replace(RX_LONG_HEX, '[скрыто]');
  s = s.replace(RX_LONG_B64, '[скрыто]');
  s = s.replace(RX_CODE_NEAR, (m, k, mid) => k + mid + '[скрыто]');
  s = s.replace(RX_PHONE, '[номер]');
  s = s.replace(RX_PHONE_KZ, '[номер]');
  s = s.replace(RX_IBAN, '[счёт]');
  s = s.replace(RX_IIN, '[номер]');
  s = s.replace(RX_CARD, '[номер]');
  s = s.replace(RX_USER_DIR, '$1…');
  s = s.replace(RX_ABS_PATH, (m, pre, p) => pre + '…/' + (p.replace(/\/+$/, '').split('/').pop() || ''));
  s = s.replace(RX_WIN_PATH, (m, pre, p) => pre + '…\\' + (p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || ''));
  return s;
}

/** Короткая безопасная подпись. */
export function label(s, n = LABEL_MAX) { return clip(redact(s), n); }

/** Заголовок задания по времени — только текст в первых [скобках], ≤ 60 знаков. */
export function bracketTitle(prompt) {
  const m = /^\s*\[([^\]\n]{1,300})\]/.exec(String(prompt || ''));
  return m ? label(m[1], TITLE_MAX) : null;
}

/** FNV-1a 32 бит → 8 hex. Для сопоставления строк без хранения самого текста. */
export function textHash(s) {
  const str = String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, 300);
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

export const HOST_ID_RX = /^local_[A-Za-z0-9-]{1,64}$/;
const SESSION_ID_RX = /^[A-Za-z0-9][A-Za-z0-9-]{0,79}$/;
const AGENT_ID_RX = /^[A-Za-z0-9]{6,40}$/;
const SUBAGENT_ID_RX = /^a[0-9a-f]{16}$/;

/** Ссылка «открыть чат» (ТЗ п. 6) — только для проверенного hostSessionId. */
export function chatLink(hostSessionId) {
  return typeof hostSessionId === 'string' && HOST_ID_RX.test(hostSessionId)
    ? 'claude://code/continue?session=' + hostSessionId : null;
}

/** Папка проекта Claude Code для cwd: каждый не-латинский/не-цифровой знак → «-». */
export function encodeCwd(cwd) { return String(cwd || '').replace(/[^a-zA-Z0-9]/g, '-'); }

function joinPath(...parts) {
  return parts.filter((p) => p !== '' && p != null).join('/').replace(/\/{2,}/g, '/');
}

// ───────────────────────── классификация действий ─────────────────────────

const TTS_WORDS = /озвуч|голос|диктор|реплик|\btts\b|\bvo\b|voice ?over|voicedesign/i;
const CHECK_WORDS = /whisper|провер|\bqa\b|сверк/i;

/** Подпись тяжёлой задачи («кто: что») → вид работы. */
export function classifyHeavyLabel(text) {
  const t = String(text || '');
  if (TTS_WORDS.test(t)) return 'tts';
  if (CHECK_WORDS.test(t)) return 'check';
  return 'render';
}

const READ_CMDS = new Set(['cat', 'head', 'tail', 'less', 'more', 'grep', 'egrep', 'rg', 'ls', 'find', 'wc', 'jq',
  'stat', 'file', 'du', 'df', 'sed', 'awk', 'sort', 'uniq', 'diff', 'cmp', 'md5', 'shasum', 'mdls', 'tree', 'readlink',
  'realpath', 'basename', 'dirname', 'xxd', 'od', 'strings', 'plutil', 'sqlite3', 'cut', 'tr', 'column', 'nl', 'mdfind']);
const FILE_CMDS = new Set(['mkdir', 'cp', 'mv', 'rm', 'rmdir', 'touch', 'ln', 'chmod', 'chown', 'tar', 'zip', 'unzip',
  'ditto', 'rsync', 'install', 'trash']);
const PROC_CMDS = new Set(['ps', 'pgrep', 'pkill', 'kill', 'killall', 'top', 'lsof', 'vm_stat', 'memory_pressure',
  'sysctl', 'pmset', 'caffeinate', 'uptime', 'launchctl']);

/** Тела heredoc (`<<EOF … EOF`) — это данные, а не команда: вырезаются. Here-string `<<<` не трогается. */
export function stripHeredocs(cmd) {
  const s = String(cmd || '');
  const rx = /(?<!<)<<(-?)[ \t]*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2/g;
  let m, out = '', last = 0;
  while ((m = rx.exec(s))) {
    if (m.index < last) continue;
    const lineEnd = s.indexOf('\n', m.index + m[0].length);
    if (lineEnd < 0) break;
    const endRx = new RegExp('\\n' + (m[1] ? '\\t*' : '') + m[3] + '[ \\t]*(?=\\n|$)', 'g');
    endRx.lastIndex = lineEnd;
    const e = endRx.exec(s);
    const bodyEnd = e ? e.index + e[0].length : s.length;
    out += s.slice(last, lineEnd);
    last = bodyEnd;
    rx.lastIndex = bodyEnd;
  }
  return out + s.slice(last);
}

/** Команда → сегменты (конвейер, &&, ||, ;, перевод строки, $(…)); в сегменте — слова без кавычек. */
export function shellSegments(cmd) {
  const s = stripHeredocs(cmd).slice(0, 20000);
  const segs = [];
  let words = [], w = '', inWord = false, q = null;
  const endWord = () => { if (inWord) { words.push(w); w = ''; inWord = false; } };
  const endSeg = () => { endWord(); if (words.length) segs.push(words); words = []; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q === "'") { if (c === "'") q = null; else w += c; continue; }
    if (q === '"') {
      if (c === '\\' && i + 1 < s.length) { w += s[++i]; continue; }
      if (c === '"') q = null; else w += c;
      continue;
    }
    if (c === "'" || c === '"') { q = c; inWord = true; continue; }
    if (c === '\\' && i + 1 < s.length) { if (s[i + 1] !== '\n') { w += s[i + 1]; inWord = true; } i++; continue; }
    if (c === '#' && !inWord) { const nl = s.indexOf('\n', i); i = nl < 0 ? s.length : nl - 1; continue; }
    if (c === '$' && s[i + 1] === '(') { endSeg(); i++; continue; }
    if ('\n;|&()`{}'.includes(c)) { endSeg(); continue; }
    if (c === ' ' || c === '\t' || c === '\r') { endWord(); continue; }
    w += c; inWord = true;
  }
  endSeg();
  return segs.slice(0, 60);
}

const WRAPPERS = new Set(['sudo', 'nice', 'time', 'env', 'exec', 'command', 'nohup', 'caffeinate', 'timeout', 'gtimeout', 'xargs',
  'then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', 'eval', 'builtin', 'arch']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);
const INTERPRETERS = /^(python[0-9.]*|node|deno|bun|ruby|perl|osascript|swift|php|Rscript)$/;
const SCRIPT_RX = /^[A-Za-z0-9_.-]{1,40}\.(py|mjs|cjs|js|sh|swift|rb|applescript|scpt)$/;
const base = (w) => String(w || '').split(/[\\/]/).pop();

/** Сегмент → {exe, path, args, script}: исполняемый файл после VAR=…, sudo/nice/timeout…; script — первый файл интерпретатора. */
function segInfo(words) {
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) { i++; continue; }
    if (WRAPPERS.has(base(w))) { i++; while (i < words.length && (/^-/.test(words[i]) || /^\d+[smhd]?$/.test(words[i]))) i++; continue; }
    break;
  }
  if (i >= words.length) return null;
  const path = words[i];
  const exe = base(path);
  const args = words.slice(i + 1);
  let script = null, scriptIdx = -1;
  if (SHELLS.has(exe) || INTERPRETERS.test(exe) || /\/\.venv\/bin\/python|\/bin\/python/.test(path)) {
    for (let k = 0; k < args.length; k++) {
      const a = args[k];
      if (a === '-m' && args[k + 1]) { script = args[k + 1]; scriptIdx = k + 1; break; }
      if (a === '-c' || a === '-e') { scriptIdx = -2; break; }
      if (a === '-') { break; }
      if (/^-/.test(a)) continue;
      script = a; scriptIdx = k; break;
    }
  }
  return { exe, path, args, script: script ? base(script) : null, scriptPath: script, scriptIdx, inline: scriptIdx === -2 };
}

/** Разбор Bash-команды по исполняемым файлам (тела heredoc и строки в кавычках не участвуют, кроме аргументов самих программ). */
export function bashCommands(command, depth = 0) {
  const out = [];
  for (const words of shellSegments(command)) {
    const g = segInfo(words);
    if (!g) continue;
    // bash -c "…" — разбираем вложенную команду (один уровень)
    if (SHELLS.has(g.exe) && g.inline && depth < 1) {
      const k = g.args.indexOf('-c');
      if (k >= 0 && g.args[k + 1]) { for (const x of bashCommands(g.args[k + 1], depth + 1)) out.push(x); continue; }
    }
    out.push(g);
  }
  return out;
}

/**
 * Bash-команда → {kind, label, heavyLabel?, ttsLock?}. Смотрятся только запускаемые программы и их аргументы
 * (не тела heredoc и не текст внутри python -c/скриптов). В подпись идут фиксированные слова, имя скрипта без пути
 * или подпись очереди heavy «кто: что». Правила по порядку — STATE.md.
 */
export function classifyBash(command) {
  const cmds = bashCommands(command);
  const has = (pred) => cmds.find(pred);
  // 1. очередь тяжёлых задач: heavy.sh "<кто: что>" …
  for (const g of cmds) {
    let lbl = null;
    if (g.exe === 'heavy.sh') lbl = g.args.find((a) => !/^-/.test(a)) || null;
    else if (SHELLS.has(g.exe) && g.script === 'heavy.sh') lbl = g.args[g.scriptIdx + 1] || null;
    if (g.exe === 'heavy.sh' || g.script === 'heavy.sh') {
      const k = classifyHeavyLabel(lbl);
      return { kind: k === 'tts' ? 'tts' : 'render', label: label('очередь heavy: ' + (lbl || 'задача')), heavyLabel: lbl ? clip(lbl, 120) : null };
    }
  }
  // 2. замки: Studio и кабина озвучки (mkdir — занять, rmdir — освободить)
  for (const g of cmds) {
    if (g.exe !== 'mkdir' && g.exe !== 'rmdir') continue;
    if (g.args.some((a) => a.includes('browser.lock'))) return { kind: 'studio', label: g.exe === 'rmdir' ? 'освобождает студию' : 'занимает студию' };
    if (g.args.some((a) => a.includes('tts.lock'))) {
      return g.exe === 'rmdir' ? { kind: 'tts', label: 'освобождает кабину озвучки', ttsLock: 'release' } : { kind: 'tts', label: 'озвучка (замок напрямую)', ttsLock: 'take' };
    }
  }
  if (has((g) => ['open', 'curl', 'wget'].includes(g.exe) && g.args.some((a) => /studio\.youtube\.com/i.test(a)))) return { kind: 'studio', label: 'Studio' };
  // 3. озвучка
  if (has((g) => /^(tts_run\.sh|tts_py\.sh|tts_locked\.sh|say|kokoro|piper)$/.test(g.exe) && (g.exe !== 'say' || g.args.includes('-v'))
    || /emotive-tts/.test(g.path) || (g.script && (/^(tts_run\.sh|tts_py\.sh|tts_locked\.sh)$/.test(g.script) || /tts|onevoice|chunks_matched|voicedesign|^vd\.py$/i.test(g.script))))) {
    return { kind: 'tts', label: 'озвучка (TTS)' };
  }
  // 4. проверки качества
  if (has((g) => /^(whisper|whisper-cli|mlx_whisper|whisper-cpp)$/.test(g.exe) || (g.script && /whisper|qa_check|voice_check|vo_recheck|av_sync|spk_embed|grey_zone/i.test(g.script)))) {
    return { kind: 'render', label: 'проверка: whisper/QA' };
  }
  // 5. видео
  if (has((g) => g.exe === 'ffmpeg')) return { kind: 'video', label: 'ffmpeg: сборка видео' };
  // 6. рендер
  if (has((g) => g.exe === 'blender' || /Blender\.app/.test(g.path))) return { kind: 'render', label: 'Blender: рендер' };
  if (has((g) => (/chrome|chromium/i.test(g.path) && g.args.some((a) => /^--headless/.test(a))) || /^(remotion|puppeteer|playwright)$/.test(g.exe)
    || (g.exe === 'npx' && /^(remotion|playwright|puppeteer)/.test(g.args[0] || '')))) return { kind: 'render', label: 'рендер (headless)' };
  if (has((g) => g.exe === 'magick' || g.exe === 'convert' || (g.script && /render/i.test(g.script)))) return { kind: 'render', label: 'рендер' };
  // 7. браузер из терминала
  if (has((g) => (g.exe === 'osascript' && g.args.some((a) => /safari|google chrome/i.test(a))) || (g.exe === 'open' && g.args.includes('-a') && g.args.some((a) => /safari|chrome/i.test(a))))) {
    return { kind: 'browser', label: 'управляет браузером' };
  }
  if (has((g) => g.exe === 'ffprobe')) return { kind: 'reading', label: 'ffprobe: смотрит медиафайл' };
  // 8. сеть
  if (has((g) => g.exe === 'curl' || g.exe === 'wget')) return { kind: 'web_search', label: 'запрос в сеть' };
  const first = cmds.find((g) => !['cd', 'export', 'set', 'source', '.', 'local', 'unset', 'pushd', 'popd', 'true', ':', 'trap', 'shopt', 'setopt', 'umask'].includes(g.exe));
  if (!first) return { kind: 'command', label: 'команда в терминале' };
  const w = first.exe;
  if (w === 'git') return { kind: 'command', label: 'git' };
  if (w === 'sleep' || w === 'wait') return { kind: 'command', label: 'ждёт' };
  if (w === 'date') return { kind: 'command', label: 'сверяет время' };
  // 9. скрипты
  if (SHELLS.has(w) || INTERPRETERS.test(w) || /\.(py|mjs|js|sh)$/.test(w) || /\/bin\/python/.test(first.path) || w === 'npx' || w === 'npm') {
    const name = /\.(py|mjs|cjs|js|sh|swift|rb)$/.test(w) ? w : first.script;
    if (name && SCRIPT_RX.test(name)) return { kind: 'command', label: label('скрипт: ' + name) };
    const who = /^python|\/bin\/python/.test(w) || /\/bin\/python/.test(first.path) ? 'python' : w;
    return { kind: 'command', label: label(who + '-скрипт') };
  }
  if (READ_CMDS.has(w)) return { kind: 'reading', label: 'читает файлы' };
  if (FILE_CMDS.has(w)) return { kind: 'command', label: 'файловые операции' };
  if (PROC_CMDS.has(w)) return { kind: 'command', label: 'проверяет процессы' };
  if (w === 'open') return { kind: 'command', label: 'открывает файл или приложение' };
  return { kind: 'command', label: 'команда в терминале' };
}

const BROWSER_PREFIXES = ['mcp__claude-in-chrome__', 'mcp__Claude_Browser__', 'mcp__Control_Chrome__',
  'mcp__computer-use__', 'mcp__remote-devices__', 'mcp__playwright__', 'mcp__puppeteer__'];
const BROWSER_ACTIONS = {
  navigate: 'открывает страницу', open_url: 'открывает страницу', computer: 'работает в браузере',
  browser_batch: 'работает в браузере', read_page: 'читает страницу', get_page_text: 'читает страницу',
  get_page_content: 'читает страницу', find: 'ищет на странице', form_input: 'заполняет форму',
  javascript_tool: 'скрипт на странице', execute_javascript: 'скрипт на странице',
  tabs_context_mcp: 'вкладки', tabs_create_mcp: 'вкладки', tabs_close_mcp: 'вкладки', tabs_context: 'вкладки',
  tabs_create: 'вкладки', tabs_close: 'вкладки', tabs_select: 'вкладки', list_tabs: 'вкладки',
  screenshot: 'смотрит экран', upload_image: 'загружает файл', file_upload: 'загружает файл',
  gif_creator: 'записывает экран', preview_start: 'открывает превью', resize_window: 'окно браузера',
  read_console_messages: 'консоль страницы', read_network_requests: 'сеть страницы',
};

function toolTail(name) { const i = name.lastIndexOf('__'); return i >= 0 ? name.slice(i + 2) : name; }
function mcpServer(name) { const m = /^mcp__(.+?)__/.exec(name); return m ? m[1] : null; }
const isPlanTool = (n) => n === 'update_plan' || n.endsWith('__update_plan');
const isWrapTool = (n) => n === 'wrap_up' || n.endsWith('__wrap_up');
const isSendTool = (n) => n === 'SendMessage' || n === 'send_message' || n.endsWith('__send_message');
const isAgentTool = (n) => n === 'Agent' || n === 'Task';

/** Инструмент → {kind, label}. Для Bash смотрит на команду (classifyBash), для прочих — только имя. */
export function classifyTool(name, input) {
  name = String(name || '');
  input = input && typeof input === 'object' ? input : {};
  if (name === 'Bash') return classifyBash(input.command);
  if (['Read', 'NotebookRead', 'LS', 'View'].includes(name)) return { kind: 'reading', label: 'читает файлы' };
  if (['Grep', 'Glob', 'Search'].includes(name)) return { kind: 'reading', label: 'ищет в файлах' };
  if (['Edit', 'MultiEdit', 'Write', 'NotebookEdit'].includes(name)) return { kind: 'typing', label: 'правит файлы' };
  if (name === 'WebSearch' || name === 'web_search') return { kind: 'web_search', label: 'поиск в интернете' };
  if (name === 'WebFetch' || name === 'web_fetch') return { kind: 'web_search', label: 'читает веб-страницу' };
  for (const p of BROWSER_PREFIXES) {
    if (name.startsWith(p)) return { kind: 'browser', label: 'браузер: ' + (BROWSER_ACTIONS[toolTail(name)] || 'действие') };
  }
  if (isAgentTool(name)) {
    // описание задачи помощника в подпись не идёт (нет в белом списке ТЗ 12.3)
    return { kind: 'subagents', label: input.run_in_background === true ? 'запускает фонового помощника' : 'запускает помощника' };
  }
  if (isSendTool(name)) return { kind: 'messaging', label: 'пишет другому агенту' };
  if (name === 'SendUserFile') return { kind: 'messaging', label: 'отправляет файл пользователю' };
  if (name === 'AskUserQuestion') return { kind: 'other', label: 'спрашивает пользователя' };
  if (isPlanTool(name) || name === 'TodoWrite') return { kind: 'other', label: 'обновляет план' };
  if (isWrapTool(name)) return { kind: 'typing', label: 'подводит итог' };
  if (/^Cron(Create|Delete|List)$/.test(name)) return { kind: 'other', label: 'задания по времени' };
  if (name === 'Skill') return { kind: 'other', label: 'использует навык' };
  if (name === 'ToolSearch') return { kind: 'other', label: 'подбирает инструменты' };
  if (['TaskStop', 'TaskOutput', 'Monitor', 'BashOutput', 'KillShell', 'KillBash'].includes(name)) return { kind: 'command', label: 'фоновые задачи' };
  if (name.startsWith('Artifact')) return { kind: 'typing', label: 'публикует страницу' };
  const srv = mcpServer(name);
  if (srv) {
    if (srv === 'visualize') return { kind: 'typing', label: 'рисует схему' };
    if (srv === 'PDF_Tools') return { kind: 'reading', label: 'работает с PDF' };
    if (srv === 'scheduled-tasks') return { kind: 'other', label: 'задачи по расписанию' };
    if (srv === 'ccd_session_mgmt') return { kind: 'other', label: 'управляет сессиями' };
    if (srv.startsWith('ccd_')) return { kind: 'other', label: 'интерфейс Claude' };
    if (/^[A-Za-z][A-Za-z0-9_-]{1,23}$/.test(srv) && !/^[0-9a-f-]{20,}$/i.test(srv)) return { kind: 'other', label: label('инструмент: ' + srv.replace(/_/g, ' ')) };
    return { kind: 'other', label: 'внешний сервис' };
  }
  if (/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(name)) return { kind: 'other', label: name };
  return { kind: 'other', label: 'инструмент' };
}

// ───────────────────────── cron ─────────────────────────

function parseCronField(f, lo, hi) {
  const set = new Set();
  for (const part of String(f).split(',')) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part.trim());
    if (!m) return null;
    let a, b;
    if (m[1] === '*') { a = lo; b = hi; } else { a = +m[2]; b = m[3] != null ? +m[3] : (m[4] ? hi : a); }
    const step = m[4] ? +m[4] : 1;
    if (step < 1 || a < lo || b > hi || a > b) return null;
    for (let v = a; v <= b; v += step) set.add(v);
  }
  return set;
}

/** Разбор cron из 5 полей (местное время). null — непонятное выражение. */
export function parseCron(expr) {
  const f = String(expr || '').trim().split(/\s+/);
  if (f.length !== 5) return null;
  const min = parseCronField(f[0], 0, 59), hour = parseCronField(f[1], 0, 23), dom = parseCronField(f[2], 1, 31),
    mon = parseCronField(f[3], 1, 12), dowRaw = parseCronField(f[4], 0, 7);
  if (!min || !hour || !dom || !mon || !dowRaw) return null;
  const dow = new Set([...dowRaw].map((d) => d % 7));
  return { min: [...min].sort((a, b) => a - b), hour: [...hour].sort((a, b) => a - b), dom, mon, dow,
    domAny: f[2] === '*', dowAny: f[4] === '*' };
}

/** Ближайшее срабатывание строго после afterMs (мс, местное время процесса) или null (≤ 400 дней). */
export function nextCronFire(expr, afterMs) {
  const c = typeof expr === 'string' ? parseCron(expr) : expr;
  if (!c) return null;
  const after = new Date(afterMs);
  for (let i = 0; i <= 400; i++) {
    const day = new Date(after.getFullYear(), after.getMonth(), after.getDate() + i);
    if (!c.mon.has(day.getMonth() + 1)) continue;
    const domOk = c.dom.has(day.getDate()), dowOk = c.dow.has(day.getDay());
    const dayOk = c.domAny && c.dowAny ? true : c.domAny ? dowOk : c.dowAny ? domOk : (domOk || dowOk);
    if (!dayOk) continue;
    for (const h of c.hour) {
      for (const m of c.min) {
        const t = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m, 0, 0).getTime();
        if (t > afterMs) return t;
      }
    }
  }
  return null;
}

function pad2(n) { return String(n).padStart(2, '0'); }

/** «22:04», «завтра 06:13», «4.12 06:13». */
export function fireLabel(t, nowMs) {
  const d = new Date(t), n = new Date(nowMs);
  const hm = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  const dayDiff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(n.getFullYear(), n.getMonth(), n.getDate())) / 86400000);
  if (dayDiff === 0) return hm;
  if (dayDiff === 1) return 'завтра ' + hm;
  return d.getDate() + '.' + pad2(d.getMonth() + 1) + ' ' + hm;
}

// ───────────────────────── журнал: строки ─────────────────────────

const DEC = new TextDecoder('utf-8');
const NL = 10;

/**
 * Делит кусок байт на строки JSONL.
 * dropFirst — кусок начат не с начала строки: первый отрезок (до первого \n) — хвост чужой строки.
 * Возвращает {lines:[[s,e)], head:[0,h)|null, tail:[t,len)|null, noNewline}.
 */
export function splitChunk(buf, dropFirst) {
  const lines = [];
  let i = 0, head = null;
  if (dropFirst) {
    const nl = buf.indexOf(NL, 0);
    if (nl === -1) return { lines, head: [0, buf.length], tail: null, noNewline: true };
    head = [0, nl];
    i = nl + 1;
  }
  while (i < buf.length) {
    const nl = buf.indexOf(NL, i);
    if (nl === -1) break;
    if (nl > i) lines.push([i, nl]);
    i = nl + 1;
  }
  const tail = i < buf.length ? [i, buf.length] : null;
  return { lines, head, tail, noNewline: !dropFirst && lines.length === 0 && tail !== null && i === 0 };
}

function concatBytes(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0); out.set(b, a.length);
  return out;
}

// Типы записей, которые офису не нужны (и часть из них приватна) — пропускаются без разбора.
const SKIP_TYPES = new Set(['api-request', 'api-request-blob', 'file-history-snapshot', 'file-history-delta',
  'queue-operation', 'tools-used', 'bridge-session', 'atis-latch', 'mode', 'relocated', 'last-prompt',
  'agent-name', 'permission-mode', 'summary', 'pr-link', 'tag']);
const KEEP_TYPES = new Set(['assistant', 'user', 'attachment', 'system', 'custom-title']);

function quickType(bytes) {
  const head = DEC.decode(bytes.subarray(0, Math.min(bytes.length, 64)));
  const m = /^\{"type":"([a-z-]+)"/.exec(head);
  return m ? m[1] : null;
}

/** Строка журнала (байты) → компактные события. Неразобранная строка → []. */
export function parseLineBytes(bytes, pos) {
  const qt = quickType(bytes);
  if (qt && SKIP_TYPES.has(qt)) return [];
  let o;
  try { o = JSON.parse(DEC.decode(bytes)); } catch { return []; }
  return extractEvents(o, pos);
}

const RX_LIGHT_TS = /"timestamp":"(\d{4}-\d\d-\d\dT[0-9:.]+Z?)"/g;
const RX_LIGHT_SRC = /"sourceToolAssistantUUID":"([0-9a-f-]{8,64})"/;
const RX_LIGHT_ORIGIN = /"origin":\{"kind":"(human)"/;

/**
 * Хвост строки, начало которой не прочитано (или строка слишком длинная).
 * Из последних 8 КБ берутся только: время, id ассистентской записи, на которую пришёл результат,
 * и признак «сообщение пользователя». Текст не берётся.
 */
export function lightExtract(bytes, pos) {
  const part = bytes.length > 8192 ? bytes.subarray(bytes.length - 8192) : bytes;
  const s = DEC.decode(part);
  let t = null, m;
  RX_LIGHT_TS.lastIndex = 0;
  while ((m = RX_LIGHT_TS.exec(s))) t = Date.parse(m[1]);
  const out = [];
  const src = RX_LIGHT_SRC.exec(s);
  if (src) out.push({ k: 'resolved', t, pos, src: src[1] });
  if (RX_LIGHT_ORIGIN.test(s)) out.push({ k: 'human', t, pos });
  return out;
}

function tsOf(o) { const t = o && o.timestamp ? Date.parse(o.timestamp) : NaN; return Number.isFinite(t) ? t : null; }
function textOf(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((b) => (b && b.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('\n');
  return '';
}
function num(x) { return typeof x === 'number' && Number.isFinite(x) ? x : null; }
function validLocal(x) { return typeof x === 'string' && HOST_ID_RX.test(x) ? x : null; }

function sanitizePlanInput(inp) {
  const p = {};
  if (Array.isArray(inp.items)) {
    p.items = inp.items.slice(0, 30).map((it) => ({
      content: label(it && (it.content ?? it.title ?? it.text), 120),
      status: ['pending', 'in_progress', 'completed'].includes(it && it.status) ? it.status : 'pending',
    }));
  }
  if (inp.advance === true) p.advance = true;
  if (Array.isArray(inp.done)) p.done = inp.done.filter((n) => Number.isInteger(n) && n > 0 && n <= 100);
  if (Number.isInteger(inp.start) && inp.start > 0 && inp.start <= 100) p.start = inp.start;
  return p;
}

function sanitizeTodos(inp) {
  if (!Array.isArray(inp.todos)) return {};
  return { items: inp.todos.slice(0, 30).map((it) => ({
    content: label(it && (it.content ?? it.activeForm), 120),
    status: ['pending', 'in_progress', 'completed'].includes(it && it.status) ? it.status : 'pending',
  })) };
}

function sanitizeWrap(inp) {
  const actions = Array.isArray(inp.actions) ? inp.actions.slice(0, 4).map((a) => label(a && (a.label || a.action), 40)).filter(Boolean) : [];
  return { recap: label(inp.recap, 400), ask: inp.ask ? label(inp.ask, 200) : null, actions, blocked: inp.blocked === true };
}

function sanitizeAsk(inp) {
  const qs = Array.isArray(inp.questions) ? inp.questions : (inp.question ? [inp] : []);
  return qs.slice(0, 4).map((q) => ({
    question: label(q && q.question, 300),
    header: q && q.header ? label(q.header, 40) : null,
    options: Array.isArray(q && q.options) ? q.options.slice(0, 6).map((o) => label(typeof o === 'string' ? o : o && o.label, 60)).filter(Boolean) : [],
    multiSelect: !!(q && q.multiSelect),
  })).filter((q) => q.question);
}

/** Флаг «повтор» неизвестен (CronList его не отдаёт): «M H D Mon *» с числом и месяцем — разовое, иначе повтор. */
export function guessRecurring(expr) { return !/^\S+\s+\S+\s+\d+\s+\d+\s+\*$/.test(String(expr || '').trim()); }

function cronJob(j) {
  if (!j || typeof j !== 'object') return null;
  const id = typeof j.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(j.id) ? j.id : null;
  const expr = typeof j.cron === 'string' ? clip(j.cron, 60) : null;
  if (!id || !expr) return null;
  // заголовок и текст задания из результата CronList / переноса не берём (ТЗ 12.3) — он придёт из входа CronCreate по id
  return { id, expr, recurring: typeof j.recurring === 'boolean' ? j.recurring : guessRecurring(expr),
    createdAt: num(j.createdAt), nextFireAt: num(j.nextFireAt) };
}

function taskEventFrom(text, t, pos) {
  const s = String(text || '');
  const g = (tag) => { const m = new RegExp('<' + tag + '>([^<]{1,200})</' + tag + '>').exec(s); return m ? m[1].trim() : null; };
  const taskId = g('task-id'), toolUseId = g('tool-use-id'), status = g('status');
  if (!taskId && !toolUseId) return null;
  return { k: 'task', t, pos, taskId: taskId && /^[A-Za-z0-9_-]{1,64}$/.test(taskId) ? taskId : null,
    toolUseId: toolUseId && /^[A-Za-z0-9_-]{1,80}$/.test(toolUseId) ? toolUseId : null,
    status: status && /^[a-z_]{1,20}$/.test(status) ? status : null };
}

function originEvent(origin, text, t, pos, isMeta) {
  const kind = origin && origin.kind;
  if (kind === 'human') return { k: 'human', t, pos };
  if (kind === 'peer') return { k: 'peer', t, pos, from: validLocal(origin.from) };
  if (kind === 'task-notification') return taskEventFrom(text, t, pos);
  return null;
}

function toolEvent(b, t, pos, mid, uuid) {
  const name = String(b.name || '').slice(0, 120);
  const input = b.input && typeof b.input === 'object' ? b.input : {};
  const cls = classifyTool(name, input);
  const ev = { k: 'tool', t, pos, mid, uuid, id: typeof b.id === 'string' ? b.id : null, name, kind: cls.kind, label: cls.label };
  if (isPlanTool(name)) ev.plan = sanitizePlanInput(input);
  else if (name === 'TodoWrite') ev.plan = sanitizeTodos(input);
  else if (isWrapTool(name)) ev.wrap = sanitizeWrap(input);
  else if (name === 'AskUserQuestion') ev.ask = sanitizeAsk(input);
  else if (name === 'CronCreate') ev.cron = { expr: clip(input.cron, 60), recurring: typeof input.recurring === 'boolean' ? input.recurring : guessRecurring(input.cron), title: bracketTitle(input.prompt), ph: textHash(input.prompt) };
  else if (name === 'CronDelete') ev.cronDel = typeof input.id === 'string' ? clip(input.id, 40) : null;
  else if (isAgentTool(name)) ev.agent = { descH: input.description ? textHash(input.description) : null,
    type: input.subagent_type ? label(input.subagent_type, 40) : null, background: input.run_in_background === true };
  else if (isSendTool(name)) {
    const to = input.session_id ?? input.to ?? input.recipient ?? input.sessionId;
    if (typeof to === 'string') {
      // id сессии/помощника — как есть; имя — только хэшем (сравнивается с именами команды)
      if (to === '*' || HOST_ID_RX.test(to) || SUBAGENT_ID_RX.test(to)) ev.msgTo = to;
      else ev.msgTo = '#' + textHash(to.toLowerCase());
    } else ev.msgTo = null;
  } else if (name === 'Bash') {
    if (cls.heavyLabel) ev.heavyLabel = cls.heavyLabel;
    if (cls.ttsLock) ev.ttsLock = cls.ttsLock;
    if (input.run_in_background === true) ev.bg = true;
    const to = num(input.timeout);
    if (to) ev.timeoutMs = Math.min(to, 600000);
  }
  return ev;
}

/** Разобранная запись журнала → компактные события (только белый список полей). */
export function extractEvents(o, pos) {
  const out = [];
  if (!o || typeof o !== 'object' || !KEEP_TYPES.has(o.type)) return out;
  const t = tsOf(o);
  if (o.type === 'custom-title') {
    if (typeof o.customTitle === 'string') out.push({ k: 'title', pos, v: clip(o.customTitle, 80) });
    return out;
  }
  if (o.type === 'system') {
    if (o.subtype === 'compact_boundary') out.push({ k: 'compact', t, pos });
    else if (o.subtype === 'api_error') out.push({ k: 'apiErr', t, pos });
    return out;
  }
  if (o.type === 'attachment') {
    const a = o.attachment || {};
    if (a.type === 'queued_command') {
      const ta = Number.isFinite(Date.parse(a.timestamp)) ? Date.parse(a.timestamp) : t;
      const ev = originEvent(a.origin, a.commandMode === 'task-notification' ? a.prompt : '', ta, pos);
      if (ev) out.push(ev);
    } else if (a.type === 'session_cron_carry' && Array.isArray(a.tasks)) {
      out.push({ k: 'cronBase', t, pos, jobs: a.tasks.map(cronJob).filter(Boolean) });
    }
    return out;
  }
  const m = o.message && typeof o.message === 'object' ? o.message : {};
  if (o.type === 'assistant') {
    const mid = typeof m.id === 'string' ? m.id : (o.uuid || 'pos' + pos);
    const uuid = typeof o.uuid === 'string' ? o.uuid : null;
    if (o.isApiErrorMessage) out.push({ k: 'apiErr', t, pos });
    const u = m.usage;
    if (u && typeof u === 'object') {
      const tok = (num(u.input_tokens) || 0) + (num(u.cache_read_input_tokens) || 0) + (num(u.cache_creation_input_tokens) || 0);
      if (tok > 0) out.push({ k: 'usage', t, pos, tokens: tok });
    }
    const content = Array.isArray(m.content) ? m.content : [];
    content.forEach((b, bi) => {
      if (!b || typeof b !== 'object') return;
      if (b.type === 'text') out.push({ k: 'text', t, pos, bi, mid });
      else if (b.type === 'thinking' || b.type === 'redacted_thinking') out.push({ k: 'think', t, pos, bi, mid });
      else if (b.type === 'tool_use' || b.type === 'server_tool_use') { const ev = toolEvent(b, t, pos, mid, uuid); ev.bi = bi; out.push(ev); }
    });
    if (m.stop_reason === 'end_turn' || m.stop_reason === 'stop_sequence') out.push({ k: 'turnEnd', t, pos });
    return out;
  }
  if (o.type === 'user') {
    const c = m.content;
    const results = Array.isArray(c) ? c.filter((b) => b && b.type === 'tool_result') : [];
    if (results.length) {
      const r = o.toolUseResult && typeof o.toolUseResult === 'object' && !Array.isArray(o.toolUseResult) ? o.toolUseResult : null;
      for (const b of results) {
        const ev = { k: 'result', t, pos, bi: results.indexOf(b), id: typeof b.tool_use_id === 'string' ? b.tool_use_id : null, err: b.is_error === true,
          src: typeof o.sourceToolAssistantUUID === 'string' ? o.sourceToolAssistantUUID : null };
        if (r && results.length === 1) {
          if (r.isAsync === true && typeof r.agentId === 'string' && AGENT_ID_RX.test(r.agentId)) ev.agentId = r.agentId;
          if (typeof r.backgroundTaskId === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(r.backgroundTaskId)) ev.bgTask = r.backgroundTaskId;
          if (typeof r.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(r.id) && ('nextFireAt' in r || 'humanSchedule' in r || 'recurring' in r)) {
            ev.cronId = r.id; ev.cronNext = num(r.nextFireAt);
            if (typeof r.recurring === 'boolean') ev.cronRecurring = r.recurring;
          }
          if (Array.isArray(r.jobs)) ev.jobs = r.jobs.map(cronJob).filter(Boolean);
        }
        // CronCreate без структурного результата: берём только 8-значный id задания из ответа.
        if (!ev.cronId && results.length === 1) {
          const m8 = /\b(?:job|task|задани[ея])\s+([0-9a-f]{8})\b/i.exec(textOf(b.content).slice(0, 300));
          if (m8) ev.cronIdText = m8[1];
        }
        out.push(ev);
      }
      return out;
    }
    const text = textOf(c);
    if (/^\s*\[Request interrupted by user/.test(text)) { out.push({ k: 'interrupt', t, pos }); return out; }
    if (o.origin && typeof o.origin === 'object') {
      const ev = originEvent(o.origin, o.origin.kind === 'task-notification' ? text : '', t, pos);
      if (ev) out.push(ev);
      return out;
    }
    if (o.isMeta === true && o.promptSource === 'system' && /^\s*\[/.test(text)) {
      out.push({ k: 'cronFire', t, pos, ph: textHash(text) });
    }
  }
  return out;
}

const IMPORTANT_TOOL = (e) => e.plan || e.wrap || e.ask || e.cron || e.cronDel || e.agent || e.msgTo != null || e.name === 'CronList';
function isImportant(e) {
  if (e.k === 'tool') return !!IMPORTANT_TOOL(e);
  if (e.k === 'result') return !!(e.agentId || e.bgTask || e.cronId || e.cronIdText || e.jobs);
  return ['human', 'task', 'cronBase', 'title', 'interrupt', 'peer', 'compact', 'cronFire', 'fileSwitch'].includes(e.k);
}

/** Ограничение памяти: важные события остаются, обычные — только последние keep. */
export function trimEvents(events, max, keep) {
  if (events.length <= max) return events;
  const cut = events.length - keep;
  const out = [];
  for (let i = 0; i < events.length; i++) if (i >= cut || isImportant(events[i])) out.push(events[i]);
  return out;
}

/** Событие, нужное для заданий по времени. */
export function isCronEvent(e) {
  if (!e) return false;
  if (e.k === 'tool') return !!(e.cron || e.cronDel || e.name === 'CronList');
  if (e.k === 'result') return !!(e.cronId || e.cronIdText || e.jobs);
  return e.k === 'cronBase' || e.k === 'cronFire';
}

/** Важная запись для указателя: задания + план, итог хода, вопрос пользователю, сообщение пользователя. */
export function isIndexEvent(e) {
  if (!e) return false;
  if (isCronEvent(e)) return true;
  if (e.k === 'tool') return !!(e.plan || e.wrap || e.ask);
  return e.k === 'human';
}

/** Ключ события в файле: позиция строки + вид + номер блока. */
const evKey = (e) => e.pos + '|' + e.k + '|' + (e.bi ?? '') + '|' + (e.id || '');

/** Слияние событий текущего файла: прочитанные — главные, из указателя добавляются только недостающие; порядок — по позиции. */
export function mergeIndexEvents(main, index) {
  if (!index || !index.length) return main;
  const seen = new Set(main.map(evKey));
  const add = index.filter((e) => !seen.has(evKey(e)));
  if (!add.length) return main;
  return main.concat(add).sort((a, b) => a.pos - b.pos);
}

/** Указатель не растёт бесконечно: задания — все; план — с последнего полного списка; итог, вопрос, ответ — последние. */
export function compactIndex(events) {
  let lastFull = -1;
  events.forEach((e, i) => { if (e.k === 'tool' && e.plan && e.plan.items) lastFull = i; });
  const keepLast = (pred, n) => { const idx = []; for (let i = events.length - 1; i >= 0 && idx.length < n; i--) if (pred(events[i])) idx.push(i); return new Set(idx); };
  const wraps = keepLast((e) => e.k === 'tool' && e.wrap, 5), asks = keepLast((e) => e.k === 'tool' && e.ask, 5), humans = keepLast((e) => e.k === 'human', 5);
  return events.filter((e, i) => isCronEvent(e) || (e.k === 'tool' && e.plan && i >= lastFull) || wraps.has(i) || asks.has(i) || humans.has(i));
}

/**
 * Пропуски, которые указатель ещё не прошёл (или не смог прочитать): план и вопрос «могли устареть».
 * Частичные правки плана (advance/done/start) после такого пропуска к плану из-до него не применяются.
 * gaps: [[from, to)] — позиции текущего файла. Возвращает {events, planStale, questionStale}.
 */
export function applyGapStaleness(events, gaps) {
  if (!gaps || !gaps.length) return { events, planStale: false, questionStale: false };
  let lastFullPos = -1, lastWrapPos = -1, planStale = false;
  const out = [];
  for (const e of events) {
    if (e.k === 'tool' && e.plan) {
      if (e.plan.items) lastFullPos = e.pos;
      else if (gaps.some(([a, b]) => b <= e.pos && a >= lastFullPos)) { planStale = true; continue; } // база плана — до пропуска
    }
    if (e.k === 'tool' && e.wrap) lastWrapPos = e.pos;
    out.push(e);
  }
  if (gaps.some(([a]) => a >= lastFullPos)) planStale = true;       // в пропуске мог быть новый полный план
  const questionStale = gaps.some(([a]) => a >= lastWrapPos);       // в пропуске мог быть ответ или новый итог
  return { events: out, planStale, questionStale };
}

/** Компактная копия (без служебных полей) — для указателя и кэша. */
export function compactCronEvent(e) {
  if (e.k === 'tool') {
    const o = { k: 'tool', t: e.t, pos: e.pos, bi: e.bi, mid: e.mid, uuid: e.uuid, id: e.id, name: e.name, kind: e.kind, label: e.label };
    for (const f of ['cron', 'cronDel', 'plan', 'wrap', 'ask']) if (e[f] != null) o[f] = e[f];
    return o;
  }
  if (e.k === 'human') return { k: 'human', t: e.t, pos: e.pos };
  if (e.k === 'result') {
    const o = { k: 'result', t: e.t, pos: e.pos, bi: e.bi, id: e.id, err: !!e.err };
    for (const f of ['cronId', 'cronIdText', 'cronNext', 'cronRecurring', 'jobs']) if (e[f] != null) o[f] = e[f];
    return o;
  }
  if (e.k === 'cronBase') return { k: 'cronBase', t: e.t, pos: e.pos, jobs: e.jobs };
  return { k: 'cronFire', t: e.t, pos: e.pos, ph: e.ph || null };
}

/** Слияние событий одного файла по позиции, без дублей. */
export function mergeCronEvents(a, b) {
  const seen = new Set();
  const out = [];
  for (const e of a.concat(b)) {
    if (!isCronEvent(e)) continue;
    const key = evKey(e);
    if (seen.has(key)) continue;
    seen.add(key); out.push(e);
  }
  out.sort((x, y) => x.pos - y.pos);
  return out;
}

const ENC = new TextEncoder();
const CRON_NEEDLES = ['Cron', 'cron', 'chedule', '"content":"[', 'update_plan', 'wrap_up', 'AskUserQuestion', 'TodoWrite', '"kind":"human"'].map((x) => ENC.encode(x));

/** Поиск последовательности байт (Buffer — встроенный поиск; Uint8Array — вручную). */
export function findBytes(hay, needle, from, to) {
  if (typeof hay.readUInt8 === 'function') { const i = hay.indexOf(needle, from); return i >= 0 && i + needle.length <= to ? i : -1; }
  const f = needle[0];
  for (let i = hay.indexOf(f, from); i >= 0 && i + needle.length <= to; i = hay.indexOf(f, i + 1)) {
    let ok = true;
    for (let k = 1; k < needle.length; k++) if (hay[i + k] !== needle[k]) { ok = false; break; }
    if (ok) return i;
  }
  return -1;
}

/** Строки куска [s0, end) с любым из признаков заданий → события заданий (через тот же белый список). */
export function scanCronLines(buf, s0, end, basePos) {
  const starts = new Set();
  for (const nd of CRON_NEEDLES) {
    let i = s0;
    for (;;) {
      i = findBytes(buf, nd, i, end);
      if (i < 0) break;
      const ls = Math.max(s0, buf.lastIndexOf(NL, i) + 1);
      starts.add(ls);
      const le = buf.indexOf(NL, i);
      i = le < 0 || le >= end ? end : le + 1;
    }
  }
  const out = [];
  for (const ls of [...starts].sort((x, y) => x - y)) {
    let le = buf.indexOf(NL, ls);
    if (le < 0 || le > end) le = end;
    for (const e of parseLineBytes(buf.subarray(ls, le), basePos + ls)) if (isIndexEvent(e)) out.push(compactCronEvent(e));
  }
  return out;
}

// ───────────────────────── вывод состояния агента ─────────────────────────

function applyPlan(plan, p, t) {
  if (Array.isArray(p.items)) return { items: p.items.map((x) => ({ ...x })), updatedAt: t, closed: false };
  if (!plan) return null; // частичная правка без полного списка — некуда применить
  const items = plan.items.map((x) => ({ ...x }));
  if (p.advance) {
    const i = items.findIndex((x) => x.status === 'in_progress');
    if (i >= 0) items[i].status = 'completed';
    let j = items.findIndex((x, k) => k > i && x.status === 'pending');
    if (j < 0) j = items.findIndex((x) => x.status === 'pending');
    if (j >= 0) items[j].status = 'in_progress';
  }
  if (p.done) for (const n of p.done) if (items[n - 1]) items[n - 1].status = 'completed';
  if (p.start && items[p.start - 1]) {
    items.forEach((x, k) => { if (x.status === 'in_progress' && k !== p.start - 1) x.status = 'pending'; });
    items[p.start - 1].status = 'in_progress';
  }
  return { items, updatedAt: t, closed: false };
}

function closePlan(plan) {
  return { ...plan, items: plan.items.map((x) => (x.status === 'in_progress' ? { ...x, status: 'completed' } : x)), closed: true, wrapAt: undefined };
}

/** План для карточки. После wrap_up шаг «в работе» закрывается, только если помощники агента уже не работают. */
export function planSummary(plan, helpersRunning = 0) {
  if (!plan) return null;
  let note = null;
  if (plan.wrapAt) {
    if (helpersRunning > 0) note = 'итог подведён, помощники работают';
    else plan = closePlan(plan);
  }
  const done = plan.items.filter((x) => x.status === 'completed').length;
  const cur = plan.items.find((x) => x.status === 'in_progress');
  return { items: plan.items, done, total: plan.items.length, current: cur ? cur.content : null, updatedAt: plan.updatedAt, closed: !!plan.closed, note };
}

/**
 * Первый проход по событиям сессии (чистая функция): план, итог, вопросы, задания, помощники,
 * незакрытые инструменты. Результат нужен сборщику, чтобы понять, какие журналы помощников читать.
 */
const BUSY_KINDS = new Set(['text', 'think', 'tool', 'result', 'human', 'peer', 'task', 'cronFire']);
const BUSY_GAP_MS = 20 * 60 * 1000;
export const LOAD_WINDOW_MS = 60 * 60 * 1000;

/** Доля окна [now − 60 мин, now], когда ход сессии шёл (0–100). Отрезки из scanEvents; live — ход идёт сейчас. */
export function loadPercent(busy, now, live = false, windowMs = LOAD_WINDOW_MS) {
  const from = now - windowMs;
  const iv = (busy || []).map(([a, b]) => [Math.max(a, from), Math.min(b, now)]).filter(([a, b]) => b > a);
  if (live && busy && busy.length) { const last = busy[busy.length - 1]; if (now - last[1] <= BUSY_GAP_MS) iv.push([Math.max(last[1], from), now]); }
  iv.sort((x, y) => x[0] - y[0]);
  let sum = 0, end = -Infinity;
  for (const [a, b] of iv) { const s0 = Math.max(a, end); if (b > s0) sum += b - s0; if (b > end) end = b; }
  return Math.max(0, Math.min(100, Math.round((sum / windowMs) * 100)));
}

export function scanEvents(events, opts = {}) {
  const startedAt = num(opts.startedAt) || 0;
  const results = new Map(); const resolvedSrc = new Set();
  for (const e of events) {
    if (e.k === 'result' && e.id) results.set(e.id, e);
    else if (e.k === 'resolved' && e.src) resolvedSrc.add(e.src);
  }
  let plan = null, wrap = null, lastAsstMid = null, lastEventAt = 0, title = null, usage = null;
  let lastHumanAt = 0, lastInterruptAt = 0, lastTurnStartAt = 0, lastTextAt = 0, lastThinkAt = 0;
  let lastToolEv = null, lastToolIdx = -1, lastTextOrThinkIdx = -1, turnOpen = false, lastTurnEndAt = 0;
  const toolsById = new Map();
  const crons = new Map();
  const createdById = new Map(); // id задания → {title, ph, createdAt} из входа CronCreate
  const fires = [];
  // снимок списка заданий (CronList / перенос после сжатия): живые на этот момент; заголовок — только из CronCreate
  const applySnapshot = (jobs, t) => {
    crons.clear();
    for (const j of jobs) {
      const c = createdById.get(j.id);
      crons.set(j.id, { ...j, title: c ? c.title : null, ph: c ? c.ph : null, createdAt: (c && c.createdAt) || j.createdAt || t, listedAt: t });
    }
  };
  const bgAgents = new Map(); const bgShells = new Map();
  const outMsgs = []; const inMsgs = [];
  const errs = [];
  let streak = 0;
  // загрузка: отрезки «ход идёт» по журналу (события хода с разрывом ≤ BUSY_GAP_MS; конец хода закрывает отрезок)
  const busy = []; let bCur = null;
  for (let idx = 0; idx < events.length; idx++) {
    const e = events[idx];
    if (e.t && (e.k === 'turnEnd' || BUSY_KINDS.has(e.k))) {
      if (bCur && e.t - bCur[1] <= BUSY_GAP_MS && e.t >= bCur[1]) bCur[1] = e.t;
      else if (e.k !== 'turnEnd') { if (bCur) busy.push(bCur); bCur = [e.t, e.t]; }
      if (e.k === 'turnEnd' && bCur) { busy.push(bCur); bCur = null; }
    }
    if (e.t && e.t > lastEventAt && e.k !== 'title') lastEventAt = e.t;
    if (e.k === 'turnEnd') { turnOpen = false; lastTurnEndAt = e.t || lastTurnEndAt; }
    else if (['text', 'think', 'tool', 'result', 'human', 'peer', 'task', 'cronFire'].includes(e.k)) turnOpen = true;
    switch (e.k) {
      case 'title': title = e.v; break;
      case 'usage': usage = { tokens: e.tokens, at: e.t }; break;
      case 'text': lastAsstMid = e.mid; lastTextAt = e.t || lastTextAt; lastTextOrThinkIdx = idx; break;
      case 'think': lastAsstMid = e.mid; lastThinkAt = e.t || lastThinkAt; lastTextOrThinkIdx = idx; break;
      case 'human': lastHumanAt = Math.max(lastHumanAt, e.t || 0); lastTurnStartAt = Math.max(lastTurnStartAt, e.t || 0); break;
      case 'peer': inMsgs.push({ from: e.from, at: e.t }); lastTurnStartAt = Math.max(lastTurnStartAt, e.t || 0); break;
      case 'interrupt': lastInterruptAt = Math.max(lastInterruptAt, e.t || 0); break;
      case 'tool': {
        lastAsstMid = e.mid; lastToolEv = e; lastToolIdx = idx;
        if (e.id) toolsById.set(e.id, e);
        if (e.plan) plan = applyPlan(plan && plan.wrapAt ? closePlan(plan) : plan, e.plan, e.t);
        if (e.wrap) {
          wrap = { ...e.wrap, at: e.t };
          if (plan && !plan.closed && !plan.wrapAt) plan = { ...plan, wrapAt: e.t }; // закроется, если нет работающих помощников
        }
        if (e.cron && !(startedAt && e.t && e.t < startedAt - 1000)) { // созданное до старта процесса — мёртвое
          crons.set('tool:' + e.id, { id: null, toolId: e.id, expr: e.cron.expr, recurring: e.cron.recurring, title: e.cron.title, ph: e.cron.ph || null, createdAt: e.t, nextFireAt: null });
        }
        if (e.cronDel) {
          crons.delete(e.cronDel);
          for (const [k, v] of crons) if (v.id === e.cronDel) crons.delete(k);
        }
        if (e.msgTo != null) {
          outMsgs.push({ to: e.msgTo, at: e.t });
          if (AGENT_ID_RX.test(e.msgTo) && bgAgents.has(e.msgTo)) { // продолжение фонового помощника
            const a = bgAgents.get(e.msgTo); a.running = true; a.launchedAt = e.t; a.endedAt = null;
          }
        }
        break;
      }
      case 'result': {
        const tool = e.id ? toolsById.get(e.id) : null;
        if (e.err) { errs.push(e.t || 0); streak++; } else streak = 0;
        if (e.agentId) {
          bgAgents.set(e.agentId, { agentId: e.agentId, toolId: e.id, launchedAt: e.t,
            descH: tool && tool.agent ? tool.agent.descH : null, type: tool && tool.agent ? tool.agent.type : null,
            running: true, endedAt: null });
        }
        if (e.bgTask) bgShells.set(e.bgTask, { id: e.bgTask, startedAt: e.t, running: true });
        const cid = e.cronId || e.cronIdText;
        if (cid && tool && tool.cron) {
          createdById.set(cid, { title: tool.cron.title, ph: tool.cron.ph || null, createdAt: tool.t });
          const prev = crons.get('tool:' + tool.id);
          crons.delete('tool:' + tool.id);
          if (prev) crons.set(cid, { ...prev, id: cid, recurring: e.cronRecurring ?? prev.recurring, nextFireAt: e.cronNext ?? null });
        } else if (tool && tool.cron && e.err) {
          crons.delete('tool:' + tool.id);
        }
        if (e.jobs && tool && tool.name === 'CronList' && !(startedAt && e.t && e.t < startedAt - 1000)) applySnapshot(e.jobs, e.t);
        break;
      }
      case 'cronBase':
        if (!(startedAt && e.t && e.t < startedAt - 1000)) applySnapshot(e.jobs, e.t);
        break;
      case 'cronFire':
        fires.push({ t: e.t, ph: e.ph || null });
        lastTurnStartAt = Math.max(lastTurnStartAt, e.t || 0);
        break;
      case 'task': {
        for (const a of bgAgents.values()) {
          if ((e.taskId && e.taskId === a.agentId) || (e.toolUseId && e.toolUseId === a.toolId)) {
            if (!e.t || !a.launchedAt || e.t >= a.launchedAt) { a.running = false; a.endedAt = e.t; a.status = e.status; }
          }
        }
        if (e.taskId && bgShells.has(e.taskId)) { const s = bgShells.get(e.taskId); s.running = false; }
        lastTurnStartAt = Math.max(lastTurnStartAt, e.t || 0);
        break;
      }
      default: break;
    }
  }
  // незакрытые инструменты
  const pending = []; const pendingAgents = [];
  for (const e of toolsById.values()) {
    if (results.has(e.id)) continue;
    if (e.uuid && resolvedSrc.has(e.uuid)) continue;
    if (lastInterruptAt && e.t && lastInterruptAt >= e.t) continue;
    if (e.mid === lastAsstMid) pending.push(e);
    else if (e.agent && !e.agent.background) pendingAgents.push(e); // проверяется по журналу помощника
  }
  for (const e of pending) if (e.agent) pendingAgents.push(e);
  if (bCur) busy.push(bCur);
  return { busy: busy.slice(-200), plan, wrap, title, usage, lastEventAt, lastHumanAt, lastTurnStartAt, lastTextAt, lastThinkAt, lastToolEv, turnOpen, lastTurnEndAt,
    lastTextOrThinkIdx, lastToolIdx, lastAsstMid, fires, pending, pendingAgents, crons, bgAgents, bgShells, outMsgs, inMsgs, errs, streak, startedAt, toolsById, results };
}

const KIND_PRIORITY = ['tts', 'render', 'video', 'studio', 'subagents', 'browser', 'web_search', 'messaging', 'command', 'reading', 'typing', 'other'];

function activityFromScan(scan, status) {
  if (status === 'idle') return null;
  const p = scan.pending.filter((e) => e.name !== 'AskUserQuestion');
  if (p.length) {
    p.sort((a, b) => KIND_PRIORITY.indexOf(a.kind) - KIND_PRIORITY.indexOf(b.kind));
    const e = p[0];
    return { kind: e.kind, label: p.length > 1 ? clip(e.label + ' (+' + (p.length - 1) + ')', LABEL_MAX) : e.label, tool: e.name, running: true, since: e.t, _ev: e };
  }
  const lt = scan.lastToolEv;
  const textAfterTool = scan.lastTextAt && (!lt || (scan.lastTextOrThinkIdx > scan.lastToolIdx));
  if (textAfterTool && scan.lastTextAt >= scan.lastTurnStartAt && scan.lastTextAt >= scan.lastThinkAt) {
    return { kind: 'typing', label: 'пишет ответ', tool: null, running: false, since: scan.lastTextAt };
  }
  if (lt && lt.t && lt.t >= scan.lastTurnStartAt && lt.name !== 'AskUserQuestion') {
    return { kind: lt.kind, label: lt.label, tool: lt.name, running: false, since: lt.t, _ev: lt };
  }
  return { kind: 'thinking', label: 'думает', tool: null, running: false, since: Math.max(scan.lastTurnStartAt, scan.lastThinkAt) || null };
}

/**
 * Ближайшие задания по времени (живые в этом процессе).
 * Разовое, чьё время прошло: сработало (видно срабатывание с тем же текстом) — не показывается; не сработало
 * и прошло < 2 ч — «ждёт свободной минуты» (сессия была занята, срабатывание отложено); дольше — не показывается.
 */
export function scheduledFromScan(scan, nowMs, cfg = DEFAULTS) {
  const out = [];
  const fires = scan.fires || [];
  for (const j of scan.crons.values()) {
    if (!j.listedAt && j.createdAt && scan.startedAt && j.createdAt < scan.startedAt - 1000) continue; // из прошлого процесса
    // Показываем время по cron («09:30»); приложение может сработать чуть раньше (разброс) — это fireAt.
    let next, fireAt = null, overdue = false;
    if (j.recurring) {
      next = nextCronFire(j.expr, nowMs - 60000);
      if (next == null && j.nextFireAt && j.nextFireAt >= nowMs - 60000) next = j.nextFireAt;
    } else {
      const base = j.createdAt || (j.listedAt || nowMs);
      const nominal = nextCronFire(j.expr, Math.min(base, j.nextFireAt || base) - 600000);
      fireAt = j.nextFireAt || null;
      next = nominal != null && (!fireAt || Math.abs(nominal - fireAt) <= 600000) ? nominal : (fireAt || nominal);
      if (next == null) continue;
      if (next - base > cfg.oneShotMaxAheadMs) continue;          // дата в прошлом → «через год»
      const due = Math.min(next, fireAt || next);
      if (due <= nowMs) {
        const fired = j.ph && fires.some((f) => f.ph === j.ph && f.t && f.t >= due - 600000);
        if (fired) continue;                                       // сработало и удалилось
        if (nowMs - due > 2 * 3600 * 1000) continue;               // давно прошло — не показываем
        overdue = true;
      }
    }
    if (next == null) continue;
    out.push({ id: j.id || null, cron: j.expr, recurring: !!j.recurring, title: j.title || 'задание по времени',
      nextAt: next, fireAt, overdue,
      nextLabel: fireLabel(next, nowMs) + (j.recurring ? ' (повтор)' : '') + (overdue ? ' — ждёт свободной минуты' : '') });
  }
  out.sort((a, b) => a.nextAt - b.nextAt);
  return out.slice(0, 30);
}

/** Помощники-кандидаты: фоновые без уведомления о конце + незакрытые Agent. */
export function subagentCandidates(scan, nowMs) {
  const list = [];
  for (const a of scan.bgAgents.values()) {
    if (!a.running) continue;
    if (scan.startedAt && a.launchedAt && a.launchedAt < scan.startedAt - 1000) continue; // процесс перезапускался
    list.push({ agentId: a.agentId, toolId: a.toolId, descH: a.descH, type: a.type, background: true, since: a.launchedAt });
  }
  for (const e of scan.pendingAgents) {
    list.push({ agentId: null, toolId: e.id, descH: e.agent.descH, type: e.agent.type, background: false, since: e.t,
      latest: e.mid === scan.lastAsstMid });
  }
  void nowMs;
  return list;
}

function freshnessOf(confirmedAt, nowMs, cfg) {
  if (!confirmedAt) return { confirmedAt: null, stale: true, source: null };
  return { confirmedAt, stale: nowMs - confirmedAt > cfg.staleMs, source: 'sessions+журнал' };
}

/**
 * Итоговое состояние агента (чистая функция).
 * ctx: {member, session, alive, scan, now, cfg, resolveTarget, helpers, heavy, studioOwnerId, guest}
 */
const WAITING_FOR = [[/permission|разрешени/i, 'разрешение'], [/input/i, 'нужен ввод'], [/worker/i, 'запрос помощника'],
  [/sandbox/i, 'запрос песочницы'], [/dialog/i, 'открыт диалог']];
/** waitingFor из <pid>.json → одно из известных значений (сам текст наружу не идёт). */
export function waitingForLabel(v) {
  if (typeof v !== 'string' || !v.trim()) return null;
  for (const [rx, l] of WAITING_FOR) if (rx.test(v)) return l;
  return 'другое';
}

const GUEST_LABELS = { typing: 'пишет', thinking: 'думает', browser: 'работает в браузере', web_search: 'ищет в интернете',
  command: 'команда', tts: 'озвучка', render: 'рендер', video: 'видео', studio: 'студия', messaging: 'пишет другой сессии',
  subagents: 'запустил помощника', reading: 'читает', other: 'работает' };

/** Загрузка за последние 60 мин: {pct, paused}. На паузе («paused» в составе) — без процента; frozen (канал заморожен) — не пауза агента. */
export function loadOf(member, scan, now, live) {
  if (member && member.paused) return { pct: null, paused: true };
  return { pct: loadPercent(scan && scan.busy, now, live), paused: false };
}

/** План, у которого ход уже закончился, а пункты не закрыты (4.12): помечаем «план прошлого хода», карточка подписывает время. */
export function pastTurnPlan(p, scan) {
  if (!p) return p;
  // ход, в котором план последний раз менялся, уже закончился (конец хода позже правки плана); входящие сообщения turnOpen не считаем
  // план закрыт итогом хода с открытыми пунктами, или ход с последней правкой плана уже закончился
  const past = !!scan && p.done < p.total && (p.closed || (Number(scan.lastTurnEndAt) > 0 && Number(scan.lastTurnEndAt) >= (Number(p.updatedAt) || 0)));
  return { ...p, pastTurn: past };
}

export function buildAgentState(ctx) {
  const { member, session, alive, scan, now, resolveTarget } = ctx;
  const cfg = ctx.cfg || DEFAULTS;
  const guest = !!ctx.guest;
  const st = session && alive ? String(session.status || '') : null;
  const base = {
    id: member.id, role: member.role || member.name, name: member.name, desk: member.desk || null,
    frozen: !!member.frozen, paused: !!member.paused, guest, channel: member.channel || null, color: member.color || null, shortName: member.shortName || null,
    hostSessionId: chatLink(member.hostSessionId) ? member.hostSessionId : null, // кривой id наружу не отдаём
    hostSessionIdValid: !!chatLink(member.hostSessionId), openChat: chatLink(member.hostSessionId),
    sessionName: session && typeof session.name === 'string' ? label(session.name, 80) : (scan && scan.title ? label(scan.title, 80) : null), // заголовок — через redact (проба auto 4.12)
    sessionStatus: st, waitingFor: session && alive && !guest ? waitingForLabel(session.waitingFor) : null,
  };
  if (!session || !alive) {
    const last = session ? (num(session.updatedAt) || num(session.statusUpdatedAt)) : null;
    return { ...base, state: 'offline', since: last, stateReason: session ? 'процесс не найден' : 'сессии нет',
      activity: null, lastActivity: null, subagents: { running: 0, items: [] }, lastEventAt: scan ? scan.lastEventAt || null : null,
      freshness: freshnessOf(last, now, cfg), load: loadOf(member, scan, now, false), ...(guest ? {} : { plan: null, recap: null, question: null, scheduled: [], messaging: null,
        messages: { out: [], in: [] }, heavy: null, inStudio: false, errors: { recent: 0, streak: 0 }, context: null, background: { shells: 0 } }) };
  }
  const s = scan || scanEvents([], {});
  const statusAt = num(session.statusUpdatedAt) || num(session.updatedAt) || null;

  // вопрос пользователю
  let question = null;
  const askTool = s.pending.find((e) => e.name === 'AskUserQuestion');
  if (askTool && st !== 'idle') question = { source: 'ask_tool', at: askTool.t, blocked: true, questions: askTool.ask || [] };
  else if (s.wrap && s.wrap.ask && !(s.lastHumanAt > (s.wrap.at || 0))) {
    question = { source: 'wrap_up', at: s.wrap.at, blocked: !!s.wrap.blocked,
      questions: [{ question: s.wrap.ask, header: null, options: s.wrap.actions || [], multiSelect: false }] };
  }

  // помощники
  const helpers = (ctx.helpers || []).filter((h) => h.running);
  const bgShells = [...s.bgShells.values()].filter((x) => x.running && (!s.startedAt || !x.startedAt || x.startedAt >= s.startedAt)).length;
  let activity = activityFromScan(s, st === 'waiting' ? 'busy' : st);
  // ход закончен (end_turn), а приложение держит «busy» — значит, ждёт своих фоновых помощников или задач
  const turnDone = !s.turnOpen && s.lastTurnEndAt > 0 && s.pending.length === 0;
  const delegated = turnDone && st !== 'idle' && (helpers.length > 0 || bgShells > 0);
  if (turnDone && st !== 'idle' && activity) {
    activity = helpers.length > 0
      ? { kind: 'subagents', label: 'ждёт помощников (' + helpers.length + ')', tool: null, running: false, since: s.lastTurnEndAt }
      : bgShells > 0 ? { kind: 'command', label: 'ждёт фоновую задачу', tool: null, running: false, since: s.lastTurnEndAt }
        : { kind: 'thinking', label: 'думает', tool: null, running: false, since: s.lastTurnEndAt };
  }
  if (activity && activity.kind === 'messaging' && activity._ev && activity._ev.msgTo != null) {
    const tgt = resolveTarget ? resolveTarget(activity._ev.msgTo) : { id: null, label: 'другая сессия' };
    activity.label = label('сообщение → ' + tgt.label);
    activity.target = tgt.id || null;
  }
  // Studio по замку: если замок держит этот агент и он работает в браузере — у большого экрана
  const inStudio = !!(ctx.studioOwnerId && ctx.studioOwnerId === member.id);
  if (inStudio && activity && ['browser', 'command', 'thinking'].includes(activity.kind)) {
    activity.kind = 'studio'; activity.label = 'работает в студии';
  }
  // своя задача в очереди heavy: идёт / ждёт память / ждёт очередь — по подписи «кто: что»
  const hv = ctx.heavyInfo;
  if (activity && activity._ev && activity._ev.heavyLabel && hv) {
    const hl = activity._ev.heavyLabel;
    const k = classifyHeavyLabel(hl);
    if (hv.phase === 'running' && hv.raw === hl) {
      activity.kind = k === 'tts' ? 'tts' : 'render';
      activity.label = label((k === 'tts' ? 'озвучка: ' : k === 'check' ? 'проверка: ' : 'монтажная: ') + hl);
    } else if (hv.phase === 'waiting_memory' && hv.raw === hl) {
      activity.kind = 'command'; activity.label = label('очередь: ждёт память — ' + hl);
    } else if (hv.queueRaw && hv.queueRaw.has(hl)) {
      activity.kind = 'command'; activity.label = label('ждёт очередь heavy: ' + hl);
    }
  }
  if (activity) delete activity._ev;

  // время последней активности: события журнала, помощники, своя тяжёлая задача
  let lastActivityAt = s.lastEventAt || 0;
  for (const h of helpers) if (h.lastEventAt > lastActivityAt) lastActivityAt = h.lastEventAt;
  const heavy = ctx.heavy || null;
  if (heavy && heavy.holding && heavy.since > lastActivityAt) lastActivityAt = heavy.since;

  let state, since, stateReason;
  if (question && question.source === 'ask_tool') {
    state = 'waiting_user'; since = question.at; stateReason = 'открытый вопрос (AskUserQuestion)';
  } else if (st === 'waiting') {
    state = 'waiting_user'; since = statusAt; stateReason = 'приложение ждёт пользователя' + (base.waitingFor ? ': ' + base.waitingFor : '');
    if (guest) stateReason = 'ждёт пользователя';
  } else if (st === 'idle') {
    if (question) { state = 'waiting_user'; since = question.at; stateReason = 'вопрос в итоге хода (wrap_up)'; }
    else { state = 'idle'; since = statusAt; stateReason = 'свободен'; }
  } else {
    // busy или неизвестный статус → работает
    const pendBash = s.pending.find((e) => e.name === 'Bash' && !e.bg);
    const bashGrace = pendBash && pendBash.t ? pendBash.t + (pendBash.timeoutMs || 120000) + 60000 : 0;
    const quietFor = lastActivityAt ? now - lastActivityAt : Infinity;
    if (quietFor > cfg.stuckMs && !(bashGrace > now) && !delegated) {
      state = 'stuck'; since = lastActivityAt || statusAt; stateReason = 'занят, но ' + Math.round(quietFor / 60000) + ' мин без новых событий';
    } else {
      state = 'working'; since = statusAt; stateReason = st === 'busy' ? 'занят' : 'статус: ' + clip(st, 20);
    }
  }

  // ждёт ответа на вопрос — действия нет (рука поднята); ожидание разрешения от приложения оставляет текущий инструмент
  if (state === 'waiting_user' && st !== 'waiting') activity = { kind: 'other', label: 'ждёт ответа пользователя', tool: question && question.source === 'ask_tool' ? 'AskUserQuestion' : null, running: false, since };
  const fresh = freshnessOf(Math.max(statusAt || 0, s.lastEventAt || 0) || null, now, cfg);
  const lastTool = s.lastToolEv ? { kind: s.lastToolEv.kind, label: s.lastToolEv.label, tool: s.lastToolEv.name, at: s.lastToolEv.t } : null;
  const helperItems = helpers.map((h) => ({ agentId: h.agentId, description: ctx.showAgentDescriptions && h.description ? h.description : null, type: h.type || null,
    background: !!h.background, since: h.since || null, lastEventAt: h.lastEventAt || null, activity: h.activity || null }));

  if (guest) {
    // гостю — только вид действия постоянной подписью: без описаний, имён файлов, подписей очереди и инструментов
    const gReason = { working: 'занят', waiting_user: 'ждёт пользователя', idle: 'свободен', stuck: 'занят, давно без новых событий' }[state] || state;
    return { ...base, sessionName: base.sessionName, state, since, stateReason: gReason,
      activity: activity ? { kind: activity.kind, label: GUEST_LABELS[activity.kind] || 'работает', tool: null, running: !!activity.running, since: activity.since || null } : null,
      lastActivity: null, subagents: { running: helperItems.length, items: [] }, lastEventAt: s.lastEventAt || null, freshness: fresh,
      load: loadOf(member, s, now, state === 'working' || state === 'stuck') };
  }

  const recentMs = 10 * 60 * 1000;
  const recentErrors = s.errs.filter((t) => t && now - t < recentMs).length;
  const out = s.outMsgs.slice(-5).map((m) => { const r = resolveTarget ? resolveTarget(m.to) : { id: null, label: 'другая сессия' }; return { to: r.id, toLabel: r.label, at: m.at }; });
  const inn = s.inMsgs.slice(-5).map((m) => { const r = resolveTarget ? resolveTarget(m.from) : { id: null, label: 'другая сессия' }; return { from: r.id, fromLabel: r.label, at: m.at }; });
  const lastOut = out.length ? out[out.length - 1] : null;
  const messaging = activity && activity.kind === 'messaging' && activity.target !== undefined
    ? { to: activity.target, toLabel: activity.label.replace(/^сообщение → /, ''), at: activity.since }
    : (lastOut && lastOut.at && now - lastOut.at < 15000 ? { to: lastOut.to, toLabel: lastOut.toLabel, at: lastOut.at } : null);

  return {
    ...base, state, since, stateReason,
    activity: activity ? { kind: activity.kind, label: activity.label, tool: activity.tool, running: activity.running, since: activity.since || null, ...(activity.target !== undefined ? { target: activity.target } : {}) } : null,
    lastActivity: lastTool,
    messaging, messages: { out, in: inn },
    subagents: { running: helperItems.length, items: helperItems },
    background: { shells: bgShells },
    plan: s.plan ? pastTurnPlan({ ...planSummary(s.plan, helperItems.length), stale: !!ctx.planStale }, s) : null,
    recap: s.wrap ? { text: s.wrap.recap || '', ask: s.wrap.ask || null, options: s.wrap.actions || [], blocked: !!s.wrap.blocked, at: s.wrap.at, stale: !!ctx.questionStale } : null,
    question: question ? { ...question, stale: !!ctx.questionStale && question.source === 'wrap_up' } : null,
    scheduled: ctx.scheduled || scheduledFromScan(s, now, cfg),
    scheduledComplete: ctx.scheduledComplete !== undefined ? !!ctx.scheduledComplete : null,
    heavy: heavy ? { holding: !!heavy.holding, label: heavy.label || null, kind: heavy.kind || null, since: heavy.since || null, queued: heavy.queued || 0,
      queueLabel: heavy.queueLabel || null } : null,
    inStudio,
    errors: { recent: recentErrors, streak: s.streak },
    context: s.usage ? { tokens: s.usage.tokens, at: s.usage.at } : null,
    lastEventAt: s.lastEventAt || null, lastActivityAt: lastActivityAt || null,
    load: loadOf(member, s, now, state === 'working' || state === 'stuck'),
    freshness: fresh,
  };
}

// ───────────────────────── общие ресурсы: очередь, замки, лента ─────────────────────────

/** heavy_queue.log → {current: {label, at, prio}|null, recent:[…]}. Строки: «DD.MM HH:MM:SS start  [pN] LABEL» / «… done   LABEL rc=N». */
export function parseHeavyLog(text, nowMs) {
  const now = new Date(nowMs);
  const entries = [];
  for (const line of String(text || '').split('\n')) {
    const m = /^(\d\d)\.(\d\d) (\d\d):(\d\d):(\d\d) (start|done)\s+(?:\[p(\d+)\]\s+)?(.*?)(?:\s+rc=(-?\d+))?\s*$/.exec(line);
    if (!m) continue;
    let y = now.getFullYear();
    let t = new Date(y, +m[2] - 1, +m[1], +m[3], +m[4], +m[5]).getTime();
    if (t > nowMs + 86400000) t = new Date(y - 1, +m[2] - 1, +m[1], +m[3], +m[4], +m[5]).getTime();
    entries.push({ op: m[6], at: t, prio: m[7] != null ? +m[7] : null, label: m[8], rc: m[9] != null ? +m[9] : null });
  }
  const open = []; // незакрытые start по порядку
  const recent = [];
  for (const e of entries) {
    if (e.op === 'start') {
      // тот же ярлык запущен снова → прошлый запуск с ним умер без «done»
      for (let i = open.length - 1; i >= 0; i--) if (open[i].label === e.label) open.splice(i, 1);
      open.push(e);
    } else {
      for (let i = open.length - 1; i >= 0; i--) if (open[i].label === e.label) { open.splice(i, 1); break; }
      recent.push(e);
    }
  }
  const cur = open.length ? open[open.length - 1] : null;
  return { current: cur ? { label: cur.label, at: cur.at, prio: cur.prio } : null,
    recent: recent.slice(-5).map((e) => ({ label: label(e.label, 60), at: e.at, rc: e.rc })) };
}

/** Имя файла талона «<prio>-<ts>-<pid>» → поля. */
export function parseTicketName(name) {
  const m = /^(\d+)-(\d+(?:\.\d+)?)-(\d+)$/.exec(name);
  return m ? { prio: +m[1], at: Math.round(parseFloat(m[2]) * 1000), pid: +m[3] } : null;
}

function cleanFeedValue(v, max, depth = 0) {
  if (depth > 6) return null;
  if (typeof v === 'string') return clip(redact(v), max);
  if (typeof v === 'number' || typeof v === 'boolean' || v === null) return v;
  if (Array.isArray(v)) return v.slice(0, 200).map((x) => cleanFeedValue(x, max, depth + 1));
  if (typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v).slice(0, 60)) { if (k.startsWith('_')) continue; o[k] = cleanFeedValue(x, max, depth + 1); }
    return o;
  }
  return null;
}

/** office-feed.json скрама → безопасная копия нужных разделов. */
export function parseFeed(json, cfg = DEFAULTS) {
  const f = typeof json === 'string' ? JSON.parse(json) : json;
  if (!f || typeof f !== 'object' || Array.isArray(f)) throw new Error('лента: не объект');
  const max = cfg.feedStringMax;
  const arr = (x) => (Array.isArray(x) ? x : []);
  const waitingAll = arr(f.waiting_for_user);
  return {
    available: true,
    generatedAt: typeof f.generated_at === 'string' ? clip(f.generated_at, 40) : null,
    waiting: cleanFeedValue(waitingAll.filter((q) => q && q.status === 'waiting'), max),
    blockers: cleanFeedValue(arr(f.blockers), max),
    alerts: cleanFeedValue(arr(f.alerts), max),
    actions: cleanFeedValue(arr(f.actions), max),
    releases: cleanFeedValue(f.releases && typeof f.releases === 'object' ? f.releases : {}, max),
    decisions: cleanFeedValue(arr(f.user_decisions).slice(-20), max),
    meetings: parseMeetings(f.meetings),
  };
}

const MEETING_TYPES = new Set(['retro', 'review', 'status', 'brainstorm', 'other']);
/** Итоги встреч из ленты скрама: новые сверху, до 12 встреч (на доске до 4, остальное — «+ ещё N»), до 5 тезисов; пути к файлам (source) наружу не идут. */
export function parseMeetings(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const [i, m] of list.entries()) {
    if (!m || typeof m !== 'object') continue;
    const date = typeof m.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(m.date) ? m.date : null;
    const raw = Array.isArray(m.points) && m.points.length ? m.points : Array.isArray(m.theses) ? m.theses : [];
    const points = raw.filter((p) => typeof p === 'string' && p.trim()).slice(0, 5).map((p) => label(p.trim(), 140));
    if (!date && !points.length) continue;
    out.push({ date, type: MEETING_TYPES.has(m.type) ? m.type : 'other', title: typeof m.title === 'string' && m.title.trim() ? label(m.title.trim(), 40) : null,
      points, draft: m.draft === true, _i: i });
  }
  out.sort((a, b) => (b.date || '').localeCompare(a.date || '') || a._i - b._i);
  return out.slice(0, 12).map(({ _i, ...m }) => m);
}

function normWords(s) {
  return new Set(String(s || '').toLowerCase().replace(/[«»"'“”„.,!?;:()\[\]—–-]/g, ' ').split(/\s+/).filter((w) => w.length > 2));
}
function similar(a, b) {
  const A = normWords(a), B = normWords(b);
  if (!A.size || !B.size) return false;
  let inter = 0; for (const w of A) if (B.has(w)) inter++;
  const j = inter / (A.size + B.size - inter);
  const na = String(a).toLowerCase().trim(), nb = String(b).toLowerCase().trim();
  return j >= 0.5 || (na.length > 20 && nb.includes(na.slice(0, 40))) || (nb.length > 20 && na.includes(nb.slice(0, 40)));
}

/**
 * Лоток «Ждёт вас»: главный источник — реестр скрама; вопросы из журналов, которых там нет,
 * добавляются с пометкой «не в реестре скрама». Один вопрос — одна строка.
 */
export function buildInbox(agents, registry, resolveAlias) {
  const items = [];
  if (registry && registry.available) {
    for (const q of registry.waiting || []) {
      if (!q) continue;
      const owner = resolveAlias ? resolveAlias(q.owner) : null;
      items.push({ id: q.id || null, source: 'registry', inRegistry: true, kind: (q.kind === 'agenda' || q.kind === 'choice') ? q.kind : 'question', question: q.question || '', options: q.options || [],
        owner: q.owner || null, ownerId: owner, askedBy: q.asked_by || [], deadline: q.deadline || null, deadlineText: q.deadline_text || '',
        blocks: q.blocks || '', chatOnly: q.chat_only === false ? false : true, chat_only: q.chat_only === false ? false : true, agentIds: owner ? [owner] : [], at: null, note: null, ref: q.source || null });
    }
  }
  for (const a of agents) {
    if (!a.question || a.guest) continue;
    for (const q of a.question.questions || []) {
      const hit = items.find((it) => similar(it.question, q.question));
      if (hit) {
        if (!hit.agentIds.includes(a.id)) hit.agentIds.push(a.id);
        if (!hit.at) hit.at = a.question.at;
        if (!hit.options || !hit.options.length) hit.options = q.options;
        continue;
      }
      items.push({ id: null, source: 'journal', inRegistry: false, kind: 'question', question: q.question, options: q.options || [],
        owner: a.name, ownerId: a.id, askedBy: [a.name], deadline: null, deadlineText: '', blocks: '', chatOnly: true, chat_only: true,
        agentIds: [a.id], at: a.question.at, note: registry && registry.available ? 'не в реестре скрама' : 'реестр недоступен', ref: null });
    }
  }
  return items;
}

// ───────────────────────── команда (team.json) ─────────────────────────

function slug(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9а-яё]+/gi, '-').replace(/^-|-$/g, '').slice(0, 40) || null; }

/** team.json → {agents:[…], showGuests}. Принимает и поля из догадки QA (agent → name). */
export function normalizeTeam(raw) {
  const t = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!t || typeof t !== 'object' || !Array.isArray(t.agents)) throw new Error('team.json: нет списка agents');
  const ids = new Set();
  const agents = [];
  t.agents.forEach((a, i) => {
    if (!a || typeof a !== 'object') return;
    const name = clip(a.name ?? a.agent ?? a.role ?? ('Агент ' + (i + 1)), 60);
    let id = slug(a.id) || slug(a.key) || slug(a.desk) || slug(name) || 'agent-' + (i + 1);
    while (ids.has(id)) id += '-' + (i + 1);
    ids.add(id);
    agents.push({ id, name, role: clip(a.role ?? name, 60), hostSessionId: typeof a.hostSessionId === 'string' ? a.hostSessionId : null,
      desk: a.desk ? clip(a.desk, 40) : null, activeDesk: a.activeDesk ? clip(a.activeDesk, 40) : null, channel: a.channel ? clip(a.channel, 40) : null,
      frozen: a.frozen === true, paused: a.paused === true, color: (typeof a.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(a.color)) ? a.color : null, shortName: a.shortName ? clip(a.shortName, 12) : null, aliases: Array.isArray(a.aliases) ? a.aliases.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : [] });
  });
  return { agents, showGuests: t.showGuests === true, showAgentDescriptions: t.showAgentDescriptions === true, autoSeat: t.autoSeat === true, loaded: true };
}

function makeAliasResolver(team, sessionNameByMember) {
  const pairs = [];
  for (const m of team.agents) {
    const names = new Set([m.name, m.role, ...(m.aliases || [])]);
    const sn = sessionNameByMember.get(m.id); if (sn) names.add(sn);
    for (const n of names) if (n && n.length >= 2) pairs.push([n.toLowerCase(), m.id]);
  }
  pairs.sort((a, b) => b[0].length - a[0].length);
  const isWordChar = (ch) => !!ch && /[\p{L}\p{N}_]/u.test(ch);
  return (text) => {
    if (!text) return null;
    const s = String(text).toLowerCase();
    for (const [n, id] of pairs) if (s.trim() === n) return id;
    for (const [n, id] of pairs) {
      let i = s.indexOf(n);
      while (i >= 0) {
        if (!isWordChar(s[i - 1]) && !isWordChar(s[i + n.length])) return id;
        i = s.indexOf(n, i + 1);
      }
    }
    return null;
  };
}

// ───────────────────────── сборщик ─────────────────────────

/**
 * io: {
 *   readFile(path,'utf8') → string, readdir(path) → string[], stat(path) → {size, mtimeMs, birthtimeMs?, isDirectory?},
 *   readRange(path, start, length) → Uint8Array            (позиционное чтение; в странице — tail -c через exec)
 *   pidAlive?(pid) → bool | pidsAlive?(pids) → Set<pid>    (kill -0)
 *   procStarts?(pids) → Map<pid, "Fri Nov 27 07:44:23 2026"> (TZ=UTC ps -o lstart=) — защита от чужого pid
 *   now?() → ms, log?(line), sysInfo?() → {loadavg1, cpus, memFreePct, battery?}
 * }
 * options: {home (обязателен), teamPath, paths:{…}, …DEFAULTS}
 */
// ───────────────────────── встреча (переговорная) ─────────────────────────
// Скрам-мастер, 2.12: признак встречи — файлы в «~/.office-agents/signals/meetings/<ГГГГ-ММ-ДД> <Тип>/».
// Только имена и время изменения (readdir/stat). Содержимое файлов не открывается никогда.

const MEETING_QUESTIONS = new Set(['вопросы.md', 'повестка.md']);
const MEETING_SUMMARY = 'итог.md';
export const MEETING_DEFAULTS = Object.freeze({
  writingMs: 10 * 60 * 1000,         // файл менялся ≤ 10 мин назад — агент «пишет»
  summaryGraceMs: 15 * 60 * 1000,    // после «Итог.md» встреча активна ещё 15 мин
  windows: { 'брейншторм': ['11:45', '13:30'], default: ['09:30', '12:30'] },
  due: { 'брейншторм': '11:45', default: '11:00' },
  expected: { 'брейншторм': ['analyst'], default: ['writer2', 'writer3', 'writer1', 'analyst'] },
  tzOffsetMin: null,                 // null — местное время (web/data/locale.js)
  maxFolders: 4, maxFiles: 60,
});

function localDay(ms, tzMin) {
  const d = new Date(ms + (tzMin == null ? offsetMs(ms) : tzMin * 60000));
  return { date: d.toISOString().slice(0, 10), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}
function hm(s) { const m = /^(\d{1,2}):(\d{2})$/.exec(s || ''); return m ? Number(m[1]) * 60 + Number(m[2]) : null; }
function meetingType(rest) {
  const r = String(rest || '').toLowerCase();
  for (const k of ['разбор', 'статус', 'ретро', 'брейншторм']) if (r.startsWith(k)) return k;
  return r.split(/\s|\(/)[0] || 'встреча';
}

/**
 * Папки встреч → shared.meeting. Чистая функция (тест — test/meeting.test.mjs).
 * folders: [{name, files: [{name, mtimeMs}]}] — только сегодняшние и вчерашние папки; exactAgent(baseName) → id или null.
 * Возвращает {meeting, errors[]}. meeting = {active, type, folder, answered[], writing[], roles{}, expected[], missing[], dueAt, late, since}.
 */
export function meetingFromListing(folders, nowMs, exactAgent, opts = {}) {
  const o = { ...MEETING_DEFAULTS, ...opts };
  const { date, minutes } = localDay(nowMs, o.tzOffsetMin);
  const today = (Array.isArray(folders) ? folders : []).filter((f) => f && typeof f.name === 'string' && f.name.startsWith(date + ' '));
  const errors = [];
  const cands = [];
  for (const f of today.slice(0, o.maxFolders)) {
    const type = meetingType(f.name.slice(11));
    const files = (Array.isArray(f.files) ? f.files : []).filter((x) => x && typeof x.name === 'string' && /\.md$/i.test(x.name) && !x.name.startsWith('.')).slice(0, o.maxFiles);
    const lower = (x) => x.name.toLowerCase();
    const q = files.filter((x) => MEETING_QUESTIONS.has(lower(x)));
    if (!q.length) continue;                                  // нет рассылки — не встреча
    const sum = files.find((x) => lower(x) === MEETING_SUMMARY);
    const [w0, w1] = (o.windows[type] || o.windows.default).map(hm);
    const inWindow = minutes >= w0 && minutes <= w1;
    const summaryOld = sum && nowMs - sum.mtimeMs > o.summaryGraceMs;
    const active = inWindow && !summaryOld;
    const answered = [], writing = [], roles = {};
    let unknown = 0;
    for (const x of files) {
      const l = lower(x);
      if (MEETING_QUESTIONS.has(l) || l === MEETING_SUMMARY) continue;
      const id = exactAgent(x.name.slice(0, -3));
      if (!id) { unknown++; continue; }
      if (!answered.includes(id)) answered.push(id);
      if (nowMs - x.mtimeMs <= o.writingMs && nowMs >= x.mtimeMs - 60000) { if (!writing.includes(id)) writing.push(id); roles[id] = 'answer'; }
    }
    // менеджер: рассылает вопросы или пишет итог
    const mgr = exactAgent('менеджер') || exactAgent('manager');
    const fresh = (x) => x && nowMs - x.mtimeMs <= o.writingMs && nowMs >= x.mtimeMs - 60000;
    if (mgr) {
      if (fresh(sum)) { if (!writing.includes(mgr)) writing.push(mgr); roles[mgr] = 'summary'; }
      else if (q.some(fresh)) { if (!writing.includes(mgr)) writing.push(mgr); roles[mgr] = 'questions'; }
    }
    const dueMin = hm(o.due[type] || o.due.default);
    const tzMin = o.tzOffsetMin == null ? offsetMs(nowMs) / 60000 : o.tzOffsetMin;
    const dueAt = new Date(Date.parse(date + 'T00:00:00Z') + (dueMin - tzMin) * 60000).toISOString();
    const late = minutes > dueMin;
    const expected = (o.expected[type] || o.expected.default).slice();
    const missing = expected.filter((id) => !answered.includes(id));
    if (active && late && answered.length === 0 && unknown > 0) {
      errors.push(`встреча «${type}»: к сроку не опознано ни одного ответа — проверьте имена файлов в папке встречи`);
    }
    const since = Math.round(Math.min(...q.map((x) => x.mtimeMs)));
    cands.push({ active, type, folder: label(f.name, 60), answered, writing, roles, expected, missing, dueAt, late, since,
      _last: Math.max(...files.map((x) => x.mtimeMs)) });
  }
  if (!cands.length) return { meeting: { active: false }, errors };
  // активная встреча с самым свежим файлом; иначе — последняя по времени рассылки, но неактивная
  const act = cands.filter((c) => c.active).sort((a, b) => b._last - a._last)[0];
  const pick = act || cands.sort((a, b) => b.since - a.since)[0];
  const { _last, ...meeting } = pick;
  if (!meeting.active) return { meeting: { active: false, type: meeting.type, folder: meeting.folder, answered: meeting.answered, expected: meeting.expected, missing: meeting.missing, dueAt: meeting.dueAt, late: meeting.late }, errors };
  return { meeting, errors };
}

/** Точное совпадение имени файла ответа с агентом: id, name, shortName или alias целиком (без учёта регистра). */
export function makeExactAgent(team) {
  const map = new Map();
  for (const m of (team && Array.isArray(team.agents) ? team.agents : [])) {
    for (const n of [m.id, m.name, m.shortName, ...(m.aliases || [])]) if (typeof n === 'string' && n.trim()) map.set(n.trim().toLowerCase(), m.id);
  }
  return (base) => map.get(String(base || '').trim().toLowerCase()) || null;
}

export function createCollector(io, options = {}) {
  const cfg = { ...DEFAULTS, ...options };
  const buildId = cfg.buildId || io.buildId || BUILD_ID;
  if (!cfg.home) throw new Error('createCollector: нужен options.home');
  const home = String(cfg.home).replace(/[\\/]+$/, ''); // Windows: C:\Users\name — fs Node понимает и смешанные разделители
  // необязательные сигналы: папка по умолчанию ~/.office-agents/signals, своя — options.signalsDir (сервер: OFFICE_SIGNALS_DIR)
  const sig = cfg.signalsDir ? String(cfg.signalsDir).replace(/[\\/]+$/, '') : joinPath(home, '.office-agents/signals');
  const P = {
    sessions: joinPath(home, '.claude/sessions'),
    projects: joinPath(home, '.claude/projects'),
    ttsLock: joinPath(sig, 'tts.lock'),
    heavyQueue: joinPath(sig, 'heavy_queue'),
    heavyLog: joinPath(sig, 'heavy_queue.log'),
    studioLock: joinPath(sig, 'browser.lock'),
    feed: joinPath(sig, 'office-feed.json'),
    meetings: joinPath(sig, 'meetings'),
    team: cfg.teamPath || joinPath(home, 'office-agents/web/data/team.json'),
    ...(cfg.paths || {}),
  };
  const now = () => (io.now ? io.now() : Date.now());

  const readers = new Map();      // путь журнала → состояние чтения
  const hosts = new Map();        // hostSessionId → {events, path, fileSeq}
  const subs = new Map();         // путь журнала помощника → {reader, events, meta}
  const metaCache = new Map();    // папка subagents → Map(file → meta)
  const procCache = new Map();    // pid → {lstart, at}
  const logSeen = new Map();
  let team = null, teamErr = null, teamMtime = -1, teamMissing = true;
  const autoSeats = new Map(); // режим «авто»: ключ сессии → {no, desk}, пока сессия жива
  let feed = null, feedMtime = -1, feedErr = null;
  let heavyCache = { mtime: -1, size: -1, parsed: null };
  let prevTickets = new Map();   // талоны прошлого цикла
  let holderMemo = null;         // {raw, pid, lockSince} — задача, которая взяла замок и ждёт память
  let lastState = null;
  const cronIdx = new Map();      // путь журнала → указатель заданий
  const cronPersisted = new Map();
  let cronCacheLoaded = false, cronDirty = false, cronSavedAt = 0, cronBgRunning = false;
  const cronCacheName = 'cron-index-' + textHash(home) + '.json';
  const cronStats = { bytes: 0, ms: 0, cpuMs: 0 };
  let stats = null;

  function logErr(where, err) {
    const isSyntax = err && (err.name === 'SyntaxError' || err instanceof SyntaxError);
    const text = isSyntax ? 'повреждённый JSON' : (err && err.code ? err.code + ' ' : '') + (err && err.message ? err.message : String(err));
    const msg = clip(redact(where + ': ' + text), 300);
    const t = now();
    const prev = logSeen.get(msg);
    if (prev && t - prev < 60000) return msg;
    logSeen.set(msg, t);
    if (logSeen.size > 500) logSeen.clear();
    try { io.log && io.log(new Date(t).toISOString() + ' ' + msg); } catch { /* журнал ошибок не должен ронять цикл */ }
    return msg;
  }

  async function safeStat(p) {
    try { const s = await io.stat(p); counters.stats++; return s; } catch (e) { counters.stats++; if (e && e.code && e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e; return null; }
  }

  let counters = { bytes: 0, files: 0, stats: 0 };
  async function readRange(p, start, len) {
    const b = await io.readRange(p, start, len);
    const u = b instanceof Uint8Array ? b : new Uint8Array(b);
    counters.bytes += u.length; counters.files++;
    return u;
  }
  async function readText(p, sizeHint) {
    const s = await io.readFile(p, 'utf8');
    counters.bytes += sizeHint != null ? sizeHint : s.length; counters.files++;
    return s;
  }

  // ── чтение журнала: вперёд (новые байты) ──
  // Сырые байты между циклами не хранятся: начало оборванной строки помним как диапазон [lo, carryEnd) и перечитываем.
  // Догрузка назад идёт по «участкам»: история перед первым хвостом и каждый пропуск (дописано больше предела за цикл).
  const regionsPending = (r) => r.regions.some((R) => !R.done);
  async function readForward(path, st, isSub) {
    let r = readers.get(path);
    const size = st.size;
    const events = [];
    let reset = false;
    if (r && (size < (r.offset || 0) || (st.ino && r.ino && st.ino !== r.ino))) { r = null; reset = true; } // файл укоротили/заменили — начинаем заново
    const initialTail = isSub ? cfg.subagentTailBytes : cfg.initialTailBytes;
    const cap = isSub ? cfg.subagentCapBytes : cfg.forwardCapBytes;
    if (!r) {
      r = { offset: null, skipFirst: false, regions: [], gapBytes: 0, ino: st.ino || null, isSub: !!isSub };
      readers.set(path, r);
    }
    if (reset) events.reset = true;
    let start, skip, gapFrom = null, gapAligned = true;
    if (r.offset == null) { start = Math.max(0, size - initialTail); skip = start > 0; r.initial = true; }
    else { start = r.offset; skip = r.skipFirst; r.initial = false; }
    if (size - start > cap) {
      if (!r.initial) { gapFrom = start; gapAligned = !skip; }
      r.gapBytes += size - cap - start; start = size - cap; skip = true;
    }
    const len = size - start;
    if (len <= 0) { if (r.offset == null) r.offset = start; r.mtimeMs = st.mtimeMs; return events; }
    const buf = await readRange(path, start, len);
    const sp = splitChunk(buf, skip);
    let carryEnd = null, carryTooLong = false;
    if (sp.head) {
      const headBytes = buf.subarray(sp.head[0], sp.head[1]);
      for (const e of lightExtract(headBytes, start)) events.push(e);
      if (sp.noNewline || headBytes.length > cfg.maxCarryBytes) carryTooLong = true; else carryEnd = start + sp.head[1];
    }
    for (const [a, b] of sp.lines) for (const e of parseLineBytes(buf.subarray(a, b), start + a)) events.push(e);
    if (sp.noNewline) {
      // нет ни одного \n: либо середина чужой строки (skip), либо строка ещё пишется с известного начала
      if (skip || buf.length >= cap) { r.offset = start + buf.length; r.skipFirst = true; }
      else { r.offset = start; r.skipFirst = false; }
    } else if (sp.tail) {
      if (sp.tail[1] - sp.tail[0] >= cap) { r.offset = start + buf.length; r.skipFirst = true; }
      else { r.offset = start + sp.tail[0]; r.skipFirst = false; }
    } else { r.offset = start + buf.length; r.skipFirst = false; }
    if (!isSub) {
      if (r.initial && start > 0) {
        r.regions.push({ kind: 'history', lo: start, floor: 0, floorAligned: true, carryEnd, carryTooLong, depth: 0, done: false });
      } else if (gapFrom != null) {
        // пропуск [gapFrom, start): догружаем назад, как историю (новые пропуски — раньше старых)
        r.regions.unshift({ kind: 'gap', lo: start, hi: start, floor: gapFrom, floorAligned: gapAligned, carryEnd, carryTooLong, depth: 0, done: false });
      }
    }
    r.mtimeMs = st.mtimeMs;
    return events;
  }

  // ── догрузка назад: история и пропуски ──
  async function readBackfill(path, budget) {
    const r = readers.get(path);
    if (!r || r.offset == null) return { events: [], used: 0 };
    const R = r.regions.find((x) => !x.done);
    if (!R) return { events: [], used: 0 };
    const finish = () => { R.done = true; R.carryEnd = null; };
    if (R.lo <= R.floor || R.depth >= cfg.backfillMaxDepthBytes) { finish(); return { events: [], used: 0 }; }
    const chunk = Math.min(cfg.backfillChunkBytes, budget, R.lo - R.floor);
    if (chunk <= 0) return { events: [], used: 0 };
    const a = R.lo - chunk;
    const atFloor = a === R.floor;
    const dropFirst = !atFloor || !R.floorAligned;
    const buf = await readRange(path, a, chunk);
    let used = chunk;
    const events = [];
    const sp = splitChunk(buf, dropFirst);
    const okCarry = () => !R.carryTooLong && R.carryEnd != null;
    if (sp.noNewline) {
      // весь кусок — середина одной строки, она тянется дальше назад
      if (okCarry() && R.carryEnd - a > cfg.maxCarryBytes) { R.carryEnd = null; R.carryTooLong = true; }
      if (atFloor && !dropFirst && okCarry()) { // строка начинается ровно на границе участка
        const line = await readRange(path, a, R.carryEnd - a); used += line.length;
        for (const ev of parseLineBytes(line, a)) events.push(ev);
        R.carryEnd = null;
      }
    } else {
      for (const [s0, e0] of sp.lines) for (const ev of parseLineBytes(buf.subarray(s0, e0), a + s0)) events.push(ev);
      // строка на стыке: [начало хвоста куска, конец отрывка) — перечитываем одним куском
      const joinFrom = sp.tail ? a + sp.tail[0] : R.lo;
      if (okCarry() && R.carryEnd - joinFrom <= cfg.maxCarryBytes * 2 && R.carryEnd > joinFrom) {
        const line = await readRange(path, joinFrom, R.carryEnd - joinFrom); used += line.length;
        for (const ev of parseLineBytes(line, joinFrom)) events.push(ev);
      }
      if (dropFirst && sp.head) {
        const hl = sp.head[1] - sp.head[0];
        if (hl > cfg.maxCarryBytes) { R.carryEnd = null; R.carryTooLong = true; } else { R.carryEnd = a + sp.head[1]; R.carryTooLong = false; }
      } else { R.carryEnd = null; R.carryTooLong = false; }
    }
    R.lo = a; R.depth += chunk;
    if (R.lo <= R.floor || R.depth >= cfg.backfillMaxDepthBytes) finish();
    return { events, used };
  }

  /** Вставка догруженных событий текущего файла по позиции (после событий прошлых файлов). */
  function insertEvents(h, evs) {
    if (!evs.length) return;
    const cut = h.events.map((e) => e.k).lastIndexOf('fileSwitch') + 1;
    const cur = h.events.slice(cut).concat(evs);
    cur.sort((x, y) => x.pos - y.pos);
    h.events = trimEvents(h.events.slice(0, cut).concat(cur), cfg.maxEvents, cfg.keepRecentEvents);
  }

  async function loadTeam() {
    const st = await safeStat(P.team);
    if (!st) { team = null; teamErr = null; teamMtime = -1; teamMissing = true; return; }
    teamMissing = false;
    if (st.mtimeMs === teamMtime && (team || teamErr)) return;
    teamMtime = st.mtimeMs;
    try { team = normalizeTeam(await readText(P.team, st.size)); teamErr = null; }
    catch (e) { logErr('team.json', e); teamErr = 'team.json повреждён' + (team ? ' — показан последний исправный' : ''); }
  }

  async function loadSessions() {
    let names = [];
    try { names = await io.readdir(P.sessions); } catch (e) { if (!e || e.code !== 'ENOENT') logErr('sessions', e); return []; }
    names = names.filter((n) => /^\d{1,10}\.json$/.test(n)); // *.key и прочее не открываем
    const out = [];
    await Promise.all(names.map(async (n) => {
      try {
        const txt = await readText(joinPath(P.sessions, n));
        const j = JSON.parse(txt);
        if (!j || typeof j !== 'object' || !Number.isInteger(j.pid) || j.pid <= 0) return;
        out.push({ pid: j.pid, sessionId: typeof j.sessionId === 'string' && SESSION_ID_RX.test(j.sessionId) ? j.sessionId : null,
          hostSessionId: typeof j.hostSessionId === 'string' ? j.hostSessionId : null, cwd: typeof j.cwd === 'string' ? j.cwd : null,
          name: typeof j.name === 'string' ? j.name : null, status: typeof j.status === 'string' ? j.status : null,
          waitingFor: typeof j.waitingFor === 'string' ? j.waitingFor : null,
          statusUpdatedAt: num(j.statusUpdatedAt), updatedAt: num(j.updatedAt), startedAt: num(j.startedAt),
          procStart: typeof j.procStart === 'string' ? j.procStart : null, kind: typeof j.kind === 'string' ? j.kind : null,
          entrypoint: typeof j.entrypoint === 'string' ? j.entrypoint : null });
      } catch (e) { logErr('sessions/' + n, e); }
    }));
    out.sort((a, b) => a.pid - b.pid);
    return out;
  }

  async function liveness(sessions) {
    const pids = sessions.map((s) => s.pid);
    let alive = new Set();
    if (io.pidsAlive) alive = new Set(await io.pidsAlive(pids));
    else if (io.pidAlive) { for (const p of pids) if (await io.pidAlive(p)) alive.add(p); }
    else alive = new Set(pids);
    for (const p of pids) if (!alive.has(p)) procCache.delete(p); // процесс умер — его время старта забываем
    // защита от чужого процесса под тем же номером: время старта (UTC, формат ps lstart)
    if (io.procStarts) {
      const t = now();
      const need = sessions.filter((s) => alive.has(s.pid) && s.procStart).map((s) => s.pid)
        .filter((p) => { const c = procCache.get(p); return !c || t - c.at > (c.lstart ? cfg.procStartCacheMs : 10000); });
      if (need.length) {
        try {
          const m = await io.procStarts(need);
          for (const p of need) procCache.set(p, { lstart: m.get(p) || null, at: t });
        } catch (e) { logErr('procStarts', e); }
      }
      const norm = (x) => String(x || '').replace(/\s+/g, ' ').trim();
      for (const s of sessions) {
        if (!alive.has(s.pid) || !s.procStart) continue;
        const c = procCache.get(s.pid);
        if (c && c.lstart && norm(c.lstart) !== norm(s.procStart)) alive.delete(s.pid);
        if (c && c.lstart === null && procCache.has(s.pid)) alive.delete(s.pid); // ps не нашёл процесс
      }
    }
    return alive;
  }

  async function transcriptPath(s) {
    if (!s.sessionId || !s.cwd) return null;
    const p = joinPath(P.projects, encodeCwd(s.cwd), s.sessionId + '.jsonl');
    return p;
  }

  async function readShared(t) {
    const shared = { ttsBooth: { busy: false }, heavyQueue: { items: [] }, studio: { busy: false }, mac: null };
    // heavy log (хвост 16 КБ, только при изменении)
    try {
      const st = await safeStat(P.heavyLog);
      if (st && (st.mtimeMs !== heavyCache.mtime || st.size !== heavyCache.size)) {
        const start = Math.max(0, st.size - 16384);
        const buf = await readRange(P.heavyLog, start, st.size - start);
        let txt = DEC.decode(buf);
        if (start > 0) txt = txt.slice(txt.indexOf('\n') + 1);
        heavyCache = { mtime: st.mtimeMs, size: st.size, parsed: parseHeavyLog(txt, t) };
      } else if (!st) heavyCache = { mtime: -1, size: -1, parsed: null };
    } catch (e) { shared.errors = [logErr('heavy_queue.log', e)]; }
    // замок кабины озвучки / тяжёлых задач
    try {
      const lk = await safeStat(P.ttsLock);
      if (lk) {
        // кто именно держит замок, решается в cycle() (журнал очереди, исчезнувший талон, прямой mkdir агента)
        shared._lock = { since: lk.birthtimeMs > 0 ? Math.min(lk.birthtimeMs, lk.mtimeMs) : lk.mtimeMs, logCur: (heavyCache.parsed && heavyCache.parsed.current) || null };
      } else holderMemo = null;
      shared.heavyLog = heavyCache.parsed ? { recent: heavyCache.parsed.recent } : null;
    } catch (e) { logErr('tts.lock', e); }
    // очередь талонов
    try {
      let names = [];
      try { names = await io.readdir(P.heavyQueue); } catch (e) { if (!e || e.code !== 'ENOENT') throw e; }
      const tickets = names.map((n) => ({ n, ...parseTicketName(n) })).filter((x) => x.pid);
      let alive = new Set();
      if (io.pidsAlive) alive = new Set(await io.pidsAlive(tickets.map((x) => x.pid)));
      else if (io.pidAlive) { for (const x of tickets) if (await io.pidAlive(x.pid)) alive.add(x.pid); }
      const items = [];
      for (const x of tickets) {
        if (!alive.has(x.pid)) continue; // мёртвый талон
        let raw = '';
        try { raw = (await readText(joinPath(P.heavyQueue, x.n))).split('\n')[0].slice(0, 300); } catch { /* талон мог исчезнуть */ continue; }
        items.push({ prio: x.prio, at: x.at, label: label(raw, 60), kind: classifyHeavyLabel(raw), who: null, _raw: raw, _name: x.n, _pid: x.pid });
      }
      items.sort((a, b) => a.prio - b.prio || a.at - b.at);
      shared.heavyQueue = { items };
      // талон исчез, а его процесс жив — эта задача только что взяла замок (heavy_lib удаляет талон сразу после mkdir)
      const nowNames = new Set(tickets.map((x) => x.n));
      const gone = [...prevTickets.values()].filter((x) => !nowNames.has(x.n));
      if (gone.length) {
        const aliveGone = io.pidsAlive ? new Set(await io.pidsAlive(gone.map((x) => x.pid))) : new Set();
        const g = gone.filter((x) => aliveGone.has(x.pid)).sort((a, b) => a.prio - b.prio || a.at - b.at)[0];
        if (g) shared._vanished = { raw: g.raw, pid: g.pid, at: t };
      }
      prevTickets = new Map(items.map((x) => [x._name, { n: x._name, raw: x._raw, pid: x._pid, prio: x.prio, at: x.at }]));
    } catch (e) { logErr('heavy_queue', e); }
    // Studio
    try {
      const sl = await safeStat(P.studioLock);
      if (sl) {
        let owner = null;
        const ost = await safeStat(joinPath(P.studioLock, 'owner'));
        if (ost) { try { owner = (await readText(joinPath(P.studioLock, 'owner'), ost.size)).split('\n')[0].slice(0, 200); } catch { owner = null; } }
        const since = ost ? ost.mtimeMs : (sl.birthtimeMs > 0 ? Math.min(sl.birthtimeMs, sl.mtimeMs) : sl.mtimeMs);
        shared.studio = { busy: true, since, ownerLabel: owner ? label(owner, 60) : null, owner: null, _raw: owner,
          ageMin: Math.round((t - since) / 60000), suspect: t - since > 2 * 3600 * 1000 };
      }
    } catch (e) { logErr('studio.lock', e); }
    // лента скрама
    try {
      const fst = await safeStat(P.feed);
      if (!fst) { feed = { available: false, error: 'файла ленты нет' }; feedMtime = -1; }
      else if (fst.mtimeMs !== feedMtime) {
        feedMtime = fst.mtimeMs;
        try { feed = parseFeed(await readText(P.feed, fst.size), cfg); feedErr = null; }
        catch (e) { feedErr = logErr('office-feed.json', e); feed = { available: false, error: 'лента недоступна (файл повреждён)' }; }
      }
    } catch (e) { logErr('office-feed', e); feed = { available: false, error: 'лента недоступна' }; }
    // Встречи: только список файлов сегодняшних папок и время изменения — содержимое не открывается
    try {
      let names = [];
      try { names = await io.readdir(P.meetings); } catch (e) { if (!e || e.code !== 'ENOENT') throw e; }
      const day = new Date(t + offsetMs(t)).toISOString().slice(0, 10);
      const folders = [];
      for (const n of names.filter((x) => typeof x === 'string' && x.startsWith(day + ' ')).slice(0, MEETING_DEFAULTS.maxFolders)) {
        const dir = joinPath(P.meetings, n);
        let files = [];
        try { files = await io.readdir(dir); } catch (e) { if (e && (e.code === 'ENOTDIR' || e.code === 'ENOENT')) continue; throw e; }
        const list = [];
        for (const f of files.filter((x) => /\.md$/i.test(x) && !x.startsWith('.')).slice(0, MEETING_DEFAULTS.maxFiles)) {
          const st = await safeStat(joinPath(dir, f));
          if (st && st.mtimeMs) list.push({ name: f, mtimeMs: st.mtimeMs });
        }
        folders.push({ name: n, files: list });
      }
      shared._meetingFolders = folders;
    } catch (e) { logErr('встречи', e); }
    // Mac
    try { if (io.sysInfo) shared.mac = await io.sysInfo(); } catch (e) { logErr('sysInfo', e); }
    return shared;
  }

  /**
   * Помощники (субагенты) сессии. Источники: запуски Agent из журнала (фоновые — до уведомления о конце,
   * обычные — пока нет результата) и журналы subagents/agent-*.jsonl, которые писались за последние 5 мин.
   * Помощник закончил, если: в его журнале ход завершён (end_turn), пришло уведомление о конце,
   * у обычного запуска есть результат, или журнал давно не пишется.
   */
  async function readSubagents(dirPath, cands, scan, t) {
    let files;
    try { files = await io.readdir(dirPath); } catch (e) { if (e && e.code !== 'ENOENT') logErr('subagents', e); files = []; }
    if (!files.length && !cands.length) return [];
    let cache = metaCache.get(dirPath);
    if (!cache) { cache = { meta: new Map(), mtime: new Map() }; metaCache.set(dirPath, cache); }
    // время записи журналов: свежие — каждый цикл, старые (> 1 ч) — раз в минуту
    await Promise.all(files.map(async (f) => {
      if (!/^agent-[A-Za-z0-9]{6,40}\.jsonl$/.test(f)) return;
      const c = cache.mtime.get(f);
      if (c && t - c.mtimeMs > 3600000 && t - c.checkedAt < 60000) return;
      const st = await safeStat(joinPath(dirPath, f));
      cache.mtime.set(f, { mtimeMs: st ? st.mtimeMs : 0, size: st ? st.size : 0, ino: st ? st.ino : null, checkedAt: t });
    }));
    // описания помощников (meta.json) — только для журналов последних суток, один раз
    const needMeta = files.filter((f) => {
      if (!/^agent-[A-Za-z0-9]{6,40}\.meta\.json$/.test(f) || cache.meta.has(f)) return false;
      const mt = cache.mtime.get(f.slice(0, -10) + '.jsonl');
      return !mt || t - mt.mtimeMs < 24 * 3600000;
    });
    await Promise.all(needMeta.map(async (f) => {
      const agentId = f.slice(6, -10);
      try {
        const j = JSON.parse(await readText(joinPath(dirPath, f)));
        cache.meta.set(f, { agentId, toolUseId: typeof j.toolUseId === 'string' ? j.toolUseId : null,
          description: typeof j.description === 'string' ? label(j.description, 60) : null, descH: typeof j.description === 'string' ? textHash(j.description) : null,
          type: typeof j.agentType === 'string' ? label(j.agentType, 40) : null,
          background: j.requestShape === 'background' ? true : null, finished: j.finished === true });
      } catch { cache.meta.set(f, { agentId, toolUseId: null, description: null, type: null, background: null, finished: false }); }
    }));
    const metaList = [...cache.meta.values()];
    const metaOf = (id) => cache.meta.get('agent-' + id + '.meta.json') || null;
    const byId = new Map();
    const unresolved = [];
    const used = new Set();
    for (const c of cands) {
      let id = c.agentId;
      if (!id && c.toolId) { const m = metaList.find((x) => x.toolUseId === c.toolId); if (m) id = m.agentId; }
      if (!id && c.descH) {
        const m = metaList.find((x) => x.descH && x.descH === c.descH && !x.toolUseId && !x.finished && !used.has(x.agentId));
        if (m) id = m.agentId;
      }
      if (id) { used.add(id); byId.set(id, c); } else unresolved.push(c);
    }
    for (const [f, c] of cache.mtime) {
      const id = f.slice(6, -6);
      if (!byId.has(id) && c.mtimeMs && t - c.mtimeMs < cfg.subActiveMs) byId.set(id, { agentId: id, mtimeOnly: true });
    }
    const out = [];
    for (const [id, c] of byId) {
      const meta = metaOf(id);
      if (meta && meta.finished) continue;
      const bg = c.background != null ? c.background : !!(meta && meta.background);
      const mt = cache.mtime.get('agent-' + id + '.jsonl');
      const mtime = mt ? mt.mtimeMs : 0;
      const ev = scan.bgAgents.get(id);
      if (ev && !ev.running && ev.endedAt && mtime && ev.endedAt >= mtime - 5000) continue; // уведомление о конце пришло после последней записи
      if (!bg && meta && meta.toolUseId) {
        const r = scan.results.get(meta.toolUseId);
        if (r && !r.agentId) continue; // обычный запуск вернул результат
      }
      const window = c.mtimeOnly ? cfg.subActiveMs : bg ? cfg.bgAgentStaleMs : (c.latest ? Infinity : cfg.fgAgentFreshMs);
      const lastSeen = mtime || 0;
      if (!lastSeen) { if (c.latest) out.push({ agentId: id, description: (meta && meta.description) || null, type: c.type || (meta && meta.type) || null, background: bg, since: c.since || null, lastEventAt: null, activity: null, running: true }); continue; }
      if (t - lastSeen > window) continue;
      const p = joinPath(dirPath, 'agent-' + id + '.jsonl');
      let sub = subs.get(p);
      if (!sub) { sub = { events: [] }; subs.set(p, sub); }
      const evs = await readForward(p, { size: mt.size, mtimeMs: mt.mtimeMs, ino: mt.ino }, true);
      if (evs.reset) sub.events = [];
      if (evs.length) sub.events = trimEvents(sub.events.concat(evs), 400, 200);
      const sc = scanEvents(sub.events, {});
      if (!sc.turnOpen && sc.lastTurnEndAt) continue; // помощник закончил свой ход
      const act = activityFromScan(sc, 'busy');
      out.push({ agentId: id, description: (meta && meta.description) || null, type: c.type || (meta && meta.type) || null,
        background: bg, since: c.since || null, lastEventAt: sc.lastEventAt || null, fileMtime: mtime,
        activity: act ? { kind: act.kind, label: act.label, tool: act.tool } : null, running: true });
    }
    for (const c of unresolved) {
      if (c.latest) out.push({ agentId: null, description: null, type: c.type || null, background: !!c.background, since: c.since || null, lastEventAt: null, activity: null, running: true });
    }
    const key = (h) => h.since || h.fileMtime || h.lastEventAt || 0;
    out.sort((a, b) => key(a) - key(b));
    return out;
  }

  // ── указатель заданий по времени ──
  async function loadCronCache() {
    if (cronCacheLoaded) return;
    cronCacheLoaded = true;
    if (!cfg.cronCache || !io.readCache) return;
    try {
      const j = JSON.parse(await io.readCache(cronCacheName));
      if (j && j.v === 1 && j.entries) for (const [p, e] of Object.entries(j.entries)) cronPersisted.set(p, e);
    } catch { /* кэша нет или битый — пройдём заново */ }
  }

  async function saveCronCache(force) {
    if (!cfg.cronCache || !io.writeCache || !cronDirty) return;
    const t = now();
    if (!force && t - cronSavedAt < 10000) return;
    const entries = {};
    for (const [p, e] of cronIdx) {
      if (e.failed) continue; // неудачный проход не кэшируем
      entries[p] = { v2: true, ino: e.ino, startedAt: e.startedAt, regionStart: e.regionStart, pos: e.pos, skipToNl: e.skipToNl, done: e.done, events: e.events };
    }
    try { await io.writeCache(cronCacheName, JSON.stringify({ v: 1, savedAt: t, entries })); cronDirty = false; cronSavedAt = t; }
    catch (e) { logErr('кэш заданий', e); }
  }

  function registerCronTarget(path, st, startedAt) {
    let e = cronIdx.get(path);
    const ino = st.ino || null;
    if (e && (e.ino !== ino || e.startedAt !== startedAt || st.size < (e.pos || 0))) e = null;
    if (!e) {
      const pc = cronPersisted.get(path);
      if (pc && pc.v2 && pc.ino === ino && pc.startedAt === startedAt && pc.pos != null && st.size >= pc.pos && Array.isArray(pc.events)) {
        e = { path, ino, startedAt, regionStart: pc.regionStart, pos: pc.pos, skipToNl: !!pc.skipToNl, done: !!pc.done, events: pc.events, fromCache: true };
      } else {
        e = { path, ino, startedAt, regionStart: null, pos: null, skipToNl: false, done: false, events: [] };
      }
      cronIdx.set(path, e);
      cronDirty = true;
    }
    e.size = st.size;
    return e;
  }

  // начало участка «после старта процесса»: двоичный поиск по времени записей (с запасом в час)
  async function findRegionStart(e) {
    let used = 0;
    if (!e.startedAt) { e.regionStart = 0; return 0; }
    const target = e.startedAt - 3600000;
    let lo = 0, hi = e.size;
    const RX = /"timestamp":"(\d{4}-\d\d-\d\dT[0-9:.]+Z?)"/;
    while (hi - lo > 4 * 1024 * 1024) {
      const mid = Math.floor((lo + hi) / 2);
      const buf = await readRangeRaw(e.path, mid, Math.min(256 * 1024, e.size - mid));
      used += buf.length;
      const nl = buf.indexOf(NL);
      const m = nl >= 0 ? RX.exec(DEC.decode(buf.subarray(nl + 1))) : null;
      const ts = m ? Date.parse(m[1]) : NaN;
      if (!Number.isFinite(ts) || ts >= target) hi = mid; else lo = mid;
    }
    e.regionStart = lo;
    return used;
  }

  async function readRangeRaw(p, start, len) {
    const b = await io.readRange(p, start, len);
    const u = b instanceof Uint8Array ? b : new Uint8Array(b);
    cronStats.bytes += u.length;
    return u;
  }

  /** Шаг прохода: до budget байт по всем журналам. Возвращает {used, pending}. */
  async function cronScanStep(budget) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const c0 = typeof process !== 'undefined' && process.cpuUsage ? process.cpuUsage() : null;
    let used = 0;
    for (const e of cronIdx.values()) {
      if (used >= budget) break;
      try {
        if (e.regionStart == null) { used += await findRegionStart(e); e.pos = e.regionStart; e.skipToNl = e.regionStart > 0; cronDirty = true; }
        while (used < budget && e.pos < e.size) {
          const len = Math.min(cfg.cronScanChunkBytes, e.size - e.pos);
          const buf = await readRangeRaw(e.path, e.pos, len);
          used += buf.length;
          if (!buf.length) break;
          let s0 = 0;
          if (e.skipToNl) {
            const nl = buf.indexOf(NL);
            if (nl < 0) { e.pos += buf.length; continue; }
            s0 = nl + 1; e.skipToNl = false;
          }
          const lastNl = buf.lastIndexOf(NL);
          if (lastNl < s0) {
            if (buf.length >= cfg.cronScanChunkBytes) { e.pos += buf.length; e.skipToNl = true; continue; } // строка длиннее куска
            break; // строка у конца файла ещё пишется
          }
          const evs = scanCronLines(buf, s0, lastNl, e.pos);
          if (evs.length) {
            e.events = e.events.concat(evs);
            if (e.events.length > 1500) e.events = compactIndex(e.events);
            if (e.events.length > cfg.cronMaxEvents) e.events = e.events.slice(-cfg.cronMaxEvents);
          }
          e.pos += lastNl + 1;
          cronDirty = true;
        }
        if (!e.done && e.pos >= e.size) { e.done = true; cronDirty = true; }
      } catch (err) { logErr('проход по журналу', err); e.failed = true; e.failedAt = e.pos; e.pos = e.size; e.done = true; cronDirty = true; }
    }
    // не дочитано до известного конца файла (первый проход или новые байты) — ещё есть работа
    const pending = [...cronIdx.values()].filter((e) => e.regionStart == null || (e.pos || 0) < (e.size || 0)).length;
    cronStats.ms += (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    if (c0) { const c = process.cpuUsage(c0); cronStats.cpuMs += (c.user + c.system) / 1000; }
    await saveCronCache(pending === 0);
    return { used, pending };
  }

  /** Довести проход до конца (live.mjs, замеры). pauseMs > 0 — с паузами, как в фоне. */
  async function cronScanAll(pauseMs = 0, chunk = cfg.cronScanChunkBytes) {
    for (let i = 0; i < 100000; i++) {
      const r = await cronScanStep(chunk);
      if (!r.pending) break;
      if (pauseMs) await new Promise((res) => setTimeout(res, pauseMs));
    }
    await saveCronCache(true);
    return { ...cronStats };
  }

  function kickBackground() {
    if (!cfg.cronBackground || cronBgRunning || typeof setTimeout !== 'function') return;
    if (![...cronIdx.values()].some((e) => !e.done || (e.size || 0) - (e.pos || 0) > cfg.cronScanCycleBytes)) return;
    cronBgRunning = true;
    const loop = async () => {
      try {
        const r = await cronScanStep(cfg.cronScanChunkBytes);
        if (r.pending) { setTimeout(loop, cfg.cronBackgroundPauseMs); return; }
      } catch (e) { logErr('фоновый проход заданий', e); }
      cronBgRunning = false;
    };
    setTimeout(loop, cfg.cronBackgroundPauseMs);
  }

  async function cycle(nowOverride) {
    const t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const t = nowOverride != null ? nowOverride : now();
    counters = { bytes: 0, files: 0, stats: 0 };
    const errors = [];
    await loadTeam();
    if (teamErr) errors.push(teamErr);
    const sessions = await loadSessions();
    const alive = await liveness(sessions);

    // лучшая сессия на hostSessionId: живая, самая свежая
    const byHost = new Map();
    // сессия без hostSessionId (Claude Code в терминале, не в приложении) — ключ «sid:<sessionId>»; ссылки «открыть чат» у неё нет
    for (const s of sessions) {
      const key = s.hostSessionId || (s.sessionId ? 'sid:' + s.sessionId : null);
      if (!key) continue;
      const cur = byHost.get(key);
      const score = (x) => (alive.has(x.pid) ? 1e15 : 0) + (x.updatedAt || 0);
      if (!cur || score(s) > score(cur)) byHost.set(key, s);
    }

    const haveTeam = !!(team && team.loaded);
    // «авто»: нет team.json — по умолчанию; есть — только с "autoSeat": true. Битый team.json без прошлого разбора — никого не показываем.
    const autoSeat = haveTeam ? team.autoSeat : teamMissing;
    const showGuests = !autoSeat && haveTeam && team.showGuests;
    const members = [];
    const teamHosts = new Set();
    if (haveTeam) for (const m of team.agents) { members.push({ member: m, guest: false }); if (m.hostSessionId) teamHosts.add(m.hostSessionId); }
    if (autoSeat) {
      const taken = new Set(haveTeam ? team.agents.map((m) => m.desk).filter(Boolean) : []);
      const live = [...byHost].filter(([host, s]) => !teamHosts.has(host) && alive.has(s.pid))
        .sort((a, b) => ((a[1].startedAt || 0) - (b[1].startedAt || 0)) || (a[1].pid - b[1].pid));
      const liveKeys = new Set(live.map(([k]) => k));
      for (const k of [...autoSeats.keys()]) if (!liveKeys.has(k)) autoSeats.delete(k); // ушла — стол и номер свободны
      for (const [, v] of autoSeats) if (v.desk) taken.add(v.desk);
      const usedNo = new Set([...autoSeats.values()].map((v) => v.no));
      for (const [host] of live) {
        if (autoSeats.has(host)) continue;
        let no = 1; while (usedNo.has(no)) no++;
        usedNo.add(no);
        const desk = (cfg.autoDesks || []).find((d) => !taken.has(d)) || null;
        if (desk) taken.add(desk);
        autoSeats.set(host, { no, desk });
      }
      for (const [host, s] of live) {
        const seat = autoSeats.get(host);
        const nm = s.name && s.name.trim() ? label(s.name.trim(), cfg.autoNameMax) : 'Agent ' + seat.no;
        members.push({ member: { id: 'auto-' + seat.no, name: nm, role: nm, hostSessionId: host, desk: seat.desk, auto: true,
          shortName: clip(nm, 12) }, guest: false });
      }
    }
    if (showGuests) {
      for (const [host, s] of byHost) {
        if (teamHosts.has(host) || !alive.has(s.pid)) continue;
        members.push({ member: { id: 'guest-' + (slug(host.replace(/^local_/, '').slice(0, 8)) || s.pid), name: clip(s.name || 'Гость', 60),
          role: 'гость', hostSessionId: host, desk: null }, guest: true });
      }
    }

    // журналы: новые байты
    const entries = [];
    await Promise.all(members.map(async (x, idx) => {
      const s = x.member.hostSessionId ? byHost.get(x.member.hostSessionId) : null;
      const isAlive = !!(s && alive.has(s.pid));
      const ent = { ...x, idx, session: s || null, alive: isAlive, path: null, st: null };
      entries.push(ent);
      if (!s) return;
      try {
        const p = await transcriptPath(s);
        if (!p) return;
        const h = hosts.get(x.member.hostSessionId) || { events: [], path: null, fileSeq: 0 };
        hosts.set(x.member.hostSessionId, h);
        if (h.path && h.path !== p) { // сменился sessionId
          readers.delete(h.path); h.fileSeq++; h.events.push({ k: 'fileSwitch', pos: -1 });
          // тот же процесс — его задания по времени из прошлого журнала живы: указатель прошлого файла сохраняем
          h.cronPaths = h.cronStartedAt === s.startedAt ? (h.cronPaths || []).filter((x) => x !== p).concat([p]) : [p];
        }
        if (!h.cronPaths || h.cronStartedAt !== s.startedAt) h.cronPaths = [p];
        if (!h.cronPaths.includes(p)) h.cronPaths.push(p);
        h.cronStartedAt = s.startedAt;
        h.path = p; ent.path = p;
        const st = await safeStat(p);
        ent.st = st;
        if (!st) return;
        const evs = await readForward(p, st, false);
        if (evs.reset) { const cut = h.events.map((e) => e.k).lastIndexOf('fileSwitch') + 1; h.events = h.events.slice(0, cut); }
        if (evs.length) h.events = trimEvents(h.events.concat(evs), cfg.maxEvents, cfg.keepRecentEvents);
      } catch (e) { errors.push(logErr('журнал ' + x.member.id, e)); }
    }));
    entries.sort((a, b) => a.idx - b.idx);

    const shared = await readShared(t);

    // указатель заданий: журналы живых агентов команды, участок после старта процесса
    await loadCronCache();
    const liveCronPaths = new Set();
    for (const ent of entries) {
      if (ent.guest || !ent.alive || !ent.path || !ent.st || !ent.session) continue;
      const h = hosts.get(ent.member.hostSessionId);
      for (const p of (h && h.cronPaths) || [ent.path]) {
        if (p === ent.path) registerCronTarget(p, ent.st, ent.session.startedAt || 0);
        else if (cronIdx.has(p)) { const st0 = await safeStat(p); if (st0) registerCronTarget(p, st0, ent.session.startedAt || 0); else continue; }
        else continue;
        liveCronPaths.add(p);
      }
    }
    for (const p of [...cronIdx.keys()]) if (!liveCronPaths.has(p)) { cronIdx.delete(p); cronDirty = true; }
    const cronBytes0 = cronStats.bytes;
    if (!cronBgRunning) { try { await cronScanStep(cfg.cronScanCycleBytes); } catch (e) { errors.push(logErr('проход заданий', e)); } }
    kickBackground();

    // догрузка назад (история и пропуски), общий бюджет на цикл
    let budget = cfg.backfillBudgetBytes;
    let backfillPending = 0;
    for (const ent of entries) {
      if (!ent.path || ent.guest) continue;
      const r = readers.get(ent.path);
      if (!r || !regionsPending(r)) continue;
      const h = hosts.get(ent.member.hostSessionId);
      try {
        while (budget > 0 && regionsPending(r)) {
          const { events, used } = await readBackfill(ent.path, budget);
          budget -= used;
          if (h) insertEvents(h, events);
          if (!used) break;
        }
      } catch (e) { errors.push(logErr('догрузка ' + ent.member.id, e)); }
      if (regionsPending(r)) backfillPending++;
    }

    // имена сессий для сопоставления адресатов
    const sessionNameByMember = new Map();
    for (const ent of entries) if (ent.session && ent.session.name && !ent.guest) sessionNameByMember.set(ent.member.id, ent.session.name);
    const teamForAlias = haveTeam ? team : { agents: [] };
    const resolveAlias = makeAliasResolver(teamForAlias, sessionNameByMember);
    const nameHashes = new Map();
    for (const m of teamForAlias.agents) {
      for (const n of [m.name, m.role, ...(m.aliases || []), sessionNameByMember.get(m.id)]) if (n) nameHashes.set(textHash(String(n).toLowerCase()), m.id);
    }
    const hostToMember = new Map();
    for (const ent of entries) if (ent.member.hostSessionId && !ent.guest) hostToMember.set(ent.member.hostSessionId, ent.member);
    const resolveTarget = (to) => {
      if (to == null || to === '') return { id: null, label: 'другая сессия' };
      if (to === '*') return { id: null, label: 'всем' };
      if (hostToMember.has(to)) { const m = hostToMember.get(to); return { id: m.id, label: m.name }; }
      if (SUBAGENT_ID_RX.test(to)) return { id: null, label: 'помощник' };
      if (to[0] === '#') { // имя адресата хранится только хэшем
        const id = nameHashes.get(to.slice(1));
        if (id) { const m = teamForAlias.agents.find((a) => a.id === id); return { id, label: m ? m.name : id }; }
        return { id: null, label: 'другая сессия' };
      }
      const id = resolveAlias(to);
      if (id) { const m = teamForAlias.agents.find((a) => a.id === id); return { id, label: m ? m.name : id }; }
      return { id: null, label: 'другая сессия' };
    };

    // кто в студии, кто в кабине, чьи талоны
    if (shared.studio.busy && shared.studio._raw) shared.studio.owner = resolveAlias(shared.studio._raw);
    delete shared.studio._raw;
    // встреча: имена файлов → агенты (только точное совпадение с team.json)
    {
      const res = haveTeam ? meetingFromListing(shared._meetingFolders || [], t, makeExactAgent(teamForAlias))
        : { meeting: { active: false }, errors: [] };
      shared.meeting = res.meeting;
      for (const e of res.errors) errors.push(e);
      delete shared._meetingFolders;
    }
    const whoOf = (raw) => (raw ? resolveAlias(String(raw).split(':')[0]) : null);
    const queueRaw = new Set();
    for (const it of shared.heavyQueue.items) { it.who = whoOf(it._raw); queueRaw.add(clip(it._raw, 120)); delete it._raw; delete it._name; delete it._pid; }
    // кабина озвучки / монтажная (общий замок): кто держит и в какой фазе
    let boothRaw = null;
    if (shared._lock) {
      const { since: lockSince, logCur } = shared._lock;
      if (shared._vanished && (!holderMemo || holderMemo.lockSince !== lockSince)) holderMemo = { ...shared._vanished, lockSince };
      if (holderMemo && holderMemo.lockSince !== lockSince) holderMemo = null;
      // прямой mkdir .tts.lock агентом команды (последняя такая команда — «занять», после старта замка)
      let direct = null;
      for (const ent of entries) {
        if (ent.guest || !ent.alive) continue;
        const h = hosts.get(ent.member.hostSessionId);
        if (!h) continue;
        for (let i = h.events.length - 1; i >= 0; i--) {
          const e = h.events[i];
          if (e.k !== 'tool' || !e.ttsLock) continue;
          if (e.ttsLock === 'take' && e.t && e.t >= lockSince - 120000 && (!direct || e.t > direct.t)) direct = { id: ent.member.id, t: e.t };
          break;
        }
      }
      let b;
      if (logCur && logCur.at >= lockSince - 60000) b = { phase: 'running', raw: logCur.label, since: logCur.at };
      else if (direct) b = { phase: 'running', raw: null, since: lockSince, kind: 'tts', fixedLabel: 'озвучка (замок напрямую)', who: direct.id };
      else if (holderMemo) b = { phase: 'waiting_memory', raw: holderMemo.raw, since: lockSince };
      else if (logCur) b = { phase: 'running', raw: logCur.label, since: logCur.at, labelUncertain: true };
      else if (t - lockSince < 15 * 60000) b = { phase: 'waiting_memory', raw: null, since: lockSince };
      else b = { phase: 'unknown', raw: null, since: lockSince };
      const lbl = b.raw ? label(b.raw, 60) : (b.fixedLabel || null);
      const kind = b.raw ? classifyHeavyLabel(b.raw) : (b.kind || null);
      const display = b.phase === 'waiting_memory' ? 'очередь: ждёт память' + (lbl ? ' — ' + lbl : '')
        : b.phase === 'unknown' ? 'занято (без подписи)' : (lbl || 'занято');
      shared.ttsBooth = { busy: true, phase: b.phase, since: b.since, lockSince, label: lbl, display, kind,
        who: b.who || whoOf(b.raw), ageMin: Math.round((t - b.since) / 60000), suspect: t - b.since > 2 * 3600 * 1000,
        labelUncertain: !!b.labelUncertain };
      boothRaw = b.raw ? clip(b.raw, 120) : null;
    }
    delete shared._lock; delete shared._vanished;
    const heavyInfo = { phase: shared.ttsBooth.busy ? shared.ttsBooth.phase : null, raw: boothRaw, queueRaw };

    // состояние агентов
    const agents = [];
    for (const ent of entries) {
      const h = ent.member.hostSessionId ? hosts.get(ent.member.hostSessionId) : null;
      const s = ent.session;
      let scan = null, helpers = [];
      let planStale = false, questionStale = false;
      if (h && s) {
        // события текущего файла + недостающие важные записи из указателя (весь журнал после старта процесса);
        // пропуски, которые указатель ещё не прошёл, — «могли устареть»
        const ci0 = ent.path && !ent.guest ? cronIdx.get(ent.path) : null;
        const rd = ent.path ? readers.get(ent.path) : null;
        // пропуск закрыт, если его целиком дочитала догрузка назад или его прошёл указатель
        const gaps = rd ? rd.regions.filter((R) => R.kind === 'gap' && !(R.done && R.lo <= R.floor)
          && (!ci0 || ci0.failed || (ci0.pos || 0) < R.hi)).map((R) => [R.floor, R.hi]) : [];
        const key = (ci0 ? ci0.events.length + ':' + ci0.pos + ':' + !!ci0.failed : '-') + '|' + gaps.map((g) => g.join('-')).join(',');
        if (h._scanFor !== h.events || h._scanStarted !== s.startedAt || h._scanKey !== key) {
          const cut = h.events.map((e) => e.k).lastIndexOf('fileSwitch') + 1;
          let cur = h.events.slice(cut).filter((e) => e.k !== 'fileSwitch');
          if (ci0) cur = mergeIndexEvents(cur, ci0.events);
          const g = applyGapStaleness(cur, gaps);
          h._scan = scanEvents(h.events.slice(0, cut).filter((e) => e.k !== 'fileSwitch').concat(g.events), { startedAt: s.startedAt });
          h._stale = { plan: g.planStale, question: g.questionStale };
          h._scanFor = h.events; h._scanStarted = s.startedAt; h._scanKey = key;
        }
        scan = h._scan;
        planStale = h._stale.plan; questionStale = h._stale.question;
        if (!ent.guest && ent.alive) {
          const cands = subagentCandidates(scan, t);
          if (ent.path) {
            try { helpers = await readSubagents(ent.path.replace(/\.jsonl$/, '') + '/subagents', cands, scan, t); }
            catch (e) { errors.push(logErr('помощники ' + ent.member.id, e)); }
          }
        }
      }
      const holding = shared.ttsBooth.busy && shared.ttsBooth.who === ent.member.id;
      const queued = shared.heavyQueue.items.filter((x) => x.who === ent.member.id).length;
      // место в общей очереди (1 — следующий после держателя замка): первый талон агента по порядку очереди (скрам, 2.12)
      const qpos = shared.heavyQueue.items.findIndex((x) => x.who === ent.member.id);
      const qitem = qpos >= 0 ? shared.heavyQueue.items[qpos] : null;
      const heavy = holding || queued ? { holding, label: holding ? shared.ttsBooth.label : null, kind: holding ? shared.ttsBooth.kind : (qitem ? qitem.kind : null),
        since: holding ? shared.ttsBooth.since : null, queued, position: qpos >= 0 ? qpos + 1 : null, queueLabel: qitem ? qitem.label || null : null } : null;
      let scheduled, scheduledComplete;
      const ci = ent.path ? cronIdx.get(ent.path) : null;
      if (ci && h && s) {
        // прошлые журналы этого же процесса (по порядку), затем текущий: указатель + прочитанные события текущего файла.
        // Пересчёт — при изменении событий или раз в 20 с (время «ждёт свободной минуты» и «завтра» зависит от часов).
        const paths = h.cronPaths || [ent.path];
        const key = paths.map((p) => { const c = cronIdx.get(p); return c ? c.events.length + ':' + c.done : '-'; }).join(',')
          + '|' + h.events.length + '|' + (h.events === h._cronFor) + '|' + s.startedAt + '|' + Math.floor(t / 20000);
        if (h._cronKey !== key) {
          const cut = h.events.map((e) => e.k).lastIndexOf('fileSwitch') + 1;
          let merged = [];
          let complete = true;
          for (const p of paths) {
            const c = cronIdx.get(p);
            if (!c) continue;
            complete = complete && c.done;
            merged = merged.concat(p === ent.path ? mergeCronEvents(c.events, h.events.slice(cut)) : mergeCronEvents(c.events, []));
          }
          h._cronSched = scheduledFromScan(scanEvents(merged, { startedAt: s.startedAt }), t, cfg);
          h._cronComplete = complete; h._cronKey = key; h._cronFor = h.events;
        }
        scheduled = h._cronSched;
        scheduledComplete = h._cronComplete;
      }
      const a = buildAgentState({ member: ent.member, session: s, alive: ent.alive, scan, now: t, cfg, resolveTarget, helpers, heavy,
        studioOwnerId: shared.studio.busy ? shared.studio.owner : null, guest: ent.guest, scheduled, scheduledComplete, heavyInfo, planStale, questionStale,
        showAgentDescriptions: !!(cfg.showAgentDescriptions || (team && team.loaded && team.showAgentDescriptions)) });
      if (!ent.guest) {
        // переговорная: агент пишет ответ на встречу (или менеджер — вопросы/итог); гостям — никогда
        const mt = shared.meeting;
        a.meeting = mt && mt.active && Array.isArray(mt.writing) && mt.writing.includes(ent.member.id)
          ? { role: (mt.roles && mt.roles[ent.member.id]) || 'answer', type: mt.type } : null;
        a.transcriptMtime = ent.st ? ent.st.mtimeMs : null;
        if (ent.member.activeDesk && a.state !== 'offline' && a.state !== 'idle') a.desk = ent.member.activeDesk;
      }
      agents.push(a);
    }

    const registry = feed || { available: false, error: 'лента не прочитана' };
    const inbox = buildInbox(agents, registry, resolveAlias);
    const t1 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    stats = { ms: Math.round((t1 - t0) * 10) / 10, bytesRead: counters.bytes, filesRead: counters.files, stats: counters.stats,
      sessions: sessions.length, backfillPending,
      cronScan: { pending: [...cronIdx.values()].filter((e) => e.regionStart == null || (e.pos || 0) < (e.size || 0)).length, bytesThisCycle: cronStats.bytes - cronBytes0,
        totalBytes: cronStats.bytes, totalMs: Math.round(cronStats.ms), cpuMs: Math.round(cronStats.cpuMs), background: cronBgRunning } };
    const state = {
      schema: 1, buildId, generatedAt: new Date(t).toISOString(), generatedAtMs: t,
      team: { loaded: haveTeam, showGuests, error: teamErr || null },
      agents, inbox, registry, shared,
      counts: { agents: agents.length, working: agents.filter((a) => a.state === 'working').length,
        waiting: agents.filter((a) => a.state === 'waiting_user').length, stuck: agents.filter((a) => a.state === 'stuck').length,
        inbox: inbox.length },
      cycle: stats,
      errors: [...new Set(errors.filter(Boolean))].slice(0, 20),
    };
    lastState = state;
    return state;
  }

  return {
    cycle,
    cronScanStep,
    cronScanAll,
    cronStatus: () => [...cronIdx.values()].map((e) => ({ size: e.size, regionStart: e.regionStart, pos: e.pos, done: e.done, events: e.events.length, fromCache: !!e.fromCache })),
    getState: () => lastState,
    getStats: () => stats,
    paths: P,
    ...(cfg.debug ? { _debug: { readers, hosts, subs, cronIdx } } : {}), // только для тестов/отладки; в readers нет сырых байтов
  };
}

/** Отпечаток состояния без полей, меняющихся каждый цикл (для «слать только при изменениях»). */
export function stateFingerprint(state) {
  if (!state) return '';
  const { generatedAt, generatedAtMs, cycle, shared, ...rest } = state;
  void generatedAt; void generatedAtMs; void cycle;
  const sh = shared ? { ...shared, mac: undefined } : null;
  return JSON.stringify({ ...rest, shared: sh });
}

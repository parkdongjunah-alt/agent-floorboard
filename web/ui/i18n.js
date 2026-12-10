// Язык интерфейса: русский (исходный) или английский. Выбор — сохранённый в браузере, иначе navigator.language
// (ru*, uk*, be*, kk* → русский, остальное → английский). Переключатель — в меню ⚙︎.
// Тексты офиса написаны по-русски; в английском режиме видимые строки переводятся словарём и шаблонами ниже —
// в DOM (наблюдатель за изменениями) и на досках, нарисованных на canvas (fillText/strokeText/measureText).
// Слова самих агентов (планы, итоги, вопросы) не переводятся — это данные пользователя.

const LS_KEY = "office.lang";

export function detectLang(nav = globalThis.navigator, store = safeStore()) {
  try { const v = store && store.getItem(LS_KEY); if (v === "ru" || v === "en") return v; } catch { /* приватный режим */ }
  const list = (nav && (nav.languages && nav.languages.length ? nav.languages : [nav.language])) || [];
  const first = String(list[0] || "en").toLowerCase();
  return /^(ru|uk|be|kk|ky|uz|tg|hy|az)\b/.test(first) ? "ru" : "en";
}
export function saveLang(lang, store = safeStore()) {
  try { if (store) store.setItem(LS_KEY, lang === "ru" ? "ru" : "en"); } catch { /* нет хранилища — до перезагрузки */ }
}
function safeStore() { try { return globalThis.localStorage || null; } catch { return null; } }

// ── точные строки ─────────────────────────────────────────────
export const EXACT = {
  // страница
  "Офис агентов": "Agent Office", "Камера и режимы": "Camera and modes", "Весь офис": "Whole office", "К агенту ▾": "Agent ▾",
  "Поближе к агенту": "Closer to the agent", "Спрятать тексты: показ экрана": "Hide texts while sharing your screen",
  "Показать экран": "Share screen", "Графика": "Graphics", "Авто": "Auto", "Высокий": "High", "Средний": "Medium",
  "Офис открывается…": "Opening the office…", "Язык": "Language", "Язык / Language": "Language / Язык",
  "высокий": "high", "средний": "medium", "вручную": "manual", "(авто)": "(auto)",
  "персонажи не загрузились — манекены": "characters didn't load — mannequins", "стажёр": "intern", "пауза": "paused",
  "Итоги встреч": "Meeting notes", "новые сверху": "newest first", "итогов пока нет": "no meeting notes yet", "черновик": "draft",
  "Ретро": "Retro", "Разбор": "Review", "Статус": "Status", "Брейншторм": "Brainstorm", "Встреча": "Meeting", "тексты скрыты": "texts hidden", "на паузе": "paused", "ждёт Mac": "waiting for the Mac",
  "Два пальца — осмотреться · Щипок — ближе · Касание по полу — перейти · Касание по доске — приблизить":
    "Two fingers — look around · Pinch — closer · Tap the floor — walk · Tap a board — zoom in",
  "Ответ отправлен": "Reply sent", "погода: нет данных": "weather: no data", "нет данных": "no data",
  "ясно": "clear", "облачно": "cloudy", "дождь": "rain", "снег": "snow", "туман": "fog",
  // карточка агента
  "Закрыть": "Close", "Сейчас": "Now", "Ждёт от вас": "Waiting for you", "Есть вопрос (тексты скрыты)": "Has a question (texts hidden)",
  "мог устареть": "may be out of date", "Ответить — уйдёт с пометкой «из офиса», 30 с на отмену": "Reply — sent marked “from the office”, 30 s to undo",
  "Ответ на этот вопрос — в чате агента.": "Answer this question in the agent's chat.", "план мог устареть (журнал дочитывается)": "plan may be out of date (log still loading)",
  "Задания по времени": "Scheduled tasks", "задание": "task", "Действия": "Actions", "Спросить (в один клик)": "Ask (one click)",
  "Порядок работы (30 с на отмену)": "Work order (30 s to undo)",
  "Кнопки-просьбы пока выключены: их ещё не принимают сервер и пересыльщик скрама. Сейчас — через «Открыть чат».":
    "Request buttons are off for now. Use “Open chat”.",
  "только что": "just now", "канал на паузе": "channel paused", "Открыть чат агента": "Open the agent's chat",
  "нет проверенной ссылки на чат": "no verified chat link", "нет на месте": "away", "Статус?": "Status?", "Покажи результат": "Show the result",
  "Что мешает?": "What's blocking you?", "Продолжай": "Keep going", "Пауза до утра": "Pause until morning", "Сначала это": "Do this first",
  "Перенос срока, публикация, удаление, траты и переозвучка — только в чате агента.": "Deadlines, publishing, deleting, spending and re-recording — only in the agent's chat.",
  "кнопка-просьба: сервер и пересыльщик скрама пока её не принимают — спросите в чате": "request button: not accepted yet — ask in the chat",
  "Открыть чат": "Open chat", "Показать в офисе": "Show in the office", "Открыть офис": "Open the office",
  // состояния и действия (сборщик, сцена)
  "работает": "working", "ждёт вас": "waiting for you", "отдыхает": "resting", "застрял": "stuck", "на подработке": "on a side job",
  "Zzz · отдыхает": "Zzz · resting", "свободен": "free", "занят": "busy", "ждёт": "waiting", "ждёт пользователя": "waiting for the user",
  "ждёт ответа пользователя": "waiting for the user's reply", "приложение ждёт пользователя": "the app is waiting for the user",
  "занят, давно без новых событий": "busy, no new events for a while", "процесс не найден": "process not found", "сессии нет": "no session",
  "ждёт фоновую задачу": "waiting for a background task", "другая сессия": "another session", "работает в студии": "working in the studio",
  "открытый вопрос (AskUserQuestion)": "open question (AskUserQuestion)", "вопрос в итоге хода (wrap_up)": "question in the turn summary (wrap_up)",
  "итог подведён, помощники работают": "turn summarized, helpers still working", "пишет ответ": "writing a reply", "думает": "thinking",
  "задание по времени": "scheduled task", "разрешение": "permission", "нужен ввод": "input needed", "запрос помощника": "helper request",
  "запрос песочницы": "sandbox request", "открыт диалог": "dialog open", "другое": "other", "пишет": "writing", "ищет в интернете": "searching the web",
  "команда": "command", "озвучка": "voice-over", "видео": "video", "студия": "studio", "пишет другой сессии": "writing to another session",
  "запустил помощника": "started a helper", "читает": "reading", "задача": "task", "освобождает студию": "leaving the studio",
  "занимает студию": "taking the studio", "освобождает кабину озвучки": "leaving the voice booth", "озвучка (замок напрямую)": "voice-over (direct lock)",
  "озвучка (TTS)": "voice-over (TTS)", "проверка: whisper/QA": "check: whisper/QA", "ffmpeg: сборка видео": "ffmpeg: building video",
  "Blender: рендер": "Blender: render", "рендер (headless)": "render (headless)", "рендер": "render", "управляет браузером": "driving the browser",
  "ffprobe: смотрит медиафайл": "ffprobe: inspecting media", "запрос в сеть": "network request", "команда в терминале": "terminal command",
  "сверяет время": "checking the time", "читает файлы": "reading files", "файловые операции": "file operations", "проверяет процессы": "checking processes",
  "открывает файл или приложение": "opening a file or app", "открывает страницу": "opening a page", "работает в браузере": "working in the browser",
  "читает страницу": "reading a page", "ищет на странице": "searching a page", "заполняет форму": "filling a form", "скрипт на странице": "page script",
  "вкладки": "tabs", "смотрит экран": "looking at the screen", "загружает файл": "uploading a file", "записывает экран": "recording the screen",
  "открывает превью": "opening a preview", "окно браузера": "browser window", "консоль страницы": "page console", "сеть страницы": "page network",
  "ищет в файлах": "searching files", "правит файлы": "editing files", "поиск в интернете": "web search", "читает веб-страницу": "reading a web page",
  "действие": "action", "запускает фонового помощника": "starting a background helper", "запускает помощника": "starting a helper",
  "пишет другому агенту": "messaging another agent", "отправляет файл пользователю": "sending a file to the user", "спрашивает пользователя": "asking the user",
  "обновляет план": "updating the plan", "подводит итог": "summarizing", "задания по времени": "scheduled tasks", "использует навык": "using a skill",
  "подбирает инструменты": "picking tools", "фоновые задачи": "background tasks", "публикует страницу": "publishing a page", "рисует схему": "drawing a diagram",
  "работает с PDF": "working with a PDF", "задачи по расписанию": "scheduled jobs", "управляет сессиями": "managing sessions", "интерфейс Claude": "Claude interface",
  "внешний сервис": "external service", "инструмент": "tool", "записывает голос": "recording voice", "рендерит видео": "rendering video",
  "собирает ролик": "assembling a video", "сидит в студии": "in the studio", "в студии": "in the studio", "что-то смотрит в браузере": "browsing",
  "пишет коллеге": "messaging a colleague", "гоняет команду": "running a command", "занят своим": "busy", "ждёт вашего ответа": "waiting for your reply",
  "давно без движения": "no movement for a while", "ждёт очереди на Mac": "waiting in the queue", "рассылает вопросы": "sending questions",
  "пишет итог встречи": "writing the meeting summary", "на встречу": "to a meeting", "на разбор": "to the review", "на статус": "to the status meeting",
  "на ретро": "to the retro", "к брейншторму": "to the brainstorm",
  "Гость": "Guest", "гость": "guest", "помощник": "helper", "всем": "everyone", "менеджер": "manager", "занято": "busy", "занято (без подписи)": "busy (no label)",
  "очередь: ждёт память": "queue: waiting for memory",
  // ошибки и состояние данных
  "team.json повреждён": "team.json is damaged", "повреждённый JSON": "damaged JSON", "файла ленты нет": "no feed file",
  "лента недоступна (файл повреждён)": "feed unavailable (file damaged)", "лента недоступна": "feed unavailable", "лента не прочитана": "feed not read",
  "реестр недоступен": "registry unavailable", "не в реестре скрама": "not in the scrum registry", "сервер офиса не отвечает": "the office server isn't responding",
  "связь с сервером офиса прервалась — переподключаюсь": "lost connection to the office server — reconnecting", "сервер не отвечает": "the server isn't responding",
  "нет доступа: откройте офис из приложения «Офис агентов»": "no access: open the office with its sign-in link (start.cmd / start.sh)",
  "нет токена оболочки (страница открыта не из приложения)": "no sign-in token (open the office with its sign-in link)",
  "Чат открывается из приложения «Офис агентов»": "Chats open from the Agent Office app (macOS)", "Ссылка на чат не прошла проверку": "The chat link didn't pass the check",
  "Чат не открылся — откройте Claude": "The chat didn't open — open Claude",
  // доски
  "Горит": "Urgent", "Сегодня": "Today", "На неделе": "This week", "Ждёт вас": "Waiting for you", "без срока": "no deadline", "сегодня": "today", "завтра": "tomorrow",
  "Разбор": "Review", "Статус": "Status", "Ретро": "Retro", "Брейншторм": "Brainstorm", "Встреча": "Meeting", "Менеджер": "Manager", "Аналитик": "Analyst", "Скрам": "Scrum",
  "Штаб": "HQ", "Нет данных от сборщика": "No data from the collector", "Никто ничего не ждёт": "Nobody is waiting on you", "можно выдохнуть": "you can relax",
  "нет даты": "no date", "Выходы на неделю": "Releases this week", "Нет данных ленты": "No feed data", "на паузе": "paused",
  "Ничего не горит": "Nothing urgent", "Сегодня тихо": "Quiet today", "На неделе пусто": "Nothing this week", "Доска задач": "Task board",
  "Выходы — из ленты скрама: прошедшие сутки и неделя вперёд; раньше суток назад — не показываются.": "Releases from the feed: the past day and the week ahead.",
  "Ждёт вас: нет данных ленты": "Waiting for you: no feed data", "Ждёт вас: ничего": "Waiting for you: nothing", "Сегодня выходит: нет данных": "Out today: no data",
  "Сегодня — ничего": "Nothing today", "Завтра": "Tomorrow", "ничего": "nothing", "Горит: нет данных ленты": "Urgent: no feed data", "Горит: ничего": "Urgent: nothing",
  "Текст скрыт: режим «показать экран»": "Text hidden: screen-sharing mode", "Не в реестре скрама — из чата агента": "Not in the registry — from the agent's chat",
  "Ответ — только в чате агента": "Reply only in the agent's chat",
  "вс": "Su", "пн": "Mo", "вт": "Tu", "ср": "We", "чт": "Th", "пт": "Fr", "сб": "Sa",
};

// ── шаблоны (строка целиком) ─────────────────────────────────
export const PATTERNS = [
  [/^(\d+) мин назад$/, "$1 min ago"], [/^(\d+) ч назад$/, "$1 h ago"], [/^(\d+) мин$/, "$1 min"], [/^(\d+) ч$/, "$1 h"],
  [/^(\d+) из (\d+)$/, "$1 of $2"], [/^шаг (\d+)$/, "step $1"], [/^План · (.+)$/, "Plan · $1"], [/^План прошлого хода \((\d\d:\d\d)\) · (\d+) из (\d+)$/, "Last turn's plan ($1) · $2 of $3"], [/^План прошлого хода · (\d+) из (\d+)$/, "Last turn's plan · $1 of $2"], [/^ждёт Mac: (.+)$/, "waiting for the Mac: $1"], [/^(\d+)% · Mac$/, "$1% · Mac"], [/^Последний итог(.*)$/, "Last summary$1"],
  [/^с (\d\d:\d\d) · (.+)$/, "since $1 · $2"], [/^подтверждён (.+)$/, "confirmed $1"], [/^(.+) \(гость\)$/, "$1 (guest)"],
  [/^ждёт помощников \((\d+)\)$/, "waiting for helpers ($1)"], [/^(\d+)-й в очереди$/, "#$1 in the queue"], [/^в очереди: (\d+)$/, "in the queue: $1"],
  [/^в очереди на Mac, (\d+)-й$/, "#$1 in the queue"], [/^отвечает (.+)$/, "replying to $1"],
  [/^занят, но (\d+) мин без новых событий$/, "busy, but no new events for $1 min"], [/^статус: (.+)$/, "status: $1"],
  [/^сегодня (\d\d:\d\d)$/, "today $1"], [/^завтра (\d\d:\d\d)$/, "tomorrow $1"], [/^завтра (.+)$/, "tomorrow $1"], [/^сегодня (.+)$/, "today $1"],
  [/^просрочено, (.+)$/, "overdue, $1"], [/^нет ответа: (.+)$/, "no reply: $1"], [/^повестка: (.+)$/, "agenda: $1"],
  [/^(.+) · ответили (\d+) из (\d+)(.*)$/, "$1 · $2 of $3 replied$4"], [/^обновлено (.+)$/, "updated $1"], [/^\+ ещё (\d+)$/, "+ $1 more"],
  [/^\+ ещё (\d+) — в меню офиса$/, "+ $1 more — in the office menu"], [/^(\d+) — откройте меню офиса$/, "$1 — open the office menu"],
  [/^ждёт: (.+)$/, "waiting on: $1"], [/^повестка · ответ — на встрече(.*)$/, "agenda · answer at the meeting$1"], [/^контекст (\d+)%$/, "context $1%"],
  [/^сейчас: (.+)$/, "now: $1"], [/^данные (\d+) с назад$/, "data $1 s ago"], [/^не отправлено \((\d+)\)$/, "not sent ($1)"], [/^Офис не открылся: (.+)$/, "The office didn't open: $1"],
  [/^сервер ответил (\d+)$/, "the server replied $1"], [/^вышел (.+) · (.+)$/, "out $1 · $2"], [/^сорвано: (.+)$/, "missed: $1"],
  [/^(.+) застрял — давно без движения$/, "$1 is stuck — no movement for a while"], [/^тяжёлая задача упала: (.+)$/, "heavy job failed: $1"],
  [/^ждёт вас: (.+)$/, "waiting for you: $1"], [/^Ждёт вас \((\d+)\)$/, "Waiting for you ($1)"], [/^Горит \((\d+)\)$/, "Urgent ($1)"],
  [/^Ещё (\d+) — открыть офис$/, "$1 more — open the office"], [/^Конфликты \((\d+)\)$/, "Conflicts ($1)"], [/^Сегодня выходит \((\d+)\)(.*)$/, "Out today ($1)$2"],
  [/^Ответить: «(.+)»$/, "Reply: “$1”"], [/^Без ответа: (.+)$/, "Unanswered: $1"], [/^срок (.+)$/, "due $1"], [/^Ждёт: (.+)$/, "Waiting on: $1"],
  [/^озвучка: (.+)$/, "voice-over: $1"], [/^проверка: (.+)$/, "check: $1"], [/^монтажная: (.+)$/, "editing room: $1"], [/^браузер: (.+)$/, "browser: $1"],
  [/^инструмент: (.+)$/, "tool: $1"], [/^скрипт: (.+)$/, "script: $1"], [/^сообщение → (.+)$/, "message → $1"], [/^очередь heavy: (.+)$/, "heavy queue: $1"],
  [/^ждёт очередь heavy: (.+)$/, "waiting for the heavy queue: $1"], [/^очередь: ждёт память — (.+)$/, "queue: waiting for memory — $1"],
  [/^помощники (.+)$/, "helpers $1"], [/^сегодня (\d+)$/, "today $1"], [/^Agent (\d+)$/, "Agent $1"], [/^Агент (\d+)$/, "Agent $1"],
];

// ── вставки внутри строки ────────────────────────────────────
const INLINE = [
  ["[ссылка]", "[link]"], ["[почта]", "[email]"], ["[ключ]", "[key]"], ["[скрыто]", "[hidden]"], ["[номер]", "[number]"], ["[счёт]", "[account]"],
  [" (повтор)", " (repeats)"], [" — ждёт свободной минуты", " — waiting for a free minute"], [" — показан последний исправный", " — showing the last good one"],
  [" · помощников: ", " · helpers: "], [" · погода: нет данных", " · weather: no data"],
];

let LANG = "ru";
export function setLang(l) { LANG = l === "en" ? "en" : "ru"; }
export function lang() { return LANG; }

const CYR = /[а-яё]/i;
/** Перевести одну видимую строку (в русском режиме — как есть). */
export function tr(text) {
  if (LANG !== "en" || typeof text !== "string" || !CYR.test(text)) return text;
  const lead = text.match(/^\s*/)[0], tail = text.match(/\s*$/)[0];
  const core = text.trim();
  const one = (s) => {
    if (Object.prototype.hasOwnProperty.call(EXACT, s)) return EXACT[s];
    for (const [rx, rep] of PATTERNS) if (rx.test(s)) return s.replace(rx, (...m) => rep.replace(/\$(\d)/g, (_, i) => { const g = m[+i] || ""; return one(g) ?? g; }));
    return null;
  };
  let out = one(core);
  if (out == null && core.includes(" · ")) {           // составные подписи: «работает · пишет ответ · 5 мин»
    const parts = core.split(" · ").map((p) => one(p) ?? p);
    out = parts.join(" · ");
  }
  if (out == null) out = core;
  for (const [a, b] of INLINE) if (out.includes(a)) out = out.split(a).join(b);
  return lead + out + tail;
}

/** Английский режим: переводить DOM (тексты и подсказки) и надписи на canvas. Возвращает функцию отключения. */
export function installTranslator(root = globalThis.document) {
  if (LANG !== "en" || !root) return () => {};
  const ATTRS = ["title", "aria-label", "placeholder", "alt"];
  const fixNode = (n) => {
    if (n.nodeType === 3) { const v = tr(n.nodeValue); if (v !== n.nodeValue) n.nodeValue = v; return; }
    if (n.nodeType !== 1) return;
    for (const a of ATTRS) { const v = n.getAttribute && n.getAttribute(a); if (v && CYR.test(v)) n.setAttribute(a, tr(v)); }
    const w = root.createTreeWalker(n, 4 /* SHOW_TEXT */);
    for (let t = w.nextNode(); t; t = w.nextNode()) { const v = tr(t.nodeValue); if (v !== t.nodeValue) t.nodeValue = v; }
    for (const el of n.querySelectorAll ? n.querySelectorAll("[title],[aria-label],[placeholder],[alt]") : []) {
      for (const a of ATTRS) { const v = el.getAttribute(a); if (v && CYR.test(v)) el.setAttribute(a, tr(v)); }
    }
  };
  if (root.documentElement) root.documentElement.lang = "en";
  if (root.title) root.title = tr(root.title);
  fixNode(root.body);
  const mo = new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === "characterData") fixNode(m.target);
      else if (m.type === "attributes") fixNode(m.target);
      else for (const n of m.addedNodes) fixNode(n);
    }
  });
  mo.observe(root.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  // доски на canvas: перевод перед отрисовкой и замером (чтобы перенос строк считался по английскому тексту)
  const C = globalThis.CanvasRenderingContext2D && globalThis.CanvasRenderingContext2D.prototype;
  const orig = C ? { fillText: C.fillText, strokeText: C.strokeText, measureText: C.measureText } : null;
  if (C) {
    C.fillText = function (t, ...r) { return orig.fillText.call(this, tr(String(t)), ...r); };
    C.strokeText = function (t, ...r) { return orig.strokeText.call(this, tr(String(t)), ...r); };
    C.measureText = function (t) { return orig.measureText.call(this, tr(String(t))); };
  }
  return () => { mo.disconnect(); if (C) Object.assign(C, orig); };
}

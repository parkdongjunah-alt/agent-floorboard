// Офис агентов — оболочка для macOS. Точка входа.
//   OfficeAgents                 — приложение (окно, строка меню, ⌥⌘O, уведомления)
//   OfficeAgents --background    — без окна (автозапуск)
//   OfficeAgents --selftest      — самопроверка без окна, код выхода 0/1
//   OfficeAgents --login-item status|on|off|on-launchagent — автозапуск из командной строки (install.sh --autostart)
//   OfficeAgents --snap [show] — PNG окна и JSON меню запущенного приложения в qa/snaps/ (для QA)
//   OfficeAgents --notify-test [текст] — одно проверочное уведомление; --notify-status — только состояние разрешения
import AppKit
import UserNotifications

let args = CommandLine.arguments

if args.contains("--version") {
    print("\(Config.appName) \(Config.version) (\(Config.build))")
    exit(0)
}

if args.contains("--selftest") {
    exit(SelfTest.run())
}

if let i = args.firstIndex(of: "--login-item") {
    let cmd = i + 1 < args.count ? args[i + 1] : "status"
    switch cmd {
    case "status": print(LoginItem.describe()); exit(0)
    case "on", "on-launchagent":
        let r = LoginItem.enable(forceLaunchAgent: cmd == "on-launchagent")
        print(r.message); print(LoginItem.describe()); Log.flush(); exit(r.ok ? 0 : 1)
    case "off":
        let r = LoginItem.disable()
        print(r.message); print(LoginItem.describe()); Log.flush(); exit(r.ok ? 0 : 1)
    default:
        print("--login-item status|on|off|on-launchagent"); exit(2)
    }
}

// Снимок окна и меню запущенного приложения для QA (кладёт debug/snap.request и ждёт ответа)
if let i = args.firstIndex(of: "--snap") {
    exit(SnapService.requestFromCLI(show: i + 1 < args.count && args[i + 1] == "show"))
}

// Состояние разрешения на уведомления (ничего не показывает)
if args.contains("--notify-status") {
    var out: String? = nil
    UNUserNotificationCenter.current().getNotificationSettings { s in
        let auth: [UNAuthorizationStatus: String] = [.notDetermined: "не спрашивали", .denied: "запрещено", .authorized: "разрешено", .provisional: "тихо (provisional)"]
        let style: [UNAlertStyle: String] = [.none: "нет", .banner: "баннер", .alert: "окно"]
        out = "разрешение: \(auth[s.authorizationStatus] ?? "?"), стиль: \(style[s.alertStyle] ?? "?"), центр уведомлений: \(s.notificationCenterSetting == .enabled ? "да" : "нет"), запасной путь osascript: \(UserDefaults.standard.bool(forKey: "notifyViaScript") ? "включён" : "нет")"
    }
    let deadline = Date().addingTimeInterval(10)
    while out == nil && Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.1)) }
    print(out ?? "нет ответа от центра уведомлений")
    exit(out == nil ? 1 : 0)
}

// Разовая проверка уведомлений тем же путём, что в приложении (системные, иначе osascript). Текст — из аргумента.
if let i = args.firstIndex(of: "--notify-test") {
    let text = i + 1 < args.count ? args[i + 1] : "Проверка уведомлений офиса"
    let n = Notifier()
    var result: (route: String, text: String)? = nil
    n.onDelivered = { route, t in result = (route, t) }
    n.setup()
    RunLoop.main.run(until: Date().addingTimeInterval(1)) // статус разрешения приходит асинхронно
    n.post([text])
    let deadline = Date().addingTimeInterval(25)
    while result == nil && Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.2)) }
    if let r = result { print("отправлено через \(r.route): «\(r.text)»") } else { print("не отправлено за 25 с — см. logs/app.log") }
    Log.flush()
    exit(result != nil && result!.route != "ошибка" ? 0 : 1)
}

// Один экземпляр: блокировка файла (снимается сама, если процесс умер). Второй запуск показывает окно первого и выходит.
enum SingleInstance {
    static var fd: Int32 = -1
    static func acquire() -> Bool {
        try? FileManager.default.createDirectory(at: Config.logsDir, withIntermediateDirectories: true)
        let path = Config.logsDir.appendingPathComponent(".app.lock").path
        fd = open(path, O_CREAT | O_RDWR, 0o600)
        guard fd >= 0 else { return true } // не смогли создать файл — не мешаем запуску
        return flock(fd, LOCK_EX | LOCK_NB) == 0
    }
    static func activateOther() {
        let others = NSRunningApplication.runningApplications(withBundleIdentifier: Config.bundleId).filter { $0.processIdentifier != getpid() }
        guard let other = others.first, let url = other.bundleURL else { return }
        let done = DispatchSemaphore(value: 0)
        // повторное открытие уже запущенного приложения: оно получит «reopen» и покажет окно
        NSWorkspace.shared.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration()) { _, _ in done.signal() }
        _ = done.wait(timeout: .now() + 3)
    }
}

if !SingleInstance.acquire() {
    Log.info("уже запущено — показываю окно запущенного и выхожу")
    SingleInstance.activateOther()
    Log.flush()
    exit(0)
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()

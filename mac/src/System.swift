// Горячая клавиша (Carbon, без разрешения «Универсальный доступ»), уведомления macOS, автозапуск при входе.
import AppKit
import Carbon
import ServiceManagement
import UserNotifications

// MARK: - ⌥⌘O

final class HotKey {
    private var ref: EventHotKeyRef?
    private var handler: EventHandlerRef?
    fileprivate static var action: (() -> Void)?

    /// noErr — зарегистрирована; иначе код ошибки Carbon (занята другой программой и т. п.).
    func register(_ action: @escaping () -> Void) -> OSStatus {
        HotKey.action = action
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let st1 = InstallEventHandler(GetApplicationEventTarget(), { _, _, _ -> OSStatus in
            DispatchQueue.main.async { HotKey.action?() }
            return noErr
        }, 1, &spec, nil, &handler)
        guard st1 == noErr else { return st1 }
        let id = EventHotKeyID(signature: OSType(0x4F464147) /* 'OFAG' */, id: 1)
        let st2 = RegisterEventHotKey(UInt32(kVK_ANSI_O), UInt32(cmdKey | optionKey), id, GetApplicationEventTarget(), 0, &ref)
        return st2
    }

    func unregister() {
        if let r = ref { UnregisterEventHotKey(r); ref = nil }
        if let h = handler { RemoveEventHandler(h); handler = nil }
    }
}

// MARK: - уведомления

/// Не чаще одного уведомления в 20 с; что пришло между ними — одним: «<первое> · и ещё N». Чистая логика (самопроверка).
struct NotifyThrottle {
    let interval: TimeInterval
    private(set) var pending: [String] = []
    private(set) var lastShown: Date? = nil

    init(interval: TimeInterval = 20) { self.interval = interval }

    mutating func add(_ texts: [String]) { pending += texts.map(Notifier.clean).filter { !$0.isEmpty } }

    /// Что показать сейчас (nil — ничего) и когда спросить снова (nil — не нужно).
    mutating func take(now: Date) -> (text: String?, next: Date?) {
        guard !pending.isEmpty else { return (nil, nil) }
        if let l = lastShown, now.timeIntervalSince(l) < interval { return (nil, l.addingTimeInterval(interval)) }
        let t = Notifier.combine(pending)
        pending = []
        lastShown = now
        return (t, nil)
    }
}

/// Уведомления: UNUserNotificationCenter; если macOS отказала приложению (подпись ad-hoc) — osascript «display notification».
/// Если отказал сам пользователь (выключил в Системных настройках) — молчим и пишем в журнал один раз.
final class Notifier: NSObject, UNUserNotificationCenterDelegate {
    private enum Route { case unknown, requesting, system, script, off }
    private var route: Route = .unknown
    private var throttle = NotifyThrottle()
    private var flushWork: DispatchWorkItem?
    private var awaitingAuth: [String] = []
    private var loggedOff = false
    var onClick: (() -> Void)?
    var onDelivered: ((String, String) -> Void)? // (путь, текст) — для --notify-test
    static let maxChars = 300
    static let title = "Офис"
    private static let scriptKey = "notifyViaScript" // macOS однажды отказала приложению — сразу через osascript

    private lazy var center = UNUserNotificationCenter.current()

    func setup() {
        center.delegate = self
        center.getNotificationSettings { s in
            DispatchQueue.main.async {
                let viaScript = UserDefaults.standard.bool(forKey: Notifier.scriptKey)
                switch s.authorizationStatus {
                case .authorized, .provisional: self.route = .system
                // «запрещено» бывает и от пользователя, и от системы (ad-hoc). Повторный запрос без окна различит:
                // пользователь — (false, нет ошибки) → молчим; система — ошибка → osascript.
                case .denied: self.route = viaScript ? .script : .unknown
                default: self.route = viaScript ? .script : .unknown // спросим при первом уведомлении, не при запуске
                }
            }
        }
    }

    // текст: без управляющих символов и переводов строк, пробелы схлопнуты, ≤ 300 знаков
    static func clean(_ s: String) -> String {
        // только управляющие (Cc) и разделители строк; ZWJ в эмодзи не трогаем
        let scalars = s.unicodeScalars.map { $0.properties.generalCategory == .control || $0 == "\u{2028}" || $0 == "\u{2029}" ? " " : Character($0) }
        let joined = String(scalars).split(whereSeparator: { $0 == " " || $0 == "\t" }).joined(separator: " ")
        return clip(joined, maxChars)
    }

    static func clip(_ s: String, _ n: Int) -> String {
        s.count <= n ? s : String(s.prefix(max(0, n - 1))).trimmingCharacters(in: .whitespaces) + "…"
    }

    static func combine(_ texts: [String]) -> String {
        guard let first = texts.first else { return "" }
        if texts.count == 1 { return clip(first, maxChars) }
        let suffix = " · и ещё \(texts.count - 1)"
        return clip(first, maxChars - suffix.count) + suffix
    }

    /// Строка AppleScript: экранируются обратный слэш и кавычка (иначе текст мог бы закрыть строку и стать кодом).
    static func appleScriptLiteral(_ s: String) -> String {
        "\"" + clean(s).replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"") + "\""
    }

    static func scriptArgs(_ text: String) -> [String] {
        ["-e", "display notification \(appleScriptLiteral(text)) with title \(appleScriptLiteral(title))"]
    }

    /// Тексты только из notificationsFor (лента notify в /tray.json).
    func post(_ texts: [String]) {
        throttle.add(texts)
        pump()
    }

    private func pump() {
        let r = throttle.take(now: Date())
        if let t = r.text { deliver(t) }
        if let next = r.next, flushWork == nil {
            let w = DispatchWorkItem { [weak self] in self?.flushWork = nil; self?.pump() }
            flushWork = w
            DispatchQueue.main.asyncAfter(deadline: .now() + max(0.1, next.timeIntervalSinceNow), execute: w)
        }
    }

    private func deliver(_ text: String) {
        switch route {
        case .system: deliverSystem(text)
        case .script: deliverScript(text)
        case .off:
            if !loggedOff { Log.info("уведомления выключены пользователем в Системных настройках — не показываю"); loggedOff = true }
        case .requesting: awaitingAuth.append(text)
        case .unknown:
            awaitingAuth.append(text)
            route = .requesting
            center.requestAuthorization(options: [.alert, .sound]) { ok, err in
                DispatchQueue.main.async {
                    if ok { self.route = .system }
                    else if let err = err {
                        // отказ системы приложению (не пользователя) — запасной путь через osascript
                        Log.error("уведомления: macOS не разрешила приложению (\(err.localizedDescription)) — показываю через osascript")
                        UserDefaults.standard.set(true, forKey: Notifier.scriptKey)
                        self.route = .script
                    } else { self.route = .off }
                    let waiting = self.awaitingAuth
                    self.awaitingAuth = []
                    for t in waiting { self.deliver(t) }
                }
            }
        }
    }

    private func deliverSystem(_ text: String) {
        let c = UNMutableNotificationContent()
        c.title = Notifier.title
        c.body = text
        c.sound = .default
        let req = UNNotificationRequest(identifier: "office-" + UUID().uuidString, content: c, trigger: nil)
        center.add(req) { err in
            DispatchQueue.main.async {
                if let err = err {
                    Log.error("уведомление не принято системой (\(err.localizedDescription)) — через osascript")
                    UserDefaults.standard.set(true, forKey: Notifier.scriptKey)
                    self.route = .script
                    self.deliverScript(text)
                } else { self.onDelivered?("UNUserNotificationCenter", text) }
            }
        }
    }

    private func deliverScript(_ text: String) {
        let args = Notifier.scriptArgs(text)
        DispatchQueue.global(qos: .utility).async {
            let r = Shell.run("/usr/bin/osascript", args, timeout: 10)
            DispatchQueue.main.async {
                if let r = r, r.status == 0 { self.onDelivered?("osascript", text) }
                else { Log.error("osascript: уведомление не показано (код \(r.map { String($0.status) } ?? "таймаут"))"); self.onDelivered?("ошибка", text) }
            }
        }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        DispatchQueue.main.async { self.onClick?() }
        completionHandler()
    }
}

// MARK: - автозапуск при входе

enum LoginItem {
    static var agentsDir: URL {
        if let d = ProcessInfo.processInfo.environment["OFFICE_LAUNCHAGENTS_DIR"], !d.isEmpty { return URL(fileURLWithPath: d, isDirectory: true) }
        return Config.home.appendingPathComponent("Library/LaunchAgents", isDirectory: true)
    }
    static var plistURL: URL { agentsDir.appendingPathComponent("\(Config.bundleId).plist") }
    static var testingDir: Bool { ProcessInfo.processInfo.environment["OFFICE_LAUNCHAGENTS_DIR"] != nil }

    static var smStatus: SMAppService.Status { SMAppService.mainApp.status }
    static var hasPlist: Bool { FileManager.default.fileExists(atPath: plistURL.path) }
    static var isOn: Bool { smStatus == .enabled || smStatus == .requiresApproval || hasPlist }

    static func describe() -> String {
        let s: String
        switch smStatus {
        case .enabled: s = "включён"
        case .requiresApproval: s = "ждёт разрешения в Системных настройках"
        case .notRegistered: s = "не зарегистрирован"
        case .notFound: s = "не найден"
        @unknown default: s = "неизвестно"
        }
        return "SMAppService: \(s); LaunchAgent: \(hasPlist ? "есть" : "нет")"
    }

    /// Включить: SMAppService.mainApp; не вышло (бывает у подписи ad-hoc) — LaunchAgent в ~/Library/LaunchAgents.
    static func enable(forceLaunchAgent: Bool = false) -> (ok: Bool, message: String) {
        if !forceLaunchAgent {
            do {
                try SMAppService.mainApp.register()
                switch smStatus {
                case .enabled: return (true, "включено (SMAppService)")
                case .requiresApproval:
                    return (true, "зарегистрировано; разрешите в Системные настройки → Основные → Объекты входа")
                default: Log.error("SMAppService: после register статус \(describe())")
                }
            } catch {
                Log.error("SMAppService.register: \(error.localizedDescription) — пробую LaunchAgent")
            }
        }
        return writeLaunchAgent()
    }

    static func disable() -> (ok: Bool, message: String) {
        var msgs: [String] = []
        var ok = true
        if smStatus == .enabled || smStatus == .requiresApproval {
            do { try SMAppService.mainApp.unregister(); msgs.append("SMAppService снят") }
            catch { ok = false; msgs.append("SMAppService.unregister: \(error.localizedDescription)") }
        }
        if hasPlist {
            if !testingDir {
                _ = Shell.run("/bin/launchctl", ["bootout", "gui/\(getuid())/\(Config.bundleId)"], timeout: 5) // не загружен — не страшно
            }
            do { try FileManager.default.removeItem(at: plistURL); msgs.append("LaunchAgent удалён") }
            catch { ok = false; msgs.append("LaunchAgent не удалён: \(error.localizedDescription)") }
        }
        return (ok, msgs.isEmpty ? "и так выключено" : msgs.joined(separator: "; "))
    }

    private static func writeLaunchAgent() -> (ok: Bool, message: String) {
        let appPath = Bundle.main.bundleURL.path
        let plist: [String: Any] = [
            "Label": Config.bundleId,
            "ProgramArguments": ["/usr/bin/open", "-g", "-a", appPath, "--args", "--background"],
            "RunAtLoad": true,
            "LimitLoadToSessionType": "Aqua",
            "ProcessType": "Interactive",
        ]
        do {
            try FileManager.default.createDirectory(at: agentsDir, withIntermediateDirectories: true)
            let data = try PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0)
            try data.write(to: plistURL, options: .atomic)
            try? FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: plistURL.path)
            return (true, "включено (LaunchAgent \(Config.tilde(plistURL.path)))")
        } catch {
            return (false, "LaunchAgent не записан: \(error.localizedDescription)")
        }
    }
}

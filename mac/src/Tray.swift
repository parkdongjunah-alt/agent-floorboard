// Значок в строке меню: раз в 3 с GET /tray.json → нативное меню из JSON (buildTrayModel скрама, проверено validateTrayModel на сервере).
import AppKit

// MARK: - модель

enum TrayAction: Equatable {
    case openOffice
    case openChat(String)
    case answer(qid: String, option: String)
    case focusAgent(String)
    case toggleScreenMode

    /// nil — неизвестное или неверное действие (пункт станет неактивным).
    init?(json: Any?) {
        guard let o = json as? [String: Any], let type = o["type"] as? String else { return nil }
        let args = o["args"] as? [String: Any] ?? [:]
        switch type {
        case "openOffice": self = .openOffice
        case "toggleScreenMode": self = .toggleScreenMode
        case "openChat":
            guard let id = args["hostSessionId"] as? String, ChatLink.isValid(id) else { return nil }
            self = .openChat(id)
        case "answer":
            guard let q = args["qid"] as? String, !q.isEmpty, q.unicodeScalars.count <= 40,
                  let opt = args["option"] as? String, !opt.isEmpty, opt.unicodeScalars.count <= 300 else { return nil }
            self = .answer(qid: q, option: opt)
        case "focusAgent":
            guard let r = args["role"] as? String, r.range(of: "\\A[A-Za-z0-9_-]{1,40}\\z", options: .regularExpression) != nil else { return nil }
            self = .focusAgent(r)
        default: return nil
        }
    }

    /// Тело POST /action для действий, которые выполняет сервер.
    var serverBody: [String: Any]? {
        switch self {
        case .answer(let q, let o): return ["type": "answer", "args": ["qid": q, "option": o], "source": "tray"]
        case .focusAgent(let r): return ["type": "focusAgent", "args": ["role": r], "source": "tray"]
        case .toggleScreenMode: return ["type": "toggleScreenMode", "source": "tray"]
        default: return nil
        }
    }
}

struct TrayItem {
    enum Kind { case normal, separator, submenu }
    var kind: Kind
    var label: String
    var enabled: Bool
    var checked: Bool
    var action: TrayAction?
    var submenu: [TrayItem]
}

struct TrayModel {
    var title: String
    var toolTip: String
    var items: [TrayItem]
    var screenMode: Bool
    var notifyEpoch: String
    var notifySeq: Int
    var notifications: [(seq: Int, text: String)]
    /// Отпечаток видимой части (без времени сборки и уведомлений) — перестраивать меню только при изменении.
    var signature: Data
}

enum TrayParseError: Error { case bad(String) }

enum TrayParser {
    static let maxItems = 400

    static func parse(_ data: Data) throws -> TrayModel {
        guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw TrayParseError.bad("не объект") }
        guard let title = root["title"] as? String, title.unicodeScalars.count <= 30 else { throw TrayParseError.bad("title") }
        guard let tip = root["toolTip"] as? String, tip.unicodeScalars.count <= 100 else { throw TrayParseError.bad("toolTip") }
        guard let menu = root["menu"] as? [Any] else { throw TrayParseError.bad("menu") }
        var count = 0
        let items = try parseItems(menu, depth: 0, count: &count)
        var notes: [(Int, String)] = []
        var epoch = "", seq = 0
        if let n = root["notify"] as? [String: Any] {
            epoch = n["epoch"] as? String ?? ""
            seq = (n["seq"] as? NSNumber)?.intValue ?? 0
            for case let it as [String: Any] in (n["items"] as? [Any] ?? []) {
                if let s = (it["seq"] as? NSNumber)?.intValue, let t = it["text"] as? String, !t.isEmpty {
                    notes.append((s, String(t.prefix(300))))
                }
            }
        }
        let sigObj: [String: Any] = ["title": title, "toolTip": tip, "menu": menu, "screenMode": root["screenMode"] as? Bool ?? false]
        let sig = (try? JSONSerialization.data(withJSONObject: sigObj, options: [.sortedKeys])) ?? data
        return TrayModel(title: title, toolTip: tip, items: items, screenMode: root["screenMode"] as? Bool ?? false,
                         notifyEpoch: epoch, notifySeq: seq, notifications: notes, signature: sig)
    }

    private static func parseItems(_ list: [Any], depth: Int, count: inout Int) throws -> [TrayItem] {
        if depth > 4 { throw TrayParseError.bad("слишком глубоко") }
        var out: [TrayItem] = []
        for raw in list {
            count += 1
            if count > maxItems { throw TrayParseError.bad("слишком много пунктов") }
            guard let o = raw as? [String: Any], let type = o["type"] as? String else { throw TrayParseError.bad("пункт без type") }
            switch type {
            case "separator":
                out.append(TrayItem(kind: .separator, label: "", enabled: false, checked: false, action: nil, submenu: []))
            case "normal", "submenu":
                guard let label = o["label"] as? String, label.unicodeScalars.count <= 60 else { throw TrayParseError.bad("label") }
                let enabled = o["enabled"] as? Bool ?? true
                var action: TrayAction? = nil
                if o["action"] != nil {
                    action = TrayAction(json: o["action"])
                    if action == nil { Log.error("меню: неизвестное или неверное действие у пункта — пункт выключен") }
                }
                var sub: [TrayItem] = []
                if type == "submenu" {
                    guard let s = o["submenu"] as? [Any] else { throw TrayParseError.bad("submenu") }
                    sub = try parseItems(s, depth: depth + 1, count: &count)
                }
                out.append(TrayItem(kind: type == "submenu" ? .submenu : .normal, label: label,
                                    enabled: enabled && (type == "submenu" || o["action"] == nil || action != nil),
                                    checked: o["checked"] as? Bool ?? false, action: action, submenu: sub))
            default:
                throw TrayParseError.bad("type \(type)")
            }
        }
        return out
    }
}

// MARK: - ссылка на чат агента

enum ChatLink {
    /// Только local_ + 1–64 знака [A-Za-z0-9-]; \A…\z — без перевода строки в конце.
    static func isValid(_ id: String) -> Bool {
        id.range(of: "\\Alocal_[A-Za-z0-9-]{1,64}\\z", options: .regularExpression) != nil
    }

    static func url(for id: String) -> URL? {
        guard isValid(id) else { return nil }
        return URL(string: "claude://code/continue?session=\(id)")
    }

    /// Открыть чат агента в Claude; ссылка не открылась — вывести Claude на передний план.
    static func open(_ id: String) {
        guard let u = url(for: id) else { Log.error("openChat: неверный id сессии — не открываю"); return }
        if Config.dryRun { // баг №26: в dry-run настоящий Claude не трогаем
            Log.info("openChat (dry-run): открыл бы чат \(id)")
            appendDryLog("\(ISO8601DateFormatter().string(from: Date())) открыл бы чат \(u.absoluteString)\n")
            return
        }
        if NSWorkspace.shared.open(u) { Log.info("openChat: открыт чат агента"); return }
        Log.error("openChat: ссылка claude:// не открылась — вывожу Claude на передний план")
        if let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.anthropic.claudefordesktop") {
            NSWorkspace.shared.openApplication(at: app, configuration: NSWorkspace.OpenConfiguration(), completionHandler: nil)
        }
    }
}

extension ChatLink {
    static func appendDryLog(_ line: String) {
        let fm = FileManager.default
        try? fm.createDirectory(at: Config.dryDir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let path = Config.dryDir.appendingPathComponent("open-chat.log").path
        if !fm.fileExists(atPath: path) { fm.createFile(atPath: path, contents: nil, attributes: [.posixPermissions: 0o600]) }
        if let h = FileHandle(forWritingAtPath: path) { h.seekToEndOfFile(); h.write(Data(line.utf8)); h.closeFile() }
    }
}

// MARK: - значок и меню

final class ActionBox: NSObject {
    let action: TrayAction
    init(_ a: TrayAction) { action = a }
}

final class TrayController: NSObject, NSMenuDelegate {
    let api: Api
    var onAction: ((TrayAction) -> Void)?
    var onNotifications: (([String]) -> Void)?
    var onUnresponsive: (() -> Void)?
    var serverStatusText: () -> String = { "" }
    var loginItemState: () -> NSControl.StateValue = { .off }
    var onToggleLoginItem: (() -> Void)?
    var onQuit: (() -> Void)?

    private let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private let menu = NSMenu()
    private var timer: Timer?
    private var lastGood: TrayModel?
    private var shownSignature: Data?
    private var shownDown: Bool?
    private var menuOpen = false
    private var needsRebuild = false
    private var inflight = false
    private var failures = 0
    private var down = true
    private var knownEpoch: String?
    private var lastSeq = 0
    private var loggedParseError = false

    init(api: Api) {
        self.api = api
        super.init()
        menu.autoenablesItems = false
        menu.delegate = self
        statusItem.menu = menu
        if let b = statusItem.button {
            let img = NSImage(systemSymbolName: "building.2", accessibilityDescription: "Офис")
            img?.isTemplate = true
            b.image = img
            b.imagePosition = .imageLeading
            b.title = ""
            b.toolTip = "Офис агентов · сервер запускается"
        }
        statusItem.behavior = []
        rebuild()
    }

    func start() {
        let t = Timer(timeInterval: 3, repeats: true) { [weak self] _ in self?.poll() }
        t.tolerance = 0.6
        RunLoop.main.add(t, forMode: .common)
        timer = t
        poll()
    }

    func stop() { timer?.invalidate(); timer = nil }

    /// То, что реально нарисовано (для снимков QA): значок, подсказка и дерево NSMenu с подписями, enabled, галочками, вложенностью.
    func renderedMenu() -> [String: Any] {
        func walk(_ m: NSMenu) -> [[String: Any]] {
            m.items.map { it in
                if it.isSeparatorItem { return ["separator": true] }
                var o: [String: Any] = ["label": it.title, "enabled": it.isEnabled, "checked": it.state == .on, "clickable": it.action != nil]
                if let sub = it.submenu { o["submenu"] = walk(sub) }
                return o
            }
        }
        let b = statusItem.button
        return ["statusTitle": b?.title ?? "", "toolTip": b?.toolTip ?? "", "dimmed": b?.appearsDisabled ?? false,
                "serverDown": down, "menuOpen": menuOpen, "pendingRebuild": needsRebuild, "items": walk(menu)]
    }

    /// Режим «показать экран» по последнему меню от сервера.
    var screenMode: Bool { lastGood?.screenMode ?? false }

    func poll() {
        guard !inflight else { return }
        inflight = true
        api.send(api.request("/tray.json")) { [weak self] status, data, _ in
            DispatchQueue.main.async { self?.handle(status: status, data: data) }
        }
    }

    private func handle(status: Int, data: Data?) {
        inflight = false
        if status == 200, let d = data {
            do {
                let m = try TrayParser.parse(d)
                loggedParseError = false
                failures = 0
                let wasDown = down
                down = false
                lastGood = m
                deliverNotifications(m)
                if wasDown || m.signature != shownSignature { rebuild() }
                return
            } catch {
                if !loggedParseError { Log.error("tray.json не разобран: \(error) — оставляю прошлое меню"); loggedParseError = true }
            }
        }
        failures += 1
        if failures >= 2 && !down { down = true; rebuild() } else if down { rebuild(force: true) } // строка статуса сервера меняется
        if failures == 10 { onUnresponsive?() } // ~30 с без ответа
    }

    /// Уведомления: только новые по {epoch, seq}. Новая эпоха (сервер перезапущен) — с начала его ленты.
    private func deliverNotifications(_ m: TrayModel) {
        guard !m.notifyEpoch.isEmpty else { return }
        if knownEpoch != m.notifyEpoch { knownEpoch = m.notifyEpoch; lastSeq = 0 }
        let fresh = m.notifications.filter { $0.seq > lastSeq }.map { $0.text }
        lastSeq = max(lastSeq, m.notifySeq)
        if !fresh.isEmpty { onNotifications?(fresh) }
    }

    /// Пересобрать после действия (например, «показать экран»): сразу спросить сервер.
    func refreshSoon() { DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in self?.poll() } }

    func refreshShellItems() { rebuild(force: true) }

    // MARK: меню

    private func rebuild(force: Bool = false) {
        if let b = statusItem.button {
            if let m = lastGood {
                b.title = " " + m.title
                b.toolTip = down ? "Офис агентов · нет данных от сервера (\(serverStatusText()))" : m.toolTip
            } else {
                b.title = ""
                b.toolTip = "Офис агентов · \(serverStatusText())"
            }
            b.appearsDisabled = down
        }
        if menuOpen { needsRebuild = true; return }
        if !force, shownSignature == lastGood?.signature, shownDown == down, menu.numberOfItems > 0 { return }
        shownSignature = lastGood?.signature
        shownDown = down
        menu.removeAllItems()
        if down {
            menu.addItem(disabled("Нет данных от сервера"))
            let s = serverStatusText()
            if !s.isEmpty { menu.addItem(disabled(s)) }
            menu.addItem(.separator())
        }
        if let m = lastGood {
            for it in m.items { menu.addItem(make(it)) }
        } else {
            let open = NSMenuItem(title: "Открыть офис ⌥⌘O", action: #selector(clicked(_:)), keyEquivalent: "")
            open.target = self
            open.representedObject = ActionBox(.openOffice)
            menu.addItem(open)
        }
        menu.addItem(.separator())
        let login = NSMenuItem(title: "Запускать при входе", action: #selector(toggleLogin(_:)), keyEquivalent: "")
        login.target = self
        login.state = loginItemState()
        menu.addItem(login)
        let quit = NSMenuItem(title: "Выйти из «Офиса агентов»", action: #selector(quit(_:)), keyEquivalent: "")
        quit.target = self
        menu.addItem(quit)
    }

    private func disabled(_ t: String) -> NSMenuItem {
        let i = NSMenuItem(title: t, action: nil, keyEquivalent: "")
        i.isEnabled = false
        return i
    }

    private func make(_ it: TrayItem) -> NSMenuItem {
        switch it.kind {
        case .separator:
            return .separator()
        case .submenu:
            let i = NSMenuItem(title: it.label, action: nil, keyEquivalent: "")
            let sub = NSMenu(title: it.label)
            sub.autoenablesItems = false
            for s in it.submenu { sub.addItem(make(s)) }
            i.submenu = sub
            i.isEnabled = it.enabled
            return i
        case .normal:
            let i = NSMenuItem(title: it.label, action: it.action != nil ? #selector(clicked(_:)) : nil, keyEquivalent: "")
            if let a = it.action { i.target = self; i.representedObject = ActionBox(a) }
            i.isEnabled = it.enabled && it.action != nil
            i.state = it.checked ? .on : .off
            return i
        }
    }

    @objc private func clicked(_ sender: NSMenuItem) {
        guard let box = sender.representedObject as? ActionBox else { return }
        onAction?(box.action)
    }

    @objc private func toggleLogin(_ sender: NSMenuItem) { onToggleLoginItem?() }
    @objc private func quit(_ sender: NSMenuItem) { onQuit?() }

    // NSMenuDelegate: пока меню открыто, его не перестраиваем (подменю закрылось бы под курсором)
    func menuWillOpen(_ m: NSMenu) {
        guard m === menu else { return }
        menuOpen = true
        if let login = menu.items.first(where: { $0.action == #selector(toggleLogin(_:)) }) { login.state = loginItemState() }
    }

    func menuDidClose(_ m: NSMenu) {
        guard m === menu else { return }
        menuOpen = false
        if needsRebuild { needsRebuild = false; DispatchQueue.main.async { self.rebuild() } }
    }
}

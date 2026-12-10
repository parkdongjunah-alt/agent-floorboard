// Связка: сервер, окно, значок в строке меню, горячая клавиша, уведомления, автозапуск.
import AppKit

final class AppDelegate: NSObject, NSApplicationDelegate {
    let token = Token.make()
    private(set) var api: Api!
    private var server: ServerController!
    private var office: OfficeWindowController!
    private var tray: TrayController!
    private let notifier = Notifier()
    private let hotkey = HotKey()
    private var snaps: SnapService?
    private var signalSources: [DispatchSourceSignal] = []
    private var startHidden = CommandLine.arguments.contains("--background")

    func applicationWillFinishLaunching(_ notification: Notification) {
        // запуск объектом входа (SMAppService) — без окна, только значок
        if let ev = NSAppleEventManager.shared().currentAppleEvent,
           ev.paramDescriptor(forKeyword: AEKeyword(0x6C67_6974) /* 'lgit' keyAELaunchedAsLogInItem */)?.booleanValue == true {
            startHidden = true
        }
        buildMainMenu()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        Log.info("запуск \(Config.version) (\(Config.build)), порт \(Config.port), папка \(Config.tilde(Config.officeDir.path))")
        api = Api(port: Config.port, token: token)
        office = OfficeWindowController(port: Config.port, token: token)
        server = ServerController(api: api)
        tray = TrayController(api: api)

        server.onStatus = { [weak self] st in
            guard let self = self else { return }
            self.office.serverReady = (st == .running)
            if st == .running { self.tray.poll() } else { self.tray.refreshShellItems() }
        }
        tray.serverStatusText = { [weak self] in self?.server.statusText ?? "" }
        tray.loginItemState = { LoginItem.isOn ? .on : .off }
        tray.onToggleLoginItem = { [weak self] in self?.toggleLoginItem() }
        tray.onQuit = { NSApp.terminate(nil) }
        tray.onAction = { [weak self] a in self?.perform(a) }
        tray.onNotifications = { [weak self] texts in self?.notifier.post(texts) }
        tray.onUnresponsive = { [weak self] in self?.server.kick(reason: "не отвечает ~30 с") }

        notifier.onClick = { [weak self] in self?.office.show() }
        notifier.setup()

        let hk = hotkey.register { [weak self] in
            guard let self = self else { return }
            Log.info("⌥⌘O: \(self.office.isVisibleAndKey ? "скрытие" : "показ") окна")
            self.office.toggle()
        }
        Log.info(hk == noErr ? "⌥⌘O зарегистрирована: ok" : "⌥⌘O зарегистрирована: ошибка \(hk)")
        snaps = SnapService(office: office, tray: tray, server: server)
        snaps?.start()
        installSignalHandlers()
        server.start()
        tray.start()
        if !startHidden { office.show() }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        office.show() // клик по значку в Dock или повторный запуск
        return false
    }

    func applicationWillTerminate(_ notification: Notification) {
        hotkey.unregister()
        tray?.stop()
        server?.stop()
        Log.info("выход")
        Log.flush()
    }

    // MARK: действия меню

    func perform(_ a: TrayAction) {
        switch a {
        case .openOffice:
            office.show()
        case .openChat(let id):
            ChatLink.open(id)
        case .answer(let qid, let option):
            guard confirmAnswer(qid: qid, option: option) else { return }
            post(a)
        case .focusAgent:
            office.show()
            post(a)
        case .toggleScreenMode:
            post(a)
        }
    }

    private func post(_ a: TrayAction) {
        guard let body = a.serverBody else { return }
        api.send(api.request("/action", method: "POST", json: body)) { [weak self] status, data, err in
            var message: String? = nil
            if let d = data, let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any] { message = j["error"] as? String }
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.tray.refreshSoon()
                if status == 200 { return }
                let why = message ?? err?.localizedDescription ?? "сервер не ответил"
                Log.error("действие не принято (\(status)): \(why)")
                if case .answer = a {
                    let al = NSAlert()
                    al.alertStyle = .warning
                    al.messageText = "Ответ не отправлен"
                    al.informativeText = why + "\n\nОтветьте в чате агента."
                    NSApp.activate(ignoringOtherApps: true)
                    al.runModal()
                }
            }
        }
    }

    /// Ответ уходит менеджеру как решение пользователя — подтверждаем, чтобы случайный клик в меню не стал «да».
    private func confirmAnswer(qid: String, option: String) -> Bool {
        let al = NSAlert()
        al.messageText = "Ответить на вопрос \(qid)?"
        al.informativeText = tray.screenMode // режим «показать экран» (из меню или со страницы) — без текста варианта
            ? "Выбранный вариант уйдёт менеджеру с пометкой «из офиса»."
            : "Ответ: «\(option)»\n\nУйдёт менеджеру с пометкой «из офиса»."
        al.addButton(withTitle: "Отправить")
        al.addButton(withTitle: "Отмена")
        NSApp.activate(ignoringOtherApps: true)
        return al.runModal() == .alertFirstButtonReturn
    }

    private func toggleLoginItem() {
        let r = LoginItem.isOn ? LoginItem.disable() : LoginItem.enable()
        Log.info("автозапуск: \(r.message)")
        tray.refreshShellItems()
        let al = NSAlert()
        al.alertStyle = r.ok ? .informational : .warning
        al.messageText = "Запуск при входе"
        al.informativeText = r.message
        NSApp.activate(ignoringOtherApps: true)
        al.runModal()
    }

    // MARK: системное

    private func installSignalHandlers() {
        for sig in [SIGTERM, SIGINT, SIGHUP] {
            signal(sig, SIG_IGN)
            let s = DispatchSource.makeSignalSource(signal: sig, queue: .main)
            s.setEventHandler { NSApp.terminate(nil) } // сервер остановится в applicationWillTerminate
            s.resume()
            signalSources.append(s)
        }
    }

    private func buildMainMenu() {
        let main = NSMenu()
        func add(_ menu: NSMenu, _ title: String, _ sel: Selector?, _ key: String = "", _ mods: NSEvent.ModifierFlags = [.command], target: AnyObject? = nil) {
            let i = NSMenuItem(title: title, action: sel, keyEquivalent: key)
            i.keyEquivalentModifierMask = mods
            i.target = target
            menu.addItem(i)
        }
        let appItem = NSMenuItem(); main.addItem(appItem)
        let app = NSMenu(title: Config.appName)
        add(app, "О программе «\(Config.appName)»", #selector(NSApplication.orderFrontStandardAboutPanel(_:)))
        app.addItem(.separator())
        add(app, "Скрыть «\(Config.appName)»", #selector(NSApplication.hide(_:)), "h")
        add(app, "Скрыть остальные", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option])
        add(app, "Показать все", #selector(NSApplication.unhideAllApplications(_:)))
        app.addItem(.separator())
        add(app, "Выйти из «\(Config.appName)»", #selector(NSApplication.terminate(_:)), "q")
        appItem.submenu = app

        let editItem = NSMenuItem(); main.addItem(editItem)
        let edit = NSMenu(title: "Правка") // без него в полях страницы не работают ⌘C/⌘V
        add(edit, "Отменить", Selector(("undo:")), "z")
        add(edit, "Повторить", Selector(("redo:")), "z", [.command, .shift])
        edit.addItem(.separator())
        add(edit, "Вырезать", #selector(NSText.cut(_:)), "x")
        add(edit, "Скопировать", #selector(NSText.copy(_:)), "c")
        add(edit, "Вставить", #selector(NSText.paste(_:)), "v")
        add(edit, "Выбрать всё", #selector(NSText.selectAll(_:)), "a")
        editItem.submenu = edit

        let viewItem = NSMenuItem(); main.addItem(viewItem)
        let view = NSMenu(title: "Вид")
        add(view, "Обновить офис", #selector(reloadOffice(_:)), "r", [.command], target: self)
        add(view, "Во весь экран", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control])
        viewItem.submenu = view

        let winItem = NSMenuItem(); main.addItem(winItem)
        let win = NSMenu(title: "Окно")
        add(win, "Свернуть", #selector(NSWindow.performMiniaturize(_:)), "m")
        add(win, "Закрыть (офис останется в строке меню)", #selector(NSWindow.performClose(_:)), "w")
        win.addItem(.separator())
        add(win, "Показать офис  ⌥⌘O", #selector(showOffice(_:)), "", [], target: self)
        winItem.submenu = win
        NSApp.windowsMenu = win
        NSApp.mainMenu = main
    }

    @objc private func reloadOffice(_ sender: Any?) { office?.reload() }
    @objc private func showOffice(_ sender: Any?) { office?.show() }
}

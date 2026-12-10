// Самопроверка без окна: OfficeAgents --selftest. Свой порт и свой токен, действия — только в qa/outbox-dry/.
import Foundation

enum SelfTest {
    static func run() -> Int32 {
        var fails = 0
        var passed = 0
        func check(_ ok: Bool, _ name: String, _ detail: String = "") {
            print((ok ? "✔ " : "✘ ") + name + (detail.isEmpty ? "" : " — " + detail))
            if ok { passed += 1 } else { fails += 1 }
        }
        let df = DateFormatter(); df.dateFormat = "d.MM.yyyy HH:mm:ss"
        print("Офис агентов \(Config.version) (\(Config.build)) — самопроверка, \(df.string(from: Date()))")
        print("папка офиса: \(Config.tilde(Config.officeDir.path))")

        // 1. node и сервер
        guard let node = NodeLocator.find() else { check(false, "node найден"); return 1 }
        check(true, "node найден", "\(node) \(NodeLocator.version(node) ?? "?")")
        let scriptOK = FileManager.default.fileExists(atPath: Config.serverScript.path)
        check(scriptOK, "server/server.mjs на месте")
        if !scriptOK { return 1 }

        let port = freePort()
        let token = Token.make()
        check(token.count == 64 && token.allSatisfy { $0.isHexDigit }, "токен на запуск: 64 hex-символа")
        let api = Api(port: port, token: token)
        let proc: Process, pipe: Pipe
        do {
            (proc, pipe) = try ServerLauncher.launch(node: node, port: port, token: token, extraEnv: ["OFFICE_DRY_RUN": "1"], log: ServerLauncher.openLog())
        } catch {
            check(false, "сервер запущен", error.localizedDescription); return 1
        }
        defer { if proc.isRunning { ServerLauncher.terminate(proc, grace: 2) } }
        let t0 = Date()
        let healthy = ServerLauncher.waitHealthy(api: api, process: proc, timeout: 20)
        check(healthy, "сервер ответил на /health", String(format: "порт %d, %.1f с", port, Date().timeIntervalSince(t0)))
        if !healthy { return 1 }

        func get(_ path: String, token withToken: Bool = true, headers: [String: String] = [:]) -> (Int, [String: Any]?) {
            let r = api.sendSync(api.request(path, withToken: withToken, extraHeaders: headers))
            let j = r.data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
            return (r.status, j)
        }
        func post(_ body: [String: Any], token tok: String?, headers: [String: String] = [:]) -> (Int, [String: Any]?) {
            var req = api.request("/action", method: "POST", json: body, withToken: false, extraHeaders: headers)
            if let tok = tok { req.setValue(tok, forHTTPHeaderField: "X-Office-Token") }
            let r = api.sendSync(req)
            return (r.status, r.data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] })
        }

        let (hs, hj) = get("/health")
        check(hs == 200 && hj?["actions"] as? Bool == true && hj?["dryRun"] as? Bool == true, "/health: действия включены, dry-run")

        // 2. данные без токена — 401
        for p in ["/state.json", "/tray.json", "/events", "/health"] {
            let (st, _) = get(p, token: false)
            check(st == 401, "\(p) без токена → 401", "получено \(st)")
        }
        let (fh, _) = get("/state.json", headers: ["Origin": "http://evil.example"])
        check(fh == 403, "/state.json с чужим Origin → 403", "получено \(fh)")

        // 3. состояние
        let (ss, sj) = get("/state.json")
        let agents = sj?["agents"] as? [[String: Any]] ?? []
        check(ss == 200 && (sj?["schema"] as? Int) == 1 && sj?["agents"] is [Any], "/state.json: schema 1",
              "агентов \(agents.count), сборка \(sj?["buildId"] as? String ?? "?")")
        let leaked = (try? JSONSerialization.data(withJSONObject: sj ?? [:])).map { String(decoding: $0, as: UTF8.self).contains("\"_") } ?? true
        check(!leaked, "/state.json без служебных ключей «_…»")

        // 4. меню
        let tr = api.sendSync(api.request("/tray.json"))
        var model: TrayModel? = nil
        if tr.status == 200, let d = tr.data { model = try? TrayParser.parse(d) }
        let trayOK = (tr.data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] })?["ok"] as? Bool == true
        check(model != nil && trayOK, "/tray.json разобран оболочкой, validateTrayModel на сервере — ok",
              model.map { "значок «\($0.title)», пунктов верхнего уровня \($0.items.count)" } ?? "получено \(tr.status)")

        // 5. действия: без токена, с чужим токеном, с чужим Origin, не серверное — отказ; dry-run — принято
        let (n1, _) = post(["type": "toggleScreenMode"], token: nil)
        check(n1 == 401, "POST /action без токена → 401", "получено \(n1)")
        let (n2, _) = post(["type": "toggleScreenMode"], token: String(repeating: "0", count: 64))
        check(n2 == 401, "POST /action с чужим токеном → 401", "получено \(n2)")
        let (n3, _) = post(["type": "toggleScreenMode"], token: token, headers: ["Origin": "http://evil.example"])
        check(n3 == 403, "POST /action с чужим Origin → 403", "получено \(n3)")
        let (n4, _) = post(["type": "openChat", "args": ["hostSessionId": "local_abc"]], token: token)
        check(n4 == 400, "POST openChat (не серверное действие) → 400", "получено \(n4)")

        var created: [String] = []
        let dryDir = Config.officeDir.appendingPathComponent("qa/outbox-dry", isDirectory: true)
        let realOutbox = Config.officeDir.appendingPathComponent("outbox", isDirectory: true)
        let outboxBefore = (try? FileManager.default.contentsOfDirectory(atPath: realOutbox.path)) ?? []
        let (a1, aj) = post(["type": "toggleScreenMode", "source": "tray"], token: token)
        if let f = aj?["file"] as? String { created.append(f) }
        let fileOK = (aj?["file"] as? String).map { FileManager.default.fileExists(atPath: dryDir.appendingPathComponent($0).path) } ?? false
        check(a1 == 200 && aj?["dryRun"] as? Bool == true && fileOK, "POST toggleScreenMode с токеном → 200, файл в qa/outbox-dry/",
              (aj?["file"] as? String) ?? "получено \(a1)")
        if let d = api.sendSync(api.request("/tray.json")).data, let m = try? TrayParser.parse(d) {
            let checked = m.items.contains { $0.checked && $0.action == .toggleScreenMode }
            check(m.screenMode && checked, "меню после переключения: «показать экран» с галочкой")
        } else { check(false, "меню после переключения") }
        if let first = agents.first(where: { ($0["guest"] as? Bool) != true }), let id = first["id"] as? String {
            let (a2, aj2) = post(["type": "focusAgent", "args": ["role": id], "source": "tray"], token: token)
            if let f = aj2?["file"] as? String { created.append(f) }
            check(a2 == 200, "POST focusAgent «\(id)» → 200", (aj2?["file"] as? String) ?? "получено \(a2)")
        } else {
            print("· focusAgent пропущен: в состоянии нет агентов команды")
        }
        let outboxAfter = (try? FileManager.default.contentsOfDirectory(atPath: realOutbox.path)) ?? []
        check(outboxBefore.sorted() == outboxAfter.sorted(), "настоящий outbox/ не тронут")
        for f in created { try? FileManager.default.removeItem(at: dryDir.appendingPathComponent(f)) }
        print("· убраны тестовые записки: \(created.count)")

        // 6. ссылка на чат: только построение, ничего не открываем
        let good = "local_00000000-0000-0000-0000-000000000008"
        check(ChatLink.url(for: good)?.absoluteString == "claude://code/continue?session=\(good)", "ссылка на чат строится для верного id")
        let bad = ["local_", "local_x&open=evil", "local_abc\n", "local_" + String(repeating: "a", count: 65), "remote_abc", "local_абв", " local_abc", "local_a/b"]
        check(bad.allSatisfy { ChatLink.url(for: $0) == nil }, "неверные id отклоняются", "\(bad.count) вариантов")

        // 6б. dry-run: «Открыть чат» не открывает Claude, а пишет строку в qa/outbox-dry/open-chat.log (баг №26)
        if Config.dryRun {
            let f = Config.dryDir.appendingPathComponent("open-chat.log")
            let before = (try? String(contentsOf: f, encoding: .utf8)) ?? ""
            ChatLink.open(good)
            let after = (try? String(contentsOf: f, encoding: .utf8)) ?? ""
            check(after.count > before.count && after.hasSuffix("открыл бы чат claude://code/continue?session=\(good)\n"),
                  "dry-run: «Открыть чат» только записан в qa/outbox-dry/open-chat.log")
            // журнал QA не засоряем строкой самопроверки
            if before.isEmpty { try? FileManager.default.removeItem(at: f) } else { try? before.write(to: f, atomically: true, encoding: .utf8) }
        } else {
            print("· dry-run «Открыть чат» не проверялся: запустите с OFFICE_DRY_RUN=1 (настоящий Claude самопроверка не трогает)")
        }
        let logsOK = FileManager.default.fileExists(atPath: Config.logsDir.appendingPathComponent("server.log").path)
        check(logsOK, "журналы оболочки и сервера в \(Config.tilde(Config.logsDir.path))")

        // 7. уведомления: экранирование для osascript, длина, «не чаще раза в 20 с» (без показа)
        check(Notifier.appleScriptLiteral(#"а"б\в"#) == #""а\"б\\в""#, "osascript: кавычка и обратный слэш экранированы")
        check(Notifier.clean("стр1\nстр2\t\u{0007}конец") == "стр1 стр2 конец", "текст уведомления без переводов строк и управляющих символов")
        let long = String(repeating: "я", count: 500)
        let comb = Notifier.combine([long, "б", "в"])
        check(comb.count <= 300 && comb.hasSuffix(" · и ещё 2"), "склейка: ≤ 300 знаков и «и ещё N»", "\(comb.count) знаков")
        let args = Notifier.scriptArgs(#"Q1 "x" \ y"#)
        check(args.count == 2 && args[1] == #"display notification "Q1 \"x\" \\ y" with title "Офис""#, "команда osascript собрана, текст не выходит из строки")
        var th = NotifyThrottle(interval: 20)
        let tz = Date(timeIntervalSince1970: 1_000_000)
        th.add(["A"]); let s1 = th.take(now: tz)
        th.add(["B", "C"]); let s2 = th.take(now: tz.addingTimeInterval(5))
        th.add(["D"]); let s3 = th.take(now: tz.addingTimeInterval(19.9))
        let s4 = th.take(now: tz.addingTimeInterval(20))
        let s5 = th.take(now: tz.addingTimeInterval(21))
        check(s1.text == "A" && s2.text == nil && s2.next == tz.addingTimeInterval(20) && s3.text == nil
              && s4.text == "B · и ещё 2" && s5.text == nil && s5.next == nil,
              "не чаще одного уведомления в 20 с, остальное — «и ещё N»")

        // 8. остановка: оболочка «умерла» (закрыт stdin) — сервер выходит сам
        try? pipe.fileHandleForWriting.close()
        let deadline = Date().addingTimeInterval(4)
        while proc.isRunning && Date() < deadline { usleep(50_000) }
        check(!proc.isRunning, "сервер вышел сам после закрытия stdin (не остаётся сиротой)")
        if proc.isRunning { ServerLauncher.terminate(proc, grace: 2) }
        let (after, _) = get("/health")
        check(after == 0, "порт освобождён")

        print("итог: \(passed) ✔, \(fails) ✘")
        Log.info("самопроверка: \(passed) ok, \(fails) ошибок")
        Log.flush()
        return fails == 0 ? 0 : 1
    }

    static func freePort() -> Int {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { return 47900 + Int.random(in: 0..<90) }
        defer { close(fd) }
        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = 0
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")
        let b = withUnsafePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
        guard b == 0 else { return 47900 + Int.random(in: 0..<90) }
        var len = socklen_t(MemoryLayout<sockaddr_in>.size)
        _ = withUnsafeMutablePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &len) } }
        return Int(UInt16(bigEndian: addr.sin_port))
    }
}

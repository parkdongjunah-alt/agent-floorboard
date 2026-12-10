// Локальный сервер офиса (Node.js): поиск node, запуск server/server.mjs дочерним процессом, проверка, перезапуск.
import Foundation

// MARK: - короткие внешние команды

enum Shell {
    /// Запуск команды с пределом времени. nil — не запустилась или не уложилась.
    static func run(_ exe: String, _ args: [String], timeout: TimeInterval, env: [String: String]? = nil) -> (status: Int32, out: String)? {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: exe)
        p.arguments = args
        if let env = env { p.environment = env }
        let pipe = Pipe()
        p.standardOutput = pipe
        p.standardError = FileHandle.nullDevice
        p.standardInput = FileHandle.nullDevice
        do { try p.run() } catch { return nil }
        var data = Data()
        let done = DispatchSemaphore(value: 0)
        DispatchQueue.global(qos: .utility).async {
            data = pipe.fileHandleForReading.readDataToEndOfFile()
            done.signal()
        }
        let deadline = Date().addingTimeInterval(timeout)
        if done.wait(timeout: .now() + timeout) == .timedOut {
            if p.isRunning { p.terminate() }
            return nil
        }
        while p.isRunning && Date() < deadline { usleep(20_000) }
        if p.isRunning { p.terminate(); return nil }
        return (p.terminationStatus, String(decoding: data, as: UTF8.self))
    }
}

enum NodeLocator {
    /// OFFICE_NODE → /opt/homebrew/bin/node → /usr/local/bin/node → PATH входной оболочки (zsh -lc 'command -v node').
    static func find() -> String? {
        let fm = FileManager.default
        if let e = ProcessInfo.processInfo.environment["OFFICE_NODE"], fm.isExecutableFile(atPath: e) { return e }
        for p in ["/opt/homebrew/bin/node", "/usr/local/bin/node"] where fm.isExecutableFile(atPath: p) { return p }
        if let r = Shell.run("/bin/zsh", ["-lc", "command -v node"], timeout: 8), r.status == 0 {
            let line = r.out.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.last(where: { $0.hasPrefix("/") }) ?? ""
            if !line.isEmpty && fm.isExecutableFile(atPath: line) { return line }
        }
        return nil
    }

    static func version(_ node: String) -> String? {
        guard let r = Shell.run(node, ["--version"], timeout: 5), r.status == 0 else { return nil }
        return r.out.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

// MARK: - HTTP к своему серверу

final class Api {
    let port: Int
    let token: String
    let session: URLSession

    init(port: Int, token: String) {
        self.port = port
        self.token = token
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 4
        c.timeoutIntervalForResource = 8
        c.connectionProxyDictionary = [:] // только напрямую, без системного прокси
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        c.urlCache = nil
        c.httpCookieStorage = nil
        c.httpShouldSetCookies = false
        c.waitsForConnectivity = false
        session = URLSession(configuration: c)
    }

    func url(_ path: String) -> URL { URL(string: "http://127.0.0.1:\(port)\(path)")! }

    func request(_ path: String, method: String = "GET", json: [String: Any]? = nil, withToken: Bool = true,
                 extraHeaders: [String: String] = [:]) -> URLRequest {
        var r = URLRequest(url: url(path))
        r.httpMethod = method
        if withToken { r.setValue(token, forHTTPHeaderField: "X-Office-Token") }
        if let json = json {
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = try? JSONSerialization.data(withJSONObject: json, options: [])
        }
        for (k, v) in extraHeaders { r.setValue(v, forHTTPHeaderField: k) }
        return r
    }

    /// Асинхронно; completion — в фоновой очереди URLSession.
    func send(_ req: URLRequest, completion: @escaping (Int, Data?, Error?) -> Void) {
        session.dataTask(with: req) { data, resp, err in
            completion((resp as? HTTPURLResponse)?.statusCode ?? 0, data, err)
        }.resume()
    }

    /// Синхронно (только не на главном потоке, кроме самопроверки).
    func sendSync(_ req: URLRequest, timeout: TimeInterval = 6) -> (status: Int, data: Data?) {
        let sem = DispatchSemaphore(value: 0)
        var out: (Int, Data?) = (0, nil)
        send(req) { st, data, _ in out = (st, data); sem.signal() }
        if sem.wait(timeout: .now() + timeout) == .timedOut { return (0, nil) }
        return out
    }
}

// MARK: - запуск процесса

enum ServerLauncher {
    static var serverLog: URL { Config.logsDir.appendingPathComponent("server.log") }

    static func openLog() -> FileHandle? {
        let fm = FileManager.default
        try? fm.createDirectory(at: Config.logsDir, withIntermediateDirectories: true)
        let path = serverLog.path
        if let size = (try? fm.attributesOfItem(atPath: path))?[.size] as? NSNumber, size.intValue > 1 << 20 {
            try? fm.removeItem(atPath: path + ".1")
            try? fm.moveItem(atPath: path, toPath: path + ".1")
        }
        if !fm.fileExists(atPath: path) { fm.createFile(atPath: path, contents: nil, attributes: [.posixPermissions: 0o600]) }
        guard let h = FileHandle(forWritingAtPath: path) else { return nil }
        h.seekToEndOfFile()
        return h
    }

    /// Запускает node server/server.mjs. stdin — труба: оболочка умрёт — сервер увидит конец ввода и выйдет.
    static func launch(node: String, port: Int, token: String, extraEnv: [String: String], log: FileHandle?) throws -> (Process, Pipe) {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: node)
        p.arguments = [Config.serverScript.path]
        p.currentDirectoryURL = Config.officeDir
        var env = ProcessInfo.processInfo.environment
        env["PORT"] = String(port)
        env["OFFICE_TOKEN"] = token
        env["OFFICE_PARENT_PIPE"] = "1"
        env["OFFICE_LOG_DIR"] = Config.logsDir.path // журналы сервера — туда же, куда оболочки (абсолютный путь)
        for (k, v) in extraEnv { env[k] = v }
        p.environment = env
        let stdin = Pipe()
        p.standardInput = stdin
        p.standardOutput = log ?? FileHandle.nullDevice
        p.standardError = log ?? FileHandle.nullDevice
        try p.run()
        return (p, stdin)
    }

    /// Ждёт ответа /health (с токеном) от ЭТОГО процесса. Блокирует — вызывать не на главном потоке.
    static func waitHealthy(api: Api, process: Process, timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if !process.isRunning { return false }
            let r = api.sendSync(api.request("/health"), timeout: 2)
            if r.status == 200, let d = r.data, let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any], j["ok"] as? Bool == true {
                return process.isRunning
            }
            usleep(250_000)
        }
        return false
    }

    /// SIGTERM, потом SIGKILL. Блокирует до grace секунд.
    static func terminate(_ p: Process, grace: TimeInterval) {
        guard p.isRunning else { return }
        p.terminate()
        let deadline = Date().addingTimeInterval(grace)
        while p.isRunning && Date() < deadline { usleep(30_000) }
        if p.isRunning { kill(p.processIdentifier, SIGKILL); usleep(100_000) }
    }

    /// Порт занят осиротевшим сервером офиса (оболочка упала раньше, чем он вышел) — остановить его. Чужой процесс не трогаем.
    @discardableResult
    static func clearPort(_ port: Int) -> String? {
        guard let r = Shell.run("/usr/sbin/lsof", ["-nP", "-t", "-iTCP:\(port)", "-sTCP:LISTEN"], timeout: 4) else { return nil }
        var problem: String? = nil
        for s in r.out.split(separator: "\n") {
            guard let pid = Int32(s.trimmingCharacters(in: .whitespaces)), pid > 0, pid != getpid() else { continue }
            // ps без UTF-8 в окружении экранирует кириллицу пути («M-PM^^…») — задаём локаль явно
            let cmd = Shell.run("/bin/ps", ["-ww", "-o", "command=", "-p", String(pid)], timeout: 3,
                                env: ["LC_ALL": "en_US.UTF-8", "PATH": "/usr/bin:/bin"])?.out ?? ""
            if cmd.precomposedStringWithCanonicalMapping.contains(Config.serverScript.path.precomposedStringWithCanonicalMapping) {
                Log.info("порт \(port): остался прошлый сервер офиса (pid \(pid)) — останавливаю")
                kill(pid, SIGTERM)
                for _ in 0..<40 { if kill(pid, 0) != 0 { break }; usleep(50_000) }
                if kill(pid, 0) == 0 { kill(pid, SIGKILL) }
            } else {
                problem = "порт \(port) занят другой программой (pid \(pid))"
                Log.error(problem!)
            }
        }
        return problem
    }
}

// MARK: - надзор за сервером (главный поток)

final class ServerController {
    enum Status: Equatable {
        case stopped, starting, running
        case waitingRestart(Int)
        case failed(String)
    }

    let api: Api
    var extraEnv: [String: String] = [:]
    var onStatus: ((Status) -> Void)?
    private(set) var status: Status = .stopped { didSet { if status != oldValue { onStatus?(status) } } }
    private(set) var problem: String?

    private var process: Process?
    private var stdin: Pipe?
    private var logHandle: FileHandle?
    private var node: String?
    private var attempts = 0
    private var startedAt = Date.distantPast
    private var stopping = false
    private var restartWork: DispatchWorkItem?
    private var generation = 0

    init(api: Api) { self.api = api }

    var statusText: String {
        switch status {
        case .stopped: return "сервер остановлен"
        case .starting: return "сервер запускается…"
        case .running: return "сервер работает"
        case .waitingRestart(let s): return "перезапуск сервера через \(s) с" + (problem.map { " — \($0)" } ?? "")
        case .failed(let why): return why
        }
    }

    func start() {
        stopping = false
        spawn()
    }

    private func spawn() {
        guard !stopping, process == nil else { return }
        status = .starting
        generation += 1
        let gen = generation
        let port = api.port
        DispatchQueue.global(qos: .userInitiated).async {
            let node = self.node ?? NodeLocator.find()
            let portProblem = ServerLauncher.clearPort(port)
            DispatchQueue.main.async {
                guard gen == self.generation, !self.stopping else { return }
                self.problem = portProblem
                guard let node = node else {
                    Log.error("node не найден (/opt/homebrew/bin, /usr/local/bin, PATH zsh -lc)")
                    self.problem = "node не найден — установите Node.js"
                    self.scheduleRestart()
                    return
                }
                self.node = node
                guard FileManager.default.fileExists(atPath: Config.serverScript.path) else {
                    Log.error("нет файла сервера: \(Config.tilde(Config.serverScript.path))")
                    self.problem = "нет server/server.mjs в папке офиса"
                    self.scheduleRestart()
                    return
                }
                self.launch(node: node, gen: gen)
            }
        }
    }

    private func launch(node: String, gen: Int) {
        let log = ServerLauncher.openLog()
        do {
            let (p, pipe) = try ServerLauncher.launch(node: node, port: api.port, token: api.token, extraEnv: extraEnv, log: log)
            process = p; stdin = pipe; logHandle = log
            startedAt = Date()
            Log.info("сервер запущен: pid \(p.processIdentifier), порт \(api.port), node \(node)")
            p.terminationHandler = { [weak self] proc in
                let code = proc.terminationStatus
                let reason = proc.terminationReason == .uncaughtSignal ? "сигнал \(code)" : "код \(code)"
                DispatchQueue.main.async { self?.exited(proc, reason: reason) }
            }
            let api = self.api
            DispatchQueue.global(qos: .userInitiated).async {
                let ok = ServerLauncher.waitHealthy(api: api, process: p, timeout: 20)
                DispatchQueue.main.async {
                    guard gen == self.generation, self.process === p else { return }
                    if ok {
                        self.problem = nil
                        self.status = .running
                        Log.info("сервер отвечает на /health")
                    } else if p.isRunning {
                        Log.error("сервер не ответил за 20 с — перезапуск")
                        self.kick(reason: "не ответил за 20 с")
                    }
                }
            }
        } catch {
            Log.error("не удалось запустить node: \(error.localizedDescription)")
            try? log?.close()
            problem = "не удалось запустить node"
            scheduleRestart()
        }
    }

    private func exited(_ p: Process, reason: String) {
        guard process === p else { return }
        process = nil
        try? stdin?.fileHandleForWriting.close()
        stdin = nil
        try? logHandle?.close()
        logHandle = nil
        if stopping { status = .stopped; return }
        Log.error("сервер завершился (\(reason)) после \(Int(Date().timeIntervalSince(startedAt))) с работы")
        scheduleRestart()
    }

    private func scheduleRestart() {
        guard !stopping else { return }
        if Date().timeIntervalSince(startedAt) > 60 { attempts = 0 } // проработал больше минуты — счёт заново
        attempts += 1
        let delay = min(60, 1 << min(attempts - 1, 6)) // 1, 2, 4, 8, 16, 32, 60 с
        status = .waitingRestart(delay)
        restartWork?.cancel()
        let w = DispatchWorkItem { [weak self] in self?.spawn() }
        restartWork = w
        DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(delay), execute: w)
    }

    /// Сервер жив, но не отвечает — остановить; перезапуск сделает обработчик выхода.
    func kick(reason: String) {
        guard let p = process else { return }
        Log.error("перезапуск сервера: \(reason)")
        DispatchQueue.global(qos: .userInitiated).async { ServerLauncher.terminate(p, grace: 2) }
    }

    /// Остановка при выходе: синхронно, не дольше ~2,5 с.
    func stop() {
        stopping = true
        restartWork?.cancel()
        generation += 1
        if let p = process {
            ServerLauncher.terminate(p, grace: 2)
            Log.info("сервер остановлен")
        }
        try? stdin?.fileHandleForWriting.close()
        process = nil
        stdin = nil
        status = .stopped
    }
}

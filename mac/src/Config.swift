// Офис агентов — пути, порт, версия. Всё от домашней папки пользователя, без зашитых путей.
import Foundation
import Security

enum Config {
    static let bundleId = "local.office.agents"
    static let appName = "Офис"
    static let executableName = "OfficeAgents"
    static let defaultPort = 47831

    static var home: URL {
        if let h = ProcessInfo.processInfo.environment["HOME"], h.hasPrefix("/") { return URL(fileURLWithPath: h, isDirectory: true) }
        return URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
    }

    /// Папка проекта: OFFICE_DIR → рядом с приложением (mac/build/…app) → ~/office-agents
    /// Путь без символических ссылок (realpath): node сравнивает argv[1] с настоящим путём модуля.
    static let officeDir: URL = {
        let fm = FileManager.default
        if let env = ProcessInfo.processInfo.environment["OFFICE_DIR"], !env.isEmpty {
            return real(URL(fileURLWithPath: (env as NSString).expandingTildeInPath, isDirectory: true))
        }
        let nearby = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        if fm.fileExists(atPath: nearby.appendingPathComponent("server/server.mjs").path) { return real(nearby) }
        return real(home.appendingPathComponent("office-agents", isDirectory: true))
    }()

    static func real(_ u: URL) -> URL {
        guard let c = realpath(u.path, nil) else { return u.standardizedFileURL }
        defer { free(c) }
        return URL(fileURLWithPath: String(cString: c), isDirectory: true)
    }

    static var serverScript: URL { officeDir.appendingPathComponent("server/server.mjs") }
    /// Журналы оболочки и сервера — по правилу сборщика (баг №23): OFFICE_LOG_DIR → туда; OFFICE_DATA_ROOT → в тестовую копию;
    /// иначе logs/ папки офиса. Путь всегда абсолютный — сервер получает его явно.
    static let logsDir: URL = {
        let env = ProcessInfo.processInfo.environment
        let cwd = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true)
        func abs(_ s: String) -> URL { URL(fileURLWithPath: (s as NSString).expandingTildeInPath, isDirectory: true, relativeTo: cwd).standardizedFileURL }
        if let d = env["OFFICE_LOG_DIR"], !d.isEmpty { return abs(d) }
        if let r = env["OFFICE_DATA_ROOT"], !r.isEmpty { return abs(r).appendingPathComponent("office-agents/logs", isDirectory: true) }
        return officeDir.appendingPathComponent("logs", isDirectory: true)
    }()

    /// OFFICE_DRY_RUN=1 — ничего наружу: записки в qa/outbox-dry/, «Открыть чат» только пишется в журнал.
    static var dryRun: Bool { ProcessInfo.processInfo.environment["OFFICE_DRY_RUN"] == "1" }
    static var dryDir: URL { officeDir.appendingPathComponent("qa/outbox-dry", isDirectory: true) }

    /// Порт: OFFICE_PORT → `defaults write local.office.agents port N` → 47831.
    static let port: Int = {
        if let s = ProcessInfo.processInfo.environment["OFFICE_PORT"], let p = Int(s), (1024...65535).contains(p) { return p }
        let d = UserDefaults.standard.integer(forKey: "port")
        if (1024...65535).contains(d) { return d }
        return defaultPort
    }()

    static var version: String { (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "dev" }
    static var build: String { (Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String) ?? "0" }

    /// Путь для журналов и вывода: домашняя папка как «~».
    static func tilde(_ path: String) -> String {
        let h = home.path
        return path.hasPrefix(h + "/") ? "~" + path.dropFirst(h.count) : path
    }
}

enum Token {
    /// 32 случайных байта → 64 hex-символа. Новый на каждый запуск, нигде не хранится и не пишется в журнал.
    static func make() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        let st = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        if st != errSecSuccess {
            // запасной путь: системный генератор arc4random
            for i in 0..<bytes.count { bytes[i] = UInt8.random(in: 0...255) }
        }
        return bytes.map { String(format: "%02x", $0) }.joined()
    }
}

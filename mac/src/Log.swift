// Журнал оболочки: logs/app.log (≤ 1 МБ, потом app.log.1). Токен и тексты вопросов сюда не пишутся.
import Foundation

enum Log {
    private static let queue = DispatchQueue(label: "office.log")
    static var echo = false // самопроверка: дублировать в stderr
    private static let formatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd HH:mm:ss.SSS"
        return f
    }()

    static var fileURL: URL { Config.logsDir.appendingPathComponent("app.log") }

    static func info(_ msg: String) { write("INFO", msg) }
    static func error(_ msg: String) { write("ERROR", msg) }

    private static func write(_ level: String, _ msg: String) {
        let line = "\(formatter.string(from: Date())) \(level) \(msg.replacingOccurrences(of: "\n", with: " "))\n"
        if echo { FileHandle.standardError.write(Data(line.utf8)) }
        queue.async {
            let fm = FileManager.default
            try? fm.createDirectory(at: Config.logsDir, withIntermediateDirectories: true)
            let path = fileURL.path
            if let size = (try? fm.attributesOfItem(atPath: path))?[.size] as? NSNumber, size.intValue > 1 << 20 {
                try? fm.removeItem(atPath: path + ".1")
                try? fm.moveItem(atPath: path, toPath: path + ".1")
            }
            if !fm.fileExists(atPath: path) {
                fm.createFile(atPath: path, contents: nil, attributes: [.posixPermissions: 0o600])
            }
            if let h = FileHandle(forWritingAtPath: path) {
                h.seekToEndOfFile()
                h.write(Data(line.utf8))
                h.closeFile()
            }
        }
    }

    static func flush() { queue.sync {} }
}

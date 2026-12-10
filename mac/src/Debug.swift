// Отладочные снимки для QA (ТЗ «Для проверяемости»): PNG окна через WKWebView.takeSnapshot и JSON того, что реально
// нарисовано в меню строки меню. Запрос — файл debug/snap.request (текст «show» — сначала показать окно) или `OfficeAgents --snap`.
// Разрешение «Запись экрана» не нужно: снимается только своё окно.
import AppKit
import WebKit

final class SnapService {
    static var debugDir: URL { Config.officeDir.appendingPathComponent("debug", isDirectory: true) }
    static var requestFile: URL { debugDir.appendingPathComponent("snap.request") }
    static var resultFile: URL { debugDir.appendingPathComponent("snap.result.json") }
    static var snapsDir: URL { Config.officeDir.appendingPathComponent("qa/snaps", isDirectory: true) }

    private weak var office: OfficeWindowController?
    private weak var tray: TrayController?
    private weak var server: ServerController?
    private var timer: Timer?
    private var busy = false

    init(office: OfficeWindowController, tray: TrayController, server: ServerController) {
        self.office = office
        self.tray = tray
        self.server = server
    }

    /// Проверка запроса раз в 2 с: одна проверка существования файла — нагрузки нет.
    func start() {
        let t = Timer(timeInterval: 2, repeats: true) { [weak self] _ in self?.check() }
        t.tolerance = 0.5
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }

    private func check() {
        let fm = FileManager.default
        guard !busy, fm.fileExists(atPath: SnapService.requestFile.path) else { return }
        let text = (try? String(contentsOf: SnapService.requestFile, encoding: .utf8)) ?? ""
        try? fm.removeItem(at: SnapService.requestFile) // сразу: один запрос — один снимок
        busy = true
        if text.lowercased().contains("show"), let o = office, !o.window.isVisible {
            o.show()
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { self.take() } // дать странице дорисоваться
        } else {
            take()
        }
    }

    private func take() {
        guard let office = office, let tray = tray else { busy = false; return }
        let df = DateFormatter()
        df.locale = Locale(identifier: "en_US_POSIX")
        df.dateFormat = "yyyyMMdd-HHmmss"
        let stamp = df.string(from: Date())
        let fm = FileManager.default
        try? fm.createDirectory(at: SnapService.snapsDir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let pngURL = SnapService.snapsDir.appendingPathComponent("window-\(stamp).png")
        let jsonURL = SnapService.snapsDir.appendingPathComponent("window-\(stamp).json")
        let w = office.window
        var info: [String: Any] = [
            "at": ISO8601DateFormatter().string(from: Date()),
            "app": "\(Config.version) (\(Config.build))",
            "window": ["visible": w.isVisible, "key": w.isKeyWindow, "miniaturized": w.isMiniaturized,
                       "width": Int(w.frame.width), "height": Int(w.frame.height)],
            "page": ["path": office.webView.url.map { $0.scheme == "about" ? "about:blank" : $0.path } ?? "", // без адреса с токеном
                     "placeholder": office.placeholderShown, "loaded": office.everLoaded],
            "server": server?.statusText ?? "",
            "screenMode": tray.screenMode,
            "tray": tray.renderedMenu(),
        ]
        let cfg = WKSnapshotConfiguration()
        office.webView.takeSnapshot(with: cfg) { image, error in
            var png: String? = nil
            if let img = image, let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
               let data = rep.representation(using: .png, properties: [:]) {
                do {
                    try data.write(to: pngURL, options: .atomic)
                    try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: pngURL.path)
                    png = pngURL.lastPathComponent
                    info["png"] = ["file": png!, "width": rep.pixelsWide, "height": rep.pixelsHigh]
                } catch { info["pngError"] = error.localizedDescription }
            } else {
                info["pngError"] = error?.localizedDescription ?? "снимок пуст (окно скрыто?)"
            }
            if let d = try? JSONSerialization.data(withJSONObject: info, options: [.prettyPrinted, .sortedKeys]) {
                try? d.write(to: jsonURL, options: .atomic)
                try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: jsonURL.path)
            }
            let result: [String: Any] = ["at": info["at"]!, "png": png.map { "qa/snaps/" + $0 } as Any,
                                         "json": "qa/snaps/" + jsonURL.lastPathComponent, "error": info["pngError"] as Any]
            try? fm.createDirectory(at: SnapService.debugDir, withIntermediateDirectories: true)
            if let d = try? JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys]) {
                try? d.write(to: SnapService.resultFile, options: .atomic)
            }
            Log.info("снимок для QA: \(png ?? "без PNG") + \(jsonURL.lastPathComponent)")
            self.busy = false
        }
    }

    /// `OfficeAgents --snap [show]`: положить запрос и дождаться ответа запущенного приложения (до 15 с).
    static func requestFromCLI(show: Bool) -> Int32 {
        let running = NSRunningApplication.runningApplications(withBundleIdentifier: Config.bundleId).filter { $0.processIdentifier != getpid() }
        if running.isEmpty { print("«Офис» не запущен — снимать нечего"); return 1 }
        let fm = FileManager.default
        try? fm.createDirectory(at: debugDir, withIntermediateDirectories: true)
        try? fm.removeItem(at: resultFile)
        let t0 = Date()
        do { try (show ? "show\n" : "snap\n").write(to: requestFile, atomically: true, encoding: .utf8) }
        catch { print("не записан запрос: \(error.localizedDescription)"); return 1 }
        while Date().timeIntervalSince(t0) < 15 {
            if let d = try? Data(contentsOf: resultFile), let s = String(data: d, encoding: .utf8) {
                print(s)
                return s.contains("\"png\" : null") ? 1 : 0
            }
            usleep(200_000)
        }
        try? fm.removeItem(at: requestFile)
        print("ответа нет за 15 с (приложение с другой папкой офиса? задайте тот же OFFICE_DIR)")
        return 1
    }
}

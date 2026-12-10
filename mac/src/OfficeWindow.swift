// Окно с 3D-офисом: WKWebView на http://127.0.0.1:<порт>/. Закрытие окна прячет его; уйти со страницы офиса нельзя.
import AppKit
import WebKit

final class OfficeWindowController: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    let window: NSWindow
    let webView: WKWebView
    let port: Int
    private let token: String
    private(set) var placeholderShown = false
    private(set) var everLoaded = false
    private var retryWork: DispatchWorkItem?
    var serverReady = false { didSet { if serverReady && !oldValue && window.isVisible && !everLoaded { load() } } }

    init(port: Int, token: String) {
        self.port = port
        self.token = token
        let cfg = WKWebViewConfiguration()
        let ucc = WKUserContentController()
        // Токен — только странице офиса (проверка origin в самом скрипте), до её кода; не перезаписывается.
        let js = """
        (function(){
          if (location.origin !== "http://127.0.0.1:\(port)") return;
          Object.defineProperty(window, "__OFFICE_TOKEN", { value: "\(token)", writable: false, configurable: false, enumerable: false });
          Object.defineProperty(window, "__OFFICE_SHELL", { value: Object.freeze({ app: "office-agents", version: "\(Config.version)", build: "\(Config.build)", port: \(port) }), writable: false, configurable: false });
        })();
        """
        ucc.addUserScript(WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        cfg.userContentController = ucc
        cfg.preferences.javaScriptCanOpenWindowsAutomatically = false
        cfg.mediaTypesRequiringUserActionForPlayback = .all
        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 1280, height: 800), configuration: cfg)
        webView.allowsBackForwardNavigationGestures = false
        webView.allowsMagnification = false

        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 800),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: true)
        window.title = Config.appName
        window.minSize = NSSize(width: 800, height: 500)
        window.isReleasedWhenClosed = false
        window.tabbingMode = .disallowed
        window.contentView = webView
        window.center()
        window.setFrameAutosaveName("OfficeMainWindow")
        super.init()
        window.delegate = self
        webView.navigationDelegate = self
        webView.uiDelegate = self
        ucc.add(self, name: "office")
    }

    var isVisibleAndKey: Bool { window.isVisible && window.isKeyWindow && NSApp.isActive }

    func show() {
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        if !everLoaded || placeholderShown { load() }
    }

    func hide() { window.orderOut(nil) }

    /// ⌥⌘O: окно впереди — спрятать; спрятано или позади — показать.
    func toggle() { if isVisibleAndKey { hide() } else { show() } }

    func load() {
        retryWork?.cancel()
        guard serverReady else { showPlaceholder("Офис запускается…", "Локальный сервер ещё стартует. Страница откроется сама."); return }
        // вход страницы: сервер проверит токен, поставит cookie HttpOnly и уберёт токен из адреса
        var c = URLComponents(string: "http://127.0.0.1:\(port)/")!
        c.queryItems = [URLQueryItem(name: "t", value: token)]
        webView.load(URLRequest(url: c.url!, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10))
    }

    func reload() { load() }

    private func showPlaceholder(_ title: String, _ detail: String, retryIn: Double? = 2) {
        placeholderShown = true
        let html = """
        <!doctype html><html lang="ru"><head><meta charset="utf-8"><style>
        :root{color-scheme:light dark} body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;
        font:15px -apple-system,system-ui,sans-serif;background:#16181d;color:#d9dde4}
        @media (prefers-color-scheme: light){body{background:#f3f4f6;color:#1f2328}}
        .b{max-width:520px;padding:24px;text-align:center} h1{font-size:20px;font-weight:600;margin:0 0 10px} p{opacity:.75;line-height:1.5;margin:0}
        </style></head><body><div class="b"><h1>\(esc(title))</h1><p>\(esc(detail))</p></div></body></html>
        """
        webView.loadHTMLString(html, baseURL: nil)
        retryWork?.cancel()
        if let r = retryIn {
            let w = DispatchWorkItem { [weak self] in
                guard let self = self, self.window.isVisible, self.placeholderShown else { return } // спрятано — не крутим попытки
                self.load()
            }
            retryWork = w
            DispatchQueue.main.asyncAfter(deadline: .now() + r, execute: w)
        }
    }

    private func esc(_ s: String) -> String {
        s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;")
    }

    private func isOffice(_ url: URL?) -> Bool {
        guard let u = url else { return false }
        return u.scheme == "http" && u.host == "127.0.0.1" && u.port == port
    }

    // MARK: NSWindowDelegate

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        hide() // закрытие прячет окно; приложение остаётся в строке меню
        return false
    }

    // MARK: WKNavigationDelegate

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
        if isOffice(url) || url.scheme == "about" { decisionHandler(.allow); return }
        if url.scheme == "claude" {
            // страница может открыть чат агента обычной ссылкой — только проверенный id
            if let id = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "session" })?.value,
               url.host == "code", url.path == "/continue", ChatLink.isValid(id) {
                ChatLink.open(id)
            } else { Log.error("страница: отклонена ссылка claude:// с неверным id") }
            decisionHandler(.cancel); return
        }
        if (url.scheme == "https" || url.scheme == "http") && navigationAction.navigationType == .linkActivated
            && navigationAction.targetFrame?.isMainFrame != false {
            NSWorkspace.shared.open(url) // внешние ссылки — в обычном браузере, токен туда не попадает
        }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if navigationResponse.isForMainFrame, let http = navigationResponse.response as? HTTPURLResponse, isOffice(http.url) {
            if http.statusCode == 404 && (http.url?.path == "/" || http.url?.path == "/index.html") {
                decisionHandler(.cancel)
                DispatchQueue.main.async {
                    self.showPlaceholder("Страница 3D-офиса ещё не собрана",
                                         "Нет web/index.html. Значок в строке меню, ⌥⌘O и уведомления уже работают.", retryIn: 15)
                }
                return
            }
            if http.statusCode == 401 {
                decisionHandler(.cancel)
                Log.error("страница: сервер ответил 401 на вход — токен не принят")
                DispatchQueue.main.async { self.showPlaceholder("Нет доступа к серверу офиса", "Токен не принят. Перезапустите приложение.", retryIn: nil) }
                return
            }
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if isOffice(webView.url) { everLoaded = true; placeholderShown = false }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let e = error as NSError
        if e.domain == "WebKitErrorDomain" && e.code == 102 { return } // отменили сами (заглушка вместо 404/401)
        if e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled { return }
        showPlaceholder("Офис запускается…", "Сервер пока не отвечает. Повтор через пару секунд.")
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        Log.error("процесс страницы упал — перезагружаю")
        everLoaded = false
        if window.isVisible { load() }
    }

    // MARK: WKUIDelegate — новые окна не открываем

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let u = navigationAction.request.url, u.scheme == "https" || u.scheme == "http", !isOffice(u) { NSWorkspace.shared.open(u) }
        return nil
    }

    // MARK: мост страницы: window.webkit.messageHandlers.office.postMessage({type:'openChat', args:{hostSessionId}})

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, origin.protocol == "http", origin.host == "127.0.0.1", origin.port == port else {
            Log.error("мост страницы: сообщение не от страницы офиса — отклонено"); return
        }
        guard let body = message.body as? [String: Any], let action = TrayAction(json: body) else {
            Log.error("мост страницы: неизвестное сообщение"); return
        }
        switch action {
        case .openChat(let id): ChatLink.open(id)
        default: Log.error("мост страницы: поддерживается только openChat (остальное — POST /action с токеном)")
        }
    }
}

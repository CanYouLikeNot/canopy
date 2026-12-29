import Cocoa
import Darwin
import WebKit

private let installScript = #"""
  (() => {
    const handlers = new Set()
    const send = window.webkit.messageHandlers.canopy
    const run = (op,data={}) => send.postMessage({op,data:JSON.parse(JSON.stringify(data))}).then(JSON.parse)
    Object.defineProperty(window,'canopy',{value:Object.freeze({
      run,
      receive(fn) { handlers.add(fn); return ()=>handlers.delete(fn) }
    })})
    Object.defineProperty(window,'canopyReceive',{value:(event,value)=>{
      for (const fn of handlers) fn(event,value)
    }})
    document.addEventListener('mousedown',event=>{
      if(!event.isTrusted || event.button !== 0 || !event.target.closest('.window-drag,.toolbar'))return
      if(!event.target.closest('button,input,a,select,textarea,[role=button],[draggable=true]')) {
        run('dragWindow').catch(()=>{})
      }
    },true)
  })()
  """#

final class MacWindow: NSWindow {
  private var down: NSEvent?
  override func sendEvent(_ event: NSEvent) {
    if event.type == .leftMouseDown { down = event }
    if event.type == .leftMouseUp { down = nil }
    super.sendEvent(event)
  }
  func drag() {
    if let e = down, e.locationInWindow.y >= frame.height - 58 {
      down = nil
      if e.clickCount == 2 { performZoom(nil) } else { performDrag(with: e) }
    }
  }
}

@main
final class Canopy: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate,
  WKScriptMessageHandlerWithReply
{
  static func main() {
    umask(0o077)
    signal(SIGPIPE, SIG_IGN)
    let app = NSApplication.shared
    let delegate = Canopy()
    app.setActivationPolicy(.regular)
    app.delegate = delegate
    withExtendedLifetime(delegate) { app.run() }
  }
  #if !CANOPY_TEST
    let appUpdates = AppUpdates()
  #endif
  let bridge = Bridge()
  let resourceQueue = DispatchQueue(label: "uk.canopy.resources", qos: .utility)
  var resourcePending = false
  var reviewingProcess = false
  private(set) var window: MacWindow!
  private(set) var web: WKWebView!
  private let site = Bundle.main.resourceURL!.appendingPathComponent("UI/index.html")
    .standardizedFileURL
  private var catalogue: CatalogueObserver?
  private var pending: String?
  private var ready = false
  private var driveChange: DispatchWorkItem?
  private var crashes = 0

  func applicationDidFinishLaunching(_ notification: Notification) {
    menus()
    bridge.present = { [weak self] in self?.present($0, $1, $2) }
    bridge.onEvent = { [weak self] in self?.notify($0, $1) }
    bridge.onWorkspace = { [weak self] path in
      guard let self, self.catalogue?.path != path else { return }
      self.catalogue = CatalogueObserver(path: path) { [weak self] in self?.notify("catalogue") }
    }
    do { try bridge.start() } catch {
      failure(error.localizedDescription)
      return
    }
    let conf = WKWebViewConfiguration()
    conf.preferences.javaScriptCanOpenWindowsAutomatically = false
    conf.defaultWebpagePreferences.allowsContentJavaScript = true
    conf.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "canopy")
    conf.userContentController.addUserScript(
      WKUserScript(source: installScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    #if CANOPY_TEST
      conf.websiteDataStore = .nonPersistent()
    #endif
    let available = NSScreen.main?.visibleFrame.size ?? NSSize(width: 1490, height: 951)
    let rect = NSRect(
      x: 0, y: 0, width: min(1490, available.width), height: min(951, available.height))
    window = MacWindow(
      contentRect: rect,
      styleMask: [.titled, .closable, .resizable, .miniaturizable, .fullSizeContentView],
      backing: .buffered, defer: false)
    window.title = "Canopy 2.2"
    window.titleVisibility = .hidden
    window.titlebarAppearsTransparent = true
    window.isReleasedWhenClosed = false
    window.minSize = NSSize(width: 870, height: 585)
    window.isMovableByWindowBackground = false
    window.delegate = self
    window.center()
    #if !CANOPY_TEST
      window.setFrameAutosaveName("Canopy")
    #endif
    web = WKWebView(frame: rect, configuration: conf)
    web.navigationDelegate = self
    web.allowsBackForwardNavigationGestures = false
    web.allowsMagnification = false
    web.underPageBackgroundColor = .windowBackgroundColor
    window.contentView = web
    watchDrives()
    #if !CANOPY_TEST
      appUpdates.start { [weak self] in
        guard let self, let window = self.window else { return false }
        return self.ready && !self.bridge.busy && !self.reviewingProcess
          && window.attachedSheet == nil && self.catalogue?.idleForUpdate == true
      }
    #endif
    load()
  }
  private func load() {
    ready = false
    web.loadFileURL(site, allowingReadAccessTo: site.deletingLastPathComponent())
  }
  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    let allowed =
      action.targetFrame?.isMainFrame == true && action.request.url?.standardizedFileURL == site
    decisionHandler(allowed ? .allow : .cancel)
  }
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    front()
    #if CANOPY_TEST
      IsolatedTest.run(in: self)
    #endif
  }
  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    failure(error.localizedDescription)
  }
  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    failure(error.localizedDescription)
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    crashes += 1
    if crashes > 2 { failure("The window could not load. Please reopen Canopy.") } else { load() }
  }
  func userContentController(
    _ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
    replyHandler: @escaping Response
  ) {
    guard message.frameInfo.isMainFrame, message.webView === web,
      web.url?.standardizedFileURL == site,
      message.frameInfo.request.url?.standardizedFileURL == site,
      let input = message.body as? Record, let op = input["op"] as? String,
      let data = input["data"],
      JSONSerialization.isValidJSONObject(input)
    else {
      replyHandler(nil, "Canopy rejected a request from outside its main window.")
      return
    }
    switch op {
    case "ready":
      ready = true
      let payload: Record = [
        "version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
          ?? "2.2",
        "notifications": true, "url": pending as Any? ?? NSNull(),
      ]
      pending = nil
      let bytes = try? JSONSerialization.data(withJSONObject: payload)
      replyHandler(bytes.flatMap { String(data: $0, encoding: .utf8) } ?? "{}", nil)
    case "resourceSnapshot":
      #if CANOPY_TEST
        IsolatedTest.resourceReads += 1
      #endif
      readResources(data, replyHandler)
    case "resourceIcons":
      resourceIcons(data, replyHandler)
    case "reviewProcessStop":
      reviewProcess(data, replyHandler)
    case "dragWindow":
      window.drag()
      replyHandler("true", nil)
    default:
      #if CANOPY_TEST
        if op == "list_volumes" { IsolatedTest.capacityReads += 1 }
      #endif
      bridge.call(op, data: data, respond: replyHandler)
    }
  }
  func notify(_ event: String, _ value: String? = nil) {
    guard ready, let web, web.url?.standardizedFileURL == site else { return }
    web.callAsyncJavaScript(
      "window.canopyReceive(event, value)",
      arguments: ["event": event, "value": value as Any? ?? NSNull()], in: nil, in: .page,
      completionHandler: nil)
  }
  private func watchDrives() {
    let center = NSWorkspace.shared.notificationCenter
    for name in [
      NSWorkspace.didMountNotification, NSWorkspace.didUnmountNotification,
      NSWorkspace.didRenameVolumeNotification, NSWorkspace.didWakeNotification,
    ] {
      center.addObserver(self, selector: #selector(drivesChanged), name: name, object: nil)
    }
  }
  @objc private func drivesChanged(_ note: Notification) {
    driveChange?.cancel()
    let next = DispatchWorkItem { [weak self] in self?.notify("mounts") }
    driveChange = next
    DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(400), execute: next)
  }
  func applicationDidBecomeActive(_ notification: Notification) {
    catalogue?.check()
    notify("activate")
  }
  private func front() {
    guard let window else { return }
    if window.isMiniaturized { window.deminiaturize(nil) }
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
  }
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool
  {
    front()
    return true
  }
  func application(_ application: NSApplication, open urls: [URL]) {
    for url in urls {
      let text = url.absoluteString
      if text.range(
        of:
          #"^canopy://(?:(?:scan|plan)/[a-f0-9-]{36}/[1-9][0-9]{0,12}|resources(?:/[1-9][0-9]{0,8}-[0-9]{12,17}-(?:[a-f0-9]{32}|limited)(?:/(?:terminate|kill))?)?)$"#,
        options: .regularExpression
      ) == nil {
        continue
      }
      if ready { notify("open", text) } else { pending = text }
      front()
    }
  }
  func windowDidChangeOcclusionState(_ notification: Notification) {
    guard let window else { return }
    notify("resourceVisibility", window.occlusionState.contains(.visible) ? "visible" : "hidden")
  }
  func windowShouldClose(_ sender: NSWindow) -> Bool {
    if reviewingProcess || bridge.busy || window?.attachedSheet != nil {
      notify("busy", "Finish the current operation before closing Canopy.")
      return false
    }
    return true
  }
  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    guard let window else { return .terminateNow }
    return windowShouldClose(window) ? .terminateNow : .terminateCancel
  }
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
  func applicationWillTerminate(_ notification: Notification) {
    NSWorkspace.shared.notificationCenter.removeObserver(self)
    driveChange?.cancel()
    catalogue = nil
    bridge.finish()
  }
  func failure(_ reason: String) {
    #if CANOPY_TEST
      IsolatedTest.fail(reason)
    #else
      let box = NSAlert()
      box.messageText = "Canopy could not open"
      box.informativeText = reason
      box.runModal()
      NSApp.terminate(nil)
    #endif
  }
}

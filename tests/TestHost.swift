// Linked only by the local verification target, never the distributed app.
#if CANOPY_TEST
  import Cocoa
  import WebKit

  enum IsolatedTest {
    static var running = false
    static var resourceReads = 0
    static var capacityReads = 0
    static func workspace() throws -> String {
      let dir = URL(fileURLWithPath: ProcessInfo.processInfo.environment["CANOPY_HOME"] ?? "/")
        .resolvingSymlinksInPath()
      let root = dir.deletingLastPathComponent()
      let tmp = FileManager.default.temporaryDirectory.resolvingSymlinksInPath()
      guard dir.lastPathComponent == "data", root.lastPathComponent.hasPrefix("canopy-"),
        root.deletingLastPathComponent().path == tmp.path,
        try String(contentsOf: root.appendingPathComponent("test-only"), encoding: .utf8)
          == "private fixture\n"
      else { throw NSError(domain: "Private fixture required", code: 100) }
      return dir.path
    }
    static func write(_ object: Record) {
      do {
        var bytes = try JSONSerialization.data(withJSONObject: object)
        bytes.append(10)
        try FileHandle.standardOutput.write(contentsOf: bytes)
      } catch { exit(10) }
    }
    static func fail(_ reason: String) {
      write(["error": reason])
      exit(1)
    }
    static func run(in app: Canopy) {
      guard !running else {
        fail("Unexpected reload")
        return
      }
      running = true
      write(["ready": true])
      DispatchQueue.global().async {
        while let line = readLine() {
          guard let request = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? Record,
            let id = request["id"] as? Int
          else { continue }
          DispatchQueue.main.async {
            func reply(_ result: Any) { write(["id": id, "value": result]) }
            func reject(_ reason: String) { write(["id": id, "error": reason]) }
            if let code = request["js"] as? String {
              app.web.callAsyncJavaScript(
                "return await (" + code + ")", arguments: [:], in: nil, in: .page
              ) { answer in
                switch answer {
                case .success(let value): reply(value)
                case .failure(let error): reject(String(describing: error as NSError))
                }
              }
            } else if let name = request["snapshot"] as? String {
              guard let data = try? workspace(), !name.contains("/"), name.hasSuffix(".png") else {
                reject("Bad output")
                return
              }
              let dir = URL(fileURLWithPath: data).deletingLastPathComponent()
              app.web.takeSnapshot(with: nil) { image, error in
                guard let image, let tiff = image.tiffRepresentation,
                  let bmp = NSBitmapImageRep(data: tiff),
                  let bytes = bmp.representation(using: .png, properties: [:])
                else {
                  reject(error?.localizedDescription ?? "Missing image")
                  return
                }
                do {
                  try bytes.write(
                    to: dir.appendingPathComponent(name), options: .withoutOverwriting)
                  reply(true)
                } catch { reject(error.localizedDescription) }
              }
            } else if let size = request["size"] as? [Int], size.count == 2 {
              app.window.setContentSize(NSSize(width: size[0], height: size[1]))
              reply(true)
            } else if let event = request["event"] as? String {
              app.notify(event, request["value"] as? String)
              reply(true)
            } else if let title = request["menu"] as? String {
              for parent in NSApp.mainMenu?.items ?? [] {
                if let menu = parent.submenu, let item = menu.item(withTitle: title) {
                  menu.performActionForItem(at: menu.index(of: item))
                  reply(true)
                  return
                }
              }
              reject("Menu item missing")
            } else if request["sheet"] != nil {
              guard let sheet = app.window.attachedSheet else {
                reply(false)
                return
              }
              if request["sheet"] as? String == "audit" {
                var buttons: [String] = []
                var text: [String] = []
                func visit(_ view: NSView) {
                  if let b = view as? NSButton { buttons.append(b.title) }
                  if let item = view as? NSTextField { text.append(item.stringValue) }
                  if let item = view as? NSTextView { text.append(item.string) }
                  for child in view.subviews { visit(child) }
                }
                if let contents = sheet.contentView { visit(contents) }
                reply([
                  "default": sheet.defaultButtonCell?.title ?? "", "buttons": buttons,
                  "detail": text.joined(separator: "\n"),
                ])
                return
              }
              if request["sheet"] as? String == "cancel" {
                if let panel = sheet as? NSSavePanel {
                  panel.cancel(nil)
                } else {
                  app.window.endSheet(sheet, returnCode: .alertFirstButtonReturn)
                }
              }
              reply(true)
            } else if request["capacityReads"] != nil {
              reply(capacityReads)
            } else if request["resourceReads"] != nil {
              reply(resourceReads)
            } else if request["hideWindow"] != nil {
              NSApp.hide(nil)
              reply(true)
            } else if request["hidden"] != nil {
              reply(NSApp.isHidden && !app.window.occlusionState.contains(.visible))
            } else if request["foreground"] != nil {
              reply(
                app.window.isKeyWindow && NSApp.isActive && app.window.isVisible
                  && app.window.attachedSheet == nil)
            } else if request["active"] != nil {
              if NSApp.isHidden { NSApp.unhide(nil) }
              app.window.makeKeyAndOrderFront(nil)
              NSApplication.shared.activate(ignoringOtherApps: true)
              reply(true)
            } else {
              reject("Unsupported test command")
            }
          }
        }
        DispatchQueue.main.async { NSApplication.shared.terminate(nil) }
      }
    }
  }
#endif

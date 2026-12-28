import Cocoa
import UniformTypeIdentifiers

extension Canopy {
  func present(_ kind: String, _ options: Record, _ complete: @escaping Response) {
    guard let window else {
      complete(nil, "Reopen the Canopy window.")
      return
    }
    switch kind {
    case "theme":
      let style = options["value"] as? String
      NSApp.appearance =
        style == "dark"
        ? NSAppearance(named: .darkAqua) : style == "light" ? NSAppearance(named: .aqua) : nil
      complete(true, nil)
    case "copy":
      guard let text = options["text"] as? String else {
        complete(nil, "Missing path.")
        return
      }
      NSPasteboard.general.clearContents()
      complete(NSPasteboard.general.setString(text, forType: .string), nil)
    case "reveal":
      guard let path = options["path"] as? String else {
        complete(nil, "Missing path.")
        return
      }
      NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
      complete(true, nil)
    case "privacy":
      let settings = URL(
        string: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")!
      complete(NSWorkspace.shared.open(settings), nil)
    case "folder":
      let selector = NSOpenPanel()
      selector.title = options["title"] as? String ?? "Choose a folder"
      selector.canChooseFiles = false
      selector.canChooseDirectories = true
      selector.allowsMultipleSelection = false
      selector.canCreateDirectories = false
      selector.beginSheetModal(for: window) { answer in
        complete(["filePaths": answer == .OK ? selector.urls.map(\.path) : []], nil)
      }
    case "save":
      let selector = NSSavePanel()
      selector.title = "Export Canopy report"
      if let dest = options["defaultPath"] as? String {
        let url = URL(fileURLWithPath: dest)
        selector.directoryURL = url.deletingLastPathComponent()
        selector.nameFieldStringValue = url.lastPathComponent
        if let type = UTType(filenameExtension: url.pathExtension) {
          selector.allowedContentTypes = [type]
        }
      }
      selector.beginSheetModal(for: window) { answer in
        if answer == .OK, let url = selector.url {
          complete(["filePath": url.path, "canceled": false], nil)
        } else {
          complete(["canceled": true], nil)
        }
      }
    case "confirm":
      guard window.isKeyWindow, NSApp.isActive, window.isVisible, window.attachedSheet == nil,
        let title = options["message"] as? String, let text = options["detail"] as? String,
        let labels = options["buttons"] as? [String], labels.count == 2, labels.first == "Cancel"
      else {
        complete(nil, "Return to Canopy to confirm the exact paths.")
        return
      }
      let alert = NSAlert()
      alert.alertStyle = .warning
      alert.messageText = title
      if text.count < 350 && text.filter({ $0 == "\n" }).count < 7 {
        alert.informativeText = text
      } else {
        // Preserve every path, including long selections. Native alerts
        // otherwise truncate their informative text on smaller screens.
        alert.informativeText = "Check every entry below before continuing."
        let scroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: 470, height: 215))
        scroll.hasVerticalScroller = true
        scroll.borderType = .bezelBorder
        let view = NSTextView(frame: scroll.contentView.bounds)
        view.minSize = NSSize(width: 0, height: scroll.contentSize.height)
        view.maxSize = NSSize(
          width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
        view.isVerticallyResizable = true
        view.isHorizontallyResizable = false
        view.autoresizingMask = [.width]
        view.textContainer?.widthTracksTextView = true
        view.textContainer?.containerSize = NSSize(
          width: scroll.contentSize.width, height: CGFloat.greatestFiniteMagnitude)
        view.isEditable = false
        view.isSelectable = true
        view.isRichText = false
        view.font = NSFont.monospacedSystemFont(ofSize: 12, weight: .regular)
        view.string = text
        view.textContainerInset = NSSize(width: 6, height: 7)
        scroll.documentView = view
        alert.accessoryView = scroll
      }
      let cancel = alert.addButton(withTitle: "Cancel")
      let approve = alert.addButton(withTitle: labels[1])
      cancel.keyEquivalent = "\u{1b}"
      alert.window.defaultButtonCell = cancel.cell as? NSButtonCell
      approve.keyEquivalent = ""
      approve.hasDestructiveAction = true
      alert.beginSheetModal(for: window) { [weak window] answer in
        let accepted = answer == .alertSecondButtonReturn && window?.isVisible == true
        complete(["response": accepted ? 1 : 0], nil)
      }
    default: complete(nil, "Unsupported Mac action.")
    }
  }
}

import Cocoa
import WebKit

extension Canopy {
  func menus() {
    let bar = NSMenu()
    let shift: NSEvent.ModifierFlags = [.command, .shift]
    func group(_ title: String) -> NSMenu {
      let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
      bar.addItem(item)
      let menu = NSMenu(title: title)
      item.submenu = menu
      return menu
    }
    func command(
      _ menu: NSMenu, _ title: String, _ event: String, _ key: String,
      _ mods: NSEvent.ModifierFlags = .command
    ) {
      let item = menu.addItem(withTitle: title, action: #selector(action(_:)), keyEquivalent: key)
      item.representedObject = event
      item.target = self
      item.keyEquivalentModifierMask = mods
    }
    func system(
      _ menu: NSMenu, _ title: String, _ selector: String, _ key: String = "",
      _ mods: NSEvent.ModifierFlags = .command
    ) {
      let item = menu.addItem(
        withTitle: title, action: NSSelectorFromString(selector), keyEquivalent: key)
      item.keyEquivalentModifierMask = mods
    }
    let main = group("Canopy")
    system(main, "About Canopy", "orderFrontStandardAboutPanel:")
    #if !CANOPY_TEST
      appUpdates.addMenu(to: main)
    #endif
    main.addItem(.separator())
    command(main, "Settings…", "settings", ",")
    main.addItem(.separator())
    system(main, "Hide Canopy", "hide:", "h")
    system(main, "Hide Others", "hideOtherApplications:", "h", [.command, .option])
    system(main, "Show All", "unhideAllApplications:")
    main.addItem(.separator())
    system(main, "Quit Canopy", "terminate:", "q")
    let file = group("File")
    command(file, "Scan Folder…", "scanFolder", "o")
    command(file, "Scan Drives…", "scanDrives", "o", shift)
    command(file, "Rescan", "rescan", "r")
    command(file, "Refresh Drives", "refresh", "r", shift)
    file.addItem(.separator())
    command(file, "Export Report…", "export", "e")
    command(file, "Show in Finder", "reveal", "f", shift)
    command(file, "Copy Path", "copy", "c", [.command, .option])
    file.addItem(.separator())
    system(file, "Close Window", "performClose:", "w")
    let edit = group("Edit")
    system(edit, "Undo", "undo:", "z")
    system(edit, "Redo", "redo:", "z", shift)
    edit.addItem(.separator())
    system(edit, "Cut", "cut:", "x")
    system(edit, "Copy", "copy:", "c")
    system(edit, "Paste", "paste:", "v")
    system(edit, "Select All", "selectAll:", "a")
    edit.addItem(.separator())
    command(edit, "Find Files and Folders…", "find", "f")
    let view = group("View")
    let pages = [
      ("All Drives", "overview"), ("Folder Tree", "tree"), ("Treemap", "map"),
      ("Largest Files", "largest"),
      ("Saved Scans", "history"), ("Storage Insights", "insights"), ("Recovery Plans", "recovery"),
      ("Resource Monitor", "resources"),
    ]
    for (i, page) in pages.enumerated() { command(view, page.0, page.1, String(i + 1)) }
    view.addItem(.separator())
    command(view, "Toggle Sidebar", "sidebar", "s", shift)
    command(view, "Show Info", "info", "i")
    view.addItem(.separator())
    command(view, "Actual Size", "resetZoom", "0")
    command(view, "Zoom In", "zoomIn", "=")
    command(view, "Zoom Out", "zoomOut", "-")
    system(view, "Enter Full Screen", "toggleFullScreen:", "f", [.command, .control])
    let go = group("Go")
    command(go, "Back", "back", "[")
    command(go, "Forward", "forward", "]")
    command(go, "Enclosing Folder", "up", String(UnicodeScalar(NSUpArrowFunctionKey)!))
    let win = group("Window")
    system(win, "Minimise", "performMiniaturize:", "m")
    system(win, "Zoom", "performZoom:")
    win.addItem(.separator())
    system(win, "Bring All to Front", "arrangeInFront:")
    NSApp.windowsMenu = win
    let help = group("Help")
    command(help, "Using Canopy", "help", "/", shift)
    NSApp.helpMenu = help
    NSApp.mainMenu = bar
  }
  @objc private func action(_ item: NSMenuItem) {
    guard let event = item.representedObject as? String else { return }
    switch event {
    case "resetZoom": web.pageZoom = 1
    case "zoomIn": web.pageZoom = min(1.75, web.pageZoom + 0.1)
    case "zoomOut": web.pageZoom = max(0.7, web.pageZoom - 0.1)
    default: notify(event)
    }
  }
}

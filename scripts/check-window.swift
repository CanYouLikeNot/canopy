import ApplicationServices
// Verify only Canopy's installed windows. This does not require a permission prompt.
import Cocoa

let expectedProcess: String? = {
  let args = CommandLine.arguments
  guard let i = args.firstIndex(of: "--expect-process"), i + 1 < args.count,
    let pid = Int32(args[i + 1]), pid > 1
  else { return nil }
  return "PID " + String(pid) + " ·"
}()

func attribute(_ item: AXUIElement, _ name: String) -> CFTypeRef? {
  var result: CFTypeRef?
  return AXUIElementCopyAttributeValue(item, name as CFString, &result) == .success ? result : nil
}
func inspect(
  _ item: AXUIElement, _ depth: Int, _ flags: inout Set<String>, _ remaining: inout Int,
  _ reviewText: inout String
) {
  if depth > 35 || remaining <= 0 { return }
  remaining -= 1
  let role = attribute(item, "AXRole") as? String ?? ""
  if ["AXSheet", "AXDialog"].contains(role) { flags.insert("dialogue") }
  if role == "AXTextArea"
    && ((attribute(item, "AXFocused") as? Bool == true)
      || !(attribute(item, "AXValue") as? String ?? "").isEmpty)
  {
    flags.insert("editor")
  }
  for property in ["AXTitle", "AXDescription", "AXValue"] {
    guard let label = attribute(item, property) as? String else { continue }
    if let expectedProcess, role == "AXStaticText", property == "AXValue" {
      if label.hasPrefix(expectedProcess) { flags.insert("Matched selected PID") }
      // WebKit can expose one static text element per JSX fragment. Match
      // the complete review for this PID, including the requested action.
      if flags.contains("Matched selected PID") {
        let notice = "Review requested · Terminate. No signal sent."
        let next = reviewText + label
        reviewText = notice.hasPrefix(next) ? next : (notice.hasPrefix(label) ? label : "")
        if reviewText == notice { flags.insert("Pending process review") }
      }
    }
    for text in [
      "Storage overview", "All drives", "Macintosh HD", "Users", "Largest files", "Close info",
      "Scan history", "Review & confirm", "Current capacity", "Documents", "Applications",
      "Storage insights", "Memory & activity", "Physical memory", "Process details",
      "Pause readings", "Resume readings", "Resource monitor", "Close process details",
      "Process tree", "Auto · 2s", "Auto · 5s", "Every 1s", "Every 2s", "Every 5s", "Every 10s",
    ] {
      if label.lowercased() == text.lowercased() { flags.insert(text) }
    }
  }
  if let children = attribute(item, "AXChildren") as? [AXUIElement] {
    for child in children { inspect(child, depth + 1, &flags, &remaining, &reviewText) }
  }
}
func chooseView(_ root: AXUIElement, title: String, depth: Int = 0) -> Bool {
  guard depth < 6 else { return false }
  if attribute(root, "AXRole") as? String == "AXMenuItem",
    attribute(root, "AXTitle") as? String == title
  {
    return AXUIElementPerformAction(root, kAXPressAction as CFString) == .success
  }
  for child in attribute(root, "AXChildren") as? [AXUIElement] ?? [] {
    if chooseView(child, title: title, depth: depth + 1) { return true }
  }
  return false
}
let args = CommandLine.arguments
let legacy = args.contains("--legacy")
let ids =
  legacy
  ? ["uk.canopy.diskspace", "uk.canopy.diskspace.v2", "uk.canopy.diskspace.v21"]
  : ["uk.canopy.diskspace.v22"]
let terminate = args.contains("--quit")
let ax = AXIsProcessTrusted()
let visible =
  CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID)
  as? [[String: Any]] ?? []
var windows = 0
for identity in ids {
  for app in NSRunningApplication.runningApplications(withBundleIdentifier: identity) {
    let pid = app.processIdentifier
    guard let path = app.bundleURL?.path, path.hasPrefix(NSHomeDirectory() + "/Applications/Canopy")
    else { continue }
    let current = visible.filter {
      ($0[kCGWindowOwnerPID as String] as? Int32) == pid
        && ($0[kCGWindowLayer as String] as? Int) == 0
    }
    print("Canopy", identity, pid, "ready", app.isFinishedLaunching, "installed", path)
    for win in current {
      let dim = win[kCGWindowBounds as String] as? [String: CGFloat] ?? [:]
      let width = dim["Width"] ?? 0
      let height = dim["Height"] ?? 0
      if width > 600 && height > 400 {
        print(
          "Window", win[kCGWindowNumber as String] as? Int ?? -1, "size", Int(width), Int(height),
          "visible", win[kCGWindowIsOnscreen as String] as? Bool ?? false)
        windows += 1
      }
    }
    if ax {
      let element = AXUIElementCreateApplication(pid)
      var flags = Set<String>()
      var left = 3500
      var reviewText = ""
      if let main = attribute(element, "AXMainWindow") {
        inspect(main as! AXUIElement, 0, &flags, &left, &reviewText)
      } else if let first = (attribute(element, "AXWindows") as? [AXUIElement])?.first {
        inspect(first, 0, &flags, &left, &reviewText)
      }
      print("Accessible controls", flags.sorted())
      if !legacy && (args.contains("--overview") || args.contains("--resources"))
        && !flags.contains("dialogue")
        && !flags.contains("editor"),
        let bar = attribute(element, "AXMenuBar")
      {
        let title = args.contains("--overview") ? "All Drives" : "Resource Monitor"
        print(title, "selected", chooseView(bar as! AXUIElement, title: title))
      }
      if terminate && flags.contains("Storage overview") && !flags.contains("dialogue")
        && !flags.contains("Close info") && !flags.contains("editor")
      {
        print("Quit requested", app.terminate())
      }
    }
  }
}
if windows == 0 { exit(1) }

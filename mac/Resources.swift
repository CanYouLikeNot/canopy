import Cocoa

extension Canopy {
  func readResources(_ input: Any, _ reply: @escaping Response) {
    let focus = (input as? Record)?["identity"] as? String ?? ""
    guard focus.utf8.count < 80 else {
      reply(nil, "Invalid process reference.")
      return
    }
    guard !resourcePending else {
      reply(nil, "Another resource sample is in progress.")
      return
    }
    resourcePending = true
    resourceQueue.async { [weak self] in
      let bytes = canopy_resource_snapshot(focus)
      let json = bytes.flatMap { String(validatingUTF8: $0) }
      free(bytes)
      DispatchQueue.main.async {
        self?.resourcePending = false
        if let json {
          reply(json, nil)
        } else {
          reply(nil, "macOS could not read the live counters. Try refreshing.")
        }
      }
    }
  }

  // Only images already exposed for running apps. No web-supplied file paths.
  func resourceIcons(_ input: Any, _ reply: @escaping Response) {
    guard let ids = input as? [Int32], ids.count <= 32, ids.allSatisfy({ $0 > 1 }) else {
      reply(nil, "Invalid process list.")
      return
    }
    var images: [String: String] = [:]
    let pids = Set(ids)
    for app in NSWorkspace.shared.runningApplications where pids.contains(app.processIdentifier) {
      guard let icon = app.icon,
        let bitmap = NSBitmapImageRep(
          bitmapDataPlanes: nil, pixelsWide: 48, pixelsHigh: 48, bitsPerSample: 8,
          samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
          bytesPerRow: 0, bitsPerPixel: 0),
        let context = NSGraphicsContext(bitmapImageRep: bitmap)
      else { continue }
      NSGraphicsContext.saveGraphicsState()
      NSGraphicsContext.current = context
      context.imageInterpolation = .high
      icon.draw(
        in: NSRect(x: 0, y: 0, width: 48, height: 48), from: .zero, operation: .copy, fraction: 1)
      context.flushGraphics()
      NSGraphicsContext.restoreGraphicsState()
      if let data = bitmap.representation(using: .png, properties: [:]), data.count < 24_576 {
        images[String(app.processIdentifier)] =
          "data:image/png;base64," + data.base64EncodedString()
      }
    }
    let bytes = try? JSONSerialization.data(withJSONObject: images)
    reply(bytes.flatMap { String(data: $0, encoding: .utf8) } ?? "{}", nil)
  }

  func reviewProcess(_ input: Any, _ reply: @escaping Response) {
    guard let data = input as? Record, data.count == 2,
      let key = data["identity"] as? String, key.utf8.count < 80,
      key.range(of: #"^[1-9][0-9]{0,8}-[0-9]{12,17}-[a-f0-9]{32}$"#, options: .regularExpression)
        != nil,
      let pid = Int32(key.split(separator: "-")[0]), pid > 1,
      let mode = data["mode"] as? String, mode == "terminate" || mode == "kill"
    else {
      reply(nil, "Select one current process to review.")
      return
    }
    guard !reviewingProcess, window.attachedSheet == nil else {
      reply(nil, "Finish the current review first.")
      return
    }
    guard window.isKeyWindow, NSApp.isActive, window.isVisible else {
      reply(nil, "Return to the Canopy window to review this process.")
      return
    }
    let force = mode == "kill"
    guard let handle = canopy_prepare_stop(pid, key, force ? 1 : 0) else {
      reply(nil, "The process changed, exited or is protected by macOS. No signal was sent.")
      return
    }
    guard let bytes = canopy_stop_path(handle), let path = String(validatingUTF8: bytes),
      !path.unicodeScalars.contains(where: {
        CharacterSet.controlCharacters.contains($0) || CharacterSet.newlines.contains($0)
          || (0x202a...0x202e).contains($0.value) || (0x2066...0x2069).contains($0.value)
      })
    else {
      canopy_discard_stop(handle)
      reply(nil, "The executable could not be displayed safely.")
      return
    }
    let executable = URL(fileURLWithPath: path).lastPathComponent
    let title = force ? "Force Kill" : "Terminate"
    let description =
      force
      ? "SIGKILL ends this process immediately. It cannot save work or clean up."
      : "SIGTERM asks this process to exit. It may ignore the request. Canopy will never escalate automatically."
    let detail =
      "PID \(pid) · Your account\n\(path)\n\n\(description)\nUnsaved work may be lost. Other apps may be affected. A managed service can restart."
    reviewingProcess = true
    present(
      "confirm",
      [
        "message": "\(title) “\(executable)”?", "detail": detail, "buttons": ["Cancel", title],
      ]
    ) { [weak self] value, error in
      guard let self else {
        canopy_discard_stop(handle)
        return
      }
      let finish: Response = { output, error in
        canopy_discard_stop(handle)
        self.reviewingProcess = false
        reply(output, error)
      }
      guard error == nil, let record = value as? Record, record["response"] as? Int == 1,
        self.window.isVisible, !self.window.isMiniaturized, NSApp.isActive
      else {
        finish(#"{"sent":false,"outcome":"cancelled"}"#, error)
        return
      }
      let result = canopy_submit_stop(handle)
      guard result == 0 else {
        let reason =
          result == ETIMEDOUT
          ? "Confirmation expired."
          : result == ESRCH
            ? "The selected process changed or exited." : "macOS declined the request."
        finish(nil, reason + " No signal was sent.")
        return
      }
      // Give SIGTERM time to work. Never retry, even if it was ignored.
      func observe(_ left: Int) {
        let ended = canopy_original_ended(handle)
        if ended == 1 {
          finish(#"{"sent":true,"outcome":"exited"}"#, nil)
        } else if left == 0 {
          finish(
            ended == 0
              ? #"{"sent":true,"outcome":"running"}"# : #"{"sent":true,"outcome":"unconfirmed"}"#,
            nil)
        } else {
          DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(180)) { observe(left - 1) }
        }
      }
      observe(10)
    }
  }
}

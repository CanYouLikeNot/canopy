import Foundation
import WebKit

typealias Record = [String: Any]
typealias Response = (Any?, String?) -> Void

// Communication is confined to anonymous pipes. No server, socket or custom
// network scheme. A fresh process starts on demand after a quiet period.
final class Bridge {
  var onWorkspace: ((String) -> Void)?
  var onEvent: ((String, String?) -> Void)?
  var present: ((String, Record, @escaping Response) -> Void)?
  private var requests: [Int: (String, Response)] = [:]
  private var child: Process?
  private var input: FileHandle?
  private var output: FileHandle?
  private var partial = Data()
  private var next = 0
  private let queue = DispatchQueue(label: "uk.canopy.ipc.write")
  private let guarded: Set<String> = [
    "confirmPlan", "restorePlan", "compactIndex", "releaseIndex", "export", "refresh_scan",
    "verify_duplicates", "start_scan", "control_scan", "set_live_updates", "save_cleanup_plan", "update_scan",
    "create_cleanup_plan", "cancel_cleanup_plan", "write_review", "save_search",
  ]
  private var updating = false
  var busy: Bool { updating || requests.values.contains { guarded.contains($0.0) } }

  func start() throws {
    if child != nil { return }
    let bundle = Bundle.main
    let binary = bundle.bundleURL.appendingPathComponent("Contents/Helpers/node").path
    guard FileManager.default.isExecutableFile(atPath: binary), let resources = bundle.resourceURL
    else {
      throw NSError(
        domain: "Canopy", code: 1,
        userInfo: [
          NSLocalizedDescriptionKey:
            "Canopy could not find its bundled runtime at " + binary
            + ". Reinstall Canopy from the full Mac ZIP."
        ])
    }
    let proc = Process()
    let toNode = Pipe()
    let fromNode = Pipe()
    proc.executableURL = URL(fileURLWithPath: binary)
    proc.arguments = [resources.appendingPathComponent("desktop.cjs").path]
    proc.currentDirectoryURL = resources
    let allowed = ["HOME", "TMPDIR", "USER", "LOGNAME", "LANG", "LC_ALL", "TZ"]
    var env = ProcessInfo.processInfo.environment.filter { allowed.contains($0.key) }
    env["PATH"] = "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin"
    #if CANOPY_TEST
      env["CANOPY_HOME"] = try IsolatedTest.workspace()
    #endif
    proc.environment = env
    proc.standardInput = toNode
    proc.standardOutput = fromNode
    proc.standardError = FileHandle.standardError
    let reader = fromNode.fileHandleForReading
    reader.readabilityHandler = { [weak self, weak proc] handle in
      let bytes = handle.availableData
      if bytes.isEmpty { handle.readabilityHandler = nil }
      DispatchQueue.main.async {
        guard let self, let proc, self.child === proc else { return }
        if bytes.isEmpty {
          self.finish(message: "Canopy’s data service stopped. Try the action again.")
        } else {
          self.consume(bytes)
        }
      }
    }
    do { try proc.run() } catch {
      reader.readabilityHandler = nil
      throw error
    }
    child = proc
    input = toNode.fileHandleForWriting
    output = reader
  }
  func call(_ op: String, data: Any, respond: @escaping Response) {
    do {
      try start()
      next += 1
      let bytes = try JSONSerialization.data(withJSONObject: ["id": next, "op": op, "data": data])
      requests[next] = (op, respond)
      write(bytes)
    } catch { respond(nil, error.localizedDescription) }
  }
  private func write(_ bytes: Data) {
    guard let pipe = input else { return }
    queue.async { [weak self] in
      do {
        var packet = bytes
        packet.append(10)
        try pipe.write(contentsOf: packet)
      } catch {
        DispatchQueue.main.async {
          if let self, self.input === pipe {
            self.finish(message: "Canopy lost its local data connection.")
          }
        }
      }
    }
  }
  private func consume(_ bytes: Data) {
    let oldSize = partial.endIndex
    partial.append(bytes)
    var offset = oldSize
    while let end = partial[offset...].firstIndex(of: 10) {
      let line = partial[partial.startIndex..<end]
      // Process large query results as a single UTF-8 string. Only the
      // renderer needs the rows. Avoid a second object graph in the host.
      if let divider = line.firstIndex(of: 32), let tag = line.first {
        let id = Int(String(decoding: line[(line.startIndex + 1)..<divider], as: UTF8.self)) ?? 0
        let payload = line[(divider + 1)...]
        if tag == 82, let request = requests.removeValue(forKey: id) {  // R
          request.1(String(decoding: payload, as: UTF8.self), nil)
        } else if let object = try? JSONSerialization.jsonObject(
          with: payload, options: .fragmentsAllowed)
        {
          receive(tag, id, object)
        }
      }
      partial.removeSubrange(partial.startIndex...end)
      offset = partial.startIndex
    }
    if partial.isEmpty { partial = Data() }
  }
  private func receive(_ tag: UInt8, _ id: Int, _ body: Any) {
    switch tag {
    case 87:  // Workspace is supplied by the validated local catalogue, never by a web frame.
      if let path = body as? String { onWorkspace?(path) }
    case 90:  // Idle handshake. A call sent since the timer fired wins.
      if requests.isEmpty { stopAfterPacket() }
    case 70:
      requests.removeValue(forKey: id)?.1(
        nil, body as? String ?? "Canopy could not finish this action.")
    case 69:
      if let args = body as? Record, let event = args["event"] as? String {
        if event == "liveBusy" {
          updating = (args["value"] as? String) == "1"
        } else {
          onEvent?(event, args["value"] as? String)
        }
      }
    case 68:
      guard let args = body as? Record, let kind = args["kind"] as? String,
        let options = args["options"] as? Record, let pipe = input
      else { return }
      present?(kind, options) { [weak self, weak pipe] value, message in
        guard let self, let pipe, self.input === pipe else { return }
        var result: Record = ["dialog": id, "result": value ?? NSNull()]
        if let error = message { result["error"] = error }
        if let bytes = try? JSONSerialization.data(withJSONObject: result) { self.write(bytes) }
      }
    default: break
    }
  }
  private func stopAfterPacket() {
    let last = next
    DispatchQueue.main.async { [weak self] in
      if let self, self.next == last && self.requests.isEmpty { self.finish() }
    }
  }
  func finish(message: String = "Canopy closed.") {
    output?.readabilityHandler = nil
    if let pipe = input { queue.async { try? pipe.close() } }
    input = nil
    output = nil
    child = nil
    updating = false
    partial = Data()
    let awaiting = requests
    requests.removeAll()
    for (_, request) in awaiting { request.1(nil, message) }
  }
}

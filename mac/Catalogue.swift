import Foundation
import SQLite3

// Keep just one read-only connection while the window is open. No transaction
// spans notifications, so the scanner is always free to checkpoint its WAL.
final class CatalogueObserver {
  let path: String
  private let changed: () -> Void
  private var db: OpaquePointer?
  private var sources: [String: DispatchSourceFileSystemObject] = [:]
  private var last: Int64?
  private var queued = false
  private var file: String { path + "/catalog.sqlite" }
  init(path: String, changed: @escaping () -> Void) {
    self.path = path
    self.changed = changed
    watch(path)
    openDatabase()
  }
  private func openDatabase() {
    if db != nil {
      sqlite3_close(db)
      db = nil
    }
    guard sqlite3_open_v2(file, &db, SQLITE_OPEN_READONLY | SQLITE_OPEN_NOMUTEX, nil) == SQLITE_OK
    else {
      sqlite3_close(db)
      db = nil
      return
    }
    sqlite3_exec(db, "PRAGMA trusted_schema=OFF; PRAGMA cache_size=-128", nil, nil, nil)
    last = version()
    watch(file)
    watch(file + "-wal")
  }
  // Scanner and comparison jobs can outlive the GUI request that started them.
  // Missing, busy or unreadable catalogue data postpones the update.
  var idleForUpdate: Bool {
    let sql = """
      SELECT EXISTS(SELECT 1 FROM scans WHERE status IN ('queued','running','paused'))
        OR EXISTS(SELECT 1 FROM duplicate_checks WHERE status IN ('queued','running','cancelling'))
        OR EXISTS(SELECT 1 FROM recovery_plans WHERE status IN ('running','restoring'))
      """
    var statement: OpaquePointer?
    guard let db, sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK else {
      return false
    }
    defer { sqlite3_finalize(statement) }
    return sqlite3_step(statement) == SQLITE_ROW && sqlite3_column_int(statement, 0) == 0
  }

  private func version() -> Int64? {
    var s: OpaquePointer?
    guard let db, sqlite3_prepare_v2(db, "PRAGMA data_version", -1, &s, nil) == SQLITE_OK else {
      return nil
    }
    defer { sqlite3_finalize(s) }
    guard sqlite3_step(s) == SQLITE_ROW else { return nil }
    return sqlite3_column_int64(s, 0)
  }
  private func watch(_ target: String) {
    guard sources[target] == nil else { return }
    let fd = open(target, O_EVTONLY | O_CLOEXEC | O_NOFOLLOW)
    guard fd >= 0 else { return }
    let source = DispatchSource.makeFileSystemObjectSource(
      fileDescriptor: fd,
      eventMask: [.write, .extend, .rename, .delete, .revoke], queue: .main)
    source.setCancelHandler { close(fd) }
    source.setEventHandler { [weak self] in
      guard let self, let current = self.sources[target] else { return }
      if !current.data.isDisjoint(with: [.rename, .delete, .revoke]) {
        self.sources.removeValue(forKey: target)?.cancel()
      }
      self.schedule()
    }
    sources[target] = source
    source.resume()
  }
  private func schedule() {
    guard !queued else { return }
    queued = true
    DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(330)) { [weak self] in
      self?.check()
    }
  }
  func check() {
    queued = false
    if sources[file] == nil || db == nil {
      openDatabase()
      if db != nil { changed() }
      return
    }
    watch(file + "-wal")
    guard let value = version() else {
      // A transient write lock must not lose the last update of a scan.
      DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in self?.retry() }
      return
    }
    if last != value {
      last = value
      changed()
    }
  }
  private func retry() {
    if let v = version() {
      if last != v {
        last = v
        changed()
      }
    } else {
      changed()
    }
  }
  deinit {
    for source in sources.values { source.cancel() }
    if let db { sqlite3_close(db) }
  }
}

import Foundation
import SQLite3

@MainActor func checkProduct(in temporary: URL) throws {
  let file = temporary.appendingPathComponent("catalog.sqlite")
  var db: OpaquePointer?
  try UpdateChecks.require(sqlite3_open(file.path, &db) == SQLITE_OK, "temporary catalogue")
  defer { sqlite3_close(db) }
  func run(_ sql: String) throws {
    try UpdateChecks.require(sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK, "fixture SQL")
  }
  let observer = CatalogueObserver(path: temporary.path, changed: {})
  try UpdateChecks.require(!observer.idleForUpdate, "missing catalogue schema")
  let cases = [
    "scans": ["queued", "running", "paused"],
    "duplicate_checks": ["running", "queued", "cancelling"],
    "recovery_plans": ["running", "restoring"],
  ]
  for name in cases.keys { try run("CREATE TABLE \(name)(status TEXT)") }
  try UpdateChecks.require(observer.idleForUpdate, "ready catalogue")
  for (name, statuses) in cases {
    for status in statuses {
      try run("INSERT INTO \(name) VALUES ('\(status)')")
      try UpdateChecks.require(!observer.idleForUpdate, "busy \(name)")
      try run("UPDATE \(name) SET status='complete'")
      try UpdateChecks.require(observer.idleForUpdate, "finished \(name)")
    }
  }
  try run("BEGIN EXCLUSIVE")
  try UpdateChecks.require(!observer.idleForUpdate, "locked catalogue")
  try run("ROLLBACK")
  print("Checked pending scans, comparisons and recovery jobs using a disposable catalogue")
}

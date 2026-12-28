// Benchmarks may use disposable copy-on-write clones of the owner's completed
// metadata trees. No original tree is opened for writes. No file contents are
// exported. The sample is always private, has no jobs, and is removed on exit.
import { DatabaseSync } from 'node:sqlite'
import { tmpdir, homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, lstatSync, writeFileSync } from 'node:fs'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import assert from 'node:assert/strict'
export function clonedCatalogue() {
  process.umask(0o077)
  const src = join(homedir(), 'Library/Application Support/Canopy/Workspace')
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'canopy-performance-')))
  const home = join(root, 'data')
  mkdirSync(home)
  const cleanup = () => rmSync(root, { recursive: true, force: true })
  try {
    const file = join(home, 'catalog.sqlite')
    execFileSync('/usr/bin/sqlite3', ['-readonly', join(src, 'catalog.sqlite'), '.backup "' + file + '"'])
    const db = new DatabaseSync(file)
    try {
      assert.equal(
        db.prepare("SELECT count(*) n FROM scans WHERE status IN ('running','queued','paused')").get().n,
        0,
      )
      assert.equal(
        db.prepare("SELECT count(*) n FROM recovery_plans WHERE status IN ('running','restoring')").get().n,
        0,
      )
      db.exec("DELETE FROM workspace_values WHERE name LIKE 'live/%'")
      const scans = db.prepare("SELECT id,cacheBytes FROM scans WHERE status='complete'").all()
      assert.ok(scans.length)
      for (const r of scans) {
        assert.match(r.id, /^[0-9a-f-]{36}$/)
        const original = join(src, r.id + '.sqlite')
        const target = join(home, r.id + '.sqlite')
        assert.equal(lstatSync(original + '-wal', { throwIfNoEntry: false })?.size || 0, 0)
        assert.ok(lstatSync(original).isFile())
        execFileSync('/bin/cp', ['-c', original, target])
        assert.notEqual(lstatSync(original).ino, lstatSync(target).ino)
        assert.equal(lstatSync(target).size, r.cacheBytes)
      }
      writeFileSync(join(root, 'test-only'), 'private fixture\n', { flag: 'wx' })
      return { home, root, cleanup, scans: scans.length }
    } finally {
      db.close()
    }
  } catch (e) {
    cleanup()
    throw e
  }
}
export function processes() {
  return execFileSync('/bin/ps', ['-ax', '-o', 'pid=,ppid=,comm='], { encoding: 'utf8' })
    .split('\n')
    .map((line) => {
      const m = /^\s*(\d+)\s+(\d+)\s+(.+)/.exec(line)
      return m
        ? {
            pid: +m[1],
            ppid: +m[2],
            webkit: m[3].match(/\/com\.apple\.WebKit\.(WebContent|Networking|GPU)$/)?.[1],
          }
        : null
    })
    .filter(Boolean)
}
// WebKit uses launchd so its XPC helpers need a separate identity check.
// Record the fresh trio at page load. An unrelated launch later in the sample
// must not inflate Canopy's figures. Reject ambiguous or incomplete runs.
export function identifyWebKit(initial) {
  const helpers = processes().filter((p) => p.webkit && !initial.has(p.pid))
  assert.deepEqual(helpers.map((p) => p.webkit).sort(), ['GPU', 'Networking', 'WebContent'])
  return new Set(helpers.map((p) => p.pid))
}
export function sample(pid, helpers) {
  const all = processes()
  const owned = new Set([pid, ...(helpers || [])])
  for (let i = 0; i < 4; i++) for (const p of all) if (owned.has(p.ppid)) owned.add(p.pid)
  const raw = execFileSync(resolve('build/performance/measure'), [...owned].map(String), {
    encoding: 'utf8',
  }).trim()
  assert.ok(raw.length)
  const list = raw.split('\n').map((row) => JSON.parse(row))
  const host = list.find((row) => row.pid === pid)
  assert.ok(host)
  for (const p of helpers || []) {
    const row = list.find((row) => row.pid === p)
    assert.ok(row && row.responsible === host.responsible, 'Hosted WebKit process changed during sample')
  }
  const sum = (k) => list.reduce((acc, r) => acc + r[k], 0)
  return {
    at: Date.now(),
    processes: list.length,
    physical: sum('physical'),
    cpuMs: sum('cpuMs') + sum('childrenMs'),
    wakeups: sum('wakeups'),
    rows: list,
  }
}
// Measure a stable application and its WebKit helpers through entire refresh
// cycles. Endpoint readings alone can miss transient graphics allocations.
export async function profileResources(pid, helpers, ms) {
  const pids = [pid, ...helpers]
  let footprint
  const collect = async () => {
    const { stdout } = await promisify(execFile)(
      resolve('build/performance/measure'),
      ['--series', String(ms), ...pids.map(String)],
      { timeout: ms + 10000 },
    )
    footprint = JSON.parse(stdout)
  }
  const timings = await profile(pid, helpers, collect, ms)
  assert.equal(timings.start.processes, pids.length, 'Storage service still running')
  assert.ok(footprint.samples >= ms / 500)
  assert.ok(footprint.minBytes > 0 && footprint.minBytes <= footprint.meanBytes)
  assert.ok(footprint.meanBytes <= footprint.maxBytes)
  return { ...timings, footprint }
}
export async function profile(pid, helpers, wait, ms = 60000) {
  const start = sample(pid, helpers)
  await wait(ms)
  const end = sample(pid, helpers)
  assert.deepEqual(
    start.rows.map((p) => p.pid).sort(),
    end.rows.map((p) => p.pid).sort(),
    'Idle process list changed',
  )
  return {
    start,
    end,
    cpuMs: Math.round(end.cpuMs - start.cpuMs),
    wakeups: end.wakeups - start.wakeups,
    elapsed: end.at - start.at,
  }
}

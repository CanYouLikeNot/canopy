import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import type { Catalog } from './catalog'
import { helper } from './paths'
import { distinctRoots, resolveRefs, verifyDuplicates, type Ref } from './recovery'
type Report = Awaited<ReturnType<typeof verifyDuplicates>>
export type CheckHeader = {
  id: string
  created: number
  updated: number
  status: 'queued' | 'running' | 'cancelling' | 'cancelled' | 'failed' | 'complete'
  files: number
  checked: number
  bytes: number
  processed: number
  reason: string
}
const columns = 'id,created,updated,status,files,checked,bytes,processed,reason'
function done(
  c: Catalog,
  id: string,
  status: 'failed' | 'cancelled' | 'complete',
  error = '',
  result?: Report,
) {
  c.transaction(() => {
    const current = c.db.prepare('SELECT status FROM duplicate_checks WHERE id=?').get(id)
    if (current?.status === 'cancelling') {
      status = 'cancelled'
      result = undefined
      error = ''
    }
    c.db
      .prepare(
        "UPDATE duplicate_checks SET status=?,reason=?,updated=?,result=?,pid=0 WHERE id=? AND status IN ('queued','running','cancelling')",
      )
      .run(status, error, Date.now(), result ? JSON.stringify(result) : null, id)
    c.db.prepare('DELETE FROM plan_sources WHERE plan=?').run('check/' + id)
  })
}
function recover(c: Catalog) {
  const current = c.db
    .prepare("SELECT id,pid,updated FROM duplicate_checks WHERE status IN ('queued','running','cancelling')")
    .get()
  if (!current || Date.now() - Number(current.updated) < 30000) return
  if (current.pid)
    try {
      process.kill(Number(current.pid), 0)
      return
    } catch {}
  done(c, String(current.id), 'failed', 'Verification was interrupted. No result was assumed.')
}
export function checks(c: Catalog, a: { offset?: number; limit?: number } = {}) {
  recover(c)
  const limit = Math.min(100, a.limit ?? 10),
    offset = a.offset ?? 0
  const jobs = c.db
    .prepare('SELECT ' + columns + ' FROM duplicate_checks ORDER BY rowid DESC LIMIT ? OFFSET ?')
    .all(limit + 1, offset) as CheckHeader[]
  return { checks: jobs.slice(0, limit), nextOffset: jobs.length > limit ? offset + limit : null }
}
export function status(c: Catalog, id: string) {
  recover(c)
  const row = c.db
    .prepare('SELECT ' + columns + ',refs,result FROM duplicate_checks WHERE id=?')
    .get(id) as CheckHeader & { refs: string; result: string | null }
  if (!row) throw Error('Unknown verification job.')
  return {
    ...row,
    refs: JSON.parse(row.refs) as Ref[],
    result: (row.result ? JSON.parse(row.result) : null) as Report | null,
  }
}
export function startCheck(c: Catalog, refs: Ref[]) {
  recover(c)
  const items = resolveRefs(c, refs)
  if (
    items.some((p) => p.item.kind === 0) ||
    refs.length < 2 ||
    refs.length > 100 ||
    distinctRoots(items).length !== items.length
  )
    throw Error('Choose 2–100 distinct indexed regular files for a content check.')
  const id = randomUUID()
  const base = typeof __dirname === 'string' ? __dirname : join(process.cwd(), 'core')
  const worker = [join(base, 'canopy-verify.cjs'), join(base, '../dist/canopy-verify.cjs')].find((path) =>
    existsSync(path),
  )
  if (!worker) throw Error('The local comparison worker could not be found.')
  const native = helper()
  c.transaction(() => {
    if (
      c.db.prepare("SELECT id FROM duplicate_checks WHERE status IN ('running','queued','cancelling')").get()
    )
      throw Error('A content comparison is already in progress. Check its status first.')
    c.db
      .prepare(
        "INSERT INTO duplicate_checks(id,status,refs,created,updated,files,bytes) VALUES(?,'queued',?,?,?,?,?)",
      )
      .run(
        id,
        JSON.stringify(refs),
        Date.now(),
        Date.now(),
        refs.length,
        items.reduce((n, p) => n + p.item.logical, 0),
      )
    for (const scan of new Set(refs.map((r) => r.scan))) {
      if (c.scan(scan).status !== 'complete') throw Error('A selected scan has expired.')
      c.db.prepare('INSERT INTO plan_sources VALUES(?,?)').run('check/' + id, scan)
    }
  })
  try {
    const processJob = spawn(process.execPath, [worker, id], {
      stdio: 'ignore',
      detached: true,
      env: {
        HOME: process.env.HOME,
        PATH: process.env.PATH,
        TMPDIR: process.env.TMPDIR,
        LANG: process.env.LANG,
        CANOPY_HOME: c.home,
        CANOPY_NATIVE: native,
        ELECTRON_RUN_AS_NODE: '1',
      },
    })
    processJob.on('error', () => {
      try {
        done(c, id, 'failed', 'The verification process could not start.')
      } catch {}
    })
    processJob.unref()
  } catch {
    done(c, id, 'failed', 'The verification process could not start.')
  }
  return status(c, id)
}
export function stopCheck(c: Catalog, id: string) {
  if (
    !c.db
      .prepare(
        "UPDATE duplicate_checks SET status='cancelling',updated=? WHERE id=? AND status IN ('queued','running')",
      )
      .run(Date.now(), id).changes
  )
    throw Error('The comparison is no longer active.')
  return status(c, id)
}
export async function runCheck(c: Catalog, id: string) {
  const claim = c.db
    .prepare("UPDATE duplicate_checks SET status='running',updated=?,pid=? WHERE id=? AND status='queued'")
    .run(Date.now(), process.pid, id)
  if (!claim.changes) {
    if (status(c, id).status === 'cancelling') done(c, id, 'cancelled')
    return
  }
  const job = status(c, id)
  const controller = new AbortController()
  const update = c.db.prepare(
    "UPDATE duplicate_checks SET updated=?,checked=?,processed=? WHERE id=? AND pid=? AND status='running'",
  )
  let files = 0,
    size = 0
  function tick() {
    if (!update.run(Date.now(), files, size, id, process.pid).changes) controller.abort()
  }
  const timer = setInterval(() => {
    try {
      tick()
    } catch {
      controller.abort()
    }
  }, 1200)
  try {
    const result = await verifyDuplicates(
      c,
      job.refs,
      (n, bytes) => {
        files = n
        size = bytes
        tick()
      },
      controller.signal,
    )
    done(c, id, 'complete', '', result)
  } catch (e) {
    done(
      c,
      id,
      controller.signal.aborted ? 'cancelled' : 'failed',
      e instanceof Error ? e.message : 'Verification failed.',
    )
  } finally {
    clearInterval(timer)
  }
}

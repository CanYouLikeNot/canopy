import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { lstatSync, renameSync, unlinkSync, statfsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import type { Catalog } from './catalog'
import { indexFile } from './paths'
import { inspect } from './recovery'
const run = promisify(execFile)
function info(file: string) {
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.nlink !== 1 || stat.mode & 0o077)
    throw Error('Unexpected index file or permissions.')
  return stat
}
export async function indexReport(c: Catalog, a: { limit?: number; offset?: number } = {}) {
  const rows = c.db
    .prepare(
      "SELECT id,label,finished,cacheBytes,kept,rev,method,compacted FROM scans JOIN scan_details d ON id=d.scan WHERE status='complete' ORDER BY cacheBytes DESC",
    )
    .all()
  const list = rows.map((r) => {
    const file = indexFile(c.home, String(r.id))
    const disk = info(file).blocks * 512
    return {
      scan: String(r.id),
      label: String(r.label),
      at: Number(r.finished),
      size: Number(r.cacheBytes),
      allocated: disk,
      compacted: Number(r.compacted),
      kept: Boolean(r.kept),
      rev: Number(r.rev),
      method: String(r.method),
    }
  })
  const offset = a.offset || 0,
    limit = Math.min(a.limit ?? 100, 500)
  let privateBytes = 0,
    unknownBytes = 0,
    skips = 0
  for (let i = 0; i < list.length; i += 100) {
    const group = await inspect(list.slice(i, i + 100).map((v) => indexFile(c.home, v.scan)))
    privateBytes += group.privateBytes
    unknownBytes += group.unknownBytes
    skips += group.skipped
  }
  return {
    count: list.length,
    logical: list.reduce((t, v) => t + v.size, 0),
    allocated: list.reduce((t, v) => t + v.allocated, 0),
    privateBytes,
    unknownBytes,
    skips,
    items: list.slice(offset, offset + limit),
    nextOffset: limit + offset < list.length ? offset + limit : null,
    notice:
      'Only complete Canopy indexes. APFS clones can share blocks, so allocations can overlap. Compression preserves the indexed bytes and is available after confirmation in History.',
  }
}
function validate(c: Catalog, id: string, rev: number) {
  const s = c.scan(id)
  if (s.rev !== rev || s.status !== 'complete') throw Error('Index changed. Reload History.')
  if (
    c.db
      .prepare(
        "SELECT scan FROM scan_details d JOIN scans s ON s.id=d.scan WHERE base=? AND s.status IN ('running','paused','queued')",
      )
      .get(id)
  )
    throw Error('Wait for this refresh to finish.')
  const filename = indexFile(c.home, id)
  const wal = lstatSync(filename + '-wal', { throwIfNoEntry: false })
  if (wal && (!wal.isFile() || wal.size)) throw Error('The index is still in use. Try again after scanning.')
  return info(filename)
}
// Desktop-only. Called after a native confirmation for this precise index.
export async function compactIndex(c: Catalog, id: string, revision: number) {
  const source = indexFile(c.home, id),
    copy = indexFile(c.home, randomUUID())
  const initial = c.transaction(() => {
    const start = validate(c, id, revision)
    if (c.db.prepare('SELECT 1 FROM pinned_history WHERE scan=?').get(id))
      throw Error('Index maintenance is already running.')
    if (statfsSync(c.home).bavail * statfsSync(c.home).bsize < start.size + 256e6)
      throw Error('Not enough work space. Keep an extra 256 MB free.')
    c.db.prepare('INSERT INTO pinned_history VALUES(?)').run(id)
    return start
  })
  const before = initial.blocks * 512
  try {
    const opts = { timeout: 900000, maxBuffer: 8192 }
    if (lstatSync(copy, { throwIfNoEntry: false })) throw Error('Unexpected temporary index.')
    await run('/usr/bin/ditto', ['--noclone', '--hfsCompression', source, copy], opts)
    const check = info(copy)
    if (initial.size !== check.size)
      throw Error('The new index size did not match. The old index is unchanged.')
    await run('/usr/bin/cmp', ['-s', source, copy], opts)
    const verify = new DatabaseSync(copy, { readOnly: true, timeout: 10000 })
    try {
      verify.exec('PRAGMA trusted_schema=OFF;PRAGMA query_only=ON')
      if (verify.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok')
        throw Error('Could not validate the compressed index.')
    } finally {
      verify.close()
    }
    const after = check.blocks * 512
    if (after >= before) return { changed: false, before, after: before, saved: 0 }
    // An incremental index can still share nearly all its blocks with a prior
    // scan. Only pay for a fresh copy if it fits in the source's private bytes.
    const allocation = await inspect([source])
    if (allocation.skipped || allocation.truncated || after >= allocation.privateBytes)
      return { changed: false, before, after: before, saved: 0, shared: true }
    c.transaction(() => {
      const latest = validate(c, id, revision)
      if (initial.ino !== latest.ino || initial.mtimeMs !== latest.mtimeMs || check.ino !== info(copy).ino)
        throw Error('Original or temporary index changed.')
      renameSync(copy, source)
      c.db.prepare('UPDATE scan_details SET compacted=? WHERE scan=?').run(Date.now(), id)
      c.db.prepare('UPDATE scans SET rev=rev+1 WHERE id=?').run(id)
    })
    return { changed: true, before, after, saved: allocation.privateBytes - after }
  } finally {
    c.db.prepare('DELETE FROM pinned_history WHERE scan=?').run(id)
    for (const suffix of ['', '-shm', '-wal']) {
      const file = copy + suffix
      if (lstatSync(file, { throwIfNoEntry: false })?.isFile()) unlinkSync(file)
    }
  }
}

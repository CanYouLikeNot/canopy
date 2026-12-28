import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { relative, join, dirname } from 'node:path'
import { helper } from './paths'
import { identify, volumes } from './volumes'
import type { Catalog } from './catalog'
import { read, relativePath } from './snapshot'
import type { Scan } from './types'

const run = promisify(execFile)
const canonical = (p: string) => p.replace(/^\/System\/Volumes\/Data(?=\/)/, '')
const inside = (parent: string, child: string) => child === parent || child.startsWith(parent + '/')
export async function mounted(c: Catalog, s: Scan) {
  const found = (await volumes()).find((v) => v.id === s.volume.id && v.mount === s.volume.mount)
  if (!found) throw Error('Reconnect the original volume at its scan location.')
  const signature = String(c.db.prepare('SELECT signature FROM scans WHERE id=?').get(s.id)?.signature)
  if (!signature || identify(s.path).signature !== signature)
    throw Error('Source identity changed. Run a full scan.')
  return { volume: found, signature }
}
export async function changedPaths(c: Catalog, s: Scan) {
  if (!s.cursor || s.method === 'legacy')
    throw Error('Start with one full Canopy 2 scan for disk change tracking.')
  if (s.status !== 'complete') throw Error('Choose a complete scan.')
  await mounted(c, s)
  let out: string
  try {
    const cursor = c.db
      .prepare('SELECT value FROM workspace_values WHERE name=?')
      .get('journal/' + s.id)?.value
    const r = await run(helper(), ['--events', s.path, String(cursor || s.cursor)], {
      maxBuffer: 110 * 1024 * 1024,
      timeout: 105000,
    })
    out = r.stdout
  } catch (e) {
    throw Error(
      (e as { stderr?: string }).stderr?.trim().slice(0, 200) ||
        'Could not retrieve changes. Run a full scan.',
    )
  }
  const [cursor, ...events] = out.trimEnd().split('\n')
  if (!/^[a-f0-9-]{36}\/\d+$/i.test(cursor)) throw Error('Disk journal not available.')
  const paths = new Set<string>()
  const ownFolder = canonical(c.home)
  const ignores = [ownFolder, ...s.excludes.map(canonical)]
  if (ownFolder.endsWith('/Canopy/Workspace')) {
    const support = dirname(ownFolder)
    ignores.push(support, join(dirname(support), 'Canopy 2'))
  }
  for (const line of events) {
    const [raw, encoded] = line.split('\t')
    if (!encoded) continue
    const path = relativePath(Buffer.from(encoded, 'hex').toString('utf-8'))
    if (!path || path.includes('\uFFFD'))
      throw Error('The journal contains an unsupported name. Run a full scan.')
    const absolute = canonical(join(s.path, path))
    if (ignores.some((exclude) => inside(exclude, absolute))) continue
    const flags = Number(raw)
    // Directory metadata often changes along with a child. A file-level stream
    // describes the real edits. Do not turn that into a whole drive traversal.
    if (flags & 0x20000 && !(flags & 0x0b00)) continue
    paths.add(path)
  }
  const roots = [...paths].sort().filter((p) => {
    for (let pos = p.indexOf('/'); pos !== -1; pos = p.indexOf('/', pos + 1))
      if (paths.has(p.slice(0, pos))) return false
    return true
  })
  return { cursor, paths: roots }
}
export async function refreshScan(c: Catalog, input: { scan: string; nodes?: number[] }, live = false) {
  const s = c.scan(input.scan)
  if (s.status !== 'complete' || s.method === 'legacy')
    throw Error('Run a complete Canopy 2 scan before applying changes.')
  let paths: string[],
    cursor = s.cursor
  if (input.nodes?.length) {
    await mounted(c, s)
    paths = read(c, s.id, (snap) =>
      input.nodes!.map((node) => {
        const row = snap.row(node)
        if (!row.parent || row.kind >= 5)
          throw Error('Select an indexed item below the root for a branch refresh.')
        return snap.relative(row)
      }),
    )
  } else {
    const pending = await changedPaths(c, s)
    paths = pending.paths
    cursor = pending.cursor
    if (!paths.length) {
      c.db.prepare('INSERT OR REPLACE INTO workspace_values VALUES(?,?)').run('journal/' + s.id, cursor)
      return { scan: s, changed: false, count: 0 }
    }
  }
  if (paths.length > 160000) throw Error('More than 160,000 paths changed. Run a full scan.')
  const next = await c.start(
    {
      volume: s.volume.id,
      path: s.path,
      excludes: s.excludes.map((e) => relative(s.path, e)),
      label: s.label,
    },
    { base: s, mode: input.nodes?.length ? 'branch' : live ? 'live' : 'incremental', cursor, paths },
  )
  return { scan: next, changed: true, count: paths.length }
}

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { resolve } from 'node:path'
import type { Catalog } from './catalog'
import type { Item, Scan, Volume } from './types'
import { helper } from './paths'
import { mounted } from './refresh'
import { read, Snapshot } from './snapshot'
import { allocation } from './allocation'

const run = promisify(execFile)
export type Ref = { scan: string; node: number }
export type Selected = { ref: Ref; scan: Scan; item: Item; hint?: number }
export type Observation = {
  files: number
  folders: number
  logical: number
  allocated: number
  privateBytes: number
  unknownBytes: number
  retainedByLinks: number
  hardLinkGroups: number
  cloneBytes: number
  selectedCloneGroupsBytes: number
  skipped: number
  cloud: number
  protectedEntries: number
  newest: number
  truncated: boolean
  identity: string
  modified: number
  stamp: string
  digest: string
}
export const canonical = (p: string) => resolve(p).replace(/^\/System\/Volumes\/Data(?=\/|$)/, '') || '/'
export function inside(parent: string, child: string) {
  return parent === child || child.startsWith(parent === '/' ? '/' : parent + '/')
}
export function resolveRefs(c: Catalog, refs: Ref[]) {
  const byScan = new Map<string, Ref[]>()
  for (const ref of refs) {
    const group = byScan.get(ref.scan) || []
    group.push(ref)
    byScan.set(ref.scan, group)
  }
  const selected = new Map<Ref, Selected>()
  for (const [id, group] of byScan)
    read(c, id, (s) => {
      if (s.scan.status !== 'complete') throw Error('Choose items from a finished scan.')
      for (const ref of group) {
        const item = s.item(s.row(ref.node))
        if (![0, 1, 4].includes(item.kind) || item.flags & 2)
          throw Error(
            'Select local files or folders. Links, cloud placeholders and special entries are excluded.',
          )
        selected.set(ref, { ref, scan: s.scan, item, hint: s.row(ref.node).inodeHint })
      }
    })
  return refs.map((ref) => selected.get(ref)!)
}
export function distinctRoots(list: Selected[]) {
  const sorted = [...list].sort((a, b) => canonical(a.item.path).length - canonical(b.item.path).length)
  const chosen: Selected[] = []
  for (const it of sorted) {
    if (
      !chosen.some(
        (p) =>
          p.scan.volume.id === it.scan.volume.id && inside(canonical(p.item.path), canonical(it.item.path)),
      )
    )
      chosen.push(it)
  }
  return chosen
}
export async function inspect(
  paths: string[],
  contents = false,
  cap = 0,
  signal?: AbortSignal,
): Promise<Observation> {
  if (!paths.length || paths.some((p) => p === '/' || p.includes('\0')))
    throw Error('Select an item below the drive root.')
  try {
    const { stdout } = await run(
      helper(),
      ['--measure', contents ? 'verify' : 'metadata', String(cap), ...paths],
      { timeout: contents ? 24 * 3600000 : 600000, maxBuffer: 16384, signal },
    )
    return JSON.parse(stdout)
  } catch (e) {
    throw Error(
      (e as { stderr?: string }).stderr?.trim().slice(0, 240) ||
        'Unable to check selection. It may be offline, busy or inaccessible.',
    )
  }
}
export const estimateNotice =
  'Private bytes are the current filesystem estimate. Shared, snapshot and unknown blocks may stay allocated. Moving within a volume or to the Bin generally frees no space immediately.'
export function reportSpace(m: Observation) {
  const {
    files,
    folders,
    logical,
    allocated,
    privateBytes,
    unknownBytes,
    retainedByLinks,
    hardLinkGroups,
    cloneBytes,
    selectedCloneGroupsBytes,
    skipped,
    cloud,
    truncated,
    protectedEntries,
    newest,
  } = m
  return {
    files,
    folders,
    logical,
    allocated,
    privateBytes,
    unknownBytes,
    retainedByLinks,
    hardLinkGroups,
    cloneBytes,
    selectedCloneGroupsBytes,
    skipped,
    cloud,
    truncated,
    protectedEntries,
    newest,
  }
}
export async function estimateRecovery(c: Catalog, refs: Ref[], cap = 100000) {
  const list = distinctRoots(resolveRefs(c, refs))
  const groups = new Map<string, Selected[]>()
  for (const p of list) {
    if (p.item.path === p.scan.volume.mount || inside(canonical(p.item.path), canonical(c.home)))
      throw Error('Select a narrower folder outside Canopy’s working files.')
    const group = groups.get(p.scan.volume.id) || []
    group.push(p)
    groups.set(p.scan.volume.id, group)
  }
  const byVolume: (ReturnType<typeof reportSpace> & { volume: string; name: string; entries: Ref[] })[] = []
  for (const [volume, items] of groups) {
    const scans = [...new Set(items.map((p) => p.ref.scan))].map((id) => c.scan(id))
    for (const s of scans) await mounted(c, s)
    const m = await inspect(
      items.map((p) => p.item.path),
      false,
      cap,
    )
    for (const s of scans) await mounted(c, s)
    byVolume.push({ volume, name: scans[0].volume.name, ...reportSpace(m), entries: items.map((p) => p.ref) })
  }
  const sum = (
    field:
      | 'privateBytes'
      | 'unknownBytes'
      | 'retainedByLinks'
      | 'allocated'
      | 'logical'
      | 'skipped'
      | 'cloneBytes'
      | 'selectedCloneGroupsBytes',
  ) => byVolume.reduce((v, g) => v + g[field], 0)
  return {
    byVolume,
    selected: refs.length,
    roots: list.length,
    overlaps: refs.length - list.length,
    allocated: sum('allocated'),
    logical: sum('logical'),
    privateBytes: sum('privateBytes'),
    unknownBytes: sum('unknownBytes'),
    retainedByLinks: sum('retainedByLinks'),
    cloneBytes: sum('cloneBytes'),
    selectedCloneGroupsBytes: sum('selectedCloneGroupsBytes'),
    partial: byVolume.some((g) => g.truncated || g.skipped > 0),
    skipped: sum('skipped'),
    observed: Date.now(),
    notice: estimateNotice,
  }
}
export function differentDrive(a: Volume, b: Volume) {
  return Boolean(
    a.group !== b.group &&
    a.physical &&
    b.physical &&
    a.physical !== b.physical &&
    [a, b].every((v) => ['internal', 'external'].includes(v.kind) && !v.warning),
  )
}
function short(s: Scan, i: Item) {
  return {
    scan: s.id,
    node: i.id,
    path: i.path,
    name: i.name,
    volume: s.volume.id,
    drive: s.volume.name,
    logical: i.logical,
    allocated: i.allocated,
    modified: i.modified,
  }
}
type Member = ReturnType<typeof short>
export const candidateNotice =
  'Candidates have matching logical sizes only. Verify contents before drawing conclusions. Independent drives and duplicate names are separate questions.'
export function duplicateSets(
  c: Catalog,
  a: { roots: Ref[]; minBytes?: number; crossVolume?: boolean; limit?: number; offset?: number },
) {
  const roots = distinctRoots(resolveRefs(c, a.roots))
  const size = Math.max(1e6, a.minBytes ?? 1e7)
  const offset = a.offset || 0,
    limit = Math.min(a.limit ?? 25, 100)
  // The default Copies view has one contiguous folder scope. SQLite can
  // count adjacent sizes in the partial index itself, returning only repeated
  // sizes. Fetch examples just for the visible page, using the same snapshot.
  // Fragmented subfolders use the single-pass merge below to avoid running
  // their potentially long range expression for every group on the page.
  const root = roots[0]
  if (roots.length === 1 && (root.item.id === 1 || !root.scan.base))
    return read(c, root.scan.id, (s) => {
      const scope = s.scope(s.folder(root.item.id))
      const groups: { logical: number; count: number; volumes: number; members: Member[] }[] = []
      let total = 0
      if (!a.crossVolume) {
        const from =
          ' FROM node INDEXED BY large_size WHERE logical>=1000000 AND kind IN (1,4) AND flags&2=0 AND ' +
          scope.sql
        const counts = s.db.prepare(
          'SELECT logical, count(*) AS n' +
            from +
            ' AND logical>=? GROUP BY logical HAVING count(*)>1 ORDER BY logical DESC',
        )
        const sample = s.db.prepare('SELECT *' + from + ' AND logical=? ORDER BY id LIMIT 12')
        for (const row of counts.iterate(...scope.args, size)) {
          if (total++ < offset || groups.length >= limit) continue
          const logical = Number(row.logical)
          const members = sample.all(...scope.args, logical).map((item) => short(s.scan, s.item(item)))
          groups.push({ logical, count: Number(row.n), volumes: 1, members })
        }
      }
      return {
        groups,
        total,
        nextOffset: offset + limit < total ? offset + limit : null,
        notice: candidateNotice,
      }
    })
  const results: { logical: number; count: number; volumes: number; members: Ref[] }[] = []
  // Each partial index supplies the same descending order. Merge the cursors
  // by size and retain at most one example page and one head row per root.
  // A volume with millions of unique sizes no longer needs a million buckets.
  const opened = new Map<string, Snapshot>()
  let total = 0
  try {
    const cursors = roots.map((root) => {
      if (!opened.has(root.scan.id)) opened.set(root.scan.id, new Snapshot(c, root.scan.id))
      const s = opened.get(root.scan.id)!
      const scope = s.scope(s.folder(root.item.id))
      const it = s.db
        .prepare(
          'SELECT id,logical FROM node INDEXED BY large_size WHERE logical>=1000000 AND kind IN (1,4) AND logical>=? AND ' +
            scope.sql +
            ' AND flags&2=0 ORDER BY logical DESC,id',
        )
        .iterate(size, ...scope.args)
      return { scan: s.scan.id, volume: s.scan.volume.id, it, next: it.next() }
    })
    while (cursors.length) {
      let logical = 0
      for (const stream of cursors)
        if (!stream.next.done) logical = Math.max(logical, Number(stream.next.value.logical))
      if (!logical) break
      let count = 0,
        firstVolume = '',
        volumes = 0
      let members: Ref[] | undefined
      let firstNode = 0,
        firstScan = ''
      const sampling = total >= offset && results.length < limit
      let others: Set<string> | undefined
      for (const stream of cursors) {
        if (stream.next.done || Number(stream.next.value.logical) !== logical) continue
        const { scan, volume } = stream
        if (!count) {
          firstVolume = volume
          firstScan = scan
          firstNode = Number(stream.next.value.id)
          volumes = 1
        }
        const includeOther = volume !== firstVolume && volumes === 1
        if (volume !== firstVolume) {
          others ??= new Set<string>()
          others.add(volume)
          volumes = 1 + others.size
        }
        let replace = includeOther
        do {
          if (sampling && count > 0 && (count < 12 || replace)) {
            members ??= [{ scan: firstScan, node: firstNode }]
            members[Math.min(count, 11)] = { scan, node: Number(stream.next.value.id) }
          }
          replace = false
          count++
          stream.next = stream.it.next()
        } while (!stream.next.done && Number(stream.next.value.logical) === logical)
      }
      if (count < 2 || (a.crossVolume && volumes < 2)) continue
      total++
      if (members) results.push({ logical, count, volumes, members })
    }
  } finally {
    for (const s of opened.values()) s.close()
  }
  const sources = resolveRefs(
    c,
    results.flatMap((g) => g.members),
  )
  const members = new Map(sources.map((p) => [p.ref, short(p.scan, p.item)]))
  return {
    groups: results.map((g) => ({ ...g, members: g.members.map((r) => members.get(r)!) })),
    total,
    nextOffset: offset + limit < total ? offset + limit : null,
    notice: candidateNotice,
  }
}
export async function verifyDuplicates(
  c: Catalog,
  refs: Ref[],
  progress?: (files: number, bytes: number) => void,
  signal?: AbortSignal,
) {
  const items = resolveRefs(c, refs)
  if (
    items.length < 2 ||
    items.some((p) => p.item.kind === 0) ||
    distinctRoots(items).length !== items.length
  )
    throw Error('Choose two or more distinct local files.')
  const observed = []
  let processed = 0
  for (const { item, scan } of items) {
    signal?.throwIfAborted()
    const { volume } = await mounted(c, scan)
    const meta = await allocation(c, scan.id, item.id)
    if (meta.offline || meta.changed) throw Error('A file no longer matches its scan. Refresh it first.')
    const current = await inspect([item.path], true, 0, signal)
    if (
      current.files !== 1 ||
      current.folders !== 0 ||
      current.skipped ||
      current.modified !== item.modified ||
      current.identity.split('.')[1] !== meta.inode ||
      current.logical !== item.logical ||
      !current.digest
    )
      throw Error('Verification could not finish safely.')
    observed.push({ scan, item, meta, current, volume })
    processed += current.logical
    progress?.(observed.length, processed)
  }
  const keys = new Map<string, number>()
  const members: (Member & {
    group: number
    matches: number
    hardLink: boolean
    sameStream: boolean
    onAnotherDrive: boolean
    privateBytes: number | null
    links: number
  })[] = []
  for (const row of observed) {
    signal?.throwIfAborted()
    const { scan, item, meta, current, volume } = row
    await mounted(c, scan)
    const final = await inspect([item.path])
    if (final.stamp !== current.stamp || final.skipped)
      throw Error('A file changed during verification. Try again.')
    if (!keys.has(current.digest)) keys.set(current.digest, keys.size + 1)
    const same = observed.filter((other) => row !== other && other.current.digest === current.digest)
    members.push({
      ...short(scan, item),
      group: keys.get(current.digest)!,
      matches: same.length,
      hardLink: same.some((o) => o.current.identity === current.identity),
      sameStream: same.some(
        (o) =>
          o.volume.id === volume.id &&
          meta.stream &&
          meta.stream !== '0' &&
          meta.stream === o.meta.stream &&
          o.current.identity !== current.identity,
      ),
      onAnotherDrive: same.some((o) => differentDrive(volume, o.volume)),
      privateBytes: meta.privateBytes,
      links: meta.hardLinks,
    })
  }
  return {
    members,
    allMatch: keys.size === 1,
    matchingGroups: [...keys.values()].filter((g) => members.filter((m) => m.group === g).length > 1).length,
    observed: Date.now(),
    notice:
      'Equal groups have matching SHA-256 content and resource forks at verification time. This does not compare permissions or other metadata, establish a backup, or authorise any action.',
  }
}
export async function locateCopies(
  c: Catalog,
  a: { source: Ref; roots: Ref[]; verify?: boolean; limit?: number; offset?: number },
) {
  const [original] = resolveRefs(c, [a.source])
  if (original.item.kind === 0) throw Error('Select a file to find its copies.')
  const roots = distinctRoots(resolveRefs(c, a.roots))
  const logical = original.item.logical
  const offset = a.offset || 0,
    limit = Math.min(a.limit ?? 20, 49)
  const list: Member[] = []
  let count = 0
  for (const root of roots)
    read(c, root.scan.id, (s) => {
      const scope = s.scope(s.folder(root.item.id))
      const base = logical >= 1e6 ? ' INDEXED BY large_size WHERE logical>=1000000 AND ' : ' WHERE '
      const stmt = s.db.prepare(
        'SELECT * FROM node' +
          base +
          'kind IN (1,4) AND logical=? AND flags&2=0 AND ' +
          scope.sql +
          ' ORDER BY id',
      )
      for (const r of stmt.iterate(logical, ...scope.args)) {
        const item = s.item(r)
        if (
          s.scan.volume.id === original.scan.volume.id &&
          canonical(item.path) === canonical(original.item.path)
        )
          continue
        if (count++ < offset) continue
        list.push(short(s.scan, item))
        if (list.length > limit) break
      }
    })
  const hits = list.slice(0, limit)
  const check =
    a.verify && hits.length
      ? await verifyDuplicates(c, [a.source, ...hits.map(({ scan, node }) => ({ scan, node }))])
      : null
  return {
    source: short(original.scan, original.item),
    candidates: hits,
    nextOffset: list.length > limit ? offset + limit : null,
    verification: check,
    verifiedCopies: check?.members.slice(1).filter((m) => m.group === check.members[0].group) ?? [],
    notice: candidateNotice,
  }
}

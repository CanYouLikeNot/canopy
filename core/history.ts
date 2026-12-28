import { join } from 'node:path'
import type { Catalog } from './catalog'
import { read, relativePath, type Snapshot } from './snapshot'
import type { Scan, Difference } from './types'

export type Interval = 'previous' | 'day' | 'week' | 'month'
const duration = { day: 1, week: 7, month: 30, previous: 0 }
type Amount = { allocated: number; logical: number; files: number }
function figures(
  c: Catalog,
  s: Scan,
  path: string,
): { state: 'indexed' | 'saved' | 'absent' | 'unknown'; value: Amount | null } {
  if (!path) return { state: 'saved', value: { allocated: s.allocated, logical: s.logical, files: s.files } }
  const retained = c.db
    .prepare('SELECT allocated,logical,files FROM timelines WHERE scan=? AND relative=?')
    .get(s.id, path)
  if (retained) return { state: 'saved', value: retained as Amount }
  if (s.status === 'complete')
    return read(c, s.id, (snap) => {
      const id = snap.resolve(path)
      if (!id) return { state: 'absent', value: null }
      const item = snap.item(snap.row(id))
      return {
        state: 'indexed',
        value: { allocated: item.allocated, logical: item.logical, files: item.files },
      }
    })
  return { state: 'unknown', value: null }
}
function prior(c: Catalog, scan: string, period: Interval, previous?: string) {
  const current = c.scan(scan)
  if (!['complete', 'history'].includes(current.status))
    throw Error('Choose a finished scan for the timeline.')
  const date = current.finished - duration[period] * 86400000
  const find = (before: number) =>
    c.db
      .prepare(
        "SELECT id FROM scans WHERE target=? AND status IN ('complete','history') AND finished<=? AND rowid<(SELECT rowid FROM scans WHERE id=?) ORDER BY finished DESC,rowid DESC LIMIT 1",
      )
      .get(current.target, before, scan)?.id
  const enough = previous || find(date)
  const earliest =
    enough ||
    c.db
      .prepare(
        "SELECT id FROM scans WHERE target=? AND status IN ('complete','history') AND rowid<(SELECT rowid FROM scans WHERE id=?) ORDER BY finished ASC,rowid ASC LIMIT 1",
      )
      .get(current.target, scan)?.id
  const base = earliest ? c.scan(String(earliest)) : null
  if (
    base &&
    (current.target !== base.target ||
      base.id === current.id ||
      !['complete', 'history'].includes(base.status) ||
      current.finished < base.finished)
  )
    throw Error('Choose an earlier scan of this same target with matching exclusions.')
  return {
    current,
    base,
    period,
    enough: Boolean(enough),
    elapsed: base ? current.finished - base.finished : 0,
  }
}
export function timeline(
  c: Catalog,
  a: { scan: string; relative?: string; limit?: number; offset?: number; period?: Interval },
) {
  const relative = relativePath(a.relative || '')
  const { current, base, period, enough, elapsed } = prior(c, a.scan, a.period || 'week')
  const offset = a.offset || 0,
    limit = Math.min(365, a.limit ?? 90)
  const rows = c.db
    .prepare(
      "SELECT id FROM scans WHERE target=? AND status IN ('complete','history') AND rowid<=(SELECT rowid FROM scans WHERE id=?) ORDER BY finished DESC,rowid DESC LIMIT ? OFFSET ?",
    )
    .all(current.target, current.id, limit + 1, offset)
  const point = (s: Scan) => ({
    ...figures(c, s, relative),
    scan: s.id,
    at: s.finished,
    method: s.method,
    skips: s.skips,
    errors: s.errors,
    freeAtStart: s.volume.free,
    available: s.status === 'complete',
  })
  const now = point(current),
    before = base ? point(base) : null
  return {
    relative,
    period,
    enough,
    elapsed,
    now,
    before,
    delta: now.value && before?.value ? now.value.allocated - before.value.allocated : null,
    points: rows
      .slice(0, limit)
      .map((r) => point(c.scan(String(r.id))))
      .reverse(),
    nextOffset: rows.length > limit ? offset + limit : null,
    notice:
      'Points represent completed scans. Older summaries retain major folders. An unknown or absent entry is not a measured zero. Free space was sampled when each scan was requested.',
  }
}
export function cause(path: string) {
  if (/(?:^|\/)(?:node_modules|vendor\/bundle|\.venv|\.pnpm-store)(?:\/|$)/i.test(path))
    return 'Installed dependencies'
  if (/(?:^|\/)(?:DerivedData|build|dist|target|\.next|\.gradle|\.build)(?:\/|$)/i.test(path))
    return 'Build output'
  if (/(?:^|\/)(?:Caches?|\.cache|\.npm|__pycache__|Code Cache|GPUCache)(?:\/|$)/i.test(path)) return 'Caches'
  if (/(?:^|\/)(?:Docker|com\.docker\.docker)|Docker\.(?:raw|qcow2)/i.test(path)) return 'Docker data'
  if (/(?:Roblox|\.rbxlx?$|\.rbxmx?$)/i.test(path)) return 'Roblox'
  if (/(?:^|\/)(?:\.git|\.hg)(?:\/|$)/i.test(path)) return 'Version history'
  if (
    /(?:^|\/)(?:Applications|Application Support|Containers|Group Containers)(?:\/|$)|\.app(?:\/|$)/i.test(
      path,
    )
  )
    return 'Application data'
  if (/(?:^|\/)(?:Logs?|tmp|TemporaryItems)(?:\/|$)/i.test(path)) return 'Logs or temporary data'
  if (/\.(m[op][v4]|mkv|avi|m4v|webm|wav|mp3|heic|raw|dng)$/i.test(path)) return 'Media'
  if (/\.(zip|dmg|iso|tar|gz|sparsebundle|backupbundle)$/i.test(path)) return 'Archive or image'
  return 'Files and folders'
}
function changes(s: Snapshot, p: Snapshot, path: string, limit: number) {
  type Diff = Difference & { relative: string; depth: number; delta: number }
  let visits = 0,
    limited = false
  function level(relative: string, depth: number) {
    visits++
    const { rows, nextOffset } = s.compare(p, relative, 'allocated', Math.max(50, limit), 0)
    if (nextOffset) limited = true
    return rows
      .filter(
        (r) => r.allocated !== r.priorAllocated || r.files !== r.priorFiles || r.logical !== r.priorLogical,
      )
      .map((r) => ({ ...r, relative: join(relative, r.name), delta: r.allocated - r.priorAllocated, depth }))
  }
  const pending: Diff[] = level(path, 1)
  const result: Diff[] = []
  // Drill through chains such as Users / name / Library, leaving a non-overlapping
  // set of changed files, new directories and removed directories.
  while (pending.length && result.length < limit) {
    pending.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || a.relative.localeCompare(b.relative))
    const r = pending.shift()!
    if (
      r.kind === 0 &&
      r.previous &&
      r.current &&
      r.depth < 16 &&
      visits < 64 &&
      p.row(r.previous).kind === 0
    ) {
      const children = level(r.relative, r.depth + 1)
      if (children.length) {
        pending.push(...children)
        continue
      }
    }
    result.push(r)
  }
  return {
    limited: limited || pending.length > 0,
    changes: result.map((r) => ({
      ...r,
      category: cause(r.relative),
      change:
        r.current === null
          ? 'removed'
          : r.previous === null
            ? 'added'
            : r.delta > 0
              ? 'grew'
              : r.delta < 0
                ? 'shrank'
                : 'contents',
    })),
  }
}
export function growth(
  c: Catalog,
  a: { scan: string; relative?: string; period?: Interval; previous?: string; limit?: number },
) {
  const relative = relativePath(a.relative || '')
  const { current, base, period, enough, elapsed } = prior(c, a.scan, a.period || 'previous', a.previous)
  const now = figures(c, current, relative)
  const before = base ? figures(c, base, relative) : null
  const difference = now.value && before?.value ? now.value.allocated - before.value.allocated : null
  const detail = current.status === 'complete' && base?.status === 'complete'
  const result = detail
    ? read(c, current.id, (s) =>
        read(c, base.id, (p) => changes(s, p, relative, Math.min(100, a.limit || 20))),
      )
    : { changes: [], limited: false }
  const categories = new Map<string, number>()
  for (const r of result.changes) categories.set(r.category, (categories.get(r.category) || 0) + r.delta)
  return {
    scan: current.id,
    previous: base?.id ?? null,
    relative,
    period,
    enough,
    elapsed,
    started: base?.finished ?? null,
    ended: current.finished,
    difference,
    files: now.value && before?.value ? now.value.files - before.value.files : null,
    freeChange: base ? current.volume.free - base.volume.free : null,
    skips: current.skips,
    previousSkips: base?.skips ?? null,
    detail,
    ...result,
    categories: [...categories]
      .map(([name, delta]) => ({ name, delta }))
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)),
    notice: !base
      ? 'One more scan of this target is needed.'
      : !detail
        ? 'This interval has totals only. Keep full indexes for detailed comparisons.'
        : 'Ranked changes are a sample. Renames can appear as a removal and an addition. Access gaps, clones and simultaneous writes affect comparisons.',
  }
}

import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import type { Catalog } from './catalog'
import { indexFile } from './paths'
import {
  sorts,
  type Facet,
  type Measure,
  type Query,
  type Page,
  type Item,
  type Scan,
  type Group,
  type Difference,
} from './types'

const ageBands: { [k: string]: [number, number] } = {
  week: [-Infinity, 7],
  month: [7, 30],
  half: [30, 180],
  year: [180, 365],
  two: [365, 730],
  old: [730, Infinity],
}
const special: Record<string, string> = {
  shared: 'flags&4!=0',
  unknown: 'flags&8!=0',
  cloud: 'flags&2!=0',
  links: 'kind=4',
  sparse: 'kind=1 AND logical>allocated',
}
const esc = (s: string) => s.replace(/[\\%_]/g, (c) => '\\' + c)
type Row = Record<string, any>
function sort(q: Query) {
  const field = q.sort || q.metric || 'allocated'
  if (!sorts.includes(field)) throw Error('Invalid sort')
  const by: Partial<Record<typeof field, string>> = {
    name: 'name COLLATE NOCASE',
    files: 'COALESCE(files,kind IN (1,4))',
    folders: 'COALESCE(folders,0)',
    shared: 'COALESCE(shared,CASE WHEN (flags&4)!=0 THEN allocated ELSE 0 END)',
    skips: 'COALESCE(skips,kind>=5)',
  }
  return (by[field] || field) + (q.ascending ? ' ASC' : ' DESC') + ',id ASC'
}
function bounds(q: Query) {
  const limit = Math.max(1, Math.min(q.limit ?? 150, 2000))
  return { limit, offset: Math.max(0, q.offset || 0) }
}
export function relativePath(path: string) {
  if (path === '.' || path === '') return ''
  if (path.includes('\0') || path.split('/').some((part) => !part || part === '..' || part === '.'))
    throw Error('Use the relative path from a scan.')
  return path
}
export class Snapshot {
  readonly db: DatabaseSync
  readonly scan: Scan
  private cache = new Map<number, Row>()
  private raw
  private child
  private note
  // Siblings normally arrive in one page. Cache their common prefix only.
  private parentId = 0
  private prefix = ''
  constructor(
    readonly catalog: Catalog,
    id: string,
  ) {
    const scan = (this.scan = catalog.scan(id))
    if (!['complete', 'running', 'paused'].includes(scan.status))
      throw Error(
        scan.status === 'history'
          ? 'Only the totals remain for this scan.'
          : 'This scan does not have a browsable index yet.',
      )
    this.db = new DatabaseSync(indexFile(catalog.home, id), { readOnly: true, timeout: 5000 })
    this.db.exec(
      'PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA cache_size=-8192; PRAGMA mmap_size=268435456; BEGIN',
    )
    this.raw = this.db.prepare('SELECT * FROM node WHERE id=?')
    this.child = this.db.prepare('SELECT id FROM node WHERE parent=? AND name=? LIMIT 1')
    // Most targets have no annotations. Do not open hundreds of tiny read
    // transactions for a page of unannotated files.
    this.note = catalog.db.prepare('SELECT 1 FROM notes WHERE target=? LIMIT 1').get(scan.target)
      ? catalog.db.prepare('SELECT * FROM notes WHERE target=? AND relative=?')
      : null
  }
  close() {
    this.db.close()
  }
  row(id: number): Row {
    const cached = this.cache.get(id)
    if (cached) return cached
    const row = this.raw.get(id)
    if (!row) throw Error('Item is missing or has not been scanned yet.')
    if (this.cache.size > 10000) this.cache.clear()
    this.cache.set(id, row)
    return row
  }
  folder(id = 1) {
    const row = this.row(id)
    if (row.kind !== 0) throw Error('Select a folder to see its contents.')
    return row
  }
  end(row: Row): number {
    if (row.id === 1 && this.scan.base)
      return Number(this.db.prepare('SELECT max(id) AS last FROM node').get()?.last || 1)
    return row.last || Number(this.db.prepare('SELECT max(id) AS last FROM node').get()?.last || row.id)
  }
  // The original contiguous range plus any subtrees appended by an incremental
  // refresh. Work with integer bounds from the index, never user SQL.
  ranges(folder: Row, include = false): number[][] {
    const end = this.end(folder)
    const spans: number[][] = [[folder.id + Number(!include), end]]
    if (this.scan.base && folder.id !== 1) {
      const parts = this.db
        .prepare(
          `WITH RECURSIVE spans(first,final) AS (
        SELECT ?,? UNION ALL SELECT f.first,f.final FROM spans s JOIN fragments f ON f.anchor BETWEEN s.first AND s.final
      ) SELECT first,final FROM spans WHERE first>? ORDER BY first`,
        )
        .all(folder.id, end, end)
      for (const r of parts) {
        const last = spans.at(-1)!
        if (last[1] + 1 === r.first) last[1] = Number(r.final)
        else spans.push([Number(r.first), Number(r.final)])
      }
    }
    return spans
  }
  scope(folder: Row, field: 'id' | 'p.node' = 'id', include = false) {
    const spans = this.ranges(folder, include)
    if (spans.length > 50)
      return {
        sql:
          field +
          " IN (SELECT n.id FROM json_each(?) part JOIN node n ON n.id BETWEEN json_extract(part.value,'$[0]') AND json_extract(part.value,'$[1]'))",
        args: [JSON.stringify(spans)] as (number | string)[],
      }
    return {
      sql: '(' + spans.map(() => field + ' BETWEEN ? AND ?').join(' OR ') + ')',
      args: spans.flat() as (number | string)[],
    }
  }
  resolve(relative: string): number | null {
    const path = relativePath(relative)
    if (!path) return 1
    let id = 1
    for (const part of path.split('/')) {
      const row = this.child.get(id, part)
      if (!row) return null
      id = Number(row.id)
    }
    return id
  }
  relative(row: Row) {
    const names: string[] = []
    for (let r = row; r.parent; r = this.row(r.parent)) {
      if (r.parent >= r.id || names.length > 512) throw Error('Invalid parent reference')
      names.push(r.name)
    }
    return names.reverse().join('/')
  }
  item(row: Row, metric: Measure = 'allocated'): Item {
    const parent = row.parent ? this.row(row.parent) : row
    if (row.parent && row.parent >= row.id) throw Error('Invalid parent reference')
    if (row.parent && this.parentId !== row.parent) {
      const base = this.relative(parent)
      this.prefix = base ? base + '/' : ''
      this.parentId = row.parent
    }
    const relative = row.parent ? this.prefix + row.name : ''
    const saved = this.note?.get(this.scan.target, relative)
    const files = row.files ?? Number(row.kind === 1 || row.kind === 4)
    const amount = metric === 'files' ? files : row[metric]
    const { inodeHint: _privateHint, ...publicRow } = row
    return {
      ...publicRow,
      name: row.id === 1 ? this.scan.label : row.name,
      files,
      folders: row.folders || 0,
      shared: row.shared ?? (row.flags & 4 ? row.allocated : 0),
      skips: row.skips ?? (row.kind >= 5 ? 1 : 0),
      last: row.last ?? row.id,
      relative,
      path: join(this.scan.path, relative),
      parentBytes: parent.allocated,
      parentLogical: parent.logical,
      parentFiles: parent.files,
      share: parent[metric] ? (100 * amount) / parent[metric] : 0,
      ...(saved ? { annotation: { ...saved, favourite: Boolean(saved.favourite) } } : {}),
    } as Item
  }
  detail(id = 1, metric: Measure = 'allocated') {
    const item = this.item(this.row(id), metric)
    const trail: Item[] = []
    for (let p = item.parent; p;) {
      const row = this.row(p)
      trail.unshift(this.item(row, metric))
      p = row.parent
    }
    const problems = this.db.prepare('SELECT category,message FROM problem WHERE node=?').all(id)
    return { item, trail, problems }
  }
  private page(rows: Row[], q: Query): Page {
    const { offset, limit } = bounds(q)
    return {
      items: rows.slice(0, limit).map((row) => this.item(row, q.metric)),
      nextOffset: rows.length > limit ? offset + limit : null,
    }
  }
  children(q: Query): Page {
    const { offset, limit } = bounds(q)
    const row = this.folder(q.node)
    const clauses = ['parent=?']
    if (q.kind === 'folders') clauses.push('kind=0')
    if (q.kind === 'files') clauses.push('kind IN (1,4)')
    if (q.hidden === false) clauses.push('flags&1=0')
    const sql =
      'SELECT * FROM node WHERE ' + clauses.join(' AND ') + ' ORDER BY ' + sort(q) + ' LIMIT ? OFFSET ?'
    return this.page(this.db.prepare(sql).all(row.id, limit + 1, offset), q)
  }
  private age() {
    const epoch = Math.floor((this.scan.epoch || this.scan.started) / 1000)
    return (
      "CASE WHEN modified<=0 THEN 'unknown' " +
      Object.entries(ageBands)
        .filter(([, x]) => Number.isFinite(x[1]))
        .map(([name, [, to]]) => 'WHEN modified>' + (epoch - 86400 * to) + " THEN '" + name + "' ")
        .join('') +
      "ELSE 'old' END"
    )
  }
  search(q: Query): Page {
    const { offset, limit } = bounds(q)
    const folder = this.folder(q.node),
      end = this.end(folder)
    const kind = q.facet ? 'files' : q.kind || 'all'
    const field = q.sort || q.metric || 'allocated'
    const sizes = q.metric === 'logical' ? 'logical' : 'allocated'
    const range = this.scope(folder)
    const clauses = [range.sql]
    const params: (string | number)[] = [...range.args]
    if (q.hidden === false) clauses.push('flags&1=0')
    if (q.minBytes != null) {
      clauses.push(sizes + '>=?')
      params.push(q.minBytes)
    }
    if (q.maxBytes != null) {
      clauses.push(sizes + '<=?')
      params.push(q.maxBytes)
    }
    if (q.since != null) {
      clauses.push('modified>=?')
      params.push(q.since)
    }
    if (q.before != null) {
      clauses.push('modified<?')
      params.push(q.before)
    }
    if (q.search) {
      clauses.push("name LIKE ? ESCAPE '\\'")
      params.push(
        q.pattern ? esc(q.search).replace(/\*/g, '%').replace(/\?/g, '_') : '%' + esc(q.search) + '%',
      )
    }
    if (q.facet) {
      const key = q.label ?? ''
      if (q.facet === 'special') {
        if (!Object.hasOwn(special, key)) throw Error('Unknown file category')
        clauses.push('(' + special[key] + ')')
      } else {
        clauses.push(
          (q.facet === 'age' ? this.age() : q.facet === 'extension' ? 'ext' : 'CAST(uid AS TEXT)') + '=?',
        )
        params.push(key)
      }
    }
    const query = (filter: string, index = '') => {
      const sql =
        'SELECT * FROM node ' +
        (index ? 'INDEXED BY ' + index : '') +
        ' WHERE ' +
        [...clauses, filter].join(' AND ') +
        ' ORDER BY ' +
        sort(q) +
        ' LIMIT ? OFFSET ?'
      return this.db.prepare(sql).all(...params, limit + 1, offset)
    }
    const filter = kind === 'folders' ? 'kind=0' : kind === 'files' ? 'kind IN (1,4)' : '1'
    // Starting at the descending partial index avoids sorting tens of millions
    // of rows for every page of the largest files on a whole SSD.
    if (
      kind !== 'all' &&
      (field === 'allocated' || (field === 'logical' && kind === 'files')) &&
      !q.ascending &&
      end - folder.id > 20000
    ) {
      const big = field === 'logical' ? 'large_size' : kind === 'folders' ? 'large_folder' : 'large_disk'
      const rows = query((big === 'large_disk' ? 'kind=1' : filter) + ' AND ' + field + '>=1000000', big)
      if (rows.length > limit || (sizes === field && (q.minBytes ?? 0) >= 1000000)) return this.page(rows, q)
    }
    return this.page(query(filter), q)
  }
  groups(facet: Facet, node = 1, metric: Measure = 'allocated', limit = 100, offset = 0) {
    const folder = this.folder(node)
    const order = metric === 'files' ? 'files' : metric === 'logical' ? 'logical' : 'allocated'
    let rows: Row[]
    if (node === 1 && this.scan.status === 'complete') {
      rows = this.db
        .prepare(
          'SELECT label,allocated,logical,files FROM summary WHERE facet=? ORDER BY ' +
            order +
            ' DESC,label LIMIT ? OFFSET ?',
        )
        .all(facet, limit + 1, offset)
    } else {
      const range = this.scope(folder)
      const totals = 'SUM(allocated) AS allocated,SUM(logical) AS logical,COUNT(*) AS files'
      const clause = ' FROM node WHERE kind IN (1,4) AND ' + range.sql
      if (facet === 'special') {
        rows = Object.entries(special)
          .map(
            ([label, cond]) =>
              ({
                label,
                ...this.db.prepare('SELECT ' + totals + clause + ' AND (' + cond + ')').get(...range.args),
              }) as Row,
          )
          .filter((g) => g.files)
          .sort((a, b) => b[order] - a[order])
          .slice(offset, offset + limit + 1)
      } else {
        const column = facet === 'extension' ? 'ext' : facet === 'owner' ? 'CAST(uid AS TEXT)' : this.age()
        rows = this.db
          .prepare(
            'SELECT ' +
              column +
              ' AS label,' +
              totals +
              clause +
              ' GROUP BY 1 ORDER BY ' +
              order +
              ' DESC,label LIMIT ? OFFSET ?',
          )
          .all(...range.args, limit + 1, offset)
      }
    }
    return {
      groups: rows.slice(0, limit) as Group[],
      nextOffset: rows.length > limit ? offset + limit : null,
    }
  }
  problems(q: Query) {
    const folder = this.folder(q.node),
      { limit, offset } = bounds(q)
    const range = this.scope(folder, 'p.node', true)
    const rows = this.db
      .prepare(
        'SELECT n.*,p.category,p.message FROM problem p JOIN node n ON n.id=p.node WHERE ' +
          range.sql +
          ' ORDER BY p.node LIMIT ? OFFSET ?',
      )
      .all(...range.args, limit + 1, offset)
    return this.page(rows, q)
  }
  duplicates(q: Query) {
    const { limit, offset } = bounds(q),
      folder = this.folder(q.node)
    const range = this.scope(folder)
    const min = Math.max(1000000, q.minBytes || 10000000)
    const rows = this.db
      .prepare(
        'SELECT name,logical,count(*) AS copies,sum(allocated) AS allocated,sum((flags&4)!=0) AS shared FROM node INDEXED BY large_size WHERE kind IN (1,4) AND logical>=1000000 AND logical>=? AND ' +
          range.sql +
          ' GROUP BY name,logical HAVING count(*)>1 ORDER BY allocated DESC,name,logical LIMIT ? OFFSET ?',
      )
      .all(min, ...range.args, limit + 1, offset)
    return {
      groups: rows.slice(0, limit).map((g) => ({
        name: String(g.name),
        logical: Number(g.logical),
        copies: Number(g.copies),
        allocated: Number(g.allocated),
        shared: Number(g.shared),
      })),
      nextOffset: rows.length > limit ? offset + limit : null,
      notice: 'Matches use name and logical size. Contents have not been compared. Clones may share space.',
    }
  }
  matches(q: Query, logical: number, name: string) {
    const { limit, offset } = bounds(q),
      folder = this.folder(q.node)
    const range = this.scope(folder)
    return this.page(
      this.db
        .prepare(
          'SELECT * FROM node INDEXED BY large_size WHERE kind IN (1,4) AND logical>=1000000 AND logical=? AND name=? AND ' +
            range.sql +
            ' ORDER BY id LIMIT ? OFFSET ?',
        )
        .all(logical, name, ...range.args, limit + 1, offset),
      q,
    )
  }
  compare(other: Snapshot, relative: string, metric: Measure = 'allocated', limit = 150, offset = 0) {
    if (this.scan.target !== other.scan.target)
      throw Error('Choose scans of the same target with the same exclusions.')
    if (this.scan.status !== 'complete' || other.scan.status !== 'complete')
      throw Error('Choose two completed scans.')
    const children = (s: Snapshot) => {
      const parent = s.resolve(relative)
      return parent
        ? (s.db
            .prepare('SELECT id,name,kind,allocated,logical,files FROM node WHERE parent=?')
            .all(parent) as Row[])
        : []
    }
    const before = new Map(children(other).map((row) => [row.name, row]))
    const rows: Difference[] = []
    function append(a?: Row, b?: Row) {
      const count = (v?: Row) => v?.files ?? Number(v?.kind === 1 || v?.kind === 4)
      rows.push({
        name: a?.name ?? b?.name,
        kind: a?.kind ?? b?.kind,
        current: a?.id ?? null,
        previous: b?.id ?? null,
        allocated: a?.allocated ?? 0,
        logical: a?.logical ?? 0,
        files: count(a),
        priorAllocated: b?.allocated ?? 0,
        priorLogical: b?.logical ?? 0,
        priorFiles: count(b),
      })
    }
    for (const a of children(this)) {
      append(a, before.get(a.name))
      before.delete(a.name)
    }
    for (const b of before.values()) append(undefined, b)
    const delta = (r: Difference) =>
      Math.abs(
        metric === 'files'
          ? r.files - r.priorFiles
          : metric === 'logical'
            ? r.logical - r.priorLogical
            : r.allocated - r.priorAllocated,
      )
    rows.sort((a, b) => delta(b) - delta(a) || a.name.localeCompare(b.name))
    return {
      rows: rows.slice(offset, offset + limit),
      nextOffset: rows.length > offset + limit ? offset + limit : null,
    }
  }
}
export function read<T>(catalog: Catalog, id: string, fn: (s: Snapshot) => T) {
  const snap = new Snapshot(catalog, id)
  try {
    return fn(snap)
  } finally {
    snap.close()
  }
}

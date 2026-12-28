import { createContext, useContext, useState, useEffect, useRef } from 'react'
import type { Action, Result } from '../core/api'
import type { Scan, Volume, Item, Annotation, Preset, Measure, Query, Sort } from '../core/types'
import { canBrowse, isLive } from '../core/types'
export type { Scan, Volume, Item, Annotation, Measure, Query, Sort }
export type Sync = {
  scans: Scan[]
  reviews: Annotation[]
  presets: Preset[]
  changes: number
  watches: Result<'list_live_updates'>['watches']
  plans: Result<'list_cleanup_plans'>['plans']
  cacheBytes: number
}
export type Selected = { scan: string; item: Item }
export type Tab = 'tree' | 'map' | 'largest' | 'breakdown' | 'matches' | 'changes' | 'issues'
export type Filters = Omit<Query, 'scan' | 'node' | 'offset' | 'limit'>
export type Route = {
  page: 'overview' | 'drive' | 'history' | 'reviews' | 'search' | 'insights' | 'recovery' | 'resources'
  processIdentity?: string
  suggestion?: 'terminate' | 'kill'
  insight?: 'timeline' | 'developer' | 'apps' | 'system' | 'duplicates' | 'coverage'
  plan?: string
  planRev?: number
  follow?: boolean
  volume?: string
  scan?: string
  node?: number
  tab?: Tab
  filters?: Filters
  previous?: string
  relative?: string
}
export type Modal = 'settings' | 'guide' | 'export' | 'scan' | 'find' | 'keep' | 'coverage' | 'batch'
export type Prefs = {
  theme: 'light' | 'dark' | 'system'
  sampleEvery: number
  units: 'decimal' | 'binary' | 'bytes'
  compact: boolean
  hidden: boolean
  cols: string[]
  metric: Measure
  sidebar: boolean
  showSystem: boolean
  navigator: boolean
  navWidth: number
  shading: boolean
  chart: 'map' | 'bar' | 'pie'
  widths: Record<string, number>
}
export const defaults: Prefs = {
  theme: 'system',
  sampleEvery: 0,
  units: 'decimal',
  compact: false,
  hidden: true,
  cols: ['allocated', 'logical', 'share', 'files', 'folders', 'modified'],
  metric: 'allocated',
  sidebar: true,
  showSystem: false,
  navigator: false,
  navWidth: 275,
  shading: false,
  chart: 'map',
  widths: {},
}
export const start: Route = { page: 'overview' }
export interface Model extends Sync {
  checkingDrives: boolean
  driveError: string
  route: Route
  volumes: Volume[]
  volume?: Volume
  scan?: Scan
  folder?: Item
  trail: Item[]
  tab: Tab
  basket: Selected[]
  toggleItem: (value: Selected) => void
  isPicked: (scan: string, node: number) => boolean
  clearItems: () => void
  delta: (scan: Scan, item?: Item) => Promise<void>
  selection?: Selected
  inspect: boolean
  prefs: Prefs
  select: (value?: Selected, open?: boolean) => void
  go: (value: Route, replace?: boolean) => void
  focus: (scan: string, node?: number, tab?: Tab) => void
  menu: (value: Selected, x: number, y: number) => void
  begin: (volume?: Volume, path?: string, source?: Scan) => void
  modal: (value?: Modal) => void
  set: (v: Partial<Prefs>) => void
  notify: (message: string) => void
  refresh: (drives?: boolean) => Promise<void>
  report: (error: unknown) => void
  copy: (text: string) => void
  reveal: (v: Selected) => void
  save: (v: Selected, edits: Partial<Annotation>) => Promise<void>
}
export const Context = createContext<Model>(null as any)
export const useApp = () => useContext(Context)

declare global {
  interface Window {
    canopy: {
      run: (op: string, data?: unknown) => Promise<any>
      receive: (fn: (event: string, value?: string) => void) => () => void
    }
  }
}
export function call<T extends Action>(op: T, data: unknown = {}): Promise<Result<T>> {
  return window.canopy.run(op, data)
}
export const local = window.canopy.run
export const errorText = (err: unknown) =>
  (err instanceof Error ? err.message : String(err))
    .replace(/^.*?Error invoking remote method [^:]*:run['"]:\s*/, '')
    .replace(/^Error:\s*/, '')
export function useAsync<T>(fn: () => Promise<T>, key: string, active = true, rev?: number) {
  const [v, update] = useState<{ key: string; data?: T; error?: string; loading: boolean }>({
    key: '',
    loading: true,
  })
  const ref = useRef(fn)
  ref.current = fn
  useEffect(() => {
    if (!active) return
    let ok = true
    update((old) => ({ key, loading: true, data: old.key === key ? old.data : undefined }))
    ref.current().then(
      (data) => ok && update({ key, data, loading: false }),
      (err) => ok && update({ key, error: errorText(err), loading: false }),
    )
    return () => {
      ok = false
    }
  }, [key, active, rev])
  return v.key === key ? v : { data: undefined, error: undefined, loading: true }
}
const decimals = [0, 1, 2, 3].map(
  (maximumFractionDigits) => new Intl.NumberFormat('en-GB', { maximumFractionDigits }),
)
const countFmt = new Intl.NumberFormat('en-GB')
export const num = (n: number) => countFmt.format(Number(n || 0))
export function fmt(n: number, units: Prefs['units'] = 'decimal', precision?: number) {
  if (!Number.isFinite(n)) return '—'
  if (n === 0) return '0 B'
  const base = units === 'binary' ? 1024 : 1000
  const suffixes =
    base === 1000 ? ['B', 'KB', 'MB', 'GB', 'TB', 'PB'] : ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
  const i =
    units === 'bytes'
      ? 0
      : Math.max(0, Math.min(Math.floor(Math.log(Math.abs(n)) / Math.log(base) + 1e-10), 5))
  const scaled = n / base ** i
  const digits = i === 0 ? 0 : (precision ?? (Math.abs(scaled) < 10 ? 2 : 1))
  return (
    (decimals[digits] ?? new Intl.NumberFormat('en-GB', { maximumFractionDigits: digits })).format(scaled) +
    ' ' +
    suffixes[i]
  )
}
export function amount(n: number, prefs: Prefs) {
  return prefs.metric === 'files' ? num(n) : fmt(n, prefs.units)
}
export function pct(n: number) {
  if (!n || !Number.isFinite(n)) return '0%'
  return n > 0 && n < 0.1 ? '<0.1%' : Number(n.toFixed(1)) + '%'
}
const dateFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const timeFmt = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
})
export const date = (s: number) => (s ? dateFmt.format(s * 1000) : '—')
export const when = (ms: number) => (ms ? timeFmt.format(ms).replace(' at ', ' ') : '—')
const detailedFmt = new Intl.DateTimeFormat('en-GB', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})
export const stamp = (ms: number) => (ms ? detailedFmt.format(ms) : '—')
export const itemDate = (s: number) => stamp(s * 1000)
export const plural = (n: number, label: string) => num(n) + ' ' + label + (n === 1 ? '' : 's')
export function duration(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60
    ? s + 's'
    : s < 3600
      ? Math.floor(s / 60) + 'm ' + (s % 60) + 's'
      : Math.floor(s / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm'
}
export const title = (v: Volume) =>
  v.mount === '/System/Volumes/Data'
    ? v.name.replace(/ - Data$/, '')
    : v.mount === '/'
      ? v.name + ' · System'
      : v.name
export const descriptor = (v: Volume) =>
  v.kind === 'image'
    ? 'Disk image'
    : v.kind === 'snapshot'
      ? 'Backup snapshot'
      : v.kind === 'network'
        ? 'Network drive'
        : (v.kind === 'internal' ? 'Internal' : 'External') + (v.solid ? ' SSD' : ' drive')
export const pathForDisplay = (path: string) =>
  path.replace(
    /^\/System\/Volumes\/Data(?=\/(?:Users|Applications|Library|private|opt|usr\/local)(?:\/|$))/,
    '',
  )
export function rootScan(volumeId: string, scans: Scan[]) {
  const matching = scans.filter(
    (s) => s.volume.id === volumeId && s.path === s.volume.mount && !s.excludes.length,
  )
  return matching.find((s) => canBrowse(s) || (isLive(s) && !s.base)) ?? matching[0]
}
export const volumeScan = (v: Volume, scans: Scan[]) => rootScan(v.id, scans)
export const standardDrive = (v: Volume) => !v.aux && (v.kind === 'internal' || v.kind === 'external')
export function indexedVolumes(scans: Scan[]) {
  const latest = new Map<string, Scan>()
  for (const s of scans) {
    if (
      s.status !== 'complete' ||
      s.path !== s.volume.mount ||
      s.volume.aux ||
      s.volume.kind === 'snapshot' ||
      s.excludes.length
    )
      continue
    if (!latest.has(s.volume.id)) latest.set(s.volume.id, s)
  }
  return [...latest.values()]
}
export const liveKey = (s?: Scan) => (s && isLive(s) ? Math.floor(s.heartbeat / 4500) : s?.finished || 0)
export const palette = [
  '#14998b',
  '#608fe9',
  '#9281db',
  '#edac56',
  '#e47986',
  '#5eb8ca',
  '#7cbb87',
  '#b586c8',
  '#e79368',
  '#8b9dac',
]
export const colour = (index: number) => palette[index % palette.length]
export const fullPath = (s: string, id: number) => 'canopy://scan/' + s + '/' + id
export function driveGroups(volumes: Volume[]) {
  const result = new Map<string, Volume[]>()
  for (const v of volumes) {
    if (v.kind === 'snapshot') continue
    if (!result.has(v.group)) result.set(v.group, [])
    result.get(v.group)!.push(v)
  }
  return [...result.values()]
}
export const tabs: { key: Tab; name: string }[] = [
  { key: 'tree', name: 'Folder tree' },
  { key: 'map', name: 'Treemap' },
  { key: 'largest', name: 'Largest files' },
  { key: 'breakdown', name: 'Breakdown' },
  { key: 'matches', name: 'Duplicates' },
  { key: 'changes', name: 'Changes' },
  { key: 'issues', name: 'Skipped' },
]
export function rowStub(v: Volume, s?: Scan): Item {
  return {
    id: 1,
    parent: 0,
    name: s?.label || title(v),
    relative: '',
    path: s?.path || v.mount,
    kind: 0,
    allocated: s?.allocated || 0,
    logical: s?.logical || 0,
    files: s?.files || 0,
    folders: s?.folders || 0,
    skips: s?.skips || 0,
    shared: s?.shared || 0,
    modified: 0,
    accessed: 0,
    birth: 0,
    flags: 0,
    ext: '',
    parentBytes: 0,
    parentLogical: 0,
    parentFiles: 0,
    share: 100,
    uid: -1,
    last: isLiveOrEmpty(s) ? 0 : 1,
  }
}
function isLiveOrEmpty(s?: Scan) {
  return !s || isLive(s)
}

export type DriveKind = 'internal' | 'external' | 'image' | 'network' | 'snapshot'
export interface Volume {
  id: string
  name: string
  mount: string
  group: string
  device: string
  physical: string
  drive: string
  kind: DriveKind
  fs: string
  connection: string
  role: string
  aux: boolean
  total: number
  free: number
  used: number
  volumeUsed: number
  readOnly: boolean
  solid: boolean
  encrypted: boolean | null
  locked?: boolean
  warning?: string
}
export type Status = 'queued' | 'running' | 'paused' | 'complete' | 'cancelled' | 'failed' | 'history'
export type RefreshMode = 'full' | 'legacy' | 'branch' | 'live' | 'incremental'
export interface Scan {
  method: RefreshMode
  base: string
  cursor: string
  epoch: number
  refreshed: number
  added: number
  removed: number
  compacted: number
  id: string
  path: string
  label: string
  target: string
  volume: Volume
  status: Status
  action: string
  started: number
  finished: number
  heartbeat: number
  current: string
  message: string
  allocated: number
  logical: number
  files: number
  folders: number
  skips: number
  errors: number
  shared: number
  links: number
  hardlinks: number
  hardBytes: number
  placeholders: number
  cacheBytes: number
  kept: number
  rev: number
  excludes: string[]
}
export const kinds = [
  'folder',
  'file',
  'symlink',
  'special',
  'hard link',
  'mount',
  'unreadable',
  'cloud folder',
  'excluded',
] as const
export const labels = ['none', 'review', 'keep', 'archive', 'resolved'] as const
export type Label = (typeof labels)[number]
export interface Annotation {
  target: string
  relative: string
  note: string
  label: Label
  favourite: boolean
  rev: number
  updated: number
}
export interface Item {
  id: number
  parent: number
  name: string
  kind: number
  allocated: number
  logical: number
  modified: number
  accessed: number
  birth: number
  uid: number
  flags: number
  ext: string
  files: number
  folders: number
  last: number
  skips: number
  shared: number
  relative: string
  path: string
  parentBytes: number
  parentLogical: number
  parentFiles: number
  share: number
  category?: string
  message?: string
  annotation?: Annotation
}
export type Measure = 'allocated' | 'logical' | 'files'
export const sorts = [
  'name',
  'kind',
  'allocated',
  'logical',
  'modified',
  'files',
  'folders',
  'accessed',
  'birth',
  'uid',
  'shared',
  'skips',
] as const
export type Sort = (typeof sorts)[number]
export const facets = ['extension', 'owner', 'age', 'special'] as const
export type Facet = (typeof facets)[number]
export interface Group {
  label: string
  title?: string
  allocated: number
  logical: number
  files: number
}
// An expansion of an entire level is split into small, independent reads.
export const expansionBatchSize = 4
export const folderPageSize = 250
export interface Page {
  items: Item[]
  nextOffset: number | null
}
export type Query = {
  scan: string
  node?: number
  limit?: number
  offset?: number
  sort?: Sort
  ascending?: boolean
  search?: string
  pattern?: boolean
  kind?: 'files' | 'folders' | 'all'
  minBytes?: number
  maxBytes?: number
  facet?: Facet
  label?: string
  since?: number
  before?: number
  hidden?: boolean
  metric?: Measure
}
export type Difference = {
  name: string
  current: number | null
  previous: number | null
  kind: number
  allocated: number
  logical: number
  files: number
  priorAllocated: number
  priorLogical: number
  priorFiles: number
}
export type Preset = {
  id: string
  name: string
  filters: Omit<Query, 'scan' | 'node'>
  rev: number
  updated: number
}
export const isLive = (s: Scan) => ['running', 'paused', 'queued'].includes(s.status)
export const canBrowse = (s: Scan) =>
  s.status === 'complete' || ((s.status === 'running' || s.status === 'paused') && Boolean(s.current))

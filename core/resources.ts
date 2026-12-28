// Shared by the WebKit view and local integrations. The native snapshot is
// compact and contains neither command lines nor environment variables.
export type ProcessTuple = [
  pid: number,
  parent: number,
  uid: number,
  startedUs: number,
  identity: string,
  name: string,
  app: string,
  responsible: number,
  protection: number,
  state: number,
  threads: number,
  memory: number,
  resident: number,
  peak: number,
  cpuUs: number,
  read: number,
  written: number,
  wakeups: number,
]
export type MemoryDetail = {
  identity: string
  residentPeak: number
  compressed: number
  compressedPeak: number
  internal: number
  external: number
  reusable: number
  regions: number
  graphics?: number
  media?: number
  neural?: number
}
export type RawSample = {
  selectedMemory?: MemoryDetail
  at: number
  us: number
  uid: number
  total: number
  free: number
  wired: number
  compressed: number
  fileBacked: number
  speculative: number
  purgeable: number
  swap: number
  swapCapacity: number
  swapIn: number
  swapOut: number
  pressure: number
  cores: number
  user: number
  system: number
  idle: number
  nice: number
  skipped: number
  rows: ProcessTuple[]
}
export type Metric = number | null
export const resourceSorts = [
  'memory',
  'resident',
  'cpu',
  'change',
  'readRate',
  'writeRate',
  'threads',
  'name',
  'pid',
] as const
export type ResourceSort = (typeof resourceSorts)[number]
export type ResourceKind = 'application' | 'service' | 'system'
export type Totals = {
  memory: Metric
  resident: Metric
  cpu: Metric
  change: Metric
  readRate: Metric
  writeRate: Metric
  threads: Metric
}
export type ResourceProcess = Totals & {
  identity: string
  pid: number
  parent: number
  parentName: string | null
  hostPid: number | null
  uid: number
  mine: boolean
  started: number
  name: string
  group: string
  groupId: string
  kind: ResourceKind
  state: string
  protectedReason: string | null
  peak: Metric
  cpuTimeMs: Metric
  readBytes: Metric
  writtenBytes: Metric
  wakeups: Metric
}
export type ResourceGroup = Totals & {
  name: string
  groupId: string
  kind: ResourceKind
  members: ResourceProcess[]
  limited: number
  uid: number
  mine: boolean
}
export type ResourceRecord = ResourceProcess | ResourceGroup
const guardReasons = [
  null,
  'Owned by another account.',
  'Protected system or session process.',
  'Canopy and its data service are protected.',
  'The identity or permissions could not be verified.',
]
const states = ['Unknown', 'Starting', 'Running or ready', 'Sleeping', 'Stopped', 'Exited']
const present = (n: number) => (n < 0 ? null : n)
const clean = (v: string) =>
  v
    .replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, ' ')
    .slice(0, 256)
    .trim()
const percent = (n: number) => Math.round(n * 100) / 100
function rate(now: number, before: number | undefined, seconds: number) {
  if (before === undefined || before < 0 || seconds <= 0 || now < before) return null
  return Math.round((now - before) / seconds)
}
function cpuSummary(a: RawSample, prev?: RawSample) {
  const empty = { usage: null, user: null, system: null }
  if (!prev) return empty
  // The kernel uses unsigned 32-bit ticks. Allow wrap of a single counter.
  const sys = (a.system - prev.system) >>> 0
  const user = ((a.user - prev.user) >>> 0) + ((a.nice - prev.nice) >>> 0)
  const total = user + sys + ((a.idle - prev.idle) >>> 0)
  if (!total) return empty
  return {
    usage: percent((100 * (user + sys)) / total),
    user: percent((100 * user) / total),
    system: percent((100 * sys) / total),
  }
}
function sum(prev: Metric, current: Metric) {
  if (current === null) return prev
  return current + (prev ?? 0)
}
export function aggregate(processes: ResourceProcess[], baseline?: Map<string, number>) {
  const result = new Map<string, ResourceGroup>()
  for (const row of processes) {
    let group = result.get(row.groupId)
    if (!group) {
      group = {
        name: row.group,
        groupId: row.groupId,
        kind: row.kind,
        uid: row.uid,
        mine: row.mine,
        members: [],
        limited: 0,
        memory: null,
        resident: null,
        cpu: null,
        threads: null,
        readRate: null,
        writeRate: null,
        change: null,
      }
      result.set(row.groupId, group)
    }
    group.members.push(row)
    if (row.memory === null) group.limited++
    group.memory = sum(group.memory, row.memory)
    group.resident = sum(group.resident, row.resident)
    group.threads = sum(group.threads, row.threads)
    group.cpu = sum(group.cpu, row.cpu)
    group.readRate = sum(group.readRate, row.readRate)
    group.writeRate = sum(group.writeRate, row.writeRate)
  }
  for (const group of result.values()) {
    const initial = baseline?.get(group.groupId)
    if (group.memory !== null && !group.limited && initial !== undefined)
      group.change = group.memory - initial
    if (group.cpu !== null) group.cpu = percent(group.cpu)
  }
  return [...result.values()]
}
export type Baseline = { at: number; memory: Map<string, number> }
export function baselineOf(frame: Frame): Baseline {
  const memory = new Map<string, number>()
  for (const p of frame.processes) if (p.memory !== null) memory.set(p.identity, p.memory)
  for (const g of frame.groups) if (!g.limited && g.memory !== null) memory.set(g.groupId, g.memory)
  return { at: frame.at, memory }
}
export function measure(raw: RawSample, before?: RawSample, base?: Baseline) {
  const elapsedUs = before ? raw.us - before.us : 0
  // Don't show a stale rate spanning sleep, paused sampling or a clock jump.
  if (
    !before ||
    elapsedUs < 20000 ||
    elapsedUs > 30000000 ||
    Math.abs(raw.at - before.at - elapsedUs / 1000) > 2500
  )
    before = undefined
  const seconds = before ? elapsedUs / 1e6 : 0
  const prior = new Map(before?.rows.map((r) => [r[4], r]))
  const current = new Map(raw.rows.map((r) => [r[0], r]))
  let readRate: Metric = null,
    writeRate: Metric = null,
    limited = 0,
    paired = 0
  const processes: ResourceProcess[] = []
  for (const r of raw.rows) {
    const [
      pid,
      parent,
      uid,
      started,
      identity,
      file,
      app,
      responsible,
      protection,
      state,
      threads,
      physical,
      resident,
      peak,
      us,
      read,
      written,
      wakeups,
    ] = r
    const old = prior.get(identity)
    const name = clean(file) || 'Process ' + pid
    const host = current.get(responsible)
    const source = current.get(parent)
    const related = host && host[2] === uid && host[3] <= started && host[6] ? host : undefined
    const appName = clean(app || related?.[6] || '')
    const kind = appName ? 'application' : protection === 2 || uid !== raw.uid ? 'system' : 'service'
    const group = appName || name
    const groupId = kind + ':' + uid + ':' + group
    const memory = present(physical)
    const initial = base?.memory.get(identity)
    const cpu = old && old[14] >= 0 && us >= old[14] ? percent((100 * (us - old[14])) / elapsedUs) : null
    const reading = rate(read, old?.[15], seconds),
      writing = rate(written, old?.[16], seconds)
    if (memory === null) limited++
    if (cpu !== null) paired++
    readRate = sum(readRate, reading)
    writeRate = sum(writeRate, writing)
    processes.push({
      identity,
      pid,
      parent,
      parentName: source && source[3] <= started ? clean(source[5]) : null,
      uid,
      mine: uid === raw.uid,
      hostPid: related?.[0] ?? null,
      // Keep microseconds. A PID can be reparented within the same millisecond.
      started: started / 1000,
      name,
      group,
      groupId,
      kind,
      state: states[state] || 'Unknown',
      protectedReason: protection === 0 ? null : guardReasons[protection] || guardReasons[4],
      threads: present(threads),
      memory,
      resident: present(resident),
      peak: present(peak),
      cpu,
      cpuTimeMs: us >= 0 ? Math.round(us / 1000) : null,
      readBytes: present(read),
      writtenBytes: present(written),
      wakeups: present(wakeups),
      readRate: reading,
      writeRate: writing,
      change: initial !== undefined && memory !== null ? memory - initial : null,
    })
  }
  // Wired and compressed bytes are distinct from free and cached pages.
  // Clamp a racing counter snapshot to physical capacity.
  const wired = Math.min(raw.total, raw.wired)
  const compressed = Math.min(raw.total - wired, raw.compressed)
  // XNU includes speculative disk pages in the free and pageable external
  // counts. Subtract their overlap once, even while the counters are racing.
  const speculative = Math.min(raw.free, raw.fileBacked, raw.speculative)
  const available = Math.min(
    raw.total - wired - compressed,
    raw.free + raw.fileBacked - speculative + raw.purgeable,
  )
  const used = raw.total - available
  const memory = {
    total: raw.total,
    used,
    available,
    wired,
    compressed,
    otherUsed: used - wired - compressed,
    free: raw.free,
    fileBacked: raw.fileBacked,
    speculative,
    purgeable: raw.purgeable,
    pressure:
      raw.pressure === 1
        ? 'normal'
        : raw.pressure === 2
          ? 'warning'
          : raw.pressure === 4
            ? 'critical'
            : 'unknown',
    swapUsed: present(raw.swap),
    swapCapacity: present(raw.swapCapacity),
    swapInRate: rate(raw.swapIn, before?.swapIn, seconds),
    swapOutRate: rate(raw.swapOut, before?.swapOut, seconds),
  }
  return {
    at: raw.at,
    selectedMemory: raw.selectedMemory ?? null,
    intervalMs: Math.round(seconds * 1000),
    baselineAt: base?.at ?? null,
    memory,
    cpu: { cores: raw.cores, ...cpuSummary(raw, before) },
    disk: { readRate, writeRate },
    coverage: {
      listed: processes.length,
      measured: processes.length - limited,
      limited,
      skipped: raw.skipped,
      paired,
    },
    processes,
    groups: aggregate(processes, base?.memory),
  }
}
export type Frame = ReturnType<typeof measure>
// Leave headroom when a job is already saturating the Mac. Separate return
// and entry thresholds keep the interval steady around a busy CPU reading.
export function automaticIntervalMs(cpu: Metric, pressure: string, previous: 2000 | 5000) {
  if (pressure === 'warning' || pressure === 'critical' || (cpu !== null && cpu >= 85)) return 5000
  if (cpu === null || cpu > 70) return previous
  return 2000
}
export function compareResources(sort: ResourceSort, ascending = false) {
  return (a: ResourceRecord, b: ResourceRecord) => {
    const sign = ascending ? 1 : -1
    if (sort === 'name')
      return sign * a.name.localeCompare(b.name) || a.uid - b.uid || a.groupId.localeCompare(b.groupId)
    const n = sort === 'pid' ? ('pid' in a ? a.pid : null) : a[sort]
    const m = sort === 'pid' ? ('pid' in b ? b.pid : null) : b[sort]
    if (n === null && m !== null) return 1
    if (m === null && n !== null) return -1
    return (
      sign * ((n ?? 0) - (m ?? 0)) ||
      a.name.localeCompare(b.name) ||
      ('pid' in a && 'pid' in b ? a.pid - b.pid : a.groupId.localeCompare(b.groupId))
    )
  }
}
export function matchesProcess(row: ResourceProcess, search: string) {
  if (!search) return true
  if (/^\d+$/.test(search)) return String(row.pid) === search
  return (row.name + ' ' + row.group).toLowerCase().includes(search.toLowerCase())
}
export const resourceNotice =
  'Memory is the macOS process footprint in bytes. It includes compressed or paged-out charges and can exceed physical RAM in aggregate. Resident pages can be shared. Neither predicts what quitting would free. CPU is per core for processes, across all cores for the Mac. Disk rates are bytes per second for measured processes. Unavailable counters are null. Name groups are estimates and include their members.'
export const monitorLink =
  /^canopy:\/\/resources(?:\/([1-9]\d{0,8}-\d{12,17}-(?:[0-9a-f]{32}|limited))(?:\/(terminate|kill))?)?$/
export const processKey = /^[1-9]\d{0,8}-\d{12,17}-(?:[0-9a-f]{32}|limited)$/

// A process tree is independent of bundle-name grouping. An app can have
// multiple launchd roots. Child links only count if the parent predates the
// child. A new holder of the same PID must never inherit the old branch.
export function processFamily(processes: ResourceProcess[], root: ResourceProcess) {
  const byPid = new Map(processes.map((p) => [p.pid, p]))
  const links = new Map<number, ResourceProcess[]>()
  for (const row of processes) {
    const parent = byPid.get(row.parent)
    if (!parent || parent.started > row.started || parent.pid === row.pid) continue
    const list = links.get(parent.pid) || []
    list.push(row)
    links.set(parent.pid, list)
  }
  const ancestors: ResourceProcess[] = []
  const seen = new Set([root.pid])
  let current = root
  while (!seen.has(current.parent) && ancestors.length < 64) {
    const parent = byPid.get(current.parent)
    if (!parent || parent.started > current.started) break
    ancestors.push(parent)
    seen.add(parent.pid)
    current = parent
  }
  const entries: { process: ResourceProcess; depth: number }[] = []
  const stack = [{ process: root, depth: 0 }]
  const compare = compareResources('memory', true)
  let memory: Metric = null,
    limited = 0
  while (stack.length) {
    const item = stack.pop()!
    const p = item.process
    entries.push(item)
    memory = sum(memory, p.memory)
    if (p.memory === null) limited++
    for (const next of (links.get(p.pid) || []).sort(compare)) {
      if (seen.has(next.pid)) continue
      seen.add(next.pid)
      stack.push({ process: next, depth: item.depth + 1 })
    }
  }
  return { ancestors, entries, memory, limited }
}

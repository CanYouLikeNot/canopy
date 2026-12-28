import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { helper } from './paths'
import {
  baselineOf,
  processFamily,
  compareResources,
  matchesProcess,
  measure,
  resourceNotice,
  type RawSample,
  type Frame,
  type ResourceProcess,
  type ResourceGroup,
  type ResourceSort,
} from './resources'

const run = promisify(execFile)
type Native = {
  resources: (identity?: string) => string
  processPath: (pid: number, identity: string) => string
}
let addon: Native | undefined
function native() {
  if (!addon) {
    const file = join(dirname(helper()), 'canopy-system.node')
    addon = createRequire(file)(file)
  }
  return addon!
}
export function resourceSnapshot(identity?: string): RawSample {
  return JSON.parse(native().resources(identity || ''))
}
const delay = 450
async function observe(pid?: number, expected?: string) {
  const start = resourceSnapshot()
  await wait(delay)
  const key = pid ? start.rows.find((r) => r[0] === pid)?.[4] : undefined
  return measure(
    resourceSnapshot(key && (!expected || key === expected) ? key : undefined),
    start,
    baselineOf(measure(start)),
  )
}
function select(frame: Frame, pid: number, identity?: string) {
  const p = frame.processes.find((p) => p.pid === pid)
  if (!p || (identity && p.identity !== identity))
    throw Error('This process exited or its identity changed. Select a new reading.')
  return p
}
function summary(g: ResourceGroup) {
  const { members, ...fields } = g
  return { ...fields, count: members.length }
}
function totals(frame: Frame) {
  const { processes, groups, ...overview } = frame
  return overview
}
function brief(p: ResourceProcess) {
  const { pid, identity, name, memory, cpu } = p
  return { pid, identity, name, memory, cpu }
}
export async function resourceOverview(limit = 8) {
  const frame = await observe()
  return {
    ...totals(frame),
    topGroups: frame.groups
      .filter((g) => g.memory !== null)
      .sort(compareResources('memory'))
      .slice(0, Math.min(20, limit))
      .map(summary),
    notice: resourceNotice,
  }
}
type Options = {
  view?: 'groups' | 'processes'
  scope?: 'mine' | 'system' | 'applications' | 'services' | 'all'
  groupId?: string
  parent?: number
  family?: string
  search?: string
  sort?: ResourceSort
  ascending?: boolean
  offset?: number
  minBytes?: number
  limit?: number
  sampleId?: string
}
const pageLifeMs = 45_000
const pages = new Map<string, { frame: Frame; until: number; timer: NodeJS.Timeout }>()
function releasePage(id: string) {
  const entry = pages.get(id)
  if (entry) clearTimeout(entry.timer)
  pages.delete(id)
}
function holdPage(id: string, frame: Frame) {
  // A Codex connection can stay idle for hours. Release the process list
  // on expiry even if the client never requests the next page.
  while (pages.size >= 3) releasePage(pages.keys().next().value!)
  const timer = setTimeout(releasePage, pageLifeMs, id).unref()
  pages.set(id, { frame, until: Date.now() + pageLifeMs, timer })
}
export async function processPage(options: Options) {
  const {
    sort = 'memory',
    ascending = false,
    scope = 'all',
    offset = 0,
    search = '',
    groupId,
    parent,
    family,
    minBytes,
    view = groupId || family || parent !== undefined ? 'processes' : 'groups',
  } = options
  if (view === 'groups' && (groupId || family || parent !== undefined || sort === 'pid'))
    throw Error('Use the processes view for a group, a parent PID or PID sorting.')
  const limit = Math.min(options.limit ?? 30, 200)
  const sampleId = options.sampleId ?? randomUUID()
  const cached = pages.get(sampleId)
  if (options.sampleId && (!cached || cached.until <= Date.now()))
    throw Error('This sample expired. Start again without sampleId or offset.')
  const frame = cached?.frame ?? (await observe())
  if (!cached) holdPage(sampleId, frame)
  const within = (r: ResourceProcess | ResourceGroup) =>
    (scope === 'all' ||
      (scope === 'mine'
        ? r.mine
        : scope === 'applications'
          ? r.kind === 'application'
          : scope === 'services'
            ? r.kind === 'service'
            : r.kind === 'system')) &&
    (minBytes === undefined || (r.memory !== null && r.memory >= minBytes))
  const matches = (p: ResourceProcess) => matchesProcess(p, search.trim())
  const order = compareResources(sort, ascending)
  const common = {
    at: frame.at,
    intervalMs: frame.intervalMs,
    view,
    sampleId,
    coverage: frame.coverage,
    sampleExpiresAt: pages.get(sampleId)!.until,
    notice: resourceNotice,
  }
  if (view === 'groups') {
    const all = frame.groups.filter((g) => within(g) && g.members.some(matches)).sort(order)
    return {
      ...common,
      total: all.length,
      groups: all.slice(offset, offset + limit).map(summary),
      nextOffset: all.length > offset + limit ? offset + limit : null,
    }
  }
  const withinBranch = family
    ? processFamily(frame.processes, select(frame, Number(family.split('-')[0]), family)).entries.map(
        (e) => e.process,
      )
    : frame.processes
  const all = withinBranch
    .filter(
      (p) =>
        within(p) &&
        (!groupId || p.groupId === groupId) &&
        (parent === undefined || p.parent === parent) &&
        matches(p),
    )
    .sort(order)
  return {
    ...common,
    total: all.length,
    processes: all.slice(offset, offset + limit),
    nextOffset: all.length > offset + limit ? offset + limit : null,
  }
}
export async function processInfo(pid: number, identity?: string, includePath = false) {
  const frame = await observe(pid, identity)
  const entry = select(frame, pid, identity)
  const family = processFamily(frame.processes, entry)
  const parent = family.ancestors[0]
  const children = frame.processes
    .filter((p) => p.parent === pid && p.started >= entry.started)
    .sort(compareResources('memory'))
  let executable: string | null = null,
    service: string | null = null
  let supplementaryResident: number | null = null
  // Only a single explicitly selected process can reveal its executable.
  // Never obtain arguments, environment variables, documents or window titles.
  if (entry.mine) {
    if (includePath && entry.memory !== null) {
      try {
        executable = native().processPath(pid, entry.identity)
      } catch {}
    }
    if (entry.parent === 1)
      try {
        const { stdout } = await run('/bin/launchctl', ['list'], {
          encoding: 'utf8',
          timeout: 2500,
          maxBuffer: 2097152,
        })
        const row = stdout.split('\n').find((line) => line.startsWith(String(pid) + '\t'))
        service =
          row
            ?.split('\t')[2]
            ?.trim()
            .slice(0, 256)
            .replace(/[\x00-\x1f\x7f\u2028-\u202e\u2066-\u2069]/g, ' ') || null
      } catch {}
  }
  // Some system tasks expose a resident size only via macOS's ps. This
  // separate field is never added to, or substituted for, the footprint.
  if (entry.resident === null)
    try {
      const { stdout } = await run('/bin/ps', ['-p', String(pid), '-o', 'rss='], {
        encoding: 'utf8',
        timeout: 2500,
        maxBuffer: 1024,
      })
      if (/^\s*\d+\s*$/.test(stdout)) supplementaryResident = Number(stdout) * 1024
    } catch {}
  select(measure(resourceSnapshot()), pid, entry.identity)
  return {
    at: frame.at,
    intervalMs: frame.intervalMs,
    process: entry,
    memoryDetails: frame.selectedMemory?.identity === entry.identity ? frame.selectedMemory : null,
    executable,
    service,
    supplementaryResident,
    parent: parent ? brief(parent) : null,
    ancestors: family.ancestors.map(brief),
    branch: {
      count: family.entries.length,
      memory: family.memory,
      limited: family.limited,
      includesSelected: true,
    },
    children: children.slice(0, 30).map(brief),
    childCount: children.length,
    canRequestReview: !entry.protectedReason,
    notice: resourceNotice,
  }
}
let sampling = 0
export async function sampleResources({
  samples = 4,
  intervalMs = 1000,
  identity,
  limit = 10,
}: {
  samples?: number
  intervalMs?: number
  identity?: string
  limit?: number
}) {
  if (sampling >= 2) throw Error('Two readings are already in progress. Wait for a sample to finish.')
  sampling++
  try {
    const pid = identity ? Number(identity.split('-')[0]) : undefined
    const start = resourceSnapshot()
    const first = measure(start),
      base = baselineOf(first)
    const initial = pid ? select(first, pid, identity) : undefined
    const point = (f: Frame, p?: ResourceProcess) => ({
      at: f.at,
      intervalMs: f.intervalMs,
      pressure: f.memory.pressure,
      used: f.memory.used,
      swap: f.memory.swapUsed,
      cpu: f.cpu.usage,
      readRate: f.disk.readRate,
      writeRate: f.disk.writeRate,
      measured: f.coverage.measured,
      ...(initial
        ? {
            target: p
              ? { ...brief(p), change: p.change, readRate: p.readRate, writeRate: p.writeRate }
              : null,
          }
        : {}),
    })
    const series = [point(first, initial)]
    let frame = first,
      prev = start
    for (let i = 1; i < samples; i++) {
      await wait(intervalMs)
      const raw = resourceSnapshot()
      frame = measure(raw, prev, base)
      series.push(point(frame, identity ? frame.processes.find((p) => p.identity === identity) : undefined))
      prev = raw
    }
    const finalIds = new Set(frame.processes.map((p) => p.identity))
    const startIds = new Set(first.processes.map((p) => p.identity))
    const top = frame.processes
      .filter((p) => p.change !== null && p.change > 0)
      .sort(compareResources('change'))
      .slice(0, Math.min(limit, 50))
      .map((p) => ({ ...brief(p), change: p.change, group: p.group }))
    const newProcesses = frame.processes
      .filter((p) => !startIds.has(p.identity))
      .sort(compareResources('memory'))
    const gone = first.processes.filter((p) => !finalIds.has(p.identity))
    return {
      start: first.at,
      end: frame.at,
      series,
      largestIncreases: top,
      newCount: newProcesses.length,
      largestNew: newProcesses.slice(0, Math.min(limit, 10)).map(brief),
      noLongerVisible: gone.length,
      targetStillVisible: identity ? finalIds.has(identity) : undefined,
      notice: resourceNotice,
    }
  } finally {
    sampling--
  }
}
export async function openMonitor(identity?: string, mode?: 'terminate' | 'kill') {
  if (mode && !identity) throw Error('Select a single process for review.')
  const entry = identity
    ? select(measure(resourceSnapshot()), Number(identity.split('-')[0]), identity)
    : undefined
  if (mode && entry?.protectedReason) throw Error(entry.protectedReason)
  const url = 'canopy://resources' + (entry ? '/' + entry.identity : '') + (mode ? '/' + mode : '')
  let opened = false
  if (!process.env.CANOPY_HOME) {
    await run('/usr/bin/open', ['-a', join(homedir(), 'Applications/Canopy 2.2.app'), url], {
      timeout: 10000,
    })
    opened = true
  }
  return {
    url,
    opened,
    executed: false,
    requiresDesktopApproval: !!mode,
    ...(entry ? { process: brief(entry) } : {}),
    ...(mode
      ? {
          mode,
          notice:
            'Review only. No signal sent. The owner must select the action and confirm in the Mac window.',
        }
      : {}),
  }
}

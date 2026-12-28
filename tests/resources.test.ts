import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { dirname, join } from 'node:path'
import { totalmem } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { helper } from '../core/paths'
import { resourceSnapshot, processInfo, processPage } from '../core/monitor'
import {
  measure,
  automaticIntervalMs,
  baselineOf,
  processKey,
  monitorLink,
  processFamily,
  matchesProcess,
  compareResources,
  type RawSample,
  type ProcessTuple,
} from '../core/resources'

const begin = 1770000000000000
function row(
  pid: number,
  parent = 1,
  name = 'App',
  memory = 100,
  options: Partial<{ time: number; uid: number; app: string; host: number }> = {},
): ProcessTuple {
  const time = options.time ?? begin + pid
  return [
    pid,
    parent,
    options.uid ?? 501,
    time,
    pid + '-' + time + '-' + 'b'.repeat(32),
    name,
    options.app ?? '',
    options.host ?? 0,
    memory < 0 ? 4 : 0,
    2,
    5,
    memory,
    memory < 0 ? -1 : memory + 20,
    140,
    500000,
    200,
    300,
    5,
  ]
}
function sample(rows: ProcessTuple[], seconds = 0): RawSample {
  return {
    at: begin / 1000 + seconds * 1000,
    us: 10000000 + seconds * 1e6,
    uid: 501,
    total: 1024,
    free: 40,
    wired: 110,
    compressed: 100,
    fileBacked: 30,
    speculative: 0,
    purgeable: 12,
    swap: 109,
    swapCapacity: 200,
    swapIn: 80,
    swapOut: 90,
    pressure: 1,
    cores: 8,
    user: 100 + seconds * 25,
    nice: 0,
    system: 20 + seconds * 5,
    idle: 500 + seconds * 70,
    skipped: 0,
    rows,
  }
}
test('Automatic sampling backs off under load without switching rapidly around a boundary', () => {
  assert.equal(automaticIntervalMs(null, 'normal', 2000), 2000)
  assert.equal(automaticIntervalMs(84, 'normal', 2000), 2000)
  assert.equal(automaticIntervalMs(85, 'normal', 2000), 5000)
  assert.equal(automaticIntervalMs(83, 'normal', 5000), 5000)
  assert.equal(automaticIntervalMs(null, 'normal', 5000), 5000)
  assert.equal(automaticIntervalMs(70, 'normal', 5000), 2000)
  assert.equal(automaticIntervalMs(3, 'warning', 2000), 5000)
  assert.equal(automaticIntervalMs(17, 'critical', 2000), 5000)
  assert.equal(automaticIntervalMs(90, 'unknown', 2000), 5000)
})
test('Physical memory and group footprint stay separate, including limited readings', () => {
  const a = sample([
    row(3, 1, 'Studio', 1800, { app: 'Studio' }),
    row(4, 1, 'WebKit', 160, { host: 3 }),
    row(5, 3, 'Renderer', 120, { app: 'Studio' }),
    row(6, 1, 'WebKit', -1, { uid: 112, host: 3 }),
  ])
  const f = measure(a)
  assert.equal(f.memory.used, 942)
  assert.equal(f.memory.available, 82)
  assert.equal(f.memory.otherUsed, 732)
  assert.equal(f.memory.pressure, 'normal')
  assert.equal(f.groups.length, 2)
  assert.equal(f.groups[0].memory, 2080)
  assert.equal(f.groups[0].members.length, 3)
  assert.equal(f.groups[1].memory, null)
  assert.equal(f.coverage.limited, 1)
  assert.equal(f.processes[1].hostPid, 3)
  assert.equal(f.processes[3].hostPid, null)
  assert.equal(f.cpu.usage, null)
  assert.equal(f.disk.readRate, null)
  assert.equal(f.processes[0].cpu, null)
  const unusual = measure({ ...a, free: 1000, swap: -1, pressure: 0 })
  assert.equal(unusual.memory.otherUsed, 0)
  assert.equal(unusual.memory.swapUsed, null)
  assert.equal(unusual.memory.pressure, 'unknown')
})
test('Speculative file-backed pages are counted only once in available memory', () => {
  const source = sample([])
  const frame = measure({ ...source, speculative: 8 })
  assert.equal(frame.memory.available, 40 + 30 - 8 + 12)
  assert.equal(frame.memory.used + frame.memory.available, source.total)
  assert.equal(measure({ ...source, speculative: 60 }).memory.available, 40 + 12)
  assert.equal(measure({ ...source, free: 0, speculative: 1 }).memory.available, 30 + 12)
})
test('Rates use paired identities and elapsed time. CPU may exceed one core.', () => {
  const a = sample([row(7), row(8), row(10)])
  const b = sample([row(7, 1, 'App', 350), row(8, 1, 'App', 25, { time: begin + 42 }), row(11)], 2)
  b.swapIn += 4000
  b.rows[0][14] += 4200000
  b.rows[0][15] += 7000
  b.rows[0][16] += 9000
  b.rows[1][14] += 40000000
  b.rows[2][15] += 8000
  const f = measure(b, a, baselineOf(measure(a)))
  assert.equal(f.cpu.usage, 30)
  assert.equal(f.cpu.system, 5)
  assert.equal(f.processes[0].cpu, 210)
  assert.equal(f.processes[0].change, 250)
  assert.equal(f.processes[1].cpu, null)
  assert.equal(f.processes[1].change, null)
  assert.equal(f.processes[2].readRate, null)
  assert.equal(f.memory.swapInRate, 2000)
  assert.equal(f.disk.readRate, 3500)
  assert.equal(f.disk.writeRate, 4500)
  assert.equal(f.groups[0].change, 175)
  assert.equal(f.coverage.paired, 1)
  assert.equal(measure({ ...b, at: b.at + 300000 }, a).cpu.usage, null)
  assert.equal(measure(a, a).cpu.usage, null)
  const reset = measure(b, a, baselineOf(f))
  assert.equal(reset.processes[0].change, 0)
})
test('Descendants stay within one birth identity. Cycles and younger parents are ignored.', () => {
  const f = measure(
    sample([row(1), row(2), row(3, 2), row(4, 3), row(5, 4, 'Worker', -1), row(6, 7), row(7, 2)]),
  )
  const selected = processFamily(f.processes, f.processes[1])
  assert.deepEqual(
    selected.ancestors.map((p) => p.pid),
    [1],
  )
  assert.deepEqual(selected.entries.map((e) => e.process.pid).sort(), [2, 3, 4, 5, 7])
  assert.equal(selected.limited, 1)
  assert.equal(selected.memory, 400)
  const family = processFamily(f.processes, f.processes[3])
  assert.deepEqual(
    family.ancestors.map((p) => p.pid),
    [3, 2, 1],
  )
  assert.equal(f.processes[5].parentName, null)
  const bad = measure(sample([row(4, 5, 'A', 30, { time: begin }), row(5, 4, 'B', 45, { time: begin })]))
  const branch = processFamily(bad.processes, bad.processes[0])
  assert.equal(branch.entries.length + branch.ancestors.length, 2)
})
test('Missing counters stay last, search is exact for PIDs and review links cannot address groups', () => {
  const f = measure(
    sample([row(30, 1, 'Hidden', -1), row(3, 1, 'Helper', 300, { app: 'Render' }), row(42, 1, 'Other', 80)]),
  )
  assert.equal([...f.processes].sort(compareResources('memory'))[0].pid, 3)
  assert.deepEqual(
    [...f.processes].sort(compareResources('memory', true)).map((p) => p.pid),
    [42, 3, 30],
  )
  assert.ok(matchesProcess(f.processes[1], 'rENder'))
  assert.ok(!matchesProcess(f.processes[0], '3'))
  const key = f.processes[1].identity
  assert.ok(processKey.test(key))
  for (const mode of ['terminate', 'kill'])
    assert.ok(monitorLink.test('canopy://resources/' + key + '/' + mode))
  for (const bad of [
    '-1',
    '0',
    '3',
    '*',
    'group',
    '../../../a',
    key + '/kill/extra',
    key + '?confirm=true',
    key + '/stop',
  ])
    assert.ok(!monitorLink.test('canopy://resources/' + bad))
})
test('Live counters match installed RAM, do not expose arguments and contain no signal implementation', () => {
  const raw = resourceSnapshot()
  assert.equal(raw.total, totalmem())
  assert.ok(raw.cores >= 1)
  const current = raw.rows.find((r) => r[0] === process.pid)!
  assert.ok(current && current[11] > 0 && current[12] > 0 && current[10] > 0)
  assert.equal(current.length, 18)
  assert.equal(current[8], 3)
  assert.ok(processKey.test(current[4]))
  assert.equal(raw.rows.length, new Set(raw.rows.map((r) => r[0])).size)
  const symbols = execFileSync('/usr/bin/nm', [join(dirname(helper()), 'canopy-system.node')], {
    encoding: 'utf8',
  })
  assert.ok(symbols.includes('canopy_resource_snapshot'))
  assert.doesNotMatch(symbols, /canopy_(submit|prepare)_stop|_proc_signal_with_audittoken|\b_kill\b/)
})
test('Stable process paging, explicit details, stale identities and executable opt-in', async () => {
  const p = spawn('/bin/sleep', ['80'], { stdio: 'ignore' })
  const ended = once(p, 'exit')
  try {
    await once(p, 'spawn')
    const id = p.pid!
    const a = await processPage({ view: 'processes', limit: 4 })
    assert.ok('processes' in a && a.processes.length === 4 && a.total > 4 && a.nextOffset === 4)
    const b = await processPage({ view: 'processes', limit: 4, offset: 4, sampleId: a.sampleId })
    assert.ok('processes' in b)
    assert.equal(a.at, b.at)
    assert.equal(new Set([...a.processes, ...b.processes!].map((p) => p.identity)).size, 8)
    const match = await processPage({ view: 'processes', search: String(id), sampleId: a.sampleId })
    assert.ok('processes' in match)
    const key = match.processes[0].identity
    const root = await processInfo(id, key)
    assert.equal(root.process.name, 'sleep')
    assert.equal(root.executable, null)
    assert.equal(root.memoryDetails?.identity, key)
    assert.ok((root.memoryDetails?.residentPeak ?? 0) > 0)
    assert.equal(resourceSnapshot().selectedMemory, undefined)
    assert.equal(resourceSnapshot('unrelated').selectedMemory, undefined)
    assert.equal(root.parent?.pid, process.pid)
    assert.equal((await processInfo(id, key, true)).executable, '/bin/sleep')
    const family = await processPage({ family: root.parent!.identity, sampleId: a.sampleId, limit: 200 })
    assert.ok('processes' in family && family.processes.some((p) => p.pid === id))
    await assert.rejects(processPage({ sampleId: 'missing' }))
    for (let i = 0; i < 3; i++) await processPage({ limit: 1 })
    await assert.rejects(processPage({ sampleId: a.sampleId }), /sample expired/)
    p.kill('SIGTERM')
    await ended
    await delay(25)
    await assert.rejects(processInfo(id, key), /identity changed/)
  } finally {
    if (p.exitCode === null && p.signalCode === null) p.kill('SIGTERM')
    await ended
  }
})

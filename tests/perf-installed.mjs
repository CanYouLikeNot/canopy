// Measure the signed production window by Launch Services PID and the three
// system WebKit XPC services. Starts Canopy using the installed CLI and leaves
// the owner on the overview, or the monitor with --monitor. Does not issue
// a new scan or change any settings.
import { join } from 'node:path'
import { homedir } from 'node:os'
import { execFileSync, spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { processes, identifyWebKit, profileResources, sample } from './perf-fixture.mjs'
const checker = 'build/performance/check-window'
const inspect = () => spawnSync(checker, [], { encoding: 'utf8', timeout: 15000 }).stdout || ''
assert.ok(!inspect().includes('Canopy uk.canopy.diskspace.v22'), 'Measure when Canopy is closed')
const initial = new Set(processes().map((p) => p.pid))
const start = Date.now()
execFileSync(join(homedir(), '.local/bin/canopy'))
let info = ''
for (let i = 0; i < 45; i++) {
  await delay(400)
  info = inspect()
  if (info.includes('Storage overview') && info.includes('Users')) break
}
assert.ok(
  info.includes('Storage overview') && info.includes('Users') && info.includes('visible true'),
  'Overview did not appear',
)
const pid = +info.match(/\.v22 (\d+) ready true/)[1]
const helpers = identifyWebKit(initial)
const opened = sample(pid, helpers)
assert.equal(opened.rows.find((r) => r.pid === pid).responsible, pid, 'Check Launch Services app ownership')
console.log(JSON.stringify({ ax: info.trim(), overviewBy: Date.now() - start, opened }))
for (let i = 0; i < 50 && processes().some((p) => p.ppid === pid); i++) await delay(1000)
assert.ok(
  !processes().some((p) => p.ppid === pid),
  'Data service has not settled. Check active watches and tasks.',
)
await delay(5000)
const idle = await profileResources(pid, helpers, 60000)
console.log(JSON.stringify({ idle }))
if (process.argv.includes('--monitor')) {
  execFileSync(join(homedir(), '.local/bin/canopy'), ['monitor'])
  const live = (s) =>
    s.includes('.v22 ' + pid + ' ready true') &&
    s.includes('visible true') &&
    s.includes('Memory & activity') &&
    s.includes('Pause readings') &&
    !/dialogue|editor|Close process details/.test(s)
  for (let i = 0; i < 45; i++) {
    await delay(450)
    info = inspect()
    if (live(info)) break
  }
  assert.ok(live(info), 'An unobstructed monitor is required')
  await delay(6000)
  for (let i = 0; i < 40 && processes().some((p) => p.ppid === pid); i++) await delay(500)
  const rate = () => inspect().match(/Auto · [25]s|Every (?:1|2|5|10)s/)?.[0]
  console.log(JSON.stringify({ installedMonitor: true, rate: rate() }))
  for (let i = 0; i < 3; i++) {
    const { elapsed, footprint, cpuMs, wakeups } = await profileResources(pid, helpers, 60000)
    console.log(JSON.stringify({ minute: i + 1, elapsed, footprint, cpuMs, wakeups }))
  }
  assert.ok(live(inspect()), 'Monitor visibility changed')
  console.log(JSON.stringify({ finished: true, rate: rate() }))
}

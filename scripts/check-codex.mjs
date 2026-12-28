// Exercise the actual Codex app-server and local stdio connection without a model turn.
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
import info from '../package.json' with { type: 'json' }
const proc = spawn(
  process.env.CODEX_BIN || '/opt/homebrew/bin/codex',
  ['app-server', '--listen', 'stdio://'],
  { stdio: ['pipe', 'pipe', 'ignore'] },
)
let serial = 0
const waiting = new Map()
function send(m) {
  proc.stdin.write(JSON.stringify(m) + '\n')
}
function rpc(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++serial
    const timer = setTimeout(() => {
      waiting.delete(id)
      reject(Error('Timeout ' + method))
    }, 100000)
    waiting.set(id, { resolve, reject, timer })
    send({ id, method, params })
  })
}
createInterface({ input: proc.stdout }).on('line', (line) => {
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  const task = waiting.get(msg.id)
  if (!task) return
  waiting.delete(msg.id)
  clearTimeout(task.timer)
  if (msg.error) task.reject(Error(String(msg.error.message).slice(0, 140)))
  else task.resolve(msg.result)
})
try {
  await rpc('initialize', {
    clientInfo: { name: 'canopy_bridge_check', title: 'Canopy connectivity check', version: info.version },
    capabilities: { experimentalApi: true, requestAttestation: false },
  })
  send({ method: 'initialized' })
  const skills = await rpc('skills/list', { cwds: [process.cwd()], forceReload: true })
  const matches = skills.data.flatMap((s) => s.skills).filter((s) => s.name === 'canopy')
  assert.equal(matches.length, 1, 'Expected exactly one Canopy skill for this Mac user')
  assert.ok(matches[0].enabled)
  console.log('Codex found the enabled Canopy skill.')
  const servers = await rpc('mcpServerStatus/list', { serverName: 'canopy', detail: 'full' })
  const record = servers.data.find((s) => s.name === 'canopy')
  assert.ok(record, 'Codex did not discover Canopy')
  const names = Object.keys(record.tools)
  assert.equal(names.length, 52)
  assert.equal(record.resources.length, 8)
  for (const tool of [
    'resource_overview',
    'list_processes',
    'get_process',
    'sample_resources',
    'open_resource_monitor',
    'request_process_stop',
    'list_volumes',
    'list_scans',
    'start_scan',
    'list_children',
    'search_items',
    'write_review',
    'save_search',
    'open_in_canopy',
    'estimate_recovery',
    'explain_growth',
    'storage_timeline',
    'developer_storage',
    'application_storage',
    'system_storage',
    'verify_duplicates',
    'save_cleanup_plan',
    'execute_cleanup_plan',
    'verify_recovery',
    'scan_coverage',
    'refresh_scan',
    'start_duplicate_check',
    'duplicate_check_status',
  ])
    assert.ok(names.includes(tool))
  console.log('Codex discovered', names.length, 'tools and', record.resources.length, 'resources.')
  const r = await rpc('mcpServer/resource/read', { server: 'canopy', uri: 'canopy://scans' })
  assert.ok(Array.isArray(JSON.parse(r.contents[0].text).scans))
  const thread = await rpc('thread/start', { cwd: process.cwd(), ephemeral: true })
  async function call(tool, args = {}) {
    const response = await rpc('mcpServer/tool/call', {
      threadId: thread.thread.id,
      server: 'canopy',
      tool,
      arguments: args,
    })
    if (response.isError) throw Error(tool + ' failed ' + response.content[0]?.text.slice(0, 140))
    return JSON.parse(response.content[0].text)
  }
  const resource = await rpc('mcpServer/resource/read', { server: 'canopy', uri: 'canopy://resources' })
  const summary = JSON.parse(resource.contents[0].text)
  const live = await call('resource_overview', { limit: 4 })
  assert.ok(
    live.memory.total > 0 && live.memory.total === summary.memory.total && live.topGroups.length === 4,
  )
  const task = spawn('/bin/sleep', ['160'], { stdio: 'ignore' })
  const taskExit = once(task, 'exit')
  try {
    await once(task, 'spawn')
    const pid = task.pid
    const matches = await call('list_processes', { search: String(pid), view: 'processes' })
    assert.equal(matches.total, 1)
    const key = matches.processes[0].identity
    const detail = await call('get_process', { pid, identity: key })
    assert.equal(detail.process.name, 'sleep')
    assert.ok(detail.canRequestReview)
    assert.ok(detail.ancestors.some((p) => p.pid === process.pid))
    const series = await call('sample_resources', { identity: key, samples: 2, intervalMs: 350 })
    assert.ok(series.targetStillVisible)
    console.log('Codex read live RAM, CPU, a process, its parents and two sampling points.')
    if (process.argv.includes('--open')) {
      execFileSync('/usr/bin/swiftc', ['-O', 'scripts/check-window.swift', '-o', 'build/check-window'])
      const open = await call('open_resource_monitor', { identity: key })
      assert.ok(open.opened && !open.executed)
      const ask = await call('request_process_stop', { identity: key, mode: 'terminate' })
      assert.ok(ask.opened && !ask.executed && ask.requiresDesktopApproval)
      let matched = false
      let lastControls = ''
      for (let i = 0; i < 24; i++) {
        await delay(450)
        const inspection = spawnSync('build/check-window', ['--expect-process', String(pid)], {
          encoding: 'utf8',
          timeout: 15000,
        })
        const text = inspection.stdout || ''
        // The window inspector returns known control names only.
        lastControls = text.split('\n').find((line) => line.startsWith('Accessible controls')) || ''
        if (
          text.includes('visible true') &&
          text.includes('Process details') &&
          text.includes('Matched selected PID') &&
          text.includes('Pending process review') &&
          !text.includes('dialogue')
        ) {
          matched = true
          break
        }
      }
      assert.ok(matched, 'Canopy did not show the expected process review. ' + lastControls)
      assert.ok(task.exitCode === null && task.signalCode === null)
      console.log(
        'Codex selected the disposable PID in the installed Mac window. Review remained pending. No signal was sent.',
      )
    }
  } finally {
    if (task.exitCode === null && task.signalCode === null) task.kill('SIGTERM')
    await taskExit
  }
  const { volumes } = await call('list_volumes')
  assert.ok(volumes.some((v) => v.role === 'Data'))
  const { scans } = await call('list_scans')
  const available = scans.filter((s) => s.status === 'complete')
  console.log('Read mounted volumes', volumes.length, 'and completed Canopy scans', available.length)
  for (const s of available) {
    const { items } = await call('list_children', { scan: s.id, limit: 4 })
    if (s.files + s.folders > 0) assert.ok(items.length)
    if (items.some((i) => i.kind === 0)) {
      const folder = items.find((i) => i.kind === 0)
      const got = await call('get_item', { scan: s.id, node: folder.id })
      assert.equal(got.item.path, folder.path)
      assert.equal(got.trail.length, 1)
    }
  }
  const data = available.find(
    (s) => s.volume.role === 'Data' && s.path === s.volume.mount && s.method !== 'legacy',
  )
  assert.ok(data)
  const coverage = await call('scan_coverage', { scan: data.id })
  assert.equal(coverage.gaps, data.skips)
  const history = await call('storage_timeline', { scan: data.id })
  assert.equal(history.now.value.allocated, data.allocated)
  const external = available
    .filter((s) => s.volume.kind === 'external' && !s.volume.aux && s.path === s.volume.mount)
    .filter((s, i, all) => i === all.findIndex((t) => t.volume.id === s.volume.id))
    .slice(0, 19)
  const roots = [{ scan: data.id, node: 1 }]
  const minBytes = 1000000
  for (const crossVolume of external.length ? [false, true] : [false]) {
    const page = await call('find_duplicate_sets', {
      roots: crossVolume ? [...roots, ...external.map((s) => ({ scan: s.id, node: 1 }))] : roots,
      crossVolume,
      minBytes,
      limit: 3,
    })
    assert.equal(page.groups.length, Math.min(page.total, 3))
    for (const group of page.groups) {
      assert.ok(group.logical >= minBytes && group.count >= 2)
      assert.equal(group.members.length, Math.min(12, group.count))
      assert.ok(group.members.every((m) => m.logical === group.logical))
      if (crossVolume) assert.ok(new Set(group.members.map((m) => m.volume)).size >= 2)
    }
    console.log(
      'Read',
      page.total,
      crossVolume ? 'cross-volume' : 'internal',
      'candidate groups through Codex.',
    )
  }
  const plans = await call('list_cleanup_plans')
  assert.ok(Array.isArray(plans.plans))
  const footprint = await call('index_storage')
  assert.ok(footprint.count >= available.length)
  console.log('Verified coverage, timeline, plans and index storage through Codex.')
  if (process.argv.includes('--starter')) {
    const name = 'Files over 1 GB'
    const { searches } = await call('list_searches')
    const existing = searches.find((s) => s.name === name)
    const saved =
      existing ||
      (await call('save_search', {
        name,
        filters: { kind: 'files', minBytes: 1000000001 },
        expected_revision: 0,
      }))
    const verified = (await call('list_searches')).searches.find((s) => s.id === saved.id)
    assert.equal(verified.name, name)
    assert.equal(verified.filters.minBytes, 1000000001)
    console.log(existing ? 'Read starter saved search.' : 'Saved and read back starter search through Codex.')
  }
  if (process.argv.includes('--open')) {
    const s = available.find((s) => s.volume.role === 'Data')
    assert.ok(s)
    const response = await call('open_in_canopy', { scan: s.id, node: 1 })
    assert.equal(response.url, 'canopy://scan/' + s.id + '/1')
    console.log('Sent the Data scan link to the installed app.')
  }
  console.log('Codex → Canopy passed.')
} finally {
  proc.stdin.end()
  setTimeout(() => proc.kill('SIGTERM'), 1500).unref()
}

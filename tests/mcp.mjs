import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  readFileSync,
  linkSync,
  symlinkSync,
  readdirSync,
} from 'node:fs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
const dir = mkdtempSync(join(tmpdir(), 'canopy-mcp-'))
const src = join(dir, 'source'),
  home = join(dir, 'private')
const path = process.argv[2] || resolve('dist/canopy-mcp.cjs')
const env = { CANOPY_HOME: home, TMPDIR: tmpdir() }
const client = new Client({ name: 'Canopy integration', version: '1' })
async function connect(c) {
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [path], env }))
}
async function call(name, args = {}, c = client) {
  const r = await c.callTool({ name, arguments: args })
  assert.ok(!r.isError, name + ' ' + r.content[0].text.slice(0, 240))
  const value = JSON.parse(r.content[0].text)
  assert.deepEqual(value, r.structuredContent)
  return value
}
async function scan() {
  const { id } = await call('start_scan', { path: src, excludes: ['Skipped'] })
  for (let i = 0; i < 600; i++) {
    const s = await call('scan_status', { scan: id })
    if (s.status === 'complete') return s
    assert.ok(['running', 'queued'].includes(s.status), s.message)
    await delay(50)
  }
  throw Error('Scan did not complete')
}
let other
try {
  for (const child of ['Reports', 'Logs', 'Skipped']) mkdirSync(join(src, child), { recursive: true })
  for (const child of ['Reports', 'Logs']) writeFileSync(join(src, child, 'same.bin'), Buffer.alloc(1024000))
  writeFileSync(join(src, 'Reports', 'plan.txt'), 'local')
  writeFileSync(join(src, 'Skipped', 'ignore'), 'excluded')
  linkSync(join(src, 'Reports', 'plan.txt'), join(src, 'Reports', 'second'))
  symlinkSync(src, join(src, 'link'))
  await connect(client)
  const tools = (await client.listTools()).tools
  assert.equal(tools.length, 52)
  for (const t of tools) assert.ok(t.inputSchema.type === 'object')
  const resources = (await client.listResources()).resources
  assert.equal(resources.length, 8)
  for (const r of resources) JSON.parse((await client.readResource({ uri: r.uri })).contents[0].text)
  const monitor = await call('resource_overview', { limit: 3 })
  assert.ok(monitor.memory.total > 0 && monitor.cpu.usage > 0 && monitor.topGroups.length === 3)
  assert.ok(resources.some((v) => v.uri === 'canopy://resources'))
  assert.ok(tools.find((t) => t.name === 'request_process_stop').annotations.destructiveHint)
  assert.equal(tools.find((t) => t.name === 'sample_resources').annotations.readOnlyHint, true)
  assert.equal(
    tools.some((t) => ['reviewProcessStop', 'kill', 'stop_process', 'approve_process_stop'].includes(t.name)),
    false,
  )
  const worker = spawn('/bin/sleep', ['120'], { stdio: 'ignore' })
  const workerExit = once(worker, 'exit')
  try {
    await once(worker, 'spawn')
    const pid = worker.pid
    const page = await call('list_processes', { view: 'processes', search: String(pid) })
    assert.equal(page.processes.length, 1)
    const { identity, groupId } = page.processes[0]
    const group = await call('list_processes', { groupId, sampleId: page.sampleId })
    assert.ok(group.processes.some((item) => item.identity === identity))
    const report = await call('get_process', { pid, identity })
    assert.equal(report.executable, null)
    assert.equal(report.process.name, 'sleep')
    assert.ok(report.ancestors.some((v) => v.pid === process.pid))
    assert.ok(report.canRequestReview)
    const record = await call('sample_resources', { samples: 3, intervalMs: 300, identity })
    assert.equal(record.series.length, 3)
    assert.ok(record.targetStillVisible)
    assert.equal(record.series.at(-1).target.identity, identity)
    assert.equal((await call('open_resource_monitor', { identity })).opened, false)
    for (const mode of ['terminate', 'kill']) {
      const request = await call('request_process_stop', { identity, mode })
      assert.ok(request.requiresDesktopApproval && !request.executed && !request.opened)
      assert.equal(request.url, 'canopy://resources/' + identity + '/' + mode)
    }
    const otherKey = identity.slice(0, -1) + (identity.endsWith('a') ? 'b' : 'a')
    const protectedKey = (await call('get_process', { pid: 1 })).process.identity
    for (const [name, args] of [
      ['request_process_stop', { identity: otherKey, mode: 'kill' }],
      ['request_process_stop', { identity: protectedKey, mode: 'terminate' }],
      ['request_process_stop', { pid, mode: 'terminate' }],
      ['request_process_stop', { identity, mode: 'restart' }],
      ['request_process_stop', { identity, mode: 'kill', approved: true }],
      ['sample_resources', { samples: 11 }],
      ['list_processes', { sampleId: 'bad' }],
      ['get_process', { pid, identity: otherKey }],
      ['reviewProcessStop', { identity, mode: 'kill' }],
    ]) {
      const result = await client.callTool({ name, arguments: args }).catch(() => ({ isError: true }))
      assert.ok(result.isError, 'unexpectedly accepted ' + name + ' (' + Object.keys(args).join(',') + ')')
    }
    assert.ok(worker.exitCode === null && worker.signalCode === null)
    worker.kill('SIGTERM')
    await workerExit
    const expired = await client.callTool({
      name: 'request_process_stop',
      arguments: { identity, mode: 'kill' },
    })
    assert.ok(expired.isError)
    console.log(
      'MCP · live memory, group members, process details, series, held requests, forbidden approval, protected and expired targets passed.',
    )
  } finally {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGTERM')
    await workerExit
  }
  const { volumes, capacity } = await call('list_volumes')
  assert.ok(volumes.some((v) => v.mount === '/System/Volumes/Data'))
  assert.ok(capacity.free > 0 && capacity.free <= capacity.total)
  const first = await scan(),
    id = first.id
  assert.equal(first.files, 4)
  assert.equal(first.hardlinks, 1)
  assert.equal(first.skips, 1)
  assert.equal(first.links, 1)
  const { items, nextOffset } = await call('list_children', { scan: id, limit: 2 })
  assert.equal(nextOffset, 2)
  assert.equal(items.length, 2)
  const reports = items.find((i) => i.name === 'Reports')
  assert.ok(reports)
  const { item, trail } = await call('get_item', { scan: id, relative: 'Reports/plan.txt' })
  assert.equal(trail.length, 2)
  assert.equal(trail.at(-1).id, reports.id)
  assert.equal(item.logical, 5)
  const allocation = await call('inspect_allocation', { scan: id, node: item.id })
  assert.equal(allocation.hardLinks, 2)
  assert.equal(allocation.logical, 5)
  assert.equal(allocation.changed, false)
  const { items: files } = await call('search_items', {
    scan: id,
    search: '*.bin',
    pattern: true,
    kind: 'files',
    minBytes: 1000000,
  })
  assert.equal(files.length, 2)
  assert.equal((await call('list_issues', { scan: id })).items[0].name, 'Skipped')
  for (const facet of ['age', 'owner', 'extension', 'special']) {
    const b = await call('breakdown', { scan: id, facet })
    if (facet !== 'special')
      assert.equal(
        b.groups.reduce((acc, g) => acc + g.files, 0),
        4,
      )
    assert.ok(b.groups.length >= 1)
    const g = b.groups[0]
    const subset = await call('search_items', { scan: id, facet, label: g.label })
    assert.equal(subset.items.length, g.files)
  }
  const dup = await call('duplicate_candidates', { scan: id, minBytes: 1000000 })
  assert.equal(dup.groups[0].copies, 2)
  assert.equal(
    (await call('duplicate_members', { scan: id, logical: 1024000, name: 'same.bin' })).items.length,
    2,
  )
  const review = await call('write_review', {
    scan: id,
    node: item.id,
    label: 'review',
    favourite: true,
    note: 'Retain before moving',
    expected_revision: 0,
  })
  assert.equal(review.rev, 1)
  const failed = await client.callTool({
    name: 'write_review',
    arguments: { scan: id, node: item.id, note: 'stale', expected_revision: 0 },
  })
  assert.equal(failed.isError, true)
  const bad = await client.callTool({ name: 'get_item', arguments: { scan: id, relative: '../outside' } })
  assert.equal(bad.isError, true)
  const unknown = await client.callTool({
    name: 'write_review',
    arguments: { scan: id, node: item.id, path: '/outside', expected_revision: 1, note: 'unknown' },
  })
  assert.equal(unknown.isError, true)
  const kept = await call('update_scan', { scan: id, kept: true, label: 'Baseline', expected_revision: 1 })
  assert.equal(kept.rev, 2)
  await call('save_search', {
    name: 'Large binaries',
    filters: { kind: 'files', minBytes: 1000000 },
    expected_revision: 0,
  })
  other = new Client({ name: 'Canopy second session', version: '1' })
  await connect(other)
  assert.equal((await call('list_searches', {}, other)).searches.length, 1)
  assert.equal((await call('list_reviews', {}, other)).reviews[0].note, review.note)
  assert.deepEqual((await call('get_item', { scan: id, node: item.id }, other)).item.annotation, review)
  assert.equal((await call('list_scans', {}, other)).scans[0].kept, 1)
  writeFileSync(join(src, 'new.txt'), 'new')
  const next = await scan()
  const diff = await call('compare_scans', { scan: next.id, previous: id, metric: 'logical' })
  assert.equal(diff.rows[0].name, 'new.txt')
  assert.equal(diff.rows[0].previous, null)
  assert.equal((await call('get_item', { scan: next.id, relative: item.relative })).item.annotation.rev, 1)
  assert.equal(readFileSync(join(src, 'Reports', 'plan.txt'), 'utf8'), 'local')
  assert.equal(readdirSync(src).length, 5)
  const both = files.map((i) => ({ scan: id, node: i.id }))
  assert.equal((await call('estimate_recovery', { items: both })).roots, 2)
  assert.equal(
    (await call('find_duplicate_sets', { roots: [{ scan: id, node: 1 }], minBytes: 1000000 })).total,
    1,
  )
  assert.equal((await call('verify_duplicates', { items: both })).allMatch, true)
  const job1 = await call('start_duplicate_check', { items: both })
  const awaitCheck = async (id) => {
    for (let i = 0; i < 500; i++) {
      const status = await call('duplicate_check_status', { id }, other)
      if (!['running', 'queued', 'cancelling'].includes(status.status)) return status
      await delay(100)
    }
    throw Error('Verification worker timeout')
  }
  const result1 = await awaitCheck(job1.id)
  assert.equal(result1.status, 'complete', result1.reason)
  assert.equal(result1.result.allMatch, true)
  assert.equal(result1.checked, 2)
  assert.equal(result1.bytes, result1.processed)
  const job2 = await call('start_duplicate_check', { items: both })
  await call('cancel_duplicate_check', { id: job2.id }, other)
  const cancelled = await awaitCheck(job2.id)
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.result, null)
  assert.equal((await call('list_duplicate_checks')).checks.length, 2)
  assert.equal(
    (await call('locate_copies', { source: both[0], roots: [{ scan: id, node: 1 }], verify: true }))
      .verifiedCopies.length,
    1,
  )
  assert.equal((await call('storage_timeline', { scan: next.id })).points.length, 2)
  assert.equal((await call('explain_growth', { scan: next.id })).previous, id)
  assert.equal((await call('scan_coverage', { scan: id })).gaps, 1)
  assert.equal((await call('developer_storage', { scan: id })).total, 0)
  assert.equal((await call('application_storage', { scan: id })).total, 0)
  assert.equal((await call('system_storage', { scan: id })).mounted, true)
  assert.equal((await call('index_storage')).count, 2)
  const start = await call('save_cleanup_plan', {
    name: 'MCP test',
    action: 'bin',
    items: both,
    expected_revision: 0,
  })
  assert.equal(start.status, 'draft')
  assert.equal((await call('list_cleanup_plans')).plans[0].id, start.id)
  assert.equal((await call('get_cleanup_plan', { id: start.id }, other)).items.length, 2)
  const request = { id: start.id, expected_revision: start.rev }
  const preview = await call('preview_cleanup_plan', request)
  assert.equal(preview.allowed, true, JSON.stringify(preview.blocks))
  assert.ok(!preview.token)
  const forged = await client.callTool({
    name: 'execute_cleanup_plan',
    arguments: { ...request, approved: true },
  })
  assert.equal(forged.isError, true)
  const submitted = await call('execute_cleanup_plan', request)
  assert.equal(submitted.executed, false)
  assert.equal(submitted.opened, false)
  assert.equal(submitted.requiresDesktopApproval, true)
  assert.equal((await call('get_cleanup_plan', { id: start.id }, other)).status, 'review')
  assert.equal(
    (await client.callTool({ name: 'verify_recovery', arguments: { id: start.id } })).isError,
    true,
  )
  assert.equal(
    (await call('cancel_cleanup_plan', { id: start.id, expected_revision: submitted.rev })).status,
    'cancelled',
  )
  for (const d of ['Reports', 'Logs']) assert.equal(readFileSync(join(src, d, 'same.bin')).length, 1024000)
  assert.equal((await call('set_live_updates', { scan: next.id, enabled: true })).enabled, true)
  assert.equal((await call('list_live_updates')).watches[0].enabled, true)
  await call('set_live_updates', { scan: next.id, enabled: false })
  writeFileSync(join(src, 'Reports', 'journal.txt'), 'written')
  await delay(1500)
  assert.ok((await call('scan_changes', { scan: next.id })).count > 0)
  const patched = await call('refresh_scan', {
    scan: next.id,
    nodes: [(await call('get_item', { scan: next.id, relative: 'Reports' })).item.id],
  })
  for (let i = 0; i < 300; i++) {
    if ((await call('scan_status', { scan: patched.scan.id })).status === 'complete') break
    await delay(60)
  }
  assert.equal(
    (await call('get_item', { scan: patched.scan.id, relative: 'Reports/journal.txt' })).item.logical,
    7,
  )
  // Hold only our private test lock until the pause request is queued. Even
  // the tiny test tree must not race completion while the MCP request is sent.
  const lock = spawn('python3', [
    '-c',
    'import fcntl,sys; f=open(sys.argv[1],"a"); fcntl.flock(f,fcntl.LOCK_EX); print("locked",flush=True); sys.stdin.read()',
    join(home, 'worker.lock'),
  ])
  let job
  try {
    await once(lock.stdout, 'data')
    job = await call('start_scan', { path: src })
    const pending = await call('control_scan', { scan: job.id, action: 'pause' })
    assert.equal(pending.action, 'pause')
  } finally {
    lock.stdin.end()
  }
  const waitFor = async (state) => {
    for (let i = 0; i < 200; i++) {
      const result = await call('scan_status', { scan: job.id })
      if (result.status === state) return
      await delay(30)
    }
    assert.fail('Expected scan state ' + state)
  }
  await waitFor('paused')
  await call('control_scan', { scan: job.id, action: 'resume' }, other)
  await waitFor('complete')
  console.log(
    'MCP · 52 tools discovered, 8 resources, scan, pause, resume, browse, filters, comparison, review, stale-write rejection and cross-client persistence passed.',
  )
} finally {
  await other?.close()
  await client.close()
  rmSync(dir, { recursive: true, force: true })
}

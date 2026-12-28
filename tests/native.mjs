// Real system WebKit with the shipping UI and broker, using an isolated
// temporary catalogue. The verification host only ever cancels sheets.
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  realpathSync,
  readFileSync,
  existsSync,
} from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { macWindow } from './mac-harness.mjs'
import { processes } from './perf-fixture.mjs'
process.umask(0o077)
const root = realpathSync(mkdtempSync(join(tmpdir(), 'canopy-native-')))
const home = join(root, 'data')
const source = join(root, 'Projects')
const fixture = join(source, 'Pictures', 'Blue — file.txt')
const dest = join(root, 'Target')
const mcp = process.argv[2] || resolve('dist/canopy-mcp.cjs')
const client = new Client({ name: 'Canopy system window', version: '2.2' })
let app
async function tool(name, args = {}) {
  const r = await client.callTool({ name, arguments: args })
  if (r.isError) throw Error(r.content[0].text)
  return r.structuredContent
}
async function scan() {
  const run = await tool('start_scan', { path: source })
  for (let i = 0; i < 450; i++) {
    const s = await tool('scan_status', { scan: run.id })
    if (s.status === 'complete') return s
    assert.ok(['queued', 'running'].includes(s.status), s.message)
    await delay(80)
  }
  throw Error('Scan timed out')
}
const text = async (str) => app.until('document.body.innerText.includes(' + JSON.stringify(str) + ')')
const selector = async (sel) => app.until('!!document.querySelector(' + JSON.stringify(sel) + ')')
const click = async (sel) => {
  await selector(sel)
  await app.js('document.querySelector(' + JSON.stringify(sel) + ').click() || true')
}
const press = async (str) =>
  app.until(
    '(()=>{const b=[...document.querySelectorAll("button")].find(el=>el.innerText.trim()===' +
      JSON.stringify(str) +
      '&&!el.disabled);if(!b)return false;b.click();return true})()',
  )
const run = (op, data = {}) =>
  app.js('window.canopy.run(' + JSON.stringify(op) + ',' + JSON.stringify(data) + ')')
async function asleep() {
  for (let i = 0; i < 140; i++) {
    if (!processes().some((p) => p.ppid === app.pid)) return
    await delay(150)
  }
  throw Error('Idle service remained active')
}
async function withSheet(action, paths = []) {
  await app.foreground()
  await action()
  let visible = false
  for (let i = 0; i < 300 && !visible; i++) {
    visible = await app.send({ sheet: 'visible' })
    if (!visible) await delay(100)
  }
  assert.ok(visible, 'Expected a native Mac sheet')
  const sheet = paths.length ? await app.send({ sheet: 'audit' }) : null
  await app.send({ sheet: 'cancel' })
  await delay(350)
  assert.equal(await app.send({ sheet: 'visible' }), false)
  if (sheet) {
    assert.ok(sheet.buttons.includes('Cancel'))
    assert.equal(sheet.default, 'Cancel')
    for (const path of paths)
      assert.ok(sheet.detail.includes(path), 'The exact path must be visible in the native confirmation')
  }
}
try {
  for (const dir of [
    home,
    dest,
    join(source, 'Pictures'),
    join(source, 'Projects', 'node_modules', 'sample'),
  ])
    mkdirSync(dir, { recursive: true })
  writeFileSync(join(root, 'test-only'), 'private fixture\n')
  writeFileSync(fixture, 'The original stays here.')
  writeFileSync(join(source, 'Pictures', 'Scene.mov'), Buffer.alloc(11300000, 42))
  writeFileSync(join(source, 'copy.mov'), Buffer.alloc(11300000, 42))
  writeFileSync(join(source, 'Projects', 'node_modules', 'sample', 'test.js'), Buffer.alloc(1110000, 0))
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [mcp],
      env: { CANOPY_HOME: home, TMPDIR: tmpdir() },
    }),
  )
  const previous = await scan()
  writeFileSync(join(source, 'New.txt'), 'local')
  const current = await scan()
  const scanId = current.id
  const item = (await tool('get_item', { scan: scanId, relative: 'Pictures/Blue — file.txt' })).item
  app = macWindow({ root, home })
  await app.ready
  await selector('.capacity')
  await app.js(
    '(()=>{window.failures=[];addEventListener("error",e=>failures.push(e.message));addEventListener("unhandledrejection",e=>failures.push(String(e.reason)));return true})()',
  )
  assert.equal(await app.js('typeof require'), 'undefined')
  assert.equal(await app.js('typeof process'), 'undefined')
  assert.equal(await app.js('Object.isFrozen(window.canopy)'), true)
  assert.ok(await app.js('window.canopy.run("notAMethod",{}).then(()=>false,()=>true)'))
  assert.ok(await app.js('window.canopy.run("execute_cleanup_plan",{}).then(()=>false,()=>true)'))
  await app.send({ menu: 'Saved Scans' })
  await text('Scan history')
  await app.send({ event: 'open', value: 'canopy://scan/' + scanId + '/1' })
  await selector('.scan-meta')
  await click('[aria-label="Close info"]')
  await click('[aria-label="Expand Pictures"]')
  await text('Blue — file.txt')
  await app.send({ menu: 'Largest Files' })
  await text('Scene.mov')
  await app.send({ menu: 'Treemap' })
  await selector('.treemap,.map-tile,.tile')
  await app.send({ menu: 'Storage Insights' })
  await selector('.bar-history .now')
  await app.send({ size: [930, 650] })
  await delay(300)
  await app.snapshot('system-growth')
  await app.send({ size: [1340, 860] })
  await press('Review list')
  await text('Review list')
  await asleep()
  console.log(
    'Mac · loaded WebKit, opened links, expanded tree, changed pages and released the idle data process.',
  )
  const before = Date.now()
  await tool('write_review', {
    scan: scanId,
    node: item.id,
    note: 'Visible after waking',
    label: 'review',
    favourite: true,
    expected_revision: 0,
  })
  await text('Visible after waking')
  console.log('Mac · external MCP update woke the sleeping window in ' + (Date.now() - before) + ' ms.')
  const state = await run('sync')
  assert.equal(await run('sync', { since: state.token }), null)
  await app.send({ menu: 'All Drives' })
  await selector('.capacity')
  await withSheet(() => app.send({ menu: 'Scan Folder…' }))
  const plan = await tool('save_cleanup_plan', {
    name: 'Leave the original',
    action: 'move',
    destination: dest,
    items: [{ scan: scanId, node: item.id }],
    expected_revision: 0,
  })
  const held = await tool('preview_cleanup_plan', { id: plan.id, expected_revision: plan.rev })
  assert.equal(held.allowed, false)
  assert.ok(held.blocks.some((b) => b.reason.includes('favourite')))
  await tool('write_review', {
    scan: scanId,
    node: item.id,
    note: 'Review this fixture',
    label: 'review',
    favourite: false,
    expected_revision: 1,
  })
  const safe = await tool('preview_cleanup_plan', { id: plan.id, expected_revision: plan.rev })
  assert.equal(safe.allowed, true, JSON.stringify(safe.blocks))
  const submitted = await tool('execute_cleanup_plan', { id: plan.id, expected_revision: plan.rev })
  assert.equal(submitted.executed, false)
  await app.send({ event: 'open', value: submitted.url })
  await text('Needs your review')
  await press('Preview plan')
  await text('Review & confirm')
  await withSheet(() => press('Review & confirm…'), [fixture, join(dest, 'Blue — file.txt')])
  await text('No action was approved')
  assert.equal(readFileSync(fixture, 'utf8'), 'The original stays here.')
  assert.ok(!existsSync(join(dest, 'Blue — file.txt')))
  assert.equal((await tool('get_cleanup_plan', { id: plan.id })).status, 'review')
  await tool('cancel_cleanup_plan', { id: plan.id, expected_revision: submitted.rev })
  assert.equal(previous.files + 1, current.files)
  await app.send({ event: 'open', value: 'canopy://scan/' + scanId + '/1' })
  await selector('.scan-meta')
  await app.send({ menu: 'Export Report…' })
  await withSheet(() => press('Save as…'))

  await withSheet(() =>
    app.js(
      '(()=>{window.canopy.run("releaseIndex",{scan:' +
        JSON.stringify(previous.id) +
        ',rev:' +
        previous.rev +
        '}).then(r=>window.cancelledIndex=r===null);return true})()',
    ),
  )
  assert.equal(await app.js('window.cancelledIndex'), true)
  assert.equal((await tool('scan_status', { scan: previous.id })).status, 'complete')
  console.log(
    'Mac · native folder and export pickers, owner confirmation, plan and index cancellation passed.',
  )
  await tool('set_live_updates', { scan: scanId, enabled: true })
  await selector('.update-btn.watching')
  writeFileSync(join(source, 'Live arrival.txt'), 'Live')
  let watch
  for (let i = 0; i < 180; i++) {
    watch = (await tool('list_live_updates')).watches.find((w) => w.target === current.target)
    if (watch?.scan !== scanId && (await tool('scan_status', { scan: watch.scan })).status === 'complete')
      break
    await delay(500)
  }
  assert.ok(watch.enabled && watch.scan !== scanId)
  assert.equal(await app.js('!!document.querySelector(\'[aria-label="Close info"]\')'), true)
  await click('[aria-label="Close info"]')
  await app.until('document.body.innerText.includes("Live arrival.txt")', 20000)
  await tool('set_live_updates', { scan: watch.scan, enabled: false })
  await app.until('!document.querySelector(".update-btn.watching")')
  assert.deepEqual(await app.js('window.failures'), [])
  await asleep()
  console.log('Mac · journal refresh, wake-up, return to sleep and all interface checks passed.')
} catch (error) {
  if (app) {
    await app.snapshot('system-failure').catch(() => {})
    console.error(
      await app
        .js(
          '({page:document.querySelector("h1")?.innerText||"",errors:window.failures||[],toast:document.querySelector(".toast")?.innerText||""})',
        )
        .catch(() => ({})),
    )
  }
  throw error
} finally {
  try {
    await app?.close()
  } finally {
    await client.close()
    rmSync(root, { recursive: true, force: true })
  }
}

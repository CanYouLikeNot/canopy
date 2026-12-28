// Integration test. Only generated material within a new, uniquely named scratch
// directory and its own throwaway, non-browsable image is eligible for actions.
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { macWindow } from './mac-harness.mjs'
import { Catalog } from '../core/catalog.ts'
import { verifyDuplicates, duplicateSets } from '../core/recovery.ts'
import { read } from '../core/snapshot.ts'
import { savePlan, preflight } from '../core/plans.ts'
import { ReviewBroker } from '../desktop/operations.ts'
import { volumes } from '../core/volumes.ts'
import { refreshScan } from '../core/refresh.ts'
process.umask(0o077)
const installed = process.argv.includes('--installed')
const bundle = join(homedir(), 'Applications/Canopy 2.2.app/Contents')
if (installed) process.env.CANOPY_NATIVE = join(bundle, 'Resources/canopy-scan')
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'canopy-handoff-')))
const image = join(scratch, 'archive.dmg'),
  mount = join(scratch, 'Volume'),
  source = join(scratch, 'Source'),
  target = join(mount, 'Copies')
process.env.CANOPY_HOME = join(scratch, 'data')
writeFileSync(join(scratch, 'test-only'), 'private fixture\n')
const c = new Catalog()
let mounted = false
const disk = (...args) => execFileSync('/usr/sbin/diskutil', args, { timeout: 90000 })
const complete = async (job) => {
  for (let i = 0; i < 600; i++) {
    const next = c.scan(job.id)
    if (!['queued', 'running', 'paused'].includes(next.status)) {
      assert.equal(next.status, 'complete', next.message)
      return next
    }
    await delay(50)
  }
  throw Error('Timeout scanning transfer fixtures')
}
const ref = (s, path) => ({ scan: s.id, node: read(c, s.id, (t) => t.resolve(path)) })
try {
  assert.ok(!(await volumes()).some((v) => v.mount === mount))
  disk(
    'image',
    'create',
    'blank',
    '--size',
    '384000000',
    '--fs',
    'APFS',
    '--volumeName',
    'Canopy archive fixture',
    image,
  )
  disk('image', 'attach', '--nobrowse', '--mountPoint', mount, image)
  mounted = true
  const volume = (await volumes(true)).find((v) => v.mount === mount)
  assert.equal(volume.kind, 'image')
  mkdirSync(join(source, 'Footage', 'Nested'), { recursive: true })
  mkdirSync(target)
  const file = 'Footage/Nested/recording.mov'
  const bytes = Buffer.alloc(1650000, 30)
  writeFileSync(join(source, file), bytes)
  writeFileSync(join(source, 'Footage', 'note.txt'), 'backup fixture')
  const s = await complete(await c.start({ path: source }))
  const draft = {
    name: 'Disposable transfer',
    items: [ref(s, 'Footage')],
    destination: target,
    action: 'archive',
    expected_revision: 0,
  }
  const guarded = savePlan(c, { ...draft, action: 'archive_bin' })
  const check = await preflight(c, guarded.id, guarded.rev)
  assert.equal(check.allowed, false)
  assert.match(check.blocks[0].reason, /separate physical disk/)
  console.log('Archive and Bin refused on image with unproven physical independence')
  const a = savePlan(c, draft)
  const broker = new ReviewBroker(
    c,
    async (question) => question.detail.includes(scratch) && !question.detail.includes('/Users/'),
  )
  const execute = async (p) => {
    const preview = await broker.preview(p.id, p.rev)
    assert.ok(preview.token, JSON.stringify(preview.blocks))
    const result = await broker.approve(p.id, p.rev, preview.token)
    assert.equal(result?.status, 'completed', JSON.stringify(result?.receipt))
    return result
  }
  const archived = await execute(a)
  assert.ok(archived.receipt.rows[0].verified)
  assert.deepEqual(readFileSync(join(target, file)), bytes)
  assert.deepEqual(readFileSync(join(source, file)), bytes)
  assert.equal(archived.receipt.space.length, 2)
  console.log('Verified full folder copy and original retention on second volume')
  const other = await complete(await c.start({ path: target }))
  const group = duplicateSets(c, {
    roots: [ref(s, ''), ref(other, '')],
    minBytes: 1000000,
    crossVolume: true,
  })
  assert.equal(group.groups.length, 1)
  const verified = await verifyDuplicates(c, [ref(s, file), ref(other, file)])
  assert.ok(verified.allMatch && !verified.members[0].onAnotherDrive)
  console.log('Cross-volume duplicate discovery and verification passed')
  writeFileSync(join(target, 'generated.txt'), 'safe to test')
  await delay(1500)
  if (other.cursor) {
    const delta = await refreshScan(c, { scan: other.id })
    const fresh = await complete(delta.scan)
    assert.ok(ref(fresh, 'generated.txt').node)
    console.log('APFS image incremental refresh passed')
  }
  const fresh = await complete(await c.start({ path: target }))
  const bin = savePlan(c, {
    name: 'Generated fixture only',
    action: 'bin',
    expected_revision: 0,
    items: [ref(fresh, 'generated.txt')],
  })
  const receipt = await execute(bin)
  assert.ok(!existsSync(join(target, 'generated.txt')))
  assert.ok(receipt.receipt.rows[0].target.startsWith(mount + '/'))
  // Inspect a real synthetic receipt through the packaged desktop and
  // standalone MCP, both attached only to our new disposable catalogue.
  let app
  try {
    const click = async (label, scope = 'button') =>
      app.until(
        '(()=>{const el=[...document.querySelectorAll(' +
          JSON.stringify(scope) +
          ')].find(b=>b.textContent.includes(' +
          JSON.stringify(label) +
          ')&&!b.disabled);if(!el)return false;el.click();return true})()',
      )
    if (installed) {
      app = macWindow({ root: scratch, home: process.env.CANOPY_HOME })
      await app.ready
      await app.until('!!document.querySelector(".capacity[aria-busy=false]")')
      await app.send({ menu: 'Recovery Plans' })
      await click('Generated fixture only', '.plan-list button')
      await app.until(
        'document.body.innerText.includes("Action receipt") && document.querySelector(".receipt-row")?.innerText.includes("Confirmed")',
      )
      await app.until('document.body.innerText.includes("Restore originals…")')
      await click('Check free space')
      await app.until('document.body.innerText.includes("free now")')
      await app.snapshot('system-receipt')
      const result = JSON.parse(
        execFileSync(join(homedir(), '.local/bin/canopy'), ['call', 'verify_recovery'], {
          input: JSON.stringify({ id: receipt.id }),
          encoding: 'utf8',
          timeout: 30000,
        }),
      )
      assert.equal(result.status, 'completed')
      assert.equal(result.receipt.rows[0].source, join(target, 'generated.txt'))
      assert.equal(result.readings.length, 1)
      assert.equal(typeof result.readings[0].current, 'number')
    }
    const restored = await broker.restore(receipt.id, receipt.rev)
    assert.equal(restored.status, 'restored')
    if (app) {
      await app.until(
        'document.querySelector(".receipt-row")?.innerText.includes("Restored") && [...document.querySelectorAll(".receipt-block")].some(el=>el.innerText.includes("Restore"))',
      )
      await app.until('!document.body.innerText.includes("Restore originals…")')
      await click('View in scan')
      await app.until('document.querySelector(".inspector h2")?.innerText.includes("generated.txt")||false')
      console.log('Installed receipt, capacity check, restored state and original scan inspector passed')
    }
  } finally {
    if (app) await app.close()
  }
  assert.equal(readFileSync(join(target, 'generated.txt'), 'utf8'), 'safe to test')
  console.log('Bin and restore on disposable disk image passed')
} finally {
  c.close()
  if (mounted) {
    disk('eject', mount)
    mounted = false
  }
  if (!mounted && !(await volumes(true)).some((v) => v.mount === mount))
    rmSync(scratch, { recursive: true, force: true })
}

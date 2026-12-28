// Optional real-SSD acceptance check. Requires an explicit mount. All changes
// are confined to a new, uniquely named test file and its verified copy.
// macOS sends the test file to the Bin, then the recorded receipt restores it.
import assert from 'node:assert/strict'
import { tmpdir, homedir } from 'node:os'
import { randomUUID, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  realpathSync,
  opendirSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  existsSync,
  readFileSync,
  lstatSync,
  rmdirSync,
  unlinkSync,
  rmSync,
} from 'node:fs'
import { Catalog } from '../core/catalog.ts'
import { ReviewBroker } from '../desktop/operations.ts'
import { savePlan, preflight, plan } from '../core/plans.ts'
import { execute } from '../core/api.ts'
import { read } from '../core/snapshot.ts'
import { differentDrive, verifyDuplicates } from '../core/recovery.ts'
import { volumes, identify } from '../core/volumes.ts'
process.umask(0o077)
const mount = process.argv[2]
assert.ok(
  mount && /^\/Volumes\/[^/]+$/.test(mount) && realpathSync(mount) === mount,
  'Pass the intended ordinary external volume mount.',
)
const list = await volumes(true)
const volume = list.find((v) => v.mount === mount)
const internal = list.find((v) => v.role === 'Data')
assert.ok(
  volume &&
    internal &&
    volume.kind === 'external' &&
    !volume.role &&
    !volume.aux &&
    !volume.readOnly &&
    differentDrive(volume, internal) &&
    volume.free > 1e9,
)
opendirSync(join(homedir(), '.Trash')).closeSync()
const dest = mkdtempSync(join(mount, '.canopy-self-check-'))
const signature = identify(dest).signature
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'canopy-physical-')))
const source = join(dir, 'generated')
mkdirSync(source)
const name = 'Canopy test ' + randomUUID() + '.bin',
  original = join(source, name),
  copy = join(dest, name)
const bytes = randomBytes(2 * 1024 * 1024)
process.env.CANOPY_HOME = join(dir, 'catalogue')
const c = new Catalog()
let originalId,
  finished = false
const scan = async (path) => {
  const job = await c.start({ path })
  for (let i = 0; i < 300; i++) {
    const current = c.scan(job.id)
    if (current.status === 'complete')
      return { scan: current.id, node: read(c, current.id, (s) => s.resolve(name)) }
    if (current.status === 'failed') throw Error(current.message)
    await delay(100)
  }
  throw Error('Test scan timed out')
}
try {
  assert.equal(identify(dest).mount, volume.mount)
  assert.equal(identify(source).mount, internal.mount)
  writeFileSync(original, bytes, { flag: 'wx', mode: 0o600 })
  originalId = lstatSync(original).ino
  const ref = await scan(source)
  const draft = savePlan(c, {
    name: 'Canopy fixture',
    action: 'archive_bin',
    items: [ref],
    destination: dest,
    expected_revision: 0,
  })
  const check = await preflight(c, draft.id, draft.rev)
  assert.ok(check.allowed, check.blocks.map((r) => r.reason).join(','))
  const broker = new ReviewBroker(c, async ({ button, detail }) => {
    if (button === 'Restore items') {
      const row = plan(c, draft.id).receipt.rows[0]
      return (
        row.source === original &&
        row.target.endsWith('/' + name) &&
        row.target.includes('/.Trash/') &&
        row.identity.endsWith('.' + originalId) &&
        detail.includes(original) &&
        detail.includes(row.target)
      )
    }
    return (
      button === 'Archive, verify and move originals to Bin' &&
      detail.includes(original) &&
      detail.includes(copy) &&
      draft.items.length === 1 &&
      draft.items[0].path === original &&
      lstatSync(original).ino === originalId
    )
  })
  const review = await broker.preview(draft.id, draft.rev)
  assert.ok(review.token)
  const result = await broker.approve(draft.id, draft.rev, review.token)
  assert.equal(result.status, 'completed', result.receipt?.error)
  assert.equal(result.receipt.rows[0].verified, true)
  assert.equal(result.receipt.rows[0].confirmed, true)
  assert.equal(existsSync(original), false)
  assert.deepEqual(readFileSync(copy), bytes)
  const restored = await broker.restore(result.id, result.rev)
  assert.equal(restored?.status, 'restored')
  assert.equal(lstatSync(original).ino, originalId)
  assert.deepEqual(readFileSync(original), bytes)
  const receipt = await execute(c, 'verify_recovery', { id: result.id })
  assert.equal(receipt.readings.length, 2)
  assert.ok(receipt.readings.every((r) => Number.isFinite(r.current) && Number.isFinite(r.delta)))
  const copyRef = await scan(dest)
  const found = await verifyDuplicates(c, [ref, copyRef])
  assert.ok(found.allMatch && found.members.every((m) => m.onAnotherDrive))
  console.log(
    'Separate internal and external SSDs · archive, SHA-256 verification, Bin, receipt, original inode restore, physical drive match, free-space recheck passed on 2 MiB generated fixture.',
  )
  finished = true
} finally {
  c.close()
  if (identify(dest).signature === signature) {
    if (
      existsSync(copy) &&
      lstatSync(copy).isFile() &&
      lstatSync(copy).nlink === 1 &&
      readFileSync(copy).equals(bytes)
    )
      unlinkSync(copy)
    rmdirSync(dest)
  }
  if (finished && lstatSync(original).ino === originalId && readFileSync(original).equals(bytes)) {
    rmSync(dir, { recursive: true, force: true })
    console.log('Both tester-created fixture folders cleared.')
  } else console.error('Test not completed. Review only the synthetic receipt in', dir)
}

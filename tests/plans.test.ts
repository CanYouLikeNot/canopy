import { fixture } from './fixtures'
import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  openSync,
  closeSync,
  symlinkSync,
  linkSync,
  utimesSync,
  statSync,
  renameSync,
} from 'node:fs'
import { ReviewBroker } from '../desktop/operations'
import { changePlan, plan, plans, preflight, savePlan, type Draft, type Plan } from '../core/plans'
const { dir, root, c, ref, scan } = fixture()
const target = join(dir, 'Sorted')
mkdirSync(target)
const p = (v: string) => join(root, v)
const names = [
  'one.txt',
  'two.txt',
  'stay.txt',
  'busy.txt',
  'manual.txt',
  'edit.txt',
  'protected.txt',
  'overlap/nested.txt',
  'proj/.git/config',
  'proj/src.ts',
  'Safe/child.rbxl',
  'folder/here.txt',
  'collision.txt',
  'readonly.txt',
  'marked.txt',
  'New/secret',
  'masked/myWorld.RBXL',
  'auth/.env.local',
  'sensitive/sub/.aws/dummy',
  'same-length.txt',
  'expired.txt',
  'raced.txt',
]
for (const name of names) {
  const file = p(name)
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, 'Created by Canopy tests')
}
writeFileSync(join(target, 'collision.txt'), 'untouched')
symlinkSync(p('one.txt'), p('unsafe'))
linkSync(p('protected.txt'), p('alias.txt'))
const s = await scan()
const draft = (names: string[], edits: Partial<Draft> = {}) =>
  savePlan(c, {
    name: 'Fixture',
    action: 'move',
    destination: target,
    expected_revision: 0,
    items: names.map((n) => ref(s, n)),
    ...edits,
  })
test('versioned draft writes keep sources pinned, invalidate stale revisions, allow cancellation and refuse ambiguous selections', async () => {
  const a = draft(['manual.txt'])
  const b = savePlan(c, { ...a, name: 'Revised', expected_revision: a.rev })
  assert.equal(b.rev, 2)
  assert.throws(() => savePlan(c, { ...a, expected_revision: a.rev }), /changed/)
  assert.equal(plans(c).plans[0].name, 'Revised')
  assert.throws(() => c.releaseIndex(s.id, s.rev), /in use/)
  const submitted = changePlan(c, b.id, b.rev, 'review')
  assert.equal(submitted.rev, 3)
  assert.equal(submitted.status, 'review')
  assert.equal(existsSync(p('manual.txt')), true)
  const cancelled = changePlan(c, b.id, submitted.rev, 'cancelled')
  assert.equal(plans(c, { active: true }).plans.length, 0)
  await assert.rejects(preflight(c, b.id, cancelled.rev), /cannot run/)
  assert.throws(() => draft(['overlap', 'overlap/nested.txt']), /nested/)
  assert.throws(() => draft(['unsafe']), /local files/)
  assert.throws(() => draft(['one.txt'], { destination: '../Bad' }), /exact/)
})
test('preflight blocks hard links, projects, protected descendants, existing destinations, Keep ancestry, open handles and scan roots', async () => {
  c.annotate(s.target, 'New/secret', { label: 'keep' }, 0)
  c.annotate(s.target, 'marked.txt', { favourite: true }, 0)
  const fd = openSync(p('busy.txt'), 'r')
  try {
    const a = draft([
      'busy.txt',
      'protected.txt',
      'proj/src.ts',
      'Safe',
      'collision.txt',
      'marked.txt',
      'New',
    ])
    const report = await preflight(c, a.id, a.rev)
    assert.equal(report.allowed, false)
    assert.equal(report.blocks.length, 7, JSON.stringify(report.blocks))
    assert.match(report.blocks[0].reason, /in use/)
    assert.match(report.blocks[2].reason, /project/)
    assert.match(report.blocks[4].reason, /already exists/)
    assert.match(report.blocks[6].reason, /Keep/)
    const top = draft([''])
    assert.equal((await preflight(c, top.id, top.rev)).allowed, false)
  } finally {
    closeSync(fd)
  }
})
test('only an exact, fresh preview plus a positive response permits desktop action', async () => {
  const a = draft(['stay.txt'])
  let asked = 0
  const broker = new ReviewBroker(c, async () => {
    asked++
    return false
  })
  await assert.rejects(broker.approve(a.id, a.rev, 'nonsense'), /missing/)
  assert.equal(asked, 0)
  const r = await broker.preview(a.id, a.rev)
  assert.ok(r.token, JSON.stringify(r.blocks))
  assert.equal(await broker.approve(a.id, a.rev, r.token), null)
  assert.equal(asked, 1)
  await assert.rejects(broker.approve(a.id, a.rev, r.token), /missing/)
  const again = await broker.preview(a.id, a.rev)
  changePlan(c, a.id, a.rev, 'cancelled')
  await assert.rejects(broker.approve(a.id, a.rev, again.token!), /changed/)
  assert.equal(asked, 1)
  assert.ok(existsSync(p('stay.txt')))
  const b = draft(['edit.txt'])
  const edit = new ReviewBroker(c, async () => {
    writeFileSync(p('edit.txt'), 'replaced')
    return true
  })
  const second = await edit.preview(b.id, b.rev)
  await assert.rejects(edit.approve(b.id, b.rev, second.token!), /changed/)
  assert.equal(readFileSync(p('edit.txt'), 'utf8'), 'replaced')
  assert.ok(!existsSync(join(target, 'edit.txt')))
})
test('same-size replacements and nested projects, keys and private settings are blocked', async () => {
  const r = draft(['masked', 'auth', 'sensitive', 'same-length.txt'])
  const file = p('same-length.txt')
  const { atime, mtime } = statSync(file)
  renameSync(file, p('old-fixture.txt'))
  writeFileSync(file, 'Created by Canopy tests')
  utimesSync(file, atime, mtime)
  const result = await preflight(c, r.id, r.rev)
  assert.ok(!result.allowed)
  assert.equal(result.blocks.length, 4, JSON.stringify(result.blocks))
  assert.match(result.blocks[3].reason, /changed/)
  assert.ok(existsSync(file) && existsSync(p('old-fixture.txt')))
})
test('expired reviews and destinations created during approval cannot move a source', async () => {
  const e = draft(['expired.txt'])
  const clock = Date.now
  let asked = 0
  const timeout = new ReviewBroker(c, async () => {
    asked++
    return true
  })
  const preview = await timeout.preview(e.id, e.rev)
  assert.ok(preview.token)
  try {
    Date.now = () => clock() + 301000
    await assert.rejects(timeout.approve(e.id, e.rev, preview.token), /expired/)
  } finally {
    Date.now = clock
  }
  assert.equal(asked, 0)
  const r = draft(['raced.txt'])
  const raced = new ReviewBroker(c, async () => {
    writeFileSync(join(target, 'raced.txt'), 'different contents', { flag: 'wx' })
    return true
  })
  const shown = await raced.preview(r.id, r.rev)
  assert.ok(shown.token)
  await assert.rejects(raced.approve(r.id, r.rev, shown.token), /changed/)
  assert.equal(readFileSync(join(target, 'raced.txt'), 'utf8'), 'different contents')
  assert.ok(existsSync(p('raced.txt')) && existsSync(p('expired.txt')))
})
test('desktop move and undo operate exclusively on temporary test fixtures and store real capacity readings', async () => {
  const a = draft(['one.txt', 'two.txt', 'folder'])
  const broker = new ReviewBroker(
    c,
    async (dialog) => dialog.detail.includes(p('one.txt')) && dialog.detail.includes(join(target, 'two.txt')),
  )
  const preview = await broker.preview(a.id, a.rev)
  assert.ok(preview.token, JSON.stringify(preview.blocks))
  const final = (await broker.approve(a.id, a.rev, preview.token)) as Plan
  assert.equal(final.status, 'completed', JSON.stringify(final.receipt))
  assert.ok(final.receipt!.rows.every((r) => r.confirmed && r.stamp))
  assert.equal(final.receipt!.space.length, 1)
  assert.equal(typeof final.receipt!.space[0].delta, 'number')
  assert.equal(existsSync(p('one.txt')), false)
  assert.equal(readFileSync(join(target, 'folder/here.txt'), 'utf8'), 'Created by Canopy tests')
  await assert.rejects(broker.approve(a.id, a.rev, preview.token), /missing/)
  const undo = await broker.restore(a.id, final.rev)
  assert.equal(undo?.status, 'restored')
  assert.equal(plan(c, a.id).receipt!.rows.filter((r) => r.restored).length, 3)
  assert.ok(existsSync(p('one.txt')) && existsSync(p('folder/here.txt')))
  assert.ok(!existsSync(join(target, 'two.txt')))
  assert.equal(readFileSync(join(target, 'collision.txt'), 'utf8'), 'untouched')
  await assert.rejects(broker.restore(a.id, undo!.rev), /no verified/)
})

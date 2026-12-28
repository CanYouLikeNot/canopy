import { fixture } from './fixtures'
import test from 'node:test'
import assert from 'node:assert/strict'
import { join, dirname } from 'node:path'
import { mkdirSync, writeFileSync, utimesSync, rmSync } from 'node:fs'
import { appStorage, coverage, developerStorage, systemStorage } from '../core/insights'
import { growth, timeline } from '../core/history'
const { root, c, ref, scan, complete } = fixture()
const p = (n: string) => join(root, n)
function put(name: string, size = 1210000) {
  mkdirSync(dirname(p(name)), { recursive: true })
  writeFileSync(p(name), Buffer.alloc(size, 7))
}
put('Active/.git/config', 4)
put('Active/node_modules/dep/foo.bin')
put('Active/build/out')
put('Old/default.project.json', 90)
put('Old/map.rbxl')
put('Old/.cache/file')
const then = new Date(Date.now() - 86400000 * 160)
for (const loc of [
  'Old/default.project.json',
  'Old/map.rbxl',
  'Old/.cache/file',
  'Old/.cache',
  'Old',
  'Active',
])
  utimesSync(p(loc), then, then)
put('Applications/Lemon.app/Contents/App')
put('Users/Guest/Library/Containers/uk.test.lemon/container')
put('Users/Guest/Library/Caches/Lemon/misc')
put('Users/Guest/Library/Preferences/uk.test.lemon.plist', 200)
put('Users/Guest/Library/Application Support/Lemon/contents')
put('private/var/folders/temp.bin')
put('omit/private.bin')
const baseline = await complete(await c.start({ path: root, excludes: ['omit'] }))
test('categorises nested projects, regenerable caches, Roblox, app bundles, support, containers, preferences and data', () => {
  const initial = ref(baseline)
  const all = developerStorage(c, initial)
  assert.ok(all.items.find((r) => r.category === 'Dependencies'))
  assert.ok(all.items.find((r) => r.category === 'Roblox place or model'))
  assert.ok(all.items.find((r) => r.project && r.name === 'Old' && r.stale))
  assert.ok(all.items.find((r) => r.project && r.name === 'Active' && !r.stale))
  assert.ok(all.allocated < all.items.reduce((n, r) => n + r.allocated, 0))
  assert.equal(developerStorage(c, { ...initial, view: 'stale' }).items.length, 2)
  assert.ok(developerStorage(c, { ...initial, view: 'caches' }).items.every((i) => i.cache))
  const apps = appStorage(c, initial)
  assert.equal(apps.items.length, 1)
  const app = apps.items[0]
  assert.equal(app.name, 'Lemon')
  assert.equal(app.parts.length, 5)
  assert.equal(app.data + app.bundle, app.allocated)
  assert.equal(app.confidence, 'possible')
  assert.equal(appStorage(c, { ...initial, search: 'not here' }).total, 0)
})
test('separates live system, indexed temporary folders and coverage', async () => {
  const scope = ref(baseline)
  const result = coverage(c, scope)
  assert.equal(result.gaps, 1)
  assert.equal(result.errors, 0)
  assert.equal(result.items[0].category, 'excluded')
  const system = await systemStorage(c, scope)
  assert.ok(system.members.some((m) => m.role === 'Data'))
  assert.ok(system.swap && system.swap.total >= system.swap.used)
  assert.ok(system.items.some((r) => r.relative === 'private/var/folders'))
})
test('drills through paths, compares intervals and retains folder history after index retirement', async () => {
  const first = await scan()
  const weekAgo = first.finished - 8 * 86400000
  c.db.prepare('UPDATE scans SET finished=? WHERE id=?').run(weekAgo, first.id)
  const firstResult = growth(c, ref(first))
  assert.equal(firstResult.previous, null)
  put('Active/build/new.bin', 1700000)
  rmSync(p('Active/build/out'))
  put('Downloaded.zip', 3200000)
  const second = await scan()
  const next = growth(c, { scan: second.id, period: 'week' })
  assert.equal(next.enough, true)
  assert.equal(next.difference, second.allocated - first.allocated)
  assert.ok(next.changes.some((r) => r.relative === 'Active/build/new.bin' && r.change === 'added'))
  assert.ok(next.changes.some((r) => r.relative === 'Active/build/out' && r.change === 'removed'))
  assert.ok(next.changes.some((r) => r.category === 'Archive or image'))
  assert.equal(growth(c, { scan: second.id, period: 'month' }).enough, false)
  put('Active/new.bin')
  const third = await scan()
  assert.equal(c.scan(first.id).status, 'history')
  const result = timeline(c, { scan: third.id, relative: 'Active/build', period: 'week' })
  assert.equal(result.points.length, 3)
  assert.ok(result.before?.value?.allocated)
  assert.equal(result.before?.state, 'saved')
  assert.equal(result.points[0].available, false)
  assert.equal(growth(c, { scan: third.id, period: 'week' }).detail, false)
  assert.throws(() => growth(c, { scan: third.id, previous: baseline.id }), /same target/)
})

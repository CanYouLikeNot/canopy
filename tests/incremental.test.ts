import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
  renameSync,
  linkSync,
  symlinkSync,
  realpathSync,
  readFileSync,
} from 'node:fs'
import { Catalog } from '../core/catalog'
import { read } from '../core/snapshot'
import { exportBranch } from '../core/export'
import { refreshScan, changedPaths } from '../core/refresh'
import { type Scan, isLive } from '../core/types'
process.umask(0o077)
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'canopy-delta-')))
process.env.CANOPY_HOME = join(dir, 'db')
const c = new Catalog()
test.after(() => {
  c.close()
  rmSync(dir, { recursive: true, force: true })
})
async function done(input: Scan) {
  for (let i = 0; i < 400; i++) {
    const t = c.scan(input.id)
    if (!isLive(t)) {
      assert.equal(t.status, 'complete', t.message)
      return t
    }
    await delay(25)
  }
  throw Error('Scan timed out')
}
const readList = (s: Scan) =>
  read(c, s.id, (snap) =>
    snap
      .search({ scan: s.id, limit: 2000 })
      .items.map((v) => [v.relative, v.kind, v.allocated, v.logical, v.files, v.folders, v.skips])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  )
test('selective grafts are isolated, nested, sortable, exportable and consistent with a clean scan', async () => {
  const root = join(dir, 'branch'),
    path = (name: string) => join(root, name)
  mkdirSync(path('A/B/C'), { recursive: true })
  mkdirSync(path('A/Other'))
  mkdirSync(path('D'))
  writeFileSync(path('A/B/C/a.txt'), 'one')
  writeFileSync(path('D/b.txt'), 'two')
  linkSync(path('A/B/C/a.txt'), path('D/hard.txt'))
  symlinkSync(path('D'), path('A/B/C/linked'))
  const initial = await done(await c.start({ path: root }))
  c.setScan(initial.id, { kept: true }, 1)
  const branch = (s: Scan, name: string) => read(c, s.id, (snap) => snap.resolve(name)!)
  const replace = async (s: Scan, name: string) =>
    done((await refreshScan(c, { scan: s.id, nodes: [branch(s, name)] })).scan)
  const anchor = branch(initial, 'A')
  const untouched = branch(initial, 'D/b.txt')
  rmSync(path('A/B/C/a.txt'))
  writeFileSync(path('A/B/C/movie.bin'), Buffer.alloc(1200000, 3))
  const next = await replace(initial, 'A/B/C')
  assert.equal(next.method, 'branch')
  assert.equal(next.refreshed, 1)
  assert.equal(next.files, 3)
  assert.equal(branch(next, 'A'), anchor)
  assert.equal(branch(next, 'D/b.txt'), untouched)
  assert.ok(branch(initial, 'A/B/C/a.txt'))
  assert.equal(branch(next, 'A/B/C/a.txt'), null)
  assert.equal(branch(initial, 'A/B/C/movie.bin'), null)
  assert.equal(read(c, next.id, (s) => s.item(s.row(s.resolve('D/hard.txt')!))).kind, 1)
  writeFileSync(path('A/B/C/movie.bin'), Buffer.alloc(1500000, 2))
  const newer = await replace(next, 'A/B/C/movie.bin')
  read(c, newer.id, (snap) => {
    const first = snap.search({ scan: newer.id, node: anchor, kind: 'files' }).items
    assert.equal(first.length, 1)
    assert.equal(first[0].name, 'movie.bin')
    assert.equal(first[0].logical, 1500000)
    assert.equal(snap.groups('extension', anchor).groups[0].label, 'bin')
    assert.equal(snap.search({ scan: newer.id, node: snap.resolve('D')!, kind: 'files' }).items.length, 2)
    assert.equal(snap.problems({ scan: newer.id, node: anchor }).items.length, 0)
  })
  const out = join(dir, 'out.json')
  exportBranch(c, { scan: newer.id, node: anchor, depth: 'all', format: 'json' }, out)
  const data = JSON.parse(readFileSync(out, 'utf8'))
  assert.ok(data.items.some((v: any) => v.Path === 'A/B/C/movie.bin'))
  assert.ok(!data.items.some((v: any) => v.Path.startsWith('D/')))
  renameSync(path('A/B/C'), path('A/B/new'))
  const latest = await replace(newer, 'A/B')
  const original = readList(latest)
  const baseline = await done(await c.start({ path: root }))
  assert.deepEqual(original, readList(baseline))
  for (const key of [
    'files',
    'folders',
    'allocated',
    'logical',
    'skips',
    'shared',
    'links',
    'hardlinks',
  ] as const)
    assert.equal(latest[key], baseline[key], key)
  await assert.rejects(refreshScan(c, { scan: latest.id, nodes: [anchor] }), /latest/)
})
test('Mac journal replays nested writes, rename and folder creation without altering original tree', async () => {
  const root = join(dir, 'events')
  mkdirSync(join(root, 'Projects'), { recursive: true })
  writeFileSync(join(root, 'Projects', 'before'), 'before')
  await delay(600)
  const first = await done(await c.start({ path: root }))
  assert.ok(first.cursor)
  renameSync(join(root, 'Projects', 'before'), join(root, 'Projects', 'after'))
  mkdirSync(join(root, 'Other'))
  writeFileSync(join(root, 'Other', 'sample.txt'), 'test')
  await delay(1250)
  const pending = await changedPaths(c, first)
  assert.ok(pending.paths.length)
  const fresh = await done((await refreshScan(c, { scan: first.id })).scan)
  assert.equal(fresh.method, 'incremental')
  assert.equal(fresh.files, 2)
  assert.equal(fresh.folders, 2)
  const changes = readList(fresh)
  const full = await done(await c.start({ path: root }))
  assert.deepEqual(changes, readList(full))
})

test('new hard links and later writes across sibling branches reconcile allocation and logical bytes', async () => {
  const root = join(dir, 'multiple')
  mkdirSync(join(root, 'left'), { recursive: true })
  mkdirSync(join(root, 'right'))
  const a = join(root, 'left', 'base'),
    b = join(root, 'right', 'link')
  writeFileSync(a, 'test')
  const first = await done(await c.start({ path: root }))
  const change = async (s: Scan, rel: string) =>
    done((await refreshScan(c, { scan: s.id, nodes: [read(c, s.id, (p) => p.resolve(rel)!)] })).scan)
  linkSync(a, b)
  const pair = await change(first, 'right')
  assert.equal(pair.files, 2)
  assert.equal(pair.hardlinks, 1)
  assert.equal(pair.allocated, first.allocated)
  writeFileSync(b, Buffer.alloc(1300000, 4))
  const modified = await change(pair, 'right/link')
  assert.equal(modified.hardlinks, 1)
  assert.equal(modified.logical, 2600000)
  assert.ok(modified.allocated < 2000000 && modified.allocated >= 1300000)
  rmSync(b)
  const single = await change(modified, 'right')
  assert.equal(single.hardlinks, 0)
  assert.equal(single.allocated, modified.allocated)
  assert.equal(single.files, 1)
})
test('a case-only rename creates exactly one entry and follows on-disk spelling', async () => {
  const root = join(dir, 'Rename')
  mkdirSync(root)
  writeFileSync(join(root, 'Case.txt'), 'hello')
  await delay(600)
  const first = await done(await c.start({ path: root }))
  renameSync(join(root, 'Case.txt'), join(root, 'CASE.txt'))
  await delay(1600)
  const next = await done((await refreshScan(c, { scan: first.id })).scan)
  assert.equal(next.files, 1)
  assert.equal(readList(next)[0][0], 'CASE.txt')
})

test('interleaved updates with over fifty fragments preserve branch scope and match a full scan', async () => {
  const root = join(dir, 'many-changes')
  const count = 72
  const names = ['A', 'B'].flatMap((folder) => {
    mkdirSync(join(root, folder), { recursive: true })
    return Array.from({ length: count }, (_, n) => folder + '/' + 'x'.repeat(n + 1) + '.bin')
  })
  for (const name of names) writeFileSync(join(root, name), 'first version')
  let latest = await done(await c.start({ path: root }))
  const parent = read(c, latest.id, (s) => s.resolve('A')!)
  const refs = read(c, latest.id, (s) => names.map((n) => s.resolve(n)!))
  for (let i = 0; i < names.length; i++) {
    const file = join(root, names[i])
    if (i % 7 === 0) {
      rmSync(file)
      mkdirSync(file)
      writeFileSync(join(file, 'nested.bin'), Buffer.alloc(4096 + i, 13))
    } else writeFileSync(file, Buffer.alloc(4096 + i, 13))
  }
  // Within one refresh, sorted sibling paths form a contiguous run. Alternate
  // A and B over many refreshes to force the disjoint-range query path.
  for (let i = 0; i < count; i++) {
    latest = await done((await refreshScan(c, { scan: latest.id, nodes: [refs[i], refs[i + count]] })).scan)
  }
  const child = read(c, latest.id, (s) => {
    assert.ok(s.ranges(s.folder(parent)).length > 50)
    const page = s.search({ scan: latest.id, node: parent, kind: 'files', limit: 200 })
    assert.equal(page.items.length, count)
    assert.ok(page.items.every((row) => row.relative.startsWith('A/')))
    const groups = s.groups('extension', parent).groups
    assert.equal(groups.length, 1)
    assert.equal(groups[0].files, count)
    assert.equal(s.problems({ scan: latest.id, node: parent }).items.length, 0)
    return s.resolve(names[0] + '/nested.bin')!
  })
  writeFileSync(join(root, names[0], 'nested.bin'), Buffer.alloc(100000, 77))
  latest = await done((await refreshScan(c, { scan: latest.id, nodes: [child] })).scan)
  const page = read(c, latest.id, (s) =>
    s.search({ scan: latest.id, node: parent, kind: 'files', limit: 200 }),
  )
  assert.equal(page.items.length, count)
  assert.equal(page.items[0].logical, 100000)
  const first = readList(latest)
  const rebuilt = await done((await refreshScan(c, { scan: latest.id, nodes: [parent] })).scan)
  assert.deepEqual(first, readList(rebuilt))
  const fresh = await done(await c.start({ path: root }))
  assert.deepEqual(first, readList(fresh))
})

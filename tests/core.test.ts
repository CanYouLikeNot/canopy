import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  statSync,
  symlinkSync,
  linkSync,
  truncateSync,
  renameSync,
  chmodSync,
} from 'node:fs'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { Catalog } from '../core/catalog'
import { read } from '../core/snapshot'
import { exportBranch } from '../core/export'
import { makeVolume, uniqueCapacity, volumes } from '../core/volumes'
import { api, execute } from '../core/api'
import { indexFile } from '../core/paths'
import { canBrowse, isLive, type Item } from '../core/types'
import { mergePages } from '../core/merge'

const dir = mkdtempSync(join(tmpdir(), 'Canopy-test-'))
process.env.CANOPY_HOME = join(dir, 'index')
process.umask(0o077)
const c = new Catalog()
const src = join(dir, 'demo')
const at = (...args: string[]) => join(src, ...args)
test.after(() => {
  c.close()
  rmSync(dir, { recursive: true, force: true })
})
async function until<T>(fn: () => T | undefined) {
  for (let i = 0; i < 800; i++) {
    const result = fn()
    if (result !== undefined) return result
    await delay(25)
  }
  throw Error('Timed out waiting for the scan worker')
}
async function finished(id: string) {
  return until(() => {
    const s = c.scan(id)
    if (!isLive(s)) return s
  })
}
async function run(path: string, exclude: string[] = []) {
  const scan = await c.start({ path, excludes: exclude })
  const result = await finished(scan.id)
  assert.equal(result.status, 'complete', result.message)
  return result
}
test('APFS capacity counts shared space once and ignores image and snapshot backing stores', () => {
  const fixture = {
    device: '/dev/disk9s1',
    fs: 'apfs',
    flags: 0,
    total: 1000,
    free: 350,
    mount: '/Volumes/One',
  }
  const base = { APFSContainerUUID: 'primary', CapacityCeiling: 1200, CapacityFree: 560 }
  const d1 = makeVolume(
    fixture,
    { DeviceIdentifier: 'disk9s1', VolumeUUID: 'one', VolumeName: 'One' },
    base,
    { CapacityInUse: 110 },
  )
  const d2 = makeVolume(
    { ...fixture, mount: '/Volumes/Two' },
    { DeviceIdentifier: 'disk9s2', VolumeUUID: 'two', VolumeName: 'Two' },
    base,
    { CapacityInUse: 530 },
  )
  const img = makeVolume(fixture, { BusProtocol: 'Disk Image' })
  const snap = makeVolume({ ...fixture, device: 'backup@/dev/disk9s1' }, {})
  const usb = makeVolume(
    { ...fixture, fs: 'exfat' },
    { DeviceIdentifier: 'disk10s1', VolumeUUID: 'usb', BusProtocol: 'USB' },
  )
  assert.equal(d1.kind, 'external')
  assert.equal(d1.volumeUsed, 110)
  assert.equal(usb.total, 1000)
  assert.equal(usb.free, 350)
  assert.equal(snap.kind, 'snapshot')
  assert.equal(img.kind, 'image')
  assert.deepEqual(uniqueCapacity([d1, d2, img, snap, usb]), {
    total: 2200,
    free: 910,
    used: 1290,
    groups: 2,
  })
})
test('live mounted volumes match diskutil container values, including a separate Data target', async () => {
  const list = await volumes()
  const data = list.find((v) => v.mount === '/System/Volumes/Data')!
  assert.equal(data.role, 'Data')
  assert.equal(data.kind, 'internal')
  assert.equal(list.filter((v) => v.mount === '/').length, 1)
  for (const v of list.filter(
    (v) => v.fs === 'APFS' && !v.aux && v.kind !== 'snapshot' && v.kind !== 'network',
  )) {
    const raw = execFileSync('/usr/sbin/diskutil', ['info', '-plist', v.mount])
    const d = JSON.parse(
      execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], { input: raw, encoding: 'utf8' }),
    )
    assert.equal(v.total, d.APFSContainerSize)
    assert.equal(v.id, d.VolumeUUID)
    assert.ok(
      Math.abs(v.free - d.APFSContainerFree) < 2_000_000_000,
      v.device + ' APFS free bytes · Canopy ' + v.free + ', Disk Utility ' + d.APFSContainerFree,
    )
  }
})
test('metadata totals, file identity, cloud-safe links, exclusions, Unicode and control characters', async () => {
  mkdirSync(at('A', 'nested'), { recursive: true })
  mkdirSync(at('B'))
  mkdirSync(at('Ignored'))
  writeFileSync(at('Ignored', 'not-seen'), 'private')
  const file = at('A', 'nested', 'data.bin')
  writeFileSync(file, Buffer.alloc(131072, 17))
  linkSync(file, at('B', 'also-data'))
  symlinkSync(at('A'), at('A', 'nested', 'loop'))
  symlinkSync('/missing', at('not-here'))
  writeFileSync(at('empty.txt'), '')
  writeFileSync(at('.secret'), '123')
  writeFileSync(at('A', 'two\nlines, "🪴".txt'), 'canopy')
  writeFileSync(at('A', 'x_1%.txt'), 'ok')
  writeFileSync(at('A', 'sparse.data'), '!')
  truncateSync(at('A', 'sparse.data'), 2 ** 33)
  const s = await run(src, ['Ignored'])
  assert.equal(s.files, 7)
  assert.equal(s.folders, 3)
  assert.equal(s.hardlinks, 1)
  assert.equal(s.links, 2)
  assert.equal(s.skips, 1)
  assert.equal(s.errors, 0)
  assert.equal(s.logical, 2 ** 33 + 2 * 131072 + 3 + 6 + 2)
  assert.equal(
    s.allocated,
    [
      file,
      at('.secret'),
      at('A', 'two\nlines, "🪴".txt'),
      at('A', 'x_1%.txt'),
      at('A', 'sparse.data'),
    ].reduce((n, path) => n + statSync(path).blocks * 512, 0),
  )
  assert.ok(s.allocated < s.logical)
  assert.equal(statSync(indexFile(c.home, s.id)).mode & 0o077, 0)
  read(c, s.id, (index) => {
    assert.equal(index.db.prepare('PRAGMA quick_check').get()?.quick_check, 'ok')
    const q = { scan: s.id }
    const roots = index.children(q)
    assert.equal(roots.items.length, 6)
    assert.equal(index.children({ ...q, hidden: false }).items.length, 5)
    assert.equal(index.resolve('Ignored/not-seen'), null)
    assert.equal(index.problems(q).items[0].category, 'excluded')
    assert.throws(() => index.resolve('A/../escape'))
    assert.throws(() => index.resolve('/absolute'))
    assert.ok(index.resolve('A/nested/loop'))
    const a = index.resolve('A')!
    assert.equal(index.detail(a).item.folders, 1)
    assert.equal(index.search({ ...q, node: a, search: 'data.bin' }).items[0].relative, 'A/nested/data.bin')
    assert.equal(index.search({ ...q, kind: 'files', search: 'x_1%' }).items.length, 1)
    assert.equal(index.search({ ...q, kind: 'files', pattern: true, search: '*.TXT' }).items.length, 3)
    assert.equal(index.search({ ...q, kind: 'files', search: '🪴' }).items.length, 1)
    assert.equal(
      index.search({ ...q, kind: 'files', minBytes: 2 ** 32, metric: 'logical' }).items[0].name,
      'sparse.data',
    )
    assert.equal(index.search({ ...q, kind: 'files', minBytes: 2 ** 32 }).items.length, 0)
    const first = index.children({ ...q, limit: 2 })
    const second = index.children({ ...q, limit: 4, offset: first.nextOffset! })
    assert.deepEqual([...first.items, ...second.items], roots.items)
    assert.equal(second.nextOffset, null)
    for (const facet of ['extension', 'age', 'owner'] as const) {
      for (const node of [1, a]) {
        const stats = index.groups(facet, node)
        const parent = index.folder(node)
        for (const metric of ['allocated', 'logical', 'files'] as const)
          assert.equal(
            stats.groups.reduce((n, row) => n + row[metric], 0),
            parent[metric],
          )
      }
    }
  })
  await assert.rejects(c.start({ path: at('A', 'nested', 'loop') }))
  await assert.rejects(c.start({ path: src, excludes: ['../outside'] }))
  await assert.rejects(c.start({ path: src, volume: 'wrong-drive' }))
  await assert.rejects(c.start({ path: c.home }))
})
test('safe reports omit private file contents, escape cells and never overwrite', async () => {
  const folder = join(dir, 'reports')
  mkdirSync(folder)
  for (const name of ['=test', '<script>alert("1")', 'a,b', 'two\nlines', '-thing', '@hello'])
    writeFileSync(join(folder, name), 'never include my text')
  mkdirSync(join(folder, 'nested'))
  writeFileSync(join(folder, 'nested', 'child'), 'hidden contents')
  const s = await run(folder)
  for (const format of ['csv', 'html', 'json']) {
    const path = join(dir, 'output.' + format)
    const input = { scan: s.id, node: 1, format, depth: 'all' }
    assert.equal(exportBranch(c, input, path).count, 8)
    const content = readFileSync(path, 'utf8')
    assert.ok(!content.includes('never include my text'))
    assert.ok(!content.includes('hidden contents'))
    assert.ok(content.includes('nested/child'))
    if (format === 'json') assert.equal(JSON.parse(content).items.length, 8)
    if (format === 'csv')
      assert.ok(
        content.includes("'=test") &&
          content.includes("'@hello") &&
          content.includes("'‑thing".replace('‑', '-')),
      )
    if (format === 'html') assert.ok(!content.includes('<script>') && content.includes('&lt;script&gt;'))
    assert.throws(() => exportBranch(c, input, path))
    assert.equal(readFileSync(path, 'utf8'), content)
  }
})
test('same target revisions, removed paths, scan history, pins and bounded cache', async () => {
  const root = join(dir, 'comparison')
  mkdirSync(root)
  writeFileSync(join(root, 'old'), 'old')
  const initial = await run(root)
  c.setScan(initial.id, { kept: true }, 1)
  assert.throws(() => c.setScan(initial.id, { label: 'conflict' }, 1))
  renameSync(join(root, 'old'), join(root, 'new'))
  const second = await run(root)
  read(c, second.id, (a) =>
    read(c, initial.id, (b) => {
      const changes = a.compare(b, '')
      assert.equal(changes.rows.find((r) => r.name === 'old')?.current, null)
      assert.equal(changes.rows.find((r) => r.name === 'new')?.previous, null)
    }),
  )
  const third = await run(root)
  const fourth = await run(root)
  await until(() => (c.scan(second.id).status === 'history' ? true : undefined))
  assert.equal(c.scan(initial.id).kept, 1)
  assert.ok(canBrowse(c.scan(third.id)) && canBrowse(c.scan(fourth.id)))
  assert.ok(canBrowse(c.scan(initial.id)))
  assert.throws(() => read(c, second.id, (d) => d.row(1)))
  assert.equal(readFileSync(join(root, 'new'), 'utf8'), 'old')
})
test('serial queue, live prefixes, coalescing, pause, cancellation, mount identity and persistent worker', async () => {
  const q = join(dir, 'batch')
  mkdirSync(q)
  for (let i = 0; i < 480; i++) writeFileSync(join(q, 'p' + i), 'data')
  const source = join(dir, 'jobs')
  cpSync(q, source, { recursive: true })
  // Queue the pause before the worker can finish this tiny fixture. The
  // separate finalisation test covers controls arriving after traversal.
  async function startPaused() {
    const lock = spawn('/usr/bin/python3', [
      '-c',
      'import fcntl,sys; f=open(sys.argv[1],"a"); fcntl.flock(f,fcntl.LOCK_EX); print("locked",flush=True); sys.stdin.read()',
      join(c.home, 'worker.lock'),
    ])
    try {
      await once(lock.stdout, 'data')
      const job = await c.start({ path: source })
      const accepted = c.control(job.id, 'pause')
      assert.equal(accepted.action, 'pause')
      return job
    } finally {
      lock.stdin.end()
    }
  }
  const first = await startPaused()
  await until(() => (c.scan(first.id).status === 'paused' ? true : undefined))
  const copy = await c.start({ path: source })
  assert.equal(copy.id, first.id)
  assert.ok(copy.existing)
  const next = await c.start({ path: q })
  assert.equal(next.status, 'queued')
  const third = await c.start({ path: src })
  assert.equal(c.control(third.id, 'cancel').status, 'cancelled')
  renameSync(q, q + '-old')
  mkdirSync(q)
  read(c, first.id, (s) => assert.equal(s.detail().item.id, 1))
  c.control(first.id, 'resume')
  assert.equal((await finished(first.id)).files, 480)
  assert.equal((await finished(next.id)).status, 'failed')
  assert.match(c.scan(next.id).message, /changed/)
  const last = await startPaused()
  await until(() => (c.scan(last.id).status === 'paused' ? true : undefined))
  c.control(last.id, 'cancel')
  assert.equal((await finished(last.id)).status, 'cancelled')
  assert.equal(readFileSync(join(source, 'p0'), 'utf8'), 'data')
})
test('rejected operations stay outside the catalogue and no arbitrary content API is exposed', async () => {
  const before = c.scans().length
  for (const key of ['__proto__', 'constructor', 'read_file', 'delete_file', 'export', 'write_file', 'shell'])
    await assert.rejects(execute(c, key, {}))
  await assert.rejects(execute(c, 'start_scan', { path: src, other: true }))
  await assert.rejects(execute(c, 'list_children', { scan: c.scans()[0].id, sort: 'name; DROP TABLE node' }))
  assert.equal(c.scans().length, before)
  assert.deepEqual(
    Object.keys(api).filter((n) => /delete|remove|trash|shell/.test(n)),
    [],
  )
  chmodSync(dir, 0o700)
})

test('cross-volume search merges interleaved pages without missing or duplicating any results', async () => {
  const sources: Record<string, number[]> = {
    a: [98, 97, 93, 91, 89, 10, 7, 2],
    b: [92, 90, 80, 54, 31, 24, 6, 1],
    c: [0],
    empty: [],
  }
  const cursor = mergePages(Object.keys(sources), 'allocated', false, async (scan, offset) => {
    const list = sources[scan]
    return {
      items: list.slice(offset, offset + 2).map((v) => ({ allocated: v }) as Item),
      nextOffset: offset + 2 < list.length ? offset + 2 : null,
    }
  })
  const total: number[] = []
  for (;;) {
    const { items, more } = await cursor(3)
    if (more) assert.equal(items.length, 3)
    total.push(...items.map((hit) => hit.item.allocated))
    if (!more) break
  }
  assert.deepEqual(
    total,
    Object.values(sources)
      .flat()
      .sort((x, y) => y - x),
  )
  const names = mergePages(['a', 'b'], 'name', true, async (scan) => ({
    items: (scan === 'a' ? ['a', 'C', 'É'] : ['B', 'd', 'ä']).map((name) => ({ name }) as Item),
    nextOffset: null,
  }))
  assert.deepEqual(
    (await names(8)).items.map((hit) => hit.item.name),
    ['a', 'B', 'C', 'd', 'É', 'ä'],
  )
})
test('retiring a local cache preserves totals, history, notes and pinned indexes', async () => {
  const root = join(dir, 'local-cache-test')
  mkdirSync(root)
  writeFileSync(join(root, 'source.txt'), 'source data')
  const scan = await run(root)
  const update = c.setScan(scan.id, { kept: true }, scan.rev)
  c.annotate(scan.target, 'source.txt', { note: 'Saved across scans' }, 0)
  assert.throws(() => c.releaseIndex(scan.id, update.rev))
  const unpinned = c.setScan(scan.id, { kept: false }, update.rev)
  assert.throws(() => c.releaseIndex(scan.id, scan.rev))
  assert.ok(statSync(indexFile(c.home, scan.id)).size > 0)
  const summary = c.releaseIndex(scan.id, unpinned.rev)
  assert.equal(summary.status, 'history')
  assert.equal(summary.cacheBytes, 0)
  assert.equal(summary.allocated, scan.allocated)
  assert.equal(c.annotation(scan.target, 'source.txt')?.note, 'Saved across scans')
  assert.throws(() => statSync(indexFile(c.home, scan.id)))
  assert.equal(readFileSync(join(root, 'source.txt'), 'utf8'), 'source data')
  await assert.rejects(execute(c, 'releaseIndex', { scan: scan.id }))
})

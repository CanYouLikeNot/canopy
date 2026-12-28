import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, truncateSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { fixture } from './fixtures'
import { Catalog } from '../core/catalog'
import { initialDrives, mounts } from '../core/volumes'
import { helper, indexFile } from '../core/paths'
import { read } from '../core/snapshot'
import { duplicateSets } from '../core/recovery'
import { createService, QueryReply } from '../desktop/service'
const { root, c, scan, ref } = fixture()
const at = (...bits: string[]) => join(root, ...bits)
const version = () => c.db.prepare('PRAGMA data_version').get()?.data_version

test('viewers and workers attach without generating catalogue changes', async () => {
  const start = version()
  const other = new Catalog()
  assert.equal(version(), start)
  other.close()
  const s = createService(
    () => {},
    async () => {
      throw Error('Unexpected action')
    },
  )
  try {
    const first = await s.run('sync', {})
    assert.ok(first.token)
    assert.equal(version(), start)
    assert.equal(await s.run('sync', { since: first.token }), null)
    c.annotate('test', 'item', { note: 'External' }, 0)
    const next = await s.run('sync', { since: first.token })
    assert.notEqual(next.token, first.token)
    assert.equal(next.reviews[0].note, 'External')
    await s.run('save_search', { name: 'Large', filters: { minBytes: 4000000 }, expected_revision: 0 })
    const after = await s.run('sync', { since: next.token })
    assert.notEqual(after.token, next.token)
    assert.equal(after.presets[0].name, 'Large')
    assert.equal(await s.run('sync', { since: after.token }), null)
    assert.equal(s.canSleep(), true)
    await assert.rejects(s.run('execute_cleanup_plan', {}), /review/)
    await assert.rejects(s.run('confirmPlan', { id: 'invalid', rev: 2, token: 'x' }))
  } finally {
    s.close()
  }
})
test('native mount metadata and standalone scanner agree and malformed property lists fail closed', () => {
  const path = join(dirname(helper()), 'canopy-system.node')
  const adapter = createRequire(path)(path)
  const normal = (body: string) =>
    body
      .trim()
      .split('\n')
      .map((line) =>
        line
          .split('\t')
          .filter((_, i) => i !== 2)
          .join('\t'),
      )
  const fallback = execFileSync(helper(), ['--mounts', 'identities'], { encoding: 'utf8' })
  assert.deepEqual(normal(adapter.mounts(true)), normal(fallback))
  assert.ok(mounts(true).some((m) => m.mount === '/System/Volumes/Data' && m.uuid))
  const plist = Buffer.from(
    '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>VolumeName</key><string>A &amp; B</string><key>Total</key><integer>4000000000000</integer></dict></plist>',
  )
  assert.deepEqual(JSON.parse(adapter.plist(plist)), { VolumeName: 'A & B', Total: 4000000000000 })
  assert.throws(() => adapter.plist(Buffer.from('broken')))
  assert.throws(() => adapter.mounts('yes'))
})
test('startup only matches the correct mounted UUID and preserves parent paths and annotations', async () => {
  for (const parent of ['one', 'two']) {
    mkdirSync(at(parent))
    for (let n = 1; n <= 9; n++) writeFileSync(at(parent, n + '.txt'), 'name ' + parent)
  }
  const s = await scan()
  const volume = { ...s.volume, mount: '/Volumes/Test', id: 'AAAA-BBBB' }
  const full = { ...s, volume, path: volume.mount }
  const m = { mount: volume.mount, device: '/dev/disk10s1', flags: 1, total: 10, free: 5, fs: 'apfs' }
  assert.deepEqual(initialDrives([full], [m]), [])
  assert.deepEqual(initialDrives([full], [{ ...m, uuid: 'DIFFERENT' }]), [])
  assert.deepEqual(initialDrives([full], [{ ...m, mount: '/Volumes/Other', uuid: volume.id }]), [])
  assert.deepEqual(initialDrives([{ ...full, path: at('one') }], [{ ...m, uuid: volume.id }]), [])
  const rows = initialDrives([full, full], [{ ...m, uuid: volume.id }])
  assert.equal(rows.length, 1)
  assert.equal(rows[0].device, 'disk10s1')
  assert.equal(rows[0].readOnly, true)
  c.annotate(s.target, 'two/2.txt', { note: 'only here' }, 0)
  read(c, s.id, (snap) => {
    for (const parent of ['one', 'two', 'one']) {
      const items = snap.children({ scan: s.id, node: snap.resolve(parent)! }).items
      assert.equal(items.length, 9)
      for (const row of items) {
        assert.equal(row.path, at(parent, row.name))
        assert.equal(row.relative, parent + '/' + row.name)
        assert.equal(row.annotation?.note, row.relative === 'two/2.txt' ? 'only here' : undefined)
      }
    }
    assert.equal(snap.detail(1).item.relative, '')
  })
})
test('batched expansion matches individual pages and limits a request to one scan and four folders', async () => {
  const target = at('wide tree')
  for (const name of ['first', 'second', 'third', 'fourth']) {
    const dir = join(target, name)
    mkdirSync(dir, { recursive: true })
    for (const item of ['visible.txt', '.private', '📘 report.log', 'line\nbreak'])
      writeFileSync(join(dir, item), item)
  }
  const source = await scan(target)
  c.annotate(source.target, 'third/visible.txt', { note: 'line one\nline two' }, 0)
  const input = ['first', 'second', 'third', 'fourth'].map((name, i) => ({
    ...ref(source, name),
    hidden: i % 2 === 0,
    metric: 'logical',
    sort: 'name',
    ascending: true,
    limit: i === 0 ? 1 : 250,
  }))
  const expected = read(c, source.id, (snap) =>
    input.map((q) => snap.children({ ...q, sort: 'name', metric: 'logical' })),
  )
  for (const encoded of [false, true]) {
    const service = createService(
      () => {},
      async () => {
        throw Error('No platform calls')
      },
      undefined,
      encoded,
    )
    try {
      const fetch = async (args: unknown) => {
        const reply = await service.run('expandBranches', args)
        assert.equal(reply instanceof QueryReply, encoded)
        return reply instanceof QueryReply ? JSON.parse(reply.json) : reply
      }
      assert.deepEqual(await fetch(input), expected)
      const partial = await fetch([input[0], { ...input[1], node: 123456789 }, input[2]])
      assert.deepEqual(partial[0], expected[0])
      assert.ok(partial[1].error)
      assert.deepEqual(partial[2], expected[2])
      await assert.rejects(fetch([...input, input[0]]))
      await assert.rejects(fetch([{ ...input[0], limit: 251 }]))
      await assert.rejects(fetch([{ ...input[0], sql: 'invalid' }]))
      await assert.rejects(fetch([input[0], { ...input[1], scan: '42aa5b11-0572-4537-92e1-77fe50909b16' }]))
      assert.deepEqual(await fetch(input), expected)
    } finally {
      service.close()
    }
  }
})
test('ordered duplicate groups count all members, cap examples and preserve cross-volume samples and pagination', async () => {
  for (const part of ['A', 'B']) {
    mkdirSync(at(part))
    for (let i = 0; i < (part === 'A' ? 31 : 3); i++) {
      const file = at(part, String(i) + '.bin')
      writeFileSync(file, 'x')
      truncateSync(file, i === 0 ? 3000000 : i === 1 ? 2000000 : 1000000)
    }
  }
  const a = await scan(at('A')),
    b = await scan(at('B'))
  // Two independent sources in the private fixture, tagged as distinct volumes.
  c.db.prepare('UPDATE scans SET volume=? WHERE id=?').run(JSON.stringify({ ...b.volume, id: 'other' }), b.id)
  const roots = [ref(a), ref(b)]
  const first = duplicateSets(c, { roots, minBytes: 1000000, crossVolume: true, limit: 2 })
  assert.equal(first.total, 3)
  assert.equal(first.nextOffset, 2)
  assert.deepEqual(
    first.groups.map((g) => g.logical),
    [3000000, 2000000],
  )
  const last = duplicateSets(c, { roots, minBytes: 1000000, crossVolume: true, limit: 2, offset: 2 })
  assert.equal(last.nextOffset, null)
  assert.equal(last.groups.length, 1)
  assert.equal(last.groups[0].count, 30)
  assert.equal(last.groups[0].members.length, 12)
  assert.equal(last.groups[0].volumes, 2)
  assert.equal(last.groups[0].members.at(-1)?.scan, b.id)
  assert.equal(duplicateSets(c, { roots: [ref(a), ref(a)], minBytes: 1000000 }).groups[0].count, 29)
  assert.equal(duplicateSets(c, { roots: [ref(a)], minBytes: 1000000, crossVolume: true }).total, 0)
})

test('a single folder groups exact sizes, respects pagination and ignores cloud-only and out-of-scope entries', async () => {
  const dir = at('sample comparisons')
  for (const name of ['left', 'right']) {
    mkdirSync(join(dir, name), { recursive: true })
    for (const [i, bytes] of [
      3000000, 3000000, 2000000, 2000000, 1000000, 1000000, 1000000, 500000,
    ].entries()) {
      const file = join(dir, name, i + '.mov')
      writeFileSync(file, 'test')
      truncateSync(file, bytes)
    }
  }
  const source = await scan(dir)
  const left = ref(source, 'left')
  const privateTree = new DatabaseSync(indexFile(c.home, source.id))
  try {
    // Give one member of the 3 MB pair a synthetic cloud-only marker.
    privateTree.prepare('UPDATE node SET flags=flags|2 WHERE parent=? AND name=?').run(left.node, '1.mov')
  } finally {
    privateTree.close()
  }
  const args = { roots: [left], minBytes: 1000000, limit: 1 }
  const result = duplicateSets(c, args)
  assert.equal(result.total, 2)
  assert.equal(result.nextOffset, 1)
  assert.equal(result.groups[0].logical, 2000000)
  assert.equal(result.groups[0].count, 2)
  assert.equal(result.groups[0].volumes, 1)
  assert.ok(result.groups[0].members.every((m) => dirname(m.path) === join(dir, 'left')))
  const second = duplicateSets(c, { ...args, offset: 1 })
  assert.equal(second.groups[0].logical, 1000000)
  assert.equal(second.groups[0].members.length, 3)
  assert.equal(second.nextOffset, null)
  const end = duplicateSets(c, { ...args, offset: 2 })
  assert.equal(end.groups.length, 0)
  assert.equal(end.total, 2)
  assert.equal(duplicateSets(c, { ...args, minBytes: 3000000 }).total, 0)
  const complete = duplicateSets(c, { roots: [ref(source)], minBytes: 1000000 })
  const merged = duplicateSets(c, { roots: [left, ref(source, 'right')], minBytes: 1000000 })
  assert.deepEqual(
    complete.groups.map((g) => [g.logical, g.count]),
    [
      [3000000, 3],
      [2000000, 4],
      [1000000, 6],
    ],
  )
  for (const [i, group] of merged.groups.entries()) {
    assert.equal(group.count, complete.groups[i].count)
    assert.deepEqual(
      group.members.map((m) => m.node).sort(),
      complete.groups[i].members.map((m) => m.node).sort(),
    )
  }
  assert.throws(() => duplicateSets(c, { roots: [ref(source, 'left/0.mov')] }), /folder/)
})

test('a pause accepted during finalisation stays quiet, then honours resume and cancel', async () => {
  const { setTimeout: wait } = await import('node:timers/promises')
  const file = at('end-of-scan')
  mkdirSync(file)
  writeFileSync(join(file, 'data'), 'kept in place')
  // This trigger belongs only to the disposable test workspace. The worker
  // records the timeline after its last tree checkpoint and before publishing.
  c.db.exec(
    "CREATE TRIGGER pause_late AFTER INSERT ON timeline_status BEGIN UPDATE scans SET action='pause' WHERE id=NEW.scan; END",
  )
  try {
    for (const action of ['resume', 'cancel'] as const) {
      const task = await c.start({ path: file })
      const state = () => c.scan(task.id).status
      for (let i = 0; i < 500 && ['queued', 'running'].includes(state()); i++) await wait(20)
      assert.equal(state(), 'paused')
      const prior = version()
      await wait(850)
      assert.equal(state(), 'paused')
      assert.equal(version(), prior, 'A paused worker dirtied the catalogue')
      read(c, task.id, (s) => assert.equal(s.detail().item.files, 1))
      c.control(task.id, action)
      for (let i = 0; i < 500 && ['paused', 'running'].includes(state()); i++) await wait(20)
      assert.equal(state(), action === 'resume' ? 'complete' : 'cancelled')
      assert.equal(
        Boolean(c.db.prepare('SELECT 1 FROM timeline_status WHERE scan=?').get(task.id)),
        action === 'resume',
      )
    }
  } finally {
    c.db.exec('DROP TRIGGER pause_late')
    c.db.exec("UPDATE scans SET action='cancel' WHERE status='paused'")
  }
})

import { fixture } from './fixtures'
import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { compactIndex, indexReport } from '../core/indexes'
import { indexFile } from '../core/paths'
import { refreshScan } from '../core/refresh'
const { root, c, ref, scan, complete } = fixture()
test('verified local index optimisation keeps byte contents and incremental edits working', async () => {
  const folder = join(root, 'Build')
  mkdirSync(folder)
  for (let i = 0; i < 4000; i++)
    writeFileSync(join(folder, 'A repeatable fixture name ' + i + '.txt'), 'sample')
  const s = await scan()
  const filename = indexFile(c.home, s.id)
  const before = readFileSync(filename)
  const first = await indexReport(c)
  assert.equal(first.count, 1)
  await assert.rejects(compactIndex(c, s.id, 99), /changed/)
  const result = await compactIndex(c, s.id, s.rev)
  assert.ok(result.saved > 0)
  assert.deepEqual(readFileSync(filename), before)
  const later = await indexReport(c)
  assert.equal(later.allocated, first.allocated - result.saved)
  assert.equal(c.scan(s.id).rev, 2)
  writeFileSync(join(folder, 'New.txt'), 'example')
  const next = await complete((await refreshScan(c, { scan: s.id, nodes: [ref(s, 'Build').node] })).scan)
  assert.equal(next.files, 4001)
  assert.deepEqual(readFileSync(filename), before)
})

import { execFileSync } from 'node:child_process'
import { fixture } from './fixtures'
import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdirSync, writeFileSync, linkSync, symlinkSync } from 'node:fs'
import { inspect, estimateRecovery, verifyDuplicates, duplicateSets, locateCopies } from '../core/recovery'
const { dir, root, c, scan, ref } = fixture()
const p = (n: string) => join(root, n)
mkdirSync(p('A'))
mkdirSync(p('B'))
const other = join(dir, 'another')
mkdirSync(other)
const data = Buffer.alloc(1250000, 4)
writeFileSync(p('A/source.bin'), data)
linkSync(p('A/source.bin'), p('B/pair.bin'))
writeFileSync(p('A/different.bin'), Buffer.alloc(data.byteLength, 9))
writeFileSync(p('A/copy.bin'), data)
writeFileSync(join(other, 'new name.mov'), data)
execFileSync('/bin/cp', ['-c', p('A/copy.bin'), p('B/clone.bin')])
symlinkSync(p('A/source.bin'), p('B/ignored'))
const s = await scan()
const t = await scan(other)
const file = ref(s, 'A/source.bin'),
  alias = ref(s, 'B/pair.bin'),
  copy = ref(s, 'A/copy.bin')
const second = ref(t, 'new name.mov')
test('nested and repeated selections count unique blocks once, include uncertainty, and detect partial traversal', async () => {
  const one = await estimateRecovery(c, [file, file])
  assert.equal(one.roots, 1)
  assert.ok(one.retainedByLinks > 0)
  assert.equal(one.privateBytes, 0)
  const both = await estimateRecovery(c, [file, alias])
  assert.equal(both.retainedByLinks, 0)
  assert.equal(both.allocated, one.allocated)
  assert.equal(both.byVolume[0].hardLinkGroups, 1)
  const all = await estimateRecovery(c, [ref(s), file, alias])
  assert.equal(all.overlaps, 2)
  assert.equal(all.partial, true)
  assert.equal(all.skipped, 1)
  assert.equal(all.byVolume[0].files, 5)
  assert.equal(all.allocated, all.retainedByLinks + all.privateBytes + all.unknownBytes)
  assert.ok(all.cloneBytes > 0)
  assert.ok(all.selectedCloneGroupsBytes > 0)
  assert.equal((await estimateRecovery(c, [ref(s)], 2)).partial, true)
  await assert.rejects(estimateRecovery(c, [ref(s, 'B/ignored')]), /local files/)
  await assert.rejects(inspect([p('B/ignored')], true), /Links/)
})
test('match by data and resource fork across names and roots, distinguish unequal files, hard links and clones', async () => {
  const candidates = duplicateSets(c, { roots: [ref(s), ref(t)], minBytes: 1e6 })
  assert.equal(candidates.groups[0].count, 6)
  assert.equal(duplicateSets(c, { roots: [ref(s), ref(t)], minBytes: 1e6, crossVolume: true }).total, 0)
  const verify = await verifyDuplicates(c, [
    file,
    alias,
    second,
    ref(s, 'A/different.bin'),
    copy,
    ref(s, 'B/clone.bin'),
  ])
  assert.equal(verify.allMatch, false)
  assert.equal(verify.matchingGroups, 1)
  assert.equal(verify.members[0].matches, 4)
  assert.equal(verify.members[0].hardLink, true)
  assert.equal(verify.members[4].sameStream, true)
  assert.equal(verify.members[3].matches, 0)
  assert.ok(verify.members.every((m) => !m.onAnotherDrive))
  const result = await locateCopies(c, { source: file, roots: [ref(t)], verify: true })
  assert.equal(result.verifiedCopies[0].name, 'new name.mov')
  await assert.rejects(verifyDuplicates(c, [file, file]), /distinct/)
  writeFileSync(join(other, 'new name.mov'), 'stale')
  await assert.rejects(verifyDuplicates(c, [file, second]), /no longer/)
})

test('matching file data alone cannot hide unequal macOS resource forks', async () => {
  const where = join(dir, 'forks')
  mkdirSync(where)
  for (const name of ['a', 'b']) {
    writeFileSync(join(where, name), 'data')
    writeFileSync(join(where, name, '..namedfork', 'rsrc'), Buffer.alloc(5000, name === 'a' ? 4 : 5))
  }
  const scanned = await scan(where)
  const verify = await verifyDuplicates(c, [ref(scanned, 'a'), ref(scanned, 'b')])
  assert.equal(verify.allMatch, false)
  assert.equal(verify.matchingGroups, 0)
  await assert.rejects(inspect([where], true), /individual regular file/)
})

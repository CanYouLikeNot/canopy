// Exercise the prior and current installed clients against the same private
// copy. Compare complete replies in memory, without printing scan metadata.
import { clonedCatalogue } from './perf-fixture.mjs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
const support = join(homedir(), 'Library/Application Support/Canopy')
const paths = [
  join(support, 'Before Canopy 2.1/Bridge 2/canopy-cli.cjs'),
  join(support, 'Bridge 2.2/canopy-cli.cjs'),
]
const f = clonedCatalogue()
const trial = [[], []]
try {
  let previous
  for (let i = 0; i < 5; i++)
    for (const j of i % 2 ? [1, 0] : [0, 1]) {
      const started = performance.now()
      const body = execFileSync(process.execPath, [paths[j], 'scans'], {
        encoding: 'utf8',
        env: { ...process.env, CANOPY_HOME: f.home },
      })
      trial[j].push(Math.round(performance.now() - started))
      const result = JSON.parse(body)
      if (previous) assert.ok(isDeepStrictEqual(result, previous), 'Saved scan reply changed')
      previous = result
    }
  console.log(JSON.stringify({ old: trial[0], current: trial[1], scans: previous.scans.length }))
  const primary = previous.scans.filter(
    (s) =>
      s.status === 'complete' &&
      s.path === s.volume.mount &&
      !s.volume.aux &&
      ['external', 'internal'].includes(s.volume.kind),
  )
  const data = primary.find((s) => s.volume.role === 'Data')
  assert.ok(data)
  const roots = [{ scan: data.id, node: 1 }]
  const others = primary.filter(
    (s, i, rows) => s.volume.kind === 'external' && i === rows.findIndex((t) => t.volume.id === s.volume.id),
  )
  for (const crossVolume of others.length ? [false, true] : [false]) {
    const input = JSON.stringify({
      roots: crossVolume ? [...roots, ...others.map((s) => ({ scan: s.id, node: 1 }))] : roots,
      crossVolume,
      minBytes: 1000000,
      limit: 25,
    })
    const [before, after] = paths.map((path) =>
      JSON.parse(
        execFileSync(process.execPath, [path, 'call', 'find_duplicate_sets'], {
          encoding: 'utf8',
          input,
          env: { ...process.env, CANOPY_HOME: f.home },
          timeout: 120000,
        }),
      ),
    )
    assert.ok(isDeepStrictEqual(before, after), 'Candidate counts or samples changed')
    console.log(JSON.stringify({ crossVolume, total: after.total, groupsCompared: after.groups.length }))
  }
} finally {
  f.cleanup()
}

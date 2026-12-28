// Alternate which build runs first. Each run has its own copy of the
// catalogue and does exactly the same UI work before closing its window.
import { execFileSync } from 'node:child_process'
import { strict as assert } from 'node:assert'
const results = { electron: [], native: [] }
for (let trial = 0; trial < 5; trial++) {
  const pair = trial % 2 ? ['electron', 'native'] : ['native', 'electron']
  for (const platform of pair) {
    const raw = execFileSync(process.execPath, ['tests/perf-' + platform + '.mjs'], {
      env: { ...process.env, PERF_FAST: '1', PERF_DIAG: '', PERF_SHOT: '' },
      encoding: 'utf8',
      timeout: 180000,
    })
    const logs = raw
      .trim()
      .split('\n')
      .map((row) => JSON.parse(row))
    const { result } = logs[0]
    assert.ok(result.launch > 0 && result.inPage > 0 && result.overviewAt > 0)
    results[platform].push(result)
    console.log(JSON.stringify({ trial, platform, ...result, capacityBy: logs[1]?.capacityBy }))
  }
}
for (const key of [
  'launch',
  'inPage',
  'drive',
  'expand',
  'largest',
  'growth',
  'developer',
  'apps',
  'copies',
  'overview',
]) {
  const median = (platform) => results[platform].map((v) => v[key]).sort((a, b) => a - b)[2]
  console.log(JSON.stringify({ median: key, old: median('electron'), current: median('native') }))
}

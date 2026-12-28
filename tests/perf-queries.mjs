import { clonedCatalogue } from './perf-fixture.mjs'
import { Catalog } from '../core/catalog.ts'
import { duplicateSets } from '../core/recovery.ts'
import { developerStorage } from '../core/insights.ts'
import { createHash } from 'node:crypto'
const setup = clonedCatalogue()
process.env.CANOPY_HOME = setup.home
const db = new Catalog()
function sample(name, fn) {
  global.gc?.()
  const start = performance.now(),
    cpu = process.cpuUsage(),
    mem = process.memoryUsage()
  const out = fn()
  const time = Math.round(performance.now() - start)
  const cost = process.cpuUsage(cpu),
    used = process.memoryUsage()
  const digest = createHash('sha256').update(JSON.stringify(out)).digest('hex').slice(0, 16)
  const count = out.total ?? out.examined ?? 0
  console.log(
    JSON.stringify({
      name,
      count,
      digest,
      time,
      cpu: Math.round((cost.user + cost.system) / 1000),
      heap: used.heapUsed - mem.heapUsed,
      rss: used.rss - mem.rss,
    }),
  )
}
try {
  const all = db
    .scans()
    .filter(
      (s) =>
        s.status === 'complete' &&
        s.path === s.volume.mount &&
        !s.volume.aux &&
        !['image', 'snapshot'].includes(s.volume.kind),
    )
  const roots = Array.from(
    new Map(
      all
        .map((s) => s.volume.id)
        .map((id) => [id, { scan: all.find((s) => s.volume.id === id).id, node: 1 }]),
    ).values(),
  )
  const data = all.find((s) => s.volume.role === 'Data')
  if (!data) throw Error('This specific benchmark requires a complete local Data scan')
  for (let i = 0; i < 3; i++) {
    const scan = data.id
    sample('copies', () => duplicateSets(db, { roots: [{ scan, node: 1 }], minBytes: 1000000 }))
    sample('cross', () => duplicateSets(db, { roots, minBytes: 1000000, crossVolume: true }))
    sample('developer', () => developerStorage(db, { scan }))
  }
} finally {
  db.close()
  setup.cleanup()
}

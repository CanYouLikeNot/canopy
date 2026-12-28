import { clonedCatalogue } from './perf-fixture.mjs'
import { Catalog } from '../core/catalog.ts'
import { read } from '../core/snapshot.ts'
import { createHash } from 'node:crypto'
const setup = clonedCatalogue()
process.env.CANOPY_HOME = setup.home
const db = new Catalog()
try {
  const data = db
    .scans()
    .find((s) => s.volume.role === 'Data' && s.status === 'complete' && s.path === s.volume.mount)
  const roots = read(db, data.id, (s) => {
    const rows = s.db
      .prepare(
        'SELECT id FROM node INDEXED BY large_folder WHERE kind=0 AND allocated>=1000000 AND folders>30 ORDER BY allocated DESC,id LIMIT 600',
      )
      .all()
    return rows
      .filter((r) => s.db.prepare('SELECT 1 FROM node WHERE parent=? LIMIT 1 OFFSET 249').get(r.id))
      .slice(0, 12)
      .map((r) => r.id)
  })
  for (let trial = 0; trial < 5; trial++) {
    let entries = 0
    const pages = []
    const t = performance.now(),
      cpu = process.cpuUsage()
    for (let i = 0; i < 5; i++)
      for (const root of roots) {
        const p = read(db, data.id, (s) => s.children({ node: root, limit: 250 }))
        entries += p.items.length
        if (!i) pages.push(p)
      }
    const time = performance.now() - t,
      cost = process.cpuUsage(cpu)
    const digest = createHash('sha256').update(JSON.stringify(pages)).digest('hex').slice(0, 16)
    console.log(
      JSON.stringify({
        trial,
        entries,
        digest,
        ms: Math.round(time),
        cpu: Math.round((cost.user + cost.system) / 1000),
      }),
    )
  }
} finally {
  db.close()
  setup.cleanup()
}

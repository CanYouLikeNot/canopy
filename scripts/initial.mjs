import { Catalog } from '../core/catalog.ts'
import { volumes } from '../core/volumes.ts'
import { setTimeout as delay } from 'node:timers/promises'
process.umask(0o077)
const c = new Catalog()
const list = await volumes()
const chosen = process.argv.slice(2).map((m) => list.find((v) => v.mount === m))
if (!chosen.length || chosen.some((v) => !v)) throw Error('Choose only currently mounted volumes')
const jobs = []
for (const v of chosen) {
  const existing = c
    .scans()
    .find(
      (s) =>
        s.volume.id === v.id &&
        s.path === v.mount &&
        !s.excludes.length &&
        ['complete', 'running', 'queued', 'paused'].includes(s.status),
    )
  let s = existing || (await c.start({ volume: v.id }))
  jobs.push(s.id)
  console.log('Accepted', v.mount, s.id, s.status)
}
while (true) {
  const all = jobs.map((id) => c.scan(id))
  console.log(
    new Date().toISOString(),
    all
      .map((s) =>
        [s.label, s.status, s.files, s.folders, s.allocated, s.errors, s.skips, s.message].join(' '),
      )
      .join(' | '),
  )
  if (all.every((s) => !['queued', 'running', 'paused'].includes(s.status))) break
  await delay(15000)
}
c.close()

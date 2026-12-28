import type { Catalog } from './catalog'
import { refreshScan } from './refresh'
export type Watch = {
  target: string
  scan: string
  label: string
  checked: number
  enabled: boolean
  issue: string
  changed: number
}
const prefix = 'live/'
export function watches(c: Catalog) {
  const rows = c.db.prepare("SELECT value FROM workspace_values WHERE name LIKE 'live/%' ORDER BY name").all()
  return rows.map((row) => JSON.parse(String(row.value)) as Watch)
}
function save(c: Catalog, w: Watch) {
  c.db
    .prepare('INSERT OR REPLACE INTO workspace_values(name,value) VALUES(?,?)')
    .run(prefix + w.target, JSON.stringify(w))
  return w
}
export function setWatch(c: Catalog, id: string, enabled: boolean) {
  const s = c.scan(id)
  if (enabled && (s.method === 'legacy' || s.status !== 'complete' || !s.cursor))
    throw Error('A complete Canopy 2 scan with a working disk journal is required.')
  if (
    enabled &&
    c.db
      .prepare("SELECT id FROM scans WHERE target=? AND status='complete' ORDER BY rowid DESC LIMIT 1")
      .get(s.target)?.id !== id
  )
    throw Error('Start live updates on the latest scan.')
  return save(c, { target: s.target, scan: s.id, label: s.label, checked: 0, issue: '', changed: 0, enabled })
}
export async function pollWatches(c: Catalog) {
  // No helper or scheduled process watches in the background. The main window
  // calls this while open. A queued scan finishes independently.
  const active = watches(c).filter((w) => w.enabled)
  const results: Watch[] = []
  for (const w of active) {
    const latest = c.db
      .prepare(
        "SELECT id,status,message FROM scans WHERE target=? AND status NOT IN ('cancelled','history') ORDER BY rowid DESC LIMIT 1",
      )
      .get(w.target)
    if (!latest || !['complete', 'failed'].includes(String(latest.status))) continue
    let next = { ...w, checked: Date.now() }
    if (latest.status === 'failed') {
      next = { ...next, enabled: false, issue: String(latest.message || 'Rescan to restart live updates.') }
    } else
      try {
        const r = await refreshScan(c, { scan: String(latest.id) }, true)
        next = { ...next, issue: '', scan: r.scan.id, changed: r.count }
      } catch (e) {
        const issue = e instanceof Error ? e.message : 'Disk journal unavailable.'
        next = { ...next, issue, enabled: /Reconnect/.test(issue) }
      }
    c.transaction(() => {
      const item = watches(c).find((v) => v.target === w.target)
      if (item?.enabled && item.checked === w.checked && item.scan === w.scan) results.push(save(c, next))
    })
  }
  return results
}

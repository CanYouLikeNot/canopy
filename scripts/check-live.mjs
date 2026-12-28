// Read-only verification of completed local indexes. Names stay on the Mac.
import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const root = process.env.CANOPY_HOME || join(homedir(), 'Library/Application Support/Canopy/Workspace')
const c = new DatabaseSync(join(root, 'catalog.sqlite'), { readOnly: true })
try {
  const stats = c.prepare("SELECT * FROM scans where status='complete' order by finished").all()
  assert.ok(stats.length)
  let totalRows = 0,
    bytes = 0
  for (const scan of stats) {
    const db = new DatabaseSync(join(root, scan.id + '.sqlite'), { readOnly: true })
    db.exec(
      'PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA cache_size=-24576; PRAGMA mmap_size=268435456',
    )
    const volume = JSON.parse(scan.volume)
    const id = volume.kind + ' ' + (volume.role || volume.device)
    const rootItem = db.prepare('SELECT * FROM node WHERE id=1 AND parent=0 AND kind=0').get()
    for (const key of ['allocated', 'logical', 'files', 'folders', 'shared', 'skips'])
      assert.equal(rootItem[key], scan[key], id + ' ' + key)
    const skips = db
      .prepare(
        "SELECT count(*) AS skips,coalesce(sum(category in ('access','error')),0) AS errors FROM problem",
      )
      .get()
    assert.equal(skips.skips, scan.skips)
    assert.equal(skips.errors, scan.errors)
    const levels = db.prepare(
      'SELECT ifnull(sum(allocated),0) AS allocated,ifnull(sum(logical),0) AS logical,ifnull(sum(coalesce(files,kind IN (1,4))),0) AS files,ifnull(sum(coalesce(folders,0)+(kind=0)),0) AS folders FROM node WHERE parent=?',
    )
    for (const p of [
      rootItem,
      ...db.prepare('SELECT * FROM node WHERE parent=1 AND kind=0 ORDER BY allocated DESC LIMIT 5').all(),
    ]) {
      const totals = levels.get(p.id)
      for (const key of ['allocated', 'logical', 'files', 'folders'])
        assert.equal(totals[key], p[key], id + ' branch ' + p.id + ' ' + key)
    }
    for (const facet of ['owner', 'age', 'extension']) {
      const sum = db
        .prepare(
          'SELECT coalesce(sum(allocated),0) AS allocated,coalesce(sum(logical),0) AS logical,coalesce(sum(files),0) AS files FROM summary WHERE facet=?',
        )
        .get(facet)
      for (const key of ['allocated', 'logical', 'files'])
        assert.equal(sum[key], scan[key], id + ' ' + facet + ' ' + key)
    }
    const incremental =
      !!c.prepare("SELECT name FROM sqlite_master WHERE name='scan_details'").get() &&
      !!c.prepare('SELECT base FROM scan_details WHERE scan=?').get(scan.id)?.base
    const rowCount = incremental ? db.prepare('SELECT count(*) AS n FROM node').get().n : rootItem.last
    if (process.argv.includes('--deep')) {
      assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok')
      const check = db
        .prepare(
          `SELECT count(*) AS n,sum(kind IN(1,4)) AS files,sum(kind=0)-1 AS folders,
   sum(kind=2) AS links,sum(kind=4) AS hardlinks,
   sum(CASE WHEN kind=1 THEN allocated ELSE 0 END) AS allocated,
   sum(CASE WHEN kind IN(1,4) THEN logical ELSE 0 END) AS logical,
   sum(CASE WHEN kind=1 AND (flags&4)!=0 THEN allocated ELSE 0 END) AS shared,
   sum(CASE WHEN parent>=id OR (kind=0 AND last<id) THEN 1 ELSE 0 END) AS invalid FROM node`,
        )
        .get()
      assert.equal(check.invalid, 0)
      for (const key of ['files', 'folders', 'links', 'hardlinks', 'allocated', 'logical', 'shared'])
        assert.equal(check[key], scan[key], id + ' all rows ' + key)
      assert.equal(check.n, rowCount)
      if (incremental) {
        assert.equal(
          db
            .prepare(
              'SELECT count(*) AS n FROM node n WHERE n.parent>0 AND NOT EXISTS (SELECT 1 FROM node p WHERE p.id=n.parent AND p.kind=0)',
            )
            .get().n,
          0,
          'Every incremental row must have a folder parent.',
        )
        const bad = db
          .prepare(
            'SELECT count(*) AS n FROM hard_ledger h LEFT JOIN node n ON n.id=h.node WHERE n.id IS NULL OR n.flags&16=0 OR n.kind NOT IN (1,4)',
          )
          .get()
        assert.equal(bad.n, 0, 'Orphaned hard-link ledger row')
        const dup = db
          .prepare(
            'SELECT count(*) AS n FROM (SELECT h.inode FROM hard_ledger h JOIN node n ON n.id=h.node GROUP BY h.inode HAVING sum(n.kind=1)!=1)',
          )
          .get()
        assert.equal(dup.n, 0, 'Each hard-link set needs one counted path')
        const fragments = db
          .prepare(
            'SELECT f.first,f.anchor FROM fragments f WHERE EXISTS (SELECT 1 FROM node r WHERE r.id=f.first) AND (NOT EXISTS (SELECT 1 FROM node a WHERE a.id=f.anchor AND a.kind=0) OR f.first<=f.anchor OR f.final<f.first) LIMIT 1',
          )
          .get()
        assert.ok(!fragments, 'Every appended subtree must have an anchor')
        const duplicateName = db
          .prepare(
            `WITH touched(anchor) AS MATERIALIZED (SELECT DISTINCT anchor FROM fragments)
             SELECT n.parent FROM touched t CROSS JOIN node n ON n.parent=t.anchor
             GROUP BY n.parent,n.name HAVING count(*)>1 LIMIT 1`,
          )
          .get()
        assert.ok(!duplicateName, 'No duplicate names created by a refresh')
      }
    }
    if (c.prepare("SELECT name FROM sqlite_master WHERE name='timeline_status'").get()) {
      const meta = c.prepare('SELECT branches FROM timeline_status WHERE scan=?').get(scan.id)
      if (meta) {
        assert.equal(
          meta.branches,
          c.prepare('SELECT count(*) AS n FROM timelines WHERE scan=?').get(scan.id).n,
        )
        if (process.argv.includes('--deep')) {
          const folder = c.prepare(
            'SELECT relative,allocated,logical,files FROM timelines WHERE scan=? ORDER BY allocated DESC LIMIT 10',
          )
          const lookup = db.prepare(
            'SELECT id,allocated,logical,files FROM node WHERE parent=? AND name=? AND kind=0',
          )
          for (const h of folder.iterate(scan.id)) {
            let row = rootItem
            for (const segment of h.relative.split('/')) {
              row = lookup.get(row.id, segment)
              assert.ok(row, 'Retained timeline path should be present')
            }
            for (const key of ['allocated', 'logical', 'files'])
              assert.equal(row[key], h[key], 'Retained branch totals')
          }
        }
      }
    }
    totalRows += rowCount
    bytes += scan.cacheBytes
    db.close()
    console.log(
      id,
      'verified',
      rowCount,
      'rows,',
      scan.errors,
      'access/read errors,',
      scan.skips,
      'total skips',
    )
  }
  console.log(
    JSON.stringify({ completed: stats.length, totalRows, bytes, deep: process.argv.includes('--deep') }),
  )
} finally {
  c.close()
}

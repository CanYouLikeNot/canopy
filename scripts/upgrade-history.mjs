// One-time upgrade for full trees created before automatic folder history.
// This only inserts missing summary rows into Canopy's own private catalogue.
import { Catalog } from '../core/catalog.ts'
import { read } from '../core/snapshot.ts'

const c = new Catalog()
try {
  const rows = c.db
    .prepare(
      "SELECT id,files,folders FROM scans WHERE status='complete' AND id NOT IN (SELECT scan FROM timeline_status) ORDER BY finished",
    )
    .all()
  let upgraded = 0,
    branches = 0
  const save = c.db.prepare(
    'INSERT OR IGNORE INTO timelines(scan,relative,allocated,logical,files) VALUES(?,?,?,?,?)',
  )
  const complete = c.db.prepare('INSERT INTO timeline_status VALUES(?,?,?)')
  for (const r of rows) {
    const points = read(c, r.id, (s) => {
      const sql =
        r.files + r.folders < 10000
          ? 'SELECT id,parent,name,allocated,logical,files FROM node WHERE kind=0 ORDER BY allocated DESC,id LIMIT 2000'
          : 'SELECT * FROM (SELECT id,parent,name,allocated,logical,files FROM node INDEXED BY large_folder WHERE kind=0 AND allocated>=1000000 ORDER BY allocated DESC,id LIMIT 2000) UNION SELECT * FROM (SELECT id,parent,name,allocated,logical,files FROM node WHERE parent=1 AND kind=0 ORDER BY allocated DESC,id LIMIT 512)'
      return s.db
        .prepare(sql)
        .all()
        .filter((row) => row.id !== 1)
        .map((row) => [r.id, s.relative(row), row.allocated, row.logical, row.files])
    })
    c.transaction(() => {
      if (
        c.scan(r.id).status !== 'complete' ||
        c.db.prepare('SELECT 1 FROM timeline_status WHERE scan=?').get(r.id)
      )
        return
      for (const point of points) save.run(...point)
      complete.run(r.id, points.length, Date.now())
      upgraded++
      branches += points.length
    })
  }
  console.log('Existing indexes with newly retained folder history', upgraded, '· branches', branches)
} finally {
  c.close()
}

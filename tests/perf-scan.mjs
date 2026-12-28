// Metadata only, against the read-only system framework tree. Disposable
// catalogue. Each index is verified before releasing the private scratch area.
import { tmpdir, homedir } from 'node:os'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { Catalog } from '../core/catalog.ts'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID, createHash } from 'node:crypto'
import assert from 'node:assert/strict'
process.umask(0o077)
const old = join(homedir(), 'Applications/Canopy 2.app/Contents/Resources/canopy-scan')
const next = resolve('build/canopy-scan')
const trials = process.argv.slice(2)
for (const which of trials.length ? trials : ['old', 'next', 'next', 'old']) {
  const exe = which === 'old' ? old : next
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'canopy-perf-scan-')))
  const home = (process.env.CANOPY_HOME = join(root, 'data'))
  const db = new Catalog()
  try {
    const target = process.env.CANOPY_LARGE_BENCH ? '/System/Library' : '/System/Library/Frameworks'
    const id = randomUUID()
    const [signature, mount] = execFileSync(exe, ['--identify', target], { encoding: 'utf8' }).split('\n')
    assert.equal(mount, '/')
    const epoch = Date.UTC(2026, 11, 27)
    db.db
      .prepare('INSERT INTO scans(id,target,path,signature,label,volume,started) VALUES(?,?,?,?,?,?,?)')
      .run(id, 'bench', target, signature, 'Frameworks', JSON.stringify({ mount }), epoch)
    db.db.prepare('INSERT INTO scan_details(scan,epoch) VALUES(?,?)').run(id, epoch)
    const stats = JSON.parse(
      execFileSync(
        '/usr/bin/python3',
        [
          '-c',
          [
            'import resource,time,json,subprocess,sys',
            't=time.monotonic()',
            'subprocess.run([sys.argv[1],"--work",sys.argv[2]],check=True)',
            'r=resource.getrusage(resource.RUSAGE_CHILDREN)',
            'print(json.dumps({"elapsed":round((time.monotonic()-t)*1000),"cpu":round((r.ru_utime+r.ru_stime)*1000),"maxRSS":r.ru_maxrss,"writes":r.ru_oublock}))',
          ].join('\n'),
          exe,
          home,
        ],
        { encoding: 'utf8' },
      ),
    )
    const s = db.scan(id)
    assert.equal(s.status, 'complete', s.message)
    const tree = new DatabaseSync(join(home, id + '.sqlite'), { readOnly: true })
    const h = createHash('sha256')
    for (const t of ['node', 'summary', 'folder_times', 'problem', 'hard_ledger']) {
      const query = tree.prepare(
        'SELECT * FROM ' + t + ' ORDER BY ' + (t === 'summary' ? 'facet,label' : 'rowid'),
      )
      for (const r of query.iterate()) h.update(JSON.stringify(r))
    }
    assert.equal(tree.prepare('PRAGMA quick_check').get().quick_check, 'ok')
    tree.close()
    const { files, folders, allocated, logical, skips, cacheBytes } = s
    console.log(
      JSON.stringify({
        which,
        files,
        folders,
        allocated,
        logical,
        skips,
        cacheBytes,
        ...stats,
        digest: h.digest('hex').slice(0, 16),
      }),
    )
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
}

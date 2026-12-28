import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { lstatSync, realpathSync, statSync, unlinkSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { helper, workspace, indexFile } from './paths'
import { identify, volumes } from './volumes'
import type { Scan, Annotation, Label, Preset, Volume } from './types'

const schema = `
PRAGMA journal_mode=WAL;
PRAGMA synchronous=NORMAL;
PRAGMA trusted_schema=OFF;
CREATE TABLE IF NOT EXISTS scans(
 id TEXT PRIMARY KEY,target TEXT NOT NULL,path TEXT NOT NULL,signature TEXT NOT NULL,
 label TEXT NOT NULL,volume TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'queued',
 action TEXT DEFAULT '', started INTEGER NOT NULL,finished INTEGER DEFAULT 0,heartbeat INTEGER DEFAULT 0,
 pid INTEGER DEFAULT 0,current TEXT DEFAULT '',message TEXT DEFAULT '',
 allocated INTEGER DEFAULT 0,logical INTEGER DEFAULT 0,files INTEGER DEFAULT 0,
 folders INTEGER DEFAULT 0,skips INTEGER DEFAULT 0,shared INTEGER DEFAULT 0,errors INTEGER DEFAULT 0,
 links INTEGER DEFAULT 0,hardlinks INTEGER DEFAULT 0,hardBytes INTEGER DEFAULT 0,placeholders INTEGER DEFAULT 0,
 cacheBytes INTEGER DEFAULT 0,kept INTEGER DEFAULT 0,rev INTEGER DEFAULT 1);
CREATE UNIQUE INDEX IF NOT EXISTS active_target ON scans(target) WHERE status IN ('queued','running','paused');
CREATE INDEX IF NOT EXISTS by_target ON scans(target,started DESC);
CREATE TABLE IF NOT EXISTS exclusions(scan TEXT NOT NULL REFERENCES scans(id),path TEXT NOT NULL,PRIMARY KEY(scan,path));
CREATE TABLE IF NOT EXISTS notes(target TEXT,relative TEXT,note TEXT,label TEXT,favourite INTEGER,rev INTEGER,updated INTEGER,PRIMARY KEY(target,relative));
CREATE TABLE IF NOT EXISTS presets(id TEXT PRIMARY KEY,name TEXT,filters TEXT,rev INTEGER,updated INTEGER);
CREATE TABLE IF NOT EXISTS scan_details(
 scan TEXT PRIMARY KEY,method TEXT DEFAULT 'full',base TEXT NOT NULL DEFAULT '',cursor TEXT NOT NULL DEFAULT '',
 epoch INTEGER NOT NULL,refreshed INTEGER DEFAULT 0,added INTEGER DEFAULT 0,removed INTEGER DEFAULT 0,compacted INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS refresh_paths(scan TEXT,relative TEXT,PRIMARY KEY(scan,relative)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS pinned_history(scan TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS duplicate_checks(id TEXT PRIMARY KEY,status TEXT NOT NULL,refs TEXT NOT NULL,created INTEGER,updated INTEGER,files INTEGER,bytes INTEGER,checked INTEGER DEFAULT 0,processed INTEGER DEFAULT 0,pid INTEGER DEFAULT 0,reason TEXT DEFAULT '',result TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS one_content_check ON duplicate_checks((1)) WHERE status IN ('queued','running','cancelling');
CREATE TABLE IF NOT EXISTS recovery_plans(id TEXT PRIMARY KEY,rev INTEGER NOT NULL,status TEXT NOT NULL,modified INTEGER NOT NULL,data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS plan_sources(plan TEXT, scan TEXT,PRIMARY KEY(plan,scan));
CREATE TABLE IF NOT EXISTS timelines(scan TEXT,relative TEXT,allocated INTEGER,logical INTEGER,files INTEGER,PRIMARY KEY(scan,relative)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS timeline_status(scan TEXT PRIMARY KEY,branches INTEGER,created INTEGER);
CREATE TABLE IF NOT EXISTS analysis_cache(scan TEXT,kind TEXT,summary BLOB NOT NULL,PRIMARY KEY(scan,kind)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS workspace_values(name TEXT PRIMARY KEY,value TEXT);
INSERT OR IGNORE INTO scan_details(scan,method,epoch) SELECT id,'legacy',started FROM scans;
PRAGMA user_version=2;
`
function record(row: any): Scan {
  if (!row) throw Error('Scan not found')
  const { signature, pid, ...data } = row
  return { ...data, volume: JSON.parse(data.volume), excludes: JSON.parse(data.excludes || '[]') }
}
const projection =
  'SELECT s.*,i.method,i.base,i.cursor,i.epoch,i.refreshed,i.added,i.removed,i.compacted, (SELECT json_group_array(path) FROM exclusions WHERE scan=s.id) AS excludes FROM scans s LEFT JOIN scan_details i ON i.scan=s.id'
function note(row: any): Annotation {
  return { ...row, favourite: Boolean(row.favourite) }
}
function preset(row: any): Preset {
  return { ...row, filters: JSON.parse(row.filters) }
}
function conflict() {
  return Error('This record has changed. Read the latest version and try again.')
}
function inside(parent: string, child: string) {
  const rest = relative(parent, child)
  return rest !== '..' && !rest.startsWith('..' + sep) && !isAbsolute(rest)
}
export function friendly(volume: Volume) {
  return volume.mount === '/System/Volumes/Data'
    ? volume.name.replace(/ - Data$/, '')
    : volume.mount === '/'
      ? volume.name + ' · System'
      : volume.name
}
export class Catalog {
  readonly home = workspace()
  readonly db = new DatabaseSync(join(this.home, 'catalog.sqlite'), { timeout: 10000 })
  constructor() {
    // Opening a viewer or worker must not dirty the WAL. In particular, assigning
    // user_version unconditionally would wake every open catalogue observer.
    this.db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=NORMAL;')
    const version = Number(this.db.prepare('PRAGMA user_version').get()?.user_version)
    if (version > 2) throw Error('This workspace requires a newer version of Canopy.')
    if (
      version !== 2 ||
      !this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='workspace_values'").get()
    ) {
      this.db.exec(schema)
    } else if (
      this.db
        .prepare('SELECT 1 FROM scans s LEFT JOIN scan_details d ON d.scan=s.id WHERE d.scan IS NULL LIMIT 1')
        .get()
    ) {
      // A scan may still have been added by the original desktop version.
      this.db.exec(
        "INSERT OR IGNORE INTO scan_details(scan,method,epoch) SELECT id,'legacy',started FROM scans",
      )
    }
    this.recover()
  }
  close() {
    this.db.close()
  }
  private lastCheck = 0
  recover() {
    if (Date.now() - this.lastCheck < 5000) return
    this.lastCheck = Date.now()
    const job = this.db
      .prepare(
        "SELECT pid,status,started FROM scans WHERE status IN ('running','paused','queued') ORDER BY pid DESC LIMIT 1",
      )
      .get()
    if (!job) return
    if (job.pid) {
      try {
        process.kill(Number(job.pid), 0)
        return
      } catch {
        this.worker()
      }
    } else if (Date.now() - Number(job.started) > 3000) this.worker()
  }
  private worker() {
    const child = spawn(helper(), ['--work', this.home], { detached: true, stdio: 'ignore' })
    child.on('error', () => {
      try {
        this.db
          .prepare(
            "UPDATE scans SET status='failed',message='Scanner could not start',finished=? WHERE status='queued'",
          )
          .run(Date.now())
      } catch {}
    })
    child.unref()
  }
  transaction<T>(work: () => T) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const out = work()
      this.db.exec('COMMIT')
      return out
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }
  scans(target?: string, limit = 500, offset = 0) {
    return this.db
      .prepare(projection + (target ? ' WHERE s.target=?' : '') + ' ORDER BY s.rowid DESC LIMIT ? OFFSET ?')
      .all(...(target ? [target] : []), limit, offset)
      .map(record)
  }
  scan(id: string) {
    return record(this.db.prepare(projection + ' WHERE s.id=?').get(id))
  }
  async start(
    input: { volume?: string; path?: string; excludes?: string[]; label?: string },
    patch?: { base: Scan; mode: 'branch' | 'incremental' | 'live'; cursor: string; paths: string[] },
  ) {
    const list = await volumes()
    const requested = input.volume ? list.find((v) => v.id === input.volume) : undefined
    if (input.volume && !requested) throw Error('That volume is no longer mounted.')
    const path = input.path || requested?.mount
    if (!path || !isAbsolute(path) || path.includes('\0'))
      throw Error('Choose a mounted volume or an absolute folder path.')
    if (lstatSync(path).isSymbolicLink())
      throw Error('Choose the actual folder instead of its symbolic link.')
    const source = realpathSync(path)
    if (!statSync(source).isDirectory() || inside(this.home, source))
      throw Error('Choose a folder outside the Canopy index.')
    const { signature, mount } = identify(source)
    const volume = list.find((v) => v.mount === mount)
    if (!volume || (requested && volume.id !== requested.id))
      throw Error('The selected folder is outside the mounted volume.')
    const excludes = [
      ...new Set(
        (input.excludes || []).map((s) => {
          if (!s || isAbsolute(s) || s.includes('\0'))
            throw Error('Exclusions must be relative to the selected folder.')
          const child = resolve(source, s)
          if (child === source || !inside(source, child))
            throw Error('Exclusion is outside the selected folder.')
          return child
        }),
      ),
    ].sort()
    const rel = inside(mount, source) ? relative(mount, source) : source.slice(1)
    const target = JSON.stringify([volume.id, rel, excludes.map((e) => relative(source, e))])
    const label = input.label?.trim() || (source === mount ? friendly(volume) : basename(source))
    const id = randomUUID()
    const started = this.transaction(() => {
      const prior = this.db
        .prepare("SELECT id FROM scans WHERE target=? AND status IN ('queued','running','paused')")
        .get(target)
      if (prior) {
        if (patch) throw Error('A scan of this target is already in progress.')
        return { id: String(prior.id), existing: true }
      }
      if (patch) {
        const parent = this.db
          .prepare(
            "SELECT id FROM scans WHERE id=? AND target=? AND signature=? AND status='complete' AND path=?",
          )
          .get(patch.base.id, target, signature, source)
        if (this.db.prepare('SELECT scan FROM pinned_history WHERE scan=?').get(patch.base.id))
          throw Error('Wait for index maintenance to finish.')
        if (!parent) throw Error('This scan no longer matches its original mount or folder.')
        const newest = this.db
          .prepare("SELECT id FROM scans WHERE target=? AND status='complete' ORDER BY rowid DESC LIMIT 1")
          .get(target)
        if (newest?.id !== patch.base.id) throw Error('Refresh the latest scan of this target.')
      }
      this.db
        .prepare('INSERT INTO scans(id,target,path,signature,label,volume,started) VALUES(?,?,?,?,?,?,?)')
        .run(id, target, source, signature, label, JSON.stringify(volume), Date.now())
      this.db
        .prepare('INSERT INTO scan_details(scan,method,base,cursor,epoch) VALUES(?,?,?,?,?)')
        .run(
          id,
          patch?.mode || 'full',
          patch?.base.id || '',
          patch?.cursor || '',
          patch?.base.epoch || Date.now(),
        )
      if (patch) {
        const put = this.db.prepare('INSERT OR IGNORE INTO refresh_paths VALUES(?,?)')
        for (const path of patch.paths) put.run(id, path)
      }
      const add = this.db.prepare('INSERT INTO exclusions VALUES(?,?)')
      for (const child of excludes) add.run(id, child)
      // A live worker checks the queue again after its current job. Decide
      // under the same write lock so it cannot miss the newly inserted scan.
      const running = this.db
        .prepare("SELECT pid FROM scans WHERE status IN ('running','paused') AND pid>0 LIMIT 1")
        .get()
      if (running) {
        try {
          process.kill(Number(running.pid), 0)
          return { id, existing: false, spawn: false }
        } catch {
          /* a new worker will recover the interrupted job */
        }
      }
      return { id, existing: false, spawn: true }
    })
    if (started.spawn) this.worker()
    return { ...this.scan(started.id), existing: started.existing }
  }
  control(id: string, action: 'pause' | 'resume' | 'cancel') {
    const q = this.db.prepare(
      "UPDATE scans SET action=?,status=CASE WHEN status='queued' AND ?='cancel' THEN 'cancelled' ELSE status END,finished=CASE WHEN status='queued' AND ?='cancel' THEN ? ELSE finished END WHERE id=? AND status IN ('running','paused','queued')",
    )
    if (!q.run(action === 'resume' ? '' : action, action, action, Date.now(), id).changes)
      throw Error('This scan has already stopped.')
    return this.scan(id)
  }
  setScan(id: string, changes: { kept?: boolean; label?: string }, rev: number) {
    const row = this.scan(id)
    if (row.status === 'history' && changes.kept) throw Error('Only the totals remain for this older scan.')
    const result = this.db
      .prepare("UPDATE scans SET kept=?,label=?,rev=rev+1 WHERE id=? AND rev=? AND status!='history'")
      .run(
        changes.kept === undefined ? row.kept : Number(changes.kept),
        changes.label?.trim() || row.label,
        id,
        rev,
      )
    if (!result.changes) throw conflict()
    return this.scan(id)
  }
  // Only the desktop confirmation handler calls this. The MCP cannot drop indexes.
  releaseIndex(id: string, expected: number) {
    const file = indexFile(this.home, id)
    const scan = this.scan(id)
    if (scan.rev !== expected) throw conflict()
    if (scan.kept || scan.status !== 'complete') throw Error('Choose an unpinned, complete scan.')
    if (
      this.db
        .prepare(
          "SELECT scan FROM plan_sources WHERE scan=? UNION SELECT base FROM scan_details JOIN scans ON scan=id WHERE base=? AND status IN ('queued','running','paused') UNION SELECT scan FROM pinned_history WHERE scan=?",
        )
        .get(id, id, id)
    )
      throw Error('This index is in use by a refresh, plan or retained baseline.')
    const files = [file, file + '-shm', file + '-wal']
    for (const name of files) {
      const info = lstatSync(name, { throwIfNoEntry: false })
      if (info && (!info.isFile() || info.uid !== process.getuid?.() || info.nlink !== 1))
        throw Error('Unexpected local index file. No changes were made.')
    }
    this.transaction(() => {
      const result = this.db
        .prepare(
          "UPDATE scans SET status='history',cacheBytes=0,rev=rev+1 WHERE id=? AND rev=? AND status='complete' AND kept=0",
        )
        .run(id, expected)
      if (!result.changes) throw conflict()
    })
    // The catalogue is authoritative. Retire the entry before unlinking so new
    // readers never try to open an index while it is being removed.
    for (const name of files) {
      try {
        unlinkSync(name)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
          throw Error('Totals saved. Some index files could not be removed.')
      }
    }
    return this.scan(id)
  }
  notes(target?: string, limit = 1000, offset = 0) {
    return this.db
      .prepare(
        'SELECT * FROM notes ' + (target ? 'WHERE target=? ' : '') + 'ORDER BY updated DESC LIMIT ? OFFSET ?',
      )
      .all(...(target ? [target] : []), limit, offset)
      .map(note)
  }
  annotation(target: string, relative: string): Annotation | undefined {
    const row = this.db.prepare('SELECT * FROM notes WHERE target=? AND relative=?').get(target, relative)
    return row ? note(row) : undefined
  }
  annotate(
    target: string,
    relative: string,
    edits: { note?: string; label?: Label; favourite?: boolean },
    expected: number,
  ) {
    return this.transaction(() => {
      const prev = this.annotation(target, relative)
      if ((prev?.rev ?? 0) !== expected) throw conflict()
      this.db
        .prepare('INSERT OR REPLACE INTO notes VALUES(?,?,?,?,?,?,?)')
        .run(
          target,
          relative,
          edits.note ?? prev?.note ?? '',
          edits.label ?? prev?.label ?? 'none',
          Number(edits.favourite ?? prev?.favourite ?? false),
          expected + 1,
          Date.now(),
        )
      return this.annotation(target, relative)!
    })
  }
  presets() {
    return this.db.prepare('SELECT * FROM presets ORDER BY updated DESC').all().map(preset)
  }
  savePreset(name: string, filters: Preset['filters'], id?: string, expected = 0): Preset {
    return this.transaction(() => {
      const key = id || randomUUID()
      const previous = this.db.prepare('SELECT rev FROM presets WHERE id=?').get(key)
      if ((id && !previous) || (previous?.rev ?? 0) !== expected) throw conflict()
      this.db
        .prepare('INSERT OR REPLACE INTO presets VALUES (?,?,?,?,?)')
        .run(key, name, JSON.stringify(filters), expected + 1, Date.now())
      return preset(this.db.prepare('SELECT * FROM presets WHERE id=?').get(key))
    })
  }
}

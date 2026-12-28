import { useEffect, useState, type ReactNode } from 'react'
import {
  ArrowUpFromLine,
  Copy,
  ExternalLink,
  Star,
  Link as LinkIcon,
  Search,
  ShieldCheck,
  X,
  Check,
  ArrowRight,
  FolderOpen,
} from 'lucide-react'
import {
  useApp,
  call,
  local,
  errorText,
  fmt,
  num,
  pct,
  itemDate,
  fullPath,
  when,
  stamp,
  pathForDisplay,
  useAsync,
  liveKey,
  descriptor,
  title,
  volumeScan,
  standardDrive,
  plural,
  indexedVolumes,
  type Selected,
  type Modal,
  type Filters,
  type Prefs,
} from './model'
import { IconButton, Dialog, Spinner, ScanInfo, FileIcon, Disk } from './parts'
import { canBrowse, isLive, kinds, labels, type Label } from '../core/types'
export type Request = { path?: string; volume?: string; label?: string; excludes?: string[] }
const states = ['No label', 'For review', 'Keep', 'Consider archiving', 'Resolved']
export function Inspector({ picked }: { picked: Selected }) {
  const { select, scans, save, reviews, report, copy, reveal, focus, prefs, isPicked, toggleItem, go } =
    useApp()
  const s = scans.find((t) => t.id === picked.scan)!
  const details = useAsync(
    () => call('get_item', { scan: s.id, node: picked.item.id }),
    [s.id, picked.item.id].join(':'),
    true,
    liveKey(s),
  )
  const item = details.data?.item ?? picked.item
  const saved =
    reviews.find((n) => n.target === s.target && n.relative === item.relative) ||
    details.data?.item.annotation ||
    picked.item.annotation
  const [draft, edit] = useState({
    note: saved?.note || '',
    label: saved?.label || 'none',
    fav: !!saved?.favourite,
    rev: saved?.rev || 0,
  })
  const [dirty, changed] = useState(false)
  const [busy, work] = useState(false)
  const [probe, check] = useState(0)
  const blocks = useAsync(
    () => call('inspect_allocation', { scan: s.id, node: item.id }),
    String(probe),
    probe !== 0,
  )
  const live = blocks.data
  const owner = useAsync(() => local('owner', item.uid), String(item.uid), item.uid >= 0)
  useEffect(() => {
    if (!dirty)
      edit({
        note: saved?.note || '',
        label: saved?.label || 'none',
        fav: !!saved?.favourite,
        rev: saved?.rev || 0,
      })
  }, [saved?.rev, dirty])
  function change(value: Partial<typeof draft>) {
    edit((prev) => ({ ...prev, ...value }))
    changed(true)
  }
  async function commit() {
    work(true)
    try {
      await save(
        { scan: s.id, item: { ...item, annotation: saved } },
        { label: draft.label, note: draft.note, favourite: draft.fav },
      )
      changed(false)
    } catch (e) {
      report(e)
    } finally {
      work(false)
    }
  }
  const stale = dirty && (saved?.rev || 0) !== draft.rev
  const volume = item.id === 1 && s.path === s.volume.mount
  const line = (key: string, value: ReactNode) => (
    <div key={key}>
      <dt>{key}</dt>
      <dd>{value}</dd>
    </div>
  )
  return (
    <aside className="inspector">
      <div className="info-heading">
        <strong>Item info</strong>
        <div className="grow" />
        <IconButton
          label={draft.fav ? 'Remove favourite' : 'Add to favourites'}
          onClick={() => change({ fav: !draft.fav })}
        >
          <Star className={draft.fav ? 'fav' : ''} />
        </IconButton>
        <IconButton label="Close info" onClick={() => select(picked, false)}>
          <X />
        </IconButton>
      </div>
      <div className="info-body">
        <div className="info-title">
          {volume ? <Disk volume={s.volume} size={35} /> : <FileIcon item={item} />}
          <h2>{item.name}</h2>
        </div>
        <div className="info-path" title={item.path}>
          {pathForDisplay(item.path)}
        </div>
        <div className="row actions">
          <button className="button outline" onClick={() => reveal(picked)}>
            <ExternalLink />
            Show in Finder
          </button>
          <IconButton label="Copy path" onClick={() => copy(item.path)}>
            <Copy />
          </IconButton>
          <IconButton label="Copy Canopy link" onClick={() => copy(fullPath(s.id, item.id))}>
            <LinkIcon />
          </IconButton>
        </div>
        {s.status === 'complete' && (
          <div className="info-choices">
            {item.parent > 0 && [0, 1, 4].includes(item.kind) && (
              <button className="link" onClick={() => toggleItem({ scan: s.id, item })}>
                {isPicked(s.id, item.id) ? 'Remove from selection' : 'Add to recovery'}
              </button>
            )}
            {item.kind === 0 ? (
              <button className="link" onClick={() => go({ page: 'insights', scan: s.id, node: item.id })}>
                Storage history
              </button>
            ) : (
              [1, 4].includes(item.kind) && (
                <button
                  className="link"
                  onClick={() =>
                    go({ page: 'insights', scan: s.id, insight: 'duplicates', relative: item.relative })
                  }
                >
                  Find copies
                </button>
              )
            )}
          </div>
        )}
        <dl className="facts">
          {line(
            'Allocated',
            <b title={num(item.allocated) + ' bytes'}>{fmt(item.allocated, prefs.units, 2)}</b>,
          )}
          {line(
            'Logical size',
            <b title={num(item.logical) + ' bytes'}>{fmt(item.logical, prefs.units, 2)}</b>,
          )}
          {item.parent > 0 &&
            line('Of parent', pct(item.parentBytes ? (item.allocated * 100) / item.parentBytes : 0))}
          {line('Kind', volume ? 'Volume' : kinds[item.kind])}
          {item.kind === 0 && line('Files', num(item.files))}
          {item.kind === 0 && line('Folders', num(item.folders))}
          {item.shared > 0 && line('Clone allocation', fmt(item.shared, prefs.units))}
          {item.uid >= 0 && line('Owner', owner.data?.[item.uid] || 'UID ' + item.uid)}
          {item.birth > 0 && line('Created', itemDate(item.birth))}
          {item.modified > 0 && line('Modified', itemDate(item.modified))}
          {item.accessed > 0 && line('Accessed', itemDate(item.accessed))}
          {s.finished > 0 && line('Scanned', when(s.finished))}
        </dl>
        {!!item.skips && item.kind === 0 && (
          <button className="link" onClick={() => focus(s.id, item.id, 'issues')}>
            {num(item.skips)} skipped <ArrowRight size={13} />
          </button>
        )}
        {details.data?.problems.map((p, i) => (
          <div className="issue-text" key={i}>
            {String(p.message)}
          </div>
        ))}
        {item.kind === 2 && <p>Symbolic link. The destination was left outside this total.</p>}
        {item.kind === 4 && <p>This hard link’s allocation was counted at an earlier path in this scan.</p>}
        {!!(item.flags & 2) && <p>Cloud-only placeholder. Contents were left online.</p>}
        {item.shared > 0 && (
          <p>APFS reports shared clones. Counting their blocks at each path can overstate physical use.</p>
        )}
        {[1, 4].includes(item.kind) && (
          <div className="live-blocks">
            <button
              className="button outline"
              disabled={!!probe && blocks.loading}
              onClick={() => check(probe + 1)}
            >
              {!!probe && blocks.loading ? <Spinner /> : <ShieldCheck />}
              {!probe ? 'Check live disk usage' : 'Check again'}
            </button>
            {blocks.error && <p className="issue-text">{blocks.error}</p>}
            {live && (
              <>
                <dl className="facts">
                  {line('On disk now', fmt(live.allocated, prefs.units))}
                  {line(
                    'Private bytes',
                    live.privateBytes === null ? 'Unavailable' : fmt(live.privateBytes, prefs.units),
                  )}
                  {line('Hard links', num(live.hardLinks))}
                  {line('APFS references', live.cloneReferences ?? 'Unavailable')}
                </dl>
                {live.changed && (
                  <p className="issue-text">Metadata differs from this scan. Rescan for updated totals.</p>
                )}
                <p>
                  Private bytes are blocks macOS reports outside clones or snapshots. Additional hard links
                  may retain these blocks.
                </p>
              </>
            )}
          </div>
        )}
        <div className="review-editor">
          <label>
            Review label
            <select value={draft.label} onChange={(e) => change({ label: e.target.value as Label })}>
              {labels.map((k, i) => (
                <option key={k} value={k}>
                  {states[i]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Notes
            <textarea
              maxLength={8000}
              rows={4}
              placeholder="Add a note about this item…"
              value={draft.note}
              onChange={(e) => change({ note: e.target.value })}
            />
          </label>
          {stale ? (
            <div className="issue-text">
              A newer review was saved.{' '}
              <button className="link" onClick={() => changed(false)}>
                Load latest
              </button>
            </div>
          ) : (
            <button className="button primary" disabled={busy || !dirty} onClick={commit}>
              {busy ? <Spinner /> : <Check />}
              {dirty ? 'Save review' : 'Saved in Canopy'}
            </button>
          )}
          <small>Reviews stay in Canopy. They do not change files.</small>
        </div>
      </div>
    </aside>
  )
}
function Coverage() {
  const { scan: s, modal, prefs, report, cacheBytes } = useApp()
  return (
    <>
      {s && (
        <>
          <ScanInfo s={s} />
          <dl className="facts">
            <div>
              <dt>Target</dt>
              <dd>{s.path}</dd>
            </div>
            <div>
              <dt>Started</dt>
              <dd>{stamp(s.started)}</dd>
            </div>
            <div>
              <dt>Logical size</dt>
              <dd>{fmt(s.logical, prefs.units)}</dd>
            </div>
            <div>
              <dt>Flagged clone allocation</dt>
              <dd>{fmt(s.shared, prefs.units)}</dd>
            </div>
            <div>
              <dt>Extra hard links</dt>
              <dd>
                {num(s.hardlinks)} · {fmt(s.hardBytes, prefs.units)} counted once
              </dd>
            </div>
            <div>
              <dt>Symbolic links</dt>
              <dd>{num(s.links)}</dd>
            </div>
            <div>
              <dt>Cloud placeholders</dt>
              <dd>{num(s.placeholders)}</dd>
            </div>
            <div>
              <dt>Index size</dt>
              <dd>{fmt(s.cacheBytes, prefs.units)}</dd>
            </div>
          </dl>
        </>
      )}
      <h3>Physical free space</h3>
      <p>
        Drive bars show macOS capacity. Volumes in an APFS container share its free space. Images and
        snapshots are separate views of storage. Adding them to drive totals would count data twice.
      </p>
      <h3>Folder sizes</h3>
      <p>
        <b>Allocated</b> counts the blocks attributed to files, with extra hard links counted once.{' '}
        <b>Size</b> counts logical bytes for each file name. Both include all descendants. A parent’s
        percentage bar uses the selected measure. On the overview, volume rows show the share of their
        container.
      </p>
      <p>
        Clones can share blocks. Sparse files can be much smaller on disk. Snapshots, metadata and protected
        files affect the space charged to a volume. A tree total may therefore be higher or lower than used
        space.
      </p>
      <h3>Coverage</h3>
      <p>
        Canopy reads metadata. It skips other mounts, symbolic link targets and cloud-only folders. The local
        indexes ({fmt(cacheBytes, prefs.units)}) are excluded from their own scans. Use Skipped to inspect
        gaps. macOS controls access to protected locations.
      </p>
      <div className="dialog-actions">
        <button className="button outline" onClick={() => local('privacy').catch(report)}>
          Privacy settings <ExternalLink />
        </button>
        <button className="button primary" onClick={() => modal()}>
          Done
        </button>
      </div>
    </>
  )
}
function Settings({ build }: { build: string }) {
  const { prefs, set, cacheBytes, modal, report } = useApp()
  return (
    <>
      <div className="settings-brand">
        <img alt="" src="./Canopy.svg" width="56" height="56" />
        <div>
          <h2>Canopy {build}</h2>
          <p>Disk space analyser for macOS</p>
        </div>
      </div>
      <label className="settings-line">
        Appearance
        <select value={prefs.theme} onChange={(e) => set({ theme: e.target.value as Prefs['theme'] })}>
          <option value="system">Match macOS</option>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </select>
      </label>
      <label className="settings-line">
        Size units
        <select value={prefs.units} onChange={(e) => set({ units: e.target.value as Prefs['units'] })}>
          <option value="decimal">Decimal · GB</option>
          <option value="binary">Binary · GiB</option>
          <option value="bytes">Exact bytes</option>
        </select>
      </label>
      <label className="settings-line">
        Compact rows
        <input type="checkbox" checked={prefs.compact} onChange={(e) => set({ compact: e.target.checked })} />
      </label>
      <label className="settings-line">
        Show hidden items
        <input type="checkbox" checked={prefs.hidden} onChange={(e) => set({ hidden: e.target.checked })} />
      </label>
      <label className="settings-line">
        Show system volumes in overview
        <input
          type="checkbox"
          checked={prefs.showSystem}
          onChange={(e) => set({ showSystem: e.target.checked })}
        />
      </label>
      <h3>Local indexes · {fmt(cacheBytes, prefs.units)}</h3>
      <p>
        The two newest unpinned indexes per target are kept in Application Support. Older totals stay in
        history with a sample of major folders. Earlier v1 indexes stay available. Pin a scan to keep its full
        tree. In Scan history, use its actions menu to compress a verified copy or remove a specific unpinned
        index.
      </p>
      <h3>Privacy and Codex</h3>
      <p>
        The desktop app and local MCP share the same scan history, reviews and saved searches. Names and paths
        returned to Codex become part of that session. No file contents are read during scans.
      </p>
      <div className="dialog-actions">
        <button className="button outline" onClick={() => local('privacy').catch(report)}>
          Privacy settings <ExternalLink />
        </button>
        <button className="button primary" onClick={() => modal()}>
          Done
        </button>
      </div>
    </>
  )
}
function Guide() {
  const { modal } = useApp()
  return (
    <>
      <h3>Find the largest folders</h3>
      <p>
        All drives shows live capacity above the last scan of each volume. Choose Scan drives to update
        several folder trees. The refresh icon updates capacity only. Click a disclosure arrow in the table to
        expand a volume or folder. Double-click a folder to focus it. The breadcrumb above the tree takes you
        back up. Select a column heading to sort each level independently.
      </p>
      <h3>Explore a branch</h3>
      <p>
        Open a drive in the sidebar to compare a treemap, largest files, file types, owners and changes. Click
        a chart tile or a breakdown row to go deeper. Use Skipped to see the limits of a scan. The split view
        button beside Folder tree keeps a folder navigator open across tabs. View options controls columns,
        density, shading and hidden items.
      </p>
      <h3>See what changed</h3>
      <p>
        Open Updates to apply changes from the drive’s journal or enable Live while open. A folder’s context
        menu can refresh just that branch. Use a full rescan after a journal gap or to upgrade a v1 result. A
        drive without a journal still supports folder refresh.
      </p>
      <h3>Understand space</h3>
      <p>
        Storage insights shows the selected folder’s timeline, projects and caches, application data, system
        volumes and scan coverage. In Copies, choose other drives and use Verify to compare local contents,
        including files with different names. Matching copies may share physical storage.
      </p>
      <h3>Review without moving anything</h3>
      <p>
        Right-click an item or press ⌘ I for details. Save notes and favourites with the item. Review list
        gathers them across drives. Share a local link with Copy Canopy link. Export completed scans as CSV,
        JSON or a printable HTML report.
      </p>
      <h3>Plan recovery</h3>
      <p>
        Click Select or ⌘-click rows to measure them together. Recovery estimates the private bytes currently
        attributed to the selection. Save a draft, inspect the paths, then preview its safety checks. Only a
        separate desktop confirmation can start a move, archive or Bin operation. Archive keeps originals by
        default. Use the receipt to check free space or restore a verified move while the original location is
        available. Canopy never empties the Bin.
      </p>
      <h3>Ask Codex</h3>
      <p>
        Try “Use Canopy to show the ten largest files on my internal SSD” or “Mark that folder for review in
        Canopy”. Codex can measure a selection, explain growth, compare copies and submit a draft for your
        review. It cannot grant approval. Queued disk scans continue when you close the app.
      </p>
      <dl className="facts">
        {[
          ['Expand or collapse', '→ / ←'],
          ['Move selection', '↑ / ↓'],
          ['Focus folder', 'Return'],
          ['Item info', 'Space or ⌘ I'],
          ['Find', '⌘ F'],
          ['Scan folder', '⌘ O'],
          ['Scan drives', '⇧ ⌘ O'],
          ['Go up', '⌘ ↑'],
          ['Refresh scan', '⌘ R'],
          ['Storage insights', '⌘ 6'],
          ['Recovery', '⌘ 7'],
          ['Resource monitor', '⌘ 8'],
          ['Export', '⌘ E'],
        ].map(([a, b]) => (
          <div key={a}>
            <dt>{a}</dt>
            <dd>
              <kbd>{b}</kbd>
            </dd>
          </div>
        ))}
      </dl>
      <div className="dialog-actions">
        <button className="button outline" onClick={() => modal('coverage')}>
          How sizes work
        </button>
        <button className="button primary" onClick={() => modal()}>
          Done
        </button>
      </div>
    </>
  )
}
function Find() {
  const { route, scan, folder, scans, go, presets, modal } = useApp()
  const init = route.filters || {}
  const full = indexedVolumes(scans)
  const [source, choose] = useState(scan?.id || (full.length ? '' : scans.find(canBrowse)?.id || ''))
  const [node, scope] = useState(route.node || 1)
  const [filters, edit] = useState<Filters>(init)
  const [min, minimum] = useState(init.minBytes ? String(init.minBytes / 1000000) : '')
  const [max, maximum] = useState(init.maxBytes ? String(init.maxBytes / 1000000) : '')
  const patch = (value: Filters) => edit((old) => ({ ...old, ...value }))
  const options = scans.filter(canBrowse)
  const choosePreset = (id: string) => {
    const f = presets.find((p) => p.id === id)?.filters
    if (f) {
      edit(f)
      minimum(f.minBytes ? String(f.minBytes / 1e6) : '')
      maximum(f.maxBytes ? String(f.maxBytes / 1e6) : '')
    }
  }
  function submit() {
    const f = {
      ...filters,
      minBytes: min ? Math.round(Number(min) * 1e6) : undefined,
      maxBytes: max ? Math.round(Number(max) * 1e6) : undefined,
    }
    go({ page: 'search', scan: source || undefined, node: source ? node : 1, filters: f })
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <label>
        File or folder name
        <input
          autoFocus
          placeholder="Name, extension or wildcard…"
          value={filters.search || ''}
          onChange={(e) => patch({ search: e.target.value })}
        />
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={!!filters.pattern}
          onChange={(e) => patch({ pattern: e.target.checked })}
        />
        Match whole name with * and ? wildcards
      </label>
      <label>
        Search in
        <select
          value={source}
          onChange={(e) => {
            choose(e.target.value)
            scope(1)
          }}
        >
          <option value="" disabled={!full.length}>
            All indexed volumes ({full.length})
          </option>
          {options.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label} · {when(s.started)}
            </option>
          ))}
        </select>
      </label>
      {source === scan?.id && folder && folder.id !== 1 && (
        <label className="check">
          <input
            type="checkbox"
            checked={node === folder.id}
            onChange={(e) => scope(e.target.checked ? folder.id : 1)}
          />
          Only inside {folder.name}
        </label>
      )}
      <div className="form-grid">
        <label>
          Show
          <select
            value={filters.kind || 'all'}
            onChange={(e) => patch({ kind: e.target.value as Filters['kind'] })}
          >
            <option value="all">Files and folders</option>
            <option value="files">Files</option>
            <option value="folders">Folders</option>
          </select>
        </label>
        <label>
          Modified
          <select
            value={filters.since ? 'since' : filters.before ? 'before' : 'any'}
            onChange={(e) =>
              patch({
                since: e.target.value === 'since' ? Math.floor(Date.now() / 1000) - 86400 * 30 : undefined,
                before: e.target.value === 'before' ? Math.floor(Date.now() / 1000) - 86400 * 365 : undefined,
              })
            }
          >
            <option value="any">Any time</option>
            <option value="since">Last 30 days</option>
            <option value="before">Over a year ago</option>
          </select>
        </label>
        <label>
          Minimum MB
          <input
            type="number"
            min="0"
            step="any"
            placeholder="0"
            value={min}
            onChange={(e) => minimum(e.target.value)}
          />
        </label>
        <label>
          Maximum MB
          <input
            type="number"
            min="0"
            step="any"
            placeholder="No limit"
            value={max}
            onChange={(e) => maximum(e.target.value)}
          />
        </label>
      </div>
      {filters.facet && (
        <button
          className="filter-chip on"
          type="button"
          onClick={() => patch({ facet: undefined, label: undefined })}
        >
          {filters.facet} · {filters.label || 'no extension'} <X size={13} />
        </button>
      )}
      {!!presets.length && (
        <label>
          Saved searches
          <select value="" onChange={(e) => choosePreset(e.target.value)}>
            <option value="">Load filters…</option>
            {presets.map((p) => (
              <option value={p.id} key={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="dialog-actions">
        <button type="button" className="button outline" onClick={() => modal()}>
          Cancel
        </button>
        <button className="button primary" disabled={!options.length || (!!min && !!max && +min > +max)}>
          <Search />
          Search
        </button>
      </div>
    </form>
  )
}
function ScanDrives() {
  const { volumes, scans, prefs, go, refresh, modal, notify } = useApp()
  const [selection, select] = useState(() => new Set(volumes.filter(standardDrive).map((v) => v.id)))
  const [advanced, show] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const list = volumes.filter((v) => advanced || standardDrive(v))
  const candidates = list.filter((v) => {
    const s = volumeScan(v, scans)
    return selection.has(v.id) && !(s && isLive(s))
  })
  const size = candidates.reduce((total, v) => total + (volumeScan(v, scans)?.cacheBytes || 0), 0)
  async function queueAll() {
    if (busy || !candidates.length) return
    setBusy(true)
    fail('')
    const missing: string[] = [],
      added: string[] = []
    for (const volume of candidates) {
      try {
        await call('start_scan', { volume: volume.id })
        added.push(volume.id)
      } catch (e) {
        missing.push(title(volume) + ' · ' + errorText(e))
      }
    }
    try {
      await refresh()
    } catch (e) {
      missing.push(errorText(e))
    }
    setBusy(false)
    if (missing.length) {
      fail(missing.join('\n'))
      select((prev) => new Set([...prev].filter((id) => !added.includes(id))))
      return
    }
    go({ page: 'history' })
    notify(plural(added.length, 'volume') + ' added to the scan queue')
  }
  return (
    <>
      <p>
        Select the volumes to scan. Each scan builds a local folder tree. You can browse other results while
        the queue runs.
      </p>
      <div className="bulk-choices">
        {list.map((v) => {
          const s = volumeScan(v, scans)
          const active = !!(s && isLive(s))
          return (
            <label key={v.id} className="drive-choice" title={v.mount}>
              <input
                type="checkbox"
                checked={active || selection.has(v.id)}
                disabled={active || busy}
                onChange={() =>
                  select((prev) => {
                    const next = new Set(prev)
                    if (prev.has(v.id)) next.delete(v.id)
                    else next.add(v.id)
                    return next
                  })
                }
              />
              <Disk volume={v} size={27} />
              <span className="choice-name">
                <b className="clip">{title(v)}</b>
                <small className="clip">
                  {v.aux ? 'System volume' : descriptor(v)} · {v.fs} · {fmt(v.volumeUsed, prefs.units)} used
                </small>
              </span>
              <small>
                {active ? s!.status : s?.status === 'complete' ? when(s.finished) : 'No full scan'}
              </small>
            </label>
          )
        })}
      </div>
      <div className="batch-actions">
        <button
          className="link"
          disabled={busy}
          onClick={() => select(new Set(volumes.filter(standardDrive).map((v) => v.id)))}
        >
          Physical drives
        </button>
        <button className="link" disabled={busy} onClick={() => select(new Set())}>
          Clear
        </button>
        <div className="grow" />
        <button className="link" disabled={busy} aria-expanded={advanced} onClick={() => show(!advanced)}>
          {advanced ? 'Hide other volumes' : 'Show other volumes'}
        </button>
      </div>
      {size > 0 && (
        <p>
          Previous indexes for this selection use {fmt(size, prefs.units)}. A fresh scan needs additional
          local space.
        </p>
      )}
      <div className="privacy-note">
        <ShieldCheck size={17} />
        Canopy reads file metadata and skips other mounted volumes.
      </div>
      {error && <p className="issue-text">{error}</p>}
      <div className="dialog-actions">
        <button className="button outline" disabled={busy} onClick={() => modal()}>
          Cancel
        </button>
        <button className="button primary" disabled={busy || !candidates.length} onClick={queueAll}>
          {busy ? <Spinner /> : <Check />}Scan {plural(candidates.length, 'volume')}
        </button>
      </div>
    </>
  )
}
type PanelProps = {
  kind: Modal
  build: string
  request: Request
  queue: (req: Request) => Promise<void>
  progress: (v: string) => void
}
export function Dialogs({ kind, build, request, queue, progress }: PanelProps) {
  const { modal, scan, folder, route, notify, refresh, report, checkingDrives, driveError } = useApp()
  const [format, type] = useState('csv'),
    [depth, levels] = useState('children'),
    [label, name] = useState(''),
    [excludes, omit] = useState('')
  const [error, fail] = useState(''),
    [busy, wait] = useState(false)
  const close = () => modal()
  const title =
    kind === 'settings'
      ? 'Settings'
      : kind === 'guide'
        ? 'Using Canopy'
        : kind === 'find'
          ? 'Search scans'
          : kind === 'export'
            ? 'Export report'
            : kind === 'keep'
              ? 'Save search'
              : kind === 'scan'
                ? 'Scan folder'
                : kind === 'batch'
                  ? 'Scan drives'
                  : 'Storage & coverage'
  async function run() {
    wait(true)
    try {
      if (kind === 'scan')
        await queue({
          ...request,
          label: label.trim() || undefined,
          excludes: excludes.split('\n').filter(Boolean),
        })
      else if (kind === 'keep') {
        const f = route.filters || {}
        await call('save_search', { name: label.trim(), filters: f, expected_revision: 0 })
        await refresh()
        notify('Saved to Review list')
        close()
      } else if (kind === 'export') {
        close()
        progress('Preparing report')
        try {
          const result = await local('export', { scan: scan?.id, node: folder?.id || 1, format, depth })
          if (result) notify(num(result.count) + ' items saved · ' + result.path)
        } catch (e) {
          report(e)
        } finally {
          progress('')
        }
      }
    } catch (e) {
      fail(errorText(e))
    } finally {
      wait(false)
    }
  }
  return (
    <Dialog title={title} close={close} wide={kind === 'guide' || kind === 'batch'}>
      {kind === 'settings' ? (
        <Settings build={build} />
      ) : kind === 'guide' ? (
        <Guide />
      ) : kind === 'find' ? (
        <Find />
      ) : kind === 'coverage' ? (
        <Coverage />
      ) : kind === 'batch' ? (
        checkingDrives ? (
          <>
            <p role="status">{driveError || 'Checking connected drives…'}</p>
            <div className="dialog-actions">
              <button className="button outline" onClick={close}>
                Cancel
              </button>
              {driveError && (
                <button className="button primary" onClick={() => void refresh(true).catch(report)}>
                  Retry
                </button>
              )}
            </div>
          </>
        ) : (
          <ScanDrives />
        )
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void run()
          }}
        >
          {kind === 'scan' && (
            <>
              <div className="target-path">
                <FolderOpen />
                {request.path}
              </div>
              <label>
                Scan name
                <input
                  placeholder="Use folder name"
                  value={label}
                  onChange={(e) => name(e.target.value)}
                  maxLength={160}
                />
              </label>
              <label>
                Folders to skip
                <textarea
                  value={excludes}
                  onChange={(e) => omit(e.target.value)}
                  placeholder="Optional · one relative folder path per line"
                  rows={3}
                />
              </label>
              <div className="privacy-note">
                <ShieldCheck size={17} />
                Source files stay in place. Canopy reads folder names and file metadata.
              </div>
            </>
          )}
          {kind === 'keep' && (
            <label>
              Search name
              <input
                autoFocus
                required
                value={label}
                onChange={(e) => name(e.target.value)}
                placeholder="Large video files"
                maxLength={160}
              />
            </label>
          )}
          {kind === 'export' && (
            <>
              <div className="target-path">
                <FolderOpen />
                {folder?.name || scan?.label}
              </div>
              <label>
                Report format
                <select value={format} onChange={(e) => type(e.target.value)}>
                  <option value="csv">CSV · spreadsheet</option>
                  <option value="json">JSON · data</option>
                  <option value="html">HTML · printable report</option>
                </select>
              </label>
              <label>
                Include
                <select value={depth} onChange={(e) => levels(e.target.value)}>
                  <option value="children">One level of files and folders</option>
                  <option value="folders">All subfolders</option>
                  <option value="all">Every file and folder below this point</option>
                </select>
              </label>
              {depth !== 'children' && (
                <p className="caution">
                  This report can include millions of rows. Allow time and space for the export.
                </p>
              )}
              <p>Reports contain paths and sizes. Choose a new file and keep it private.</p>
            </>
          )}
          {error && <p className="issue-text">{error}</p>}
          <div className="dialog-actions">
            <button type="button" className="button outline" onClick={close}>
              Cancel
            </button>
            <button className="button primary" disabled={busy || (kind === 'keep' && !label.trim())}>
              {busy ? <Spinner /> : kind === 'export' ? <ArrowUpFromLine /> : <Check />}
              {kind === 'scan' ? 'Start scan' : kind === 'export' ? 'Save as…' : 'Save search'}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  )
}

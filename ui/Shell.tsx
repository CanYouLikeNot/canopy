import { useState } from 'react'
import {
  PanelLeft,
  PanelLeftOpen,
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  ArrowUp,
  FolderPlus,
  Search,
  RefreshCw,
  ArrowUpFromLine,
  Settings,
  BookOpen,
  History,
  HardDrive,
  Star,
  ListChecks,
  Info,
  FolderOpen,
  ExternalLink,
  Layers,
  CheckCircle2,
  ArrowRight,
  ChartPie,
  ChartColumnIncreasing,
  Files,
  TriangleAlert,
  Grid2X2,
  FolderTree,
  ChartNoAxesGantt,
  Database,
  HardDriveDownload,
  ShieldCheck,
  Activity,
  Archive,
  ChartSpline,
  ListPlus,
  History as TimelineIcon,
} from 'lucide-react'
import {
  useApp,
  call,
  num,
  fmt,
  pct,
  when,
  title,
  plural,
  tabs,
  pathForDisplay,
  descriptor,
  driveGroups,
  standardDrive,
  volumeScan,
  type Volume,
  type Route,
  type Selected,
} from './model'
import { Disk, Pop, Option, IconButton, StorageBar, ScanState, Spinner, Empty, Dialog } from './parts'
import { canBrowse, isLive } from '../core/types'
import { Tree } from './Tree'

function DriveButton({ v }: { v: Volume }) {
  const { scans, prefs, go, route, volume, checkingDrives } = useApp()
  const scan = volumeScan(v, scans)
  const active = route.page === 'drive' && volume?.id === v.id && (!route.scan || scan?.id === route.scan)
  return (
    <button
      title={title(v) + ' · ' + v.mount}
      className={'drive-btn ' + (active ? 'active' : '')}
      onClick={() => go({ page: 'drive', volume: v.id })}
    >
      <Disk volume={v} size={23} />
      <span className="drive-info">
        <strong className="clip">{title(v)}</strong>
        <small className="clip">
          {checkingDrives ? (
            'Checking drive…'
          ) : (
            <>
              {fmt(v.volumeUsed, prefs.units)}{' '}
              {v.role === 'Backup' ? 'in backups' : v.kind === 'image' ? 'in use' : 'used'}
            </>
          )}
        </small>
      </span>
      {scan &&
        isLive(scan) &&
        (scan.status === 'running' ? <Spinner size={13} /> : <i className={'dot ' + scan.status} />)}
    </button>
  )
}
function NavSection({
  label,
  list,
  defaultOpen = true,
  shared,
}: {
  label: string
  list: Volume[]
  defaultOpen?: boolean
  shared?: Volume
}) {
  const [open, toggle] = useState(defaultOpen)
  const { prefs, checkingDrives } = useApp()
  if (!list.length) return null
  return (
    <div className="nav-section">
      <button onClick={() => toggle(!open)} aria-expanded={open} className="section-label">
        <span className="clip">{label}</span>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
      {open && (
        <>
          {list.map((v) => (
            <DriveButton key={v.id} v={v} />
          ))}
          {shared && (
            <div className="nav-meter" style={{ visibility: checkingDrives ? 'hidden' : 'visible' }}>
              <StorageBar list={list} compact />
              <small>
                {fmt(shared.free, prefs.units)} free{' '}
                {list.length > 1 ? '· shared' : 'of ' + fmt(shared.total, prefs.units)}
              </small>
            </div>
          )}
        </>
      )}
    </div>
  )
}
export function Sidebar() {
  const {
    route,
    scans,
    volumes,
    prefs,
    go,
    set,
    modal,
    reviews,
    cacheBytes,
    report,
    basket,
    plans,
    scan,
    folder,
  } = useApp()
  const drives = driveGroups(volumes.filter((v) => !v.aux && ['internal', 'external'].includes(v.kind)))
  const images = volumes.filter((v) => !v.aux && v.kind === 'image')
  const active = reviews.filter((n) => n.favourite || n.note || n.label !== 'none')
  const pinned = active.filter((n) => n.favourite)
  const folders = scans
    .filter((s, i) => s.path !== s.volume.mount && scans.findIndex((t) => t.target === s.target) === i)
    .slice(0, 6)
  function nav(page: Route['page']) {
    return 'nav-item ' + (route.page === page ? 'active' : '')
  }
  function showReview(target: string, relative: string) {
    const s = scans.find((t) => t.target === target && canBrowse(t))
    if (!s) {
      go({ page: 'reviews' })
      return
    }
    window.canopy
      .run('get_item', { scan: s.id, relative })
      .then(({ item }) => go({ page: 'drive', scan: s.id, node: item.kind === 0 ? item.id : item.parent }))
      .catch(report)
  }
  return (
    <aside className={'sidebar ' + (prefs.sidebar ? '' : 'collapsed')}>
      <div className="window-drag">
        <IconButton label="Hide sidebar" onClick={() => set({ sidebar: false })}>
          <PanelLeft />
        </IconButton>
      </div>
      <div className="nav-scroll">
        <div className="brand">
          <img alt="" src="./Canopy.svg" width="36" height="36" />
          <strong>Canopy</strong>
          <span className="version-pill">2.2</span>
        </div>
        <nav>
          <button className={nav('overview')} onClick={() => go({ page: 'overview' })}>
            <HardDrive />
            All drives
          </button>
          <button
            className={nav('insights')}
            onClick={() =>
              go({
                page: 'insights',
                scan: scan?.status === 'complete' ? scan.id : undefined,
                node: folder?.id,
              })
            }
          >
            <ChartSpline /> Storage insights
          </button>
          <button
            title="Resource Monitor (⌘8)"
            className={nav('resources')}
            onClick={() => go({ page: 'resources' })}
          >
            <Activity /> Resource monitor
          </button>
          <button className={nav('recovery')} onClick={() => go({ page: 'recovery' })}>
            <Archive /> Recovery{' '}
            {basket.length > 0 ? (
              <span className="count">{basket.length}</span>
            ) : plans.some((p) => p.status === 'review') ? (
              <span className="count">Review</span>
            ) : null}
          </button>
          <button className={nav('history')} onClick={() => go({ page: 'history' })}>
            <History />
            Scan history
          </button>
          <button className={nav('reviews')} onClick={() => go({ page: 'reviews' })}>
            <ListChecks />
            Review list{active.length > 0 && <span className="count">{active.length}</span>}
          </button>
        </nav>
        {drives.map((list) => {
          const first = list[0]
          const label =
            first.kind === 'internal'
              ? descriptor(first)
              : first.drive + ' · ' + (first.connection || 'External')
          return <NavSection key={first.group} label={label} list={list} shared={first} />
        })}
        <NavSection label="Disk images" list={images} />
        <NavSection label="Network" list={volumes.filter((v) => v.kind === 'network')} />
        <NavSection
          label="Backup snapshots"
          list={volumes.filter((v) => v.kind === 'snapshot')}
          defaultOpen={false}
        />
        <NavSection
          label="System volumes"
          list={volumes.filter((v) => v.aux)}
          defaultOpen={prefs.showSystem}
        />
        {!!folders.length && (
          <div className="nav-section">
            <div className="section-label">Recent folders</div>
            {folders.map((s) => (
              <button
                key={s.id}
                className={'nav-item ' + (route.page === 'drive' && route.scan === s.id ? 'active' : '')}
                onClick={() => go({ page: 'drive', scan: s.id })}
                title={s.path}
              >
                <FolderOpen />
                <span className="clip">{s.label}</span>
              </button>
            ))}
          </div>
        )}
        {!!pinned.length && (
          <div className="nav-section">
            <div className="section-label">Favourites</div>
            {pinned.slice(0, 10).map((n) => (
              <button
                key={n.target + n.relative}
                className="nav-item"
                onClick={() => showReview(n.target, n.relative)}
                title={n.relative}
              >
                <Star size={15} className="fav" />
                <span className="clip">
                  {n.relative.split('/').at(-1) || scans.find((s) => s.target === n.target)?.label || 'Root'}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="nav-bottom">
        <IconButton label="Settings" onClick={() => modal('settings')}>
          <Settings />
        </IconButton>
        <button className="local-badge" title="Local index size · Settings" onClick={() => modal('settings')}>
          <Database size={13} />
          {fmt(cacheBytes, prefs.units)} indexed
        </button>
        <IconButton label="Using Canopy" onClick={() => modal('guide')}>
          <BookOpen />
        </IconButton>
      </div>
    </aside>
  )
}
export function Toolbar({
  back,
  forward,
  up,
  canBack,
  canForward,
  rescan,
}: {
  back: () => void
  forward: () => void
  up: () => void
  canBack: boolean
  canForward: boolean
  rescan: () => void
}) {
  const {
    route,
    scan,
    trail,
    folder,
    volume,
    volumes,
    prefs,
    set,
    go,
    focus,
    modal,
    begin,
    refresh,
    report,
    notify,
  } = useApp()
  const isDrive = route.page === 'drive'
  const overview = route.page === 'overview'
  const offline = isDrive && !volumes.some((v) => v.id === volume?.id)
  const path = [...trail, ...(folder ? [folder] : [])].filter((item) => item.id !== 1)
  const name =
    route.page === 'resources'
      ? 'Resource monitor'
      : route.page === 'overview'
        ? 'All drives'
        : route.page === 'insights'
          ? 'Storage insights'
          : route.page === 'recovery'
            ? 'Recovery'
            : route.page === 'history'
              ? 'Scan history'
              : route.page === 'reviews'
                ? 'Review list'
                : route.page === 'search'
                  ? 'Search'
                  : scan?.label || (volume && title(volume))
  return (
    <div className={'toolbar ' + (!prefs.sidebar ? 'extra-space' : '')}>
      {!prefs.sidebar && (
        <IconButton label="Show sidebar" onClick={() => set({ sidebar: true })}>
          <PanelLeft />
        </IconButton>
      )}
      <IconButton label="Back" onClick={back} disabled={!canBack}>
        <ChevronLeft />
      </IconButton>
      <IconButton label="Forward" onClick={forward} disabled={!canForward}>
        <ChevronRight />
      </IconButton>
      <IconButton label="Up one level" onClick={up} disabled={!isDrive}>
        <ArrowUp />
      </IconButton>
      <span className="divider" />
      <div className="breadcrumbs">
        {route.page === 'resources' ? (
          <Activity size={16} />
        ) : isDrive && volume ? (
          <Disk volume={volume} size={19} />
        ) : (
          <Layers size={16} />
        )}
        <button className="clip" title={name} onClick={() => (isDrive && scan ? focus(scan.id) : go(route))}>
          {name}
        </button>
        {isDrive && scan && path.length > 3 && (
          <>
            <ChevronRight size={12} />
            <button title="Enclosing folders" onClick={up}>
              …
            </button>
          </>
        )}
        {isDrive &&
          scan &&
          path.slice(-3).map((it) => (
            <span key={it.id}>
              <ChevronRight size={12} />
              <button title={pathForDisplay(it.path)} className="clip" onClick={() => focus(scan.id, it.id)}>
                {it.name}
              </button>
            </span>
          ))}
      </div>
      <div className="grow" />
      {route.page === 'resources' ? (
        <div id="monitor-tools" />
      ) : (
        <>
          <button className="find-btn" title="Search scanned files and folders" onClick={() => modal('find')}>
            <Search size={16} />
            <span>Search</span>
            <kbd>⌘ F</kbd>
          </button>
          <span className="divider" />
          <button className="button outline scanFolder" onClick={() => begin()} title="Scan a folder (⌘ O)">
            <FolderPlus />
            <span>Scan folder</span>
          </button>
          {overview && (
            <button
              className="button primary refresh"
              onClick={() => modal('batch')}
              title="Select drives to scan (⇧ ⌘ O)"
            >
              <HardDriveDownload />
              <span>Scan drives</span>
            </button>
          )}
          {isDrive && scan?.status === 'complete' && <RefreshMenu disabled={offline} />}
          {isDrive ? (
            <button
              className="button primary refresh"
              onClick={rescan}
              disabled={offline || !!(scan && isLive(scan))}
              title={offline ? 'Reconnect this volume to scan again' : 'Scan this target again'}
            >
              <RefreshCw />
              <span>
                {offline ? 'Offline' : scan && isLive(scan) ? 'In progress' : scan ? 'Rescan' : 'Scan drive'}
              </span>
            </button>
          ) : (
            <IconButton
              label="Refresh mounted drives and free space"
              onClick={() =>
                refresh(true)
                  .then(() => notify('Updated drive capacity · Scans unchanged'))
                  .catch(report)
              }
            >
              <RefreshCw />
            </IconButton>
          )}
          <IconButton
            label="Export report"
            disabled={!scan || scan.status !== 'complete'}
            onClick={() => modal('export')}
          >
            <ArrowUpFromLine />
          </IconButton>
        </>
      )}
    </div>
  )
}
function Card({ list }: { list: Volume[] }) {
  const v = list[0]
  const { go, prefs, modal, volumes, scans, checkingDrives } = useApp()
  const [details, show] = useState(false)
  const members = volumes.filter((t) => t.group === v.group && t.kind !== 'snapshot')
  const heading = v.kind === 'internal' || !v.drive ? title(v) : v.drive
  return (
    <>
      <article className="capacity" aria-busy={checkingDrives}>
        <div className="cap-top">
          <button className="drive-link" onClick={() => go({ page: 'drive', volume: v.id })}>
            <Disk volume={v} size={46} />
            <span>
              <strong className="clip">{heading}</strong>
              <small>
                {descriptor(v)} <i>·</i> {v.fs}{' '}
                {list.length > 1 && (
                  <>
                    {' '}
                    <i>·</i> {list.length} volumes
                  </>
                )}
              </small>
            </span>
          </button>
          <div className="grow" />
          <div className="cap-number" style={{ visibility: checkingDrives ? 'hidden' : 'visible' }}>
            {fmt(v.used, prefs.units)} <span>of {fmt(v.total, prefs.units)}</span>
            <small>{pct((v.used / Math.max(1, v.total)) * 100)} used</small>
          </div>
          <IconButton
            disabled={checkingDrives}
            label={'About ' + heading + ' capacity'}
            onClick={() => show(true)}
          >
            <Info size={15} />
          </IconButton>
        </div>
        <div className="drive-reading">
          <div style={{ visibility: checkingDrives ? 'hidden' : 'visible' }}>
            <StorageBar list={list} />
          </div>
          {checkingDrives && (
            <div className="capacity-loading">
              <div />
              <span>Checking live capacity…</span>
            </div>
          )}
        </div>
      </article>
      {details && (
        <Dialog title={heading + ' · Storage'} close={() => show(false)} wide>
          <h3>
            {descriptor(v)} · {v.connection || v.fs}
          </h3>
          <p>
            {fmt(v.used, prefs.units)} used of {fmt(v.total, prefs.units)} · {fmt(v.free, prefs.units)} free
            {members.length > 1 ? ' shared by these volumes' : ''}
          </p>
          <StorageBar list={list} />
          <div className="disk-facts">
            <div>
              <span>Mounted volumes</span>
              <span>Used now</span>
              <span>Allocated at scan</span>
              <span>In clones</span>
            </div>
            {members.map((m) => {
              const scan = volumeScan(m, scans)
              const ready = scan?.status === 'complete'
              return (
                <button key={m.id} title={m.mount} onClick={() => go({ page: 'drive', volume: m.id })}>
                  <span className="clip">{title(m)}</span>
                  <b>{fmt(m.volumeUsed, prefs.units)}</b>
                  <span>
                    {ready ? fmt(scan.allocated, prefs.units) : scan && isLive(scan) ? 'Scanning' : '—'}
                  </span>
                  <span>{ready && scan.shared ? fmt(scan.shared, prefs.units) : '—'}</span>
                </button>
              )
            })}
          </div>
          <p>
            Used now is the physical space macOS charges to each volume. Allocated is the total reported for
            files at the last scan. It includes files that share blocks with clones. Their full allocation is
            shown in the final column.
          </p>
          <p>
            Shared blocks, snapshots, system data and unreadable files can all affect the difference. Cloned
            files may free very little space when removed.
          </p>
          <div className="dialog-actions">
            <button
              className="button outline"
              onClick={() => {
                show(false)
                modal('coverage')
              }}
            >
              How sizes work
            </button>
            <button className="button primary" onClick={() => show(false)}>
              Done
            </button>
          </div>
        </Dialog>
      )}
    </>
  )
}
export function Overview() {
  const { volumes, scans, go, prefs, set, refresh, report, modal, checkingDrives } = useApp()
  const groups = driveGroups(volumes.filter(standardDrive))
  const [images, include] = useState(false)
  const visible = volumes.filter((v) =>
    v.aux ? prefs.showSystem : images || !['image', 'snapshot'].includes(v.kind),
  )
  const roots = visible.map((volume) => ({ volume, scan: volumeScan(volume, scans) }))
  const physical = new Set(groups.map(([v]) => v.physical || v.group)).size
  const running = scans.find((s) => ['running', 'paused'].includes(s.status))
  const queued = scans.filter((s) => s.status === 'queued').length
  return (
    <>
      <div className="summary overview">
        <div className="summary-head">
          <h1>Storage overview</h1>
          <span className="summary-meta">
            {checkingDrives ? (
              'Saved scans · Checking live capacity…'
            ) : (
              <>
                {plural(physical, 'physical drive')} · {plural(visible.length, 'volume')}
              </>
            )}
          </span>
          <div className="grow" />
          {running ? (
            <button className="worker-state" onClick={() => go({ page: 'drive', scan: running.id })}>
              <Spinner size={14} />
              <span className="clip">
                {running.status === 'paused' ? 'Paused' : 'Scanning'} {running.label} · {num(running.files)}{' '}
                files{queued ? ' · ' + queued + ' queued' : ''}
              </span>
              <ChevronRight size={13} />
            </button>
          ) : (
            <span className="read-only">
              <ShieldCheck size={15} />
              Read-only scans
            </span>
          )}
        </div>
        <div className="capacity-grid">
          {groups.map((list) => (
            <Card key={list[0].group} list={list} />
          ))}
        </div>
        {roots.some((r) => r.scan?.shared) && (
          <button className="capacity-help" onClick={() => modal('coverage')}>
            <Info size={13} />
            <span>
              {checkingDrives
                ? 'These folder totals are from saved scans. You can browse them while live usage loads.'
                : 'Drive bars show current usage. Folder totals include shared APFS blocks and may be larger.'}
            </span>
          </button>
        )}
      </div>
      {visible.length ? (
        <Tree
          key={roots.map((r) => r.scan?.id || r.volume.id).join('|')}
          roots={roots}
          heading={<h2>Volumes</h2>}
          tools={
            <div className="small-controls">
              {!!volumes.find((v) => v.kind === 'image' || v.kind === 'snapshot') && (
                <button
                  className={'filter-chip ' + (images ? 'on' : '')}
                  aria-pressed={images}
                  onClick={() => include(!images)}
                >
                  Images & snapshots
                </button>
              )}
              <button
                className={'filter-chip ' + (prefs.showSystem ? 'on' : '')}
                aria-pressed={prefs.showSystem}
                onClick={() => set({ showSystem: !prefs.showSystem })}
              >
                System volumes
              </button>
            </div>
          }
        />
      ) : (
        <Empty
          title="No drives found"
          action={
            <button className="button" onClick={() => refresh(true).catch(report)}>
              Check again
            </button>
          }
        />
      )}
    </>
  )
}
const icons = {
  tree: FolderTree,
  map: Grid2X2,
  largest: ChartNoAxesGantt,
  breakdown: ChartPie,
  matches: Files,
  changes: ChartColumnIncreasing,
  issues: TriangleAlert,
}
export function DriveHeader() {
  const {
    scan: s,
    volume: v,
    folder,
    volumes,
    route,
    tab,
    prefs,
    set,
    modal,
    go,
    scans,
    focus,
    checkingDrives,
  } = useApp()
  const folderView = s && v && (s.path !== s.volume.mount || (route.node && route.node !== 1))
  const name = folder?.name || s?.label || (v && title(v)) || 'Volume'
  const peers = v ? volumes.filter((other) => !other.aux && v.group === other.group) : []
  const available = v && volumes.some((x) => x.id === v.id)
  const prior = s && scans.filter((x) => x.target === s.target && x.id !== s.id && x.status === 'complete')
  return (
    <>
      <div className="summary drive-head">
        <div className="disk-title">
          {v && <Disk volume={v} size={45} />}
          <div className="drive-title">
            <div className="title-line">
              <h1 className="clip" title={name}>
                {name}
              </h1>
              {v && (
                <span className="mount-kind">
                  {folderView ? 'Folder' : descriptor(v)} · {v.fs}
                </span>
              )}
              {checkingDrives ? (
                <span className="subtle">Checking capacity…</span>
              ) : (
                !available && <span className="tag review">Offline</span>
              )}
              {s?.kept === 1 && <Star className="fav" size={15} />}
            </div>
            {s && isLive(s) ? (
              <ScanState scan={s} />
            ) : s && s.status === 'complete' ? (
              <div className="scan-meta">
                <span title={new Date(s.finished).toLocaleString('en-GB')}>
                  <CheckCircle2 size={13} /> {when(s.finished)}
                </span>
                <i>·</i>
                <span>{plural(folder?.files ?? s.files, 'file')}</span>
                <i>·</i>
                <span>{plural(folder?.folders ?? s.folders, 'folder')}</span>
                <button className="link" onClick={() => modal('coverage')}>
                  {fmt(folder?.allocated ?? s.allocated, prefs.units)} allocated
                  {(folder?.shared ?? s.shared) > 0 && (
                    <span className="clone-hint">
                      {' '}
                      · {fmt(folder?.shared ?? s.shared, prefs.units)} in clones
                    </span>
                  )}{' '}
                  <Info size={13} />
                </button>
              </div>
            ) : (
              <span className="subtle clip">{v?.mount}</span>
            )}
          </div>
          {v && !checkingDrives && (
            <div
              className="drive-cap"
              title={
                (available ? 'Current capacity' : 'Capacity at scan time') +
                (peers.length > 1 ? ' · Shared by ' + peers.length + ' volumes' : '')
              }
            >
              <div>
                <b>{fmt(v.free, prefs.units)} free</b>
                <span>
                  of {fmt(v.total, prefs.units)}
                  {peers.length > 1 ? ' shared' : ''}
                </span>
              </div>
              <StorageBar list={peers.length && !v.aux ? peers : [v]} compact />
            </div>
          )}
        </div>
        {s && s.status === 'complete' && prior && prior.length > 0 && s.finished < prior[0].finished && (
          <div className="notice">
            Viewing a previous scan{' '}
            <button className="link" onClick={() => focus(prior[0].id)}>
              Open latest <ArrowRight size={13} />
            </button>
          </div>
        )}
      </div>
      {s && canBrowse(s) && (
        <div className="tabs" role="tablist">
          <button
            className={'split-btn ' + (prefs.navigator ? 'enabled' : '')}
            aria-label="Toggle folder navigator"
            title="Toggle folder navigator"
            aria-pressed={prefs.navigator}
            onClick={() => set({ navigator: !prefs.navigator })}
          >
            <PanelLeftOpen size={17} />
          </button>
          {tabs.map((t) => {
            const Icon = icons[t.key]
            return (
              <button
                role="tab"
                key={t.key}
                aria-selected={tab === t.key}
                className={tab === t.key ? 'active' : ''}
                onClick={() => go({ ...route, tab: t.key, previous: undefined, relative: undefined })}
              >
                <Icon size={16} />
                {t.name}
                {t.key === 'issues' && !!s.skips && (
                  <span className="count">{num(folder?.skips ?? s.skips)}</span>
                )}
              </button>
            )
          })}
        </div>
      )}
    </>
  )
}
export function NoScan() {
  const { scan: s, volume: v, begin, go, scans } = useApp()
  const prior = s && scans.find((x) => x.target === s.target && x.status === 'complete')
  if (!v)
    return (
      <Empty title="This volume is offline">
        Open Scan history to browse a saved result or reconnect the drive.
      </Empty>
    )
  if (s && isLive(s))
    return (
      <Empty
        title={s.status === 'queued' ? 'Waiting to scan ' + s.label : 'Preparing the folder tree'}
        icon={<Spinner size={26} />}
        action={
          <button className="button" onClick={() => go({ page: 'history' })}>
            View scan queue
          </button>
        }
      >
        Scans run one at a time. You can browse other drives while you wait.
      </Empty>
    )
  return (
    <Empty
      title={
        s?.status === 'failed'
          ? 'Scan could not finish'
          : s?.status === 'cancelled'
            ? 'Scan cancelled'
            : s?.status === 'history'
              ? 'Only totals kept'
              : 'Scan ' + title(v)
      }
      icon={<HardDriveDownload size={30} />}
      action={
        <div className="row">
          {prior && (
            <button className="button" onClick={() => go({ page: 'drive', scan: prior.id })}>
              Previous scan
            </button>
          )}
          <button className="button primary" onClick={() => begin(v, undefined, s)}>
            Start scan
          </button>
        </div>
      }
    >
      {s?.message ||
        'Read file sizes and folder names to build a searchable local tree. Linked folders and other mounted volumes are skipped.'}
    </Empty>
  )
}
export function StatusBar() {
  const { selection, scan, inspect, select, copy, reveal, scans, volumes, prefs, modal, route, go } = useApp()
  const picked = selection
  const active = scans.find((s) => s.status === 'running' || s.status === 'paused')
  const right = scan && scan.skips > 0 ? scan : undefined
  const text = picked
    ? pathForDisplay(picked.item.path)
    : route.page === 'overview'
      ? plural(volumes.filter((v) => !v.aux && v.kind !== 'snapshot').length, 'mounted volume') +
        ' · Double-click a folder to focus'
      : scan?.path || 'Canopy · Local scans'
  return (
    <footer>
      <button
        className="status-path clip"
        title={picked ? 'Copy path · ' + text : text}
        onClick={() => picked && copy(picked.item.path)}
      >
        {text}
      </button>
      <div className="grow" />
      {picked ? (
        <>
          <b>{fmt(picked.item.allocated, prefs.units)}</b>
          <span className="divider" />
          <button onClick={() => reveal(picked)}>
            <ExternalLink size={13} />
            Finder
          </button>
          <button onClick={() => select(picked, !inspect)}>
            <Info size={14} />
            Info
          </button>
        </>
      ) : right ? (
        <button onClick={() => modal('coverage')}>
          <TriangleAlert size={13} />
          {num(right.skips)} skipped
        </button>
      ) : active ? (
        <button onClick={() => go({ page: 'drive', scan: active.id })}>
          <ScanState scan={active} quiet />
          {num(active.files)} files
        </button>
      ) : (
        <button onClick={() => modal('coverage')}>
          <Info size={14} />
          How sizes work
        </button>
      )}
    </footer>
  )
}
export function ItemActions({ v, close, x, y }: { v: Selected; close: () => void; x: number; y: number }) {
  const { select, copy, reveal, focus, save, begin, scans, report, go, toggleItem, isPicked, delta } =
    useApp()
  const s = scans.find((t) => t.id === v.scan)
  if (!s) return null
  const a = v.item.annotation
  return (
    <div
      className="menu-backdrop"
      onClick={close}
      onContextMenu={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <div
        role="menu"
        className="popup context-menu"
        style={{
          left: Math.max(8, Math.min(x, window.innerWidth - 235)),
          top: Math.max(8, Math.min(y, window.innerHeight - 440)),
        }}
      >
        <button onClick={() => select(v, true)}>
          <Info />
          Show info & notes
        </button>
        <button onClick={() => focus(v.scan, v.item.kind === 0 ? v.item.id : v.item.parent)}>
          <FolderOpen />
          {v.item.kind === 0 ? 'Focus folder' : 'Show enclosing folder'}
        </button>
        <button onClick={() => reveal(v)}>
          <ExternalLink />
          Show in Finder
        </button>
        <button onClick={() => copy(v.item.path)}>
          <Files />
          Copy path
        </button>
        <button onClick={() => copy('canopy://scan/' + v.scan + '/' + v.item.id)}>
          <Layers />
          Copy Canopy link
        </button>
        <hr />
        {s.status === 'complete' && v.item.parent > 0 && [0, 1, 4].includes(v.item.kind) && (
          <button onClick={() => toggleItem(v)}>
            <ListPlus />
            {isPicked(v.scan, v.item.id) ? 'Remove from selection' : 'Add to recovery'}
          </button>
        )}
        {s.status === 'complete' && v.item.kind === 0 && (
          <button
            onClick={() => go({ page: 'insights', scan: v.scan, node: v.item.id, insight: 'timeline' })}
          >
            <TimelineIcon />
            Folder history
          </button>
        )}
        {s.status === 'complete' && s.method !== 'legacy' && v.item.parent > 0 && v.item.kind < 5 && (
          <button onClick={() => void delta(s, v.item)}>
            <RefreshCw />
            Refresh this {v.item.kind === 0 ? 'folder' : 'file'}
          </button>
        )}
        <button onClick={() => save(v, { favourite: !a?.favourite }).catch(report)}>
          <Star />
          {a?.favourite ? 'Remove favourite' : 'Add to favourites'}
        </button>
        <button onClick={() => save(v, { label: 'review' }).catch(report)}>
          <ListChecks />
          Mark for review
        </button>
        {v.item.kind === 0 && (
          <button onClick={() => begin(s.volume, v.item.path)}>
            <RefreshCw />
            Scan folder separately
          </button>
        )}
      </div>
    </div>
  )
}

function RefreshMenu({ disabled }: { disabled: boolean }) {
  const { scan, folder, delta, watches, scans, refresh, report, notify, go } = useApp()
  const [busy, setBusy] = useState(false)
  if (!scan) return null
  const active = !!scans.find((s) => s.target === scan.target && isLive(s))
  const watch = watches.find((w) => w.target === scan.target)
  const latest = scans.find((s) => s.target === scan.target && s.status === 'complete')?.id === scan.id
  const block = disabled || active || !latest || scan.method === 'legacy'
  const live = watch?.enabled
  async function toggle() {
    try {
      const next = await call('set_live_updates', { scan: scan!.id, enabled: !live })
      await refresh()
      notify(next.enabled ? 'Watching for changes while Canopy is open.' : 'Live updates off.')
    } catch (e) {
      report(e)
    }
  }
  return (
    <Pop
      label="Refresh options"
      className={'button outline update-btn ' + (live ? 'watching' : '')}
      arrow
      trigger={
        <>
          <Activity size={15} />
          <span>
            {busy
              ? 'Checking…'
              : active
                ? 'Updating'
                : live
                  ? 'Live'
                  : watch?.issue
                    ? 'Check updates'
                    : 'Updates'}
          </span>
        </>
      }
    >
      {(close) => (
        <>
          <div className="option-title">
            {!latest
              ? 'Open latest scan'
              : scan.method === 'legacy'
                ? 'Rescan once for updates'
                : !scan.cursor
                  ? 'Disk journal unavailable'
                  : live
                    ? 'Checking every 20 seconds'
                    : 'Update this scan'}
          </div>
          <Option
            disabled={block || !scan.cursor || busy}
            onClick={() => {
              close()
              setBusy(true)
              void delta(scan).finally(() => setBusy(false))
            }}
          >
            <RefreshCw />
            Apply disk changes
          </Option>
          {folder && folder.id !== 1 && (
            <Option
              disabled={block}
              onClick={() => {
                close()
                void delta(scan, folder)
              }}
            >
              <FolderTree />
              Refresh this folder
            </Option>
          )}
          <Option
            selected={live}
            disabled={!live && (block || !scan.cursor)}
            onClick={() => {
              close()
              void toggle()
            }}
          >
            <Activity />
            Live while open
          </Option>
          {watch?.checked ? (
            <div className="watch-note">{watch.issue || 'Last checked ' + when(watch.checked)}</div>
          ) : null}
          <hr />
          <Option
            onClick={() => {
              close()
              go({ page: 'insights', insight: 'timeline', scan: scan.id, node: folder?.id })
            }}
          >
            <ChartSpline />
            Storage timeline
          </Option>
        </>
      )}
    </Pop>
  )
}

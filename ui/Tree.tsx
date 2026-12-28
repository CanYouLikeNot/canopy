import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Columns3,
  TriangleAlert,
  MoreHorizontal,
  Star,
  FolderSearch,
  StickyNote,
  ArrowRight,
  FolderOpen,
} from 'lucide-react'
import {
  useApp,
  call,
  local,
  fmt,
  num,
  pct,
  date,
  itemDate,
  when,
  stamp,
  liveKey,
  rowStub,
  title,
  pathForDisplay,
  amount,
  errorText,
  type Item,
  type Scan,
  type Selected,
  type Volume,
  type Sort,
} from './model'
import {
  Disk,
  FileIcon,
  Spinner,
  IconButton,
  Pop,
  Option,
  ScanState,
  Empty,
  Meter,
  MetricSwitch,
} from './parts'
import { canBrowse, isLive, kinds, expansionBatchSize, folderPageSize, type Page } from '../core/types'

export type Root = { volume: Volume; scan?: Scan; item?: Item }
export type Order = { sort: Sort; ascending: boolean }
// Remember disclosure state when viewing charts or drilling into another
// folder. Store identifiers only. Branch data is reloaded from the local index.
type ViewState = {
  expanded: Set<string>
  full: Set<string>
  foldersOnly: boolean
  order: Order
  metric: string
  top: number
}
const views = new Map<string, ViewState>()
type Branch = { rows: Item[]; nextOffset: number | null; version: string; pending?: boolean; error?: string }
type Line = {
  id: string
  row?: Item
  scan?: Scan
  volume?: Volume
  depth: number
  parent?: string
  load?: () => void
  message?: string
  pending?: boolean
}
type ResultSet = {
  items: Selected[]
  load?: () => void
  pending?: boolean
  extra?: 'path' | 'problem'
  order?: Order
  setOrder?: (v: Order) => void
}
const columns: Record<string, { label: string; width: number; sort?: Sort; help: string }> = {
  name: {
    label: 'Name',
    width: 300,
    sort: 'name',
    help: 'Expand with the arrow or double-click to focus a folder',
  },
  allocated: {
    label: 'Allocated',
    width: 113,
    sort: 'allocated',
    help: 'Bytes allocated to files. Clones may share these blocks.',
  },
  logical: {
    label: 'Size',
    width: 106,
    sort: 'logical',
    help: 'Logical size, including sparse files and additional hard link names',
  },
  share: { label: '% of parent', width: 166, help: 'Percentage of the parent in the selected measure' },
  files: { label: 'Files', width: 92, sort: 'files', help: 'Number of files, including hard link names' },
  folders: { label: 'Folders', width: 88, sort: 'folders', help: 'Subfolders visited at all depths' },
  modified: { label: 'Modified', width: 118, sort: 'modified', help: 'Last modification date of this item' },
  birth: { label: 'Created', width: 118, sort: 'birth', help: 'Date created' },
  accessed: {
    label: 'Accessed',
    width: 118,
    sort: 'accessed',
    help: 'Last access date reported by the filesystem',
  },
  uid: { label: 'Owner ID', width: 86, sort: 'uid', help: 'Numeric owner identifier' },
  shared: {
    label: 'Clone bytes',
    width: 108,
    sort: 'shared',
    help: 'Allocated bytes of files reporting multiple full clones',
  },
  skips: {
    label: 'Skipped',
    width: 82,
    sort: 'skips',
    help: 'Skipped entries and read errors in this branch',
  },
  kind: { label: 'Kind', width: 102, sort: 'kind', help: 'Item type' },
}
const columnKeys = Object.keys(columns).slice(1)
const keyOf = (sc: string, node: number) => sc + ':' + node
const rowKey = (s?: Scan, item?: Item, v?: Volume) => (s ? keyOf(s.id, item?.id || 1) : 'v:' + v?.id)
function share(item: Item, metric: string) {
  const total =
    metric === 'files' ? item.parentFiles : metric === 'logical' ? item.parentLogical : item.parentBytes
  const value = metric === 'files' ? item.files : metric === 'logical' ? item.logical : item.allocated
  return total ? (100 * value) / total : 0
}
export function Tree({
  roots = [],
  results,
  heading,
  tools,
  initialOpen = 'first',
  busy = false,
}: {
  roots?: Root[]
  results?: ResultSet
  heading?: ReactNode
  tools?: ReactNode
  initialOpen?: 'first' | 'all' | 'none'
  busy?: boolean
}) {
  const app = useApp(),
    { prefs, select, selection, go, focus, set } = app
  const metric = results && prefs.metric === 'files' ? 'allocated' : prefs.metric
  const viewID = results
    ? ''
    : app.route.page === 'overview'
      ? 'overview/' + roots.map((r) => r.scan?.id || r.volume.id).join('|')
      : rowKey(roots[0]?.scan, roots[0]?.item, roots[0]?.volume)
  const [previous] = useState(() => (viewID ? views.get(viewID) : undefined))
  const restorePosition = useRef(previous?.top || 0)
  const [order, ownOrder] = useState<Order>(
    previous?.metric === metric ? previous.order : { sort: metric, ascending: false },
  )
  const current = results?.order || order
  const setOrder = results?.setOrder || ownOrder
  const [pickMode, picking] = useState(false)
  const [foldersOnly, setFoldersOnly] = useState(previous?.foldersOnly || false)
  const [completeRows, showAll] = useState<Set<string>>(() => previous?.full || new Set())
  const [expanded, expand] = useState<Set<string>>(
    () =>
      previous?.expanded ||
      new Set(
        roots
          .filter((r, i) => r.scan && initialOpen !== 'none' && (initialOpen === 'all' || i === 0))
          .map((r) => rowKey(r.scan, r.item, r.volume)),
      ),
  )
  const [branches, update] = useState<Record<string, Branch>>({})
  const inflight = useRef(new Set<string>()),
    mounted = useRef(true)
  const [viewport, view] = useState({ top: 0, height: 700 })
  const scroller = useRef<HTMLDivElement>(null)
  const scans = useMemo(() => new Map(app.scans.map((s) => [s.id, s])), [app.scans])
  const lastMetric = useRef(metric)
  const selected = selection ? keyOf(selection.scan, selection.item.id) : ''
  const [highlight, mark] = useState('')
  const [dragging, setDragging] = useState(false)
  const rowHeight = results?.extra ? (prefs.compact ? 42 : 52) : prefs.compact ? 28 : 35
  const ids = [
    'name',
    ...prefs.cols.filter(
      (k) =>
        Object.hasOwn(columns, k) &&
        !(results && ['files', 'folders'].includes(k) && !results.items.some((v) => v.item.kind === 0)),
    ),
  ]
  const template =
    ids
      .map((key) =>
        key === 'name'
          ? 'minmax(' + (prefs.widths.name || 236) + 'px,1fr)'
          : (prefs.widths[key] || columns[key].width) + 'px',
      )
      .join(' ') + ' 34px'
  const minWidth = ids.reduce(
    (n, key) => n + (prefs.widths[key] || (key === 'name' ? 236 : columns[key].width)),
    34,
  )
  const settings = [current.sort, current.ascending, prefs.hidden, foldersOnly, metric].join(':')
  const version = (s: Scan) => settings + ':' + liveKey(s)
  const open = (key: string, yes?: boolean) =>
    expand((prev) => {
      const next = new Set(prev)
      if (yes ?? !prev.has(key)) next.add(key)
      else next.delete(key)
      return next
    })
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const measure = () => view({ top: el.scrollTop, height: el.clientHeight })
    const resize = new ResizeObserver(measure)
    resize.observe(el)
    measure()
    return () => resize.disconnect()
  }, [])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    if (!results && lastMetric.current !== metric) {
      setOrder({ sort: metric, ascending: false })
      lastMetric.current = metric
    }
  }, [metric])
  const lastSettings = useRef(settings)
  useEffect(() => {
    if (lastSettings.current !== settings) {
      restorePosition.current = 0
      scroller.current?.scrollTo({ top: 0 })
      lastSettings.current = settings
    }
  }, [settings])
  useEffect(() => {
    if (!viewID) return
    views.delete(viewID)
    views.set(viewID, {
      expanded,
      full: completeRows,
      foldersOnly,
      order,
      metric,
      top: restorePosition.current || viewport.top,
    })
    if (views.size > 40) views.delete(views.keys().next().value!)
  }, [viewID, expanded, completeRows, foldersOnly, order, metric, viewport.top])
  async function load(scan: Scan, requested: number | number[], offset = 0) {
    if (!canBrowse(scan)) return
    const rev = version(scan)
    const nodes = (Array.isArray(requested) ? requested : [requested]).filter(
      (node) => !inflight.current.has(keyOf(scan.id, node)),
    )
    if (!nodes.length) return
    const ids = nodes.map((node) => keyOf(scan.id, node))
    for (const id of ids) inflight.current.add(id)
    // A new disclosure already renders a loading row until its data arrives.
    // Only replace existing rows with a busy state on explicit pagination or retry.
    if (!Array.isArray(requested))
      update((prev) => {
        const next = { ...prev }
        for (const id of ids)
          next[id] = { rows: prev[id]?.rows || [], nextOffset: null, version: rev, pending: true }
        return next
      })
    const input = nodes.map((node) => ({
      scan: scan.id,
      node,
      offset,
      limit: folderPageSize,
      hidden: prefs.hidden,
      kind: foldersOnly ? 'folders' : 'all',
      metric,
      ...current,
    }))
    let results: (Page | { error: string })[]
    try {
      results =
        nodes.length === 1 ? [await call('list_children', input[0])] : await local('expandBranches', input)
    } catch (e) {
      results = ids.map(() => ({ error: errorText(e) }))
    }
    for (const id of ids) inflight.current.delete(id)
    if (!mounted.current) return
    update((prev) => {
      const next = { ...prev }
      ids.forEach((id, index) => {
        if (!Array.isArray(requested) && prev[id]?.version !== rev) return
        const result = results[index]
        next[id] =
          'error' in result
            ? { version: rev, error: result.error, rows: [], nextOffset: null }
            : {
                version: rev,
                rows: offset ? [...prev[id].rows, ...result.items] : result.items,
                nextOffset: result.nextOffset,
              }
      })
      return next
    })
  }
  // Scrolling only changes the visible slice. Expanding a folder or receiving
  // a new page rebuilds the outline once, independently of scroll events.
  const { lines, needs } = useMemo(() => {
    const lines: Line[] = [],
      needs: { scan: Scan; node: number }[] = [],
      stale: { scan: Scan; node: number }[] = []
    function push(row: Item, depth: number, scan?: Scan, volume?: Volume, parent?: string) {
      const id = rowKey(scan, row, volume)
      lines.push({ id, row, scan, volume, depth, parent })
      if (results || row.kind !== 0 || !expanded.has(id) || !scan || !canBrowse(scan)) return
      const b = branches[id]
      if (!b) needs.push({ scan, node: row.id })
      else if (!b.pending && b.version !== version(scan)) stale.push({ scan, node: row.id })
      const short =
        !!volume && app.route.page === 'overview' && !completeRows.has(id) && (b?.rows.length ?? 0) > 9
      if (b?.rows)
        for (const child of short ? b.rows.slice(0, 7) : b.rows) push(child, depth + 1, scan, undefined, id)
      const footer = { id: id + '-more', depth: depth + 1, parent: id }
      if (!b || b.pending) {
        if (!b?.rows?.length) lines.push({ ...footer, pending: true, message: 'Reading folder…' })
      } else if (b.error)
        lines.push({ ...footer, message: b.error + ' · Retry', load: () => load(scan, row.id) })
      else if (!b.rows.length)
        lines.push({
          ...footer,
          message: row.skips
            ? 'No readable items · check Skipped'
            : row.last === 0
              ? 'Scanning this folder…'
              : foldersOnly
                ? 'No subfolders'
                : !prefs.hidden
                  ? 'No visible items'
                  : 'Empty folder',
        })
      else if (short)
        lines.push({
          ...footer,
          message:
            'Show ' + (b.nextOffset !== null ? 'more' : num(b.rows.length - 7) + ' more') + ' in ' + row.name,
          load: () => showAll((prev) => new Set([...prev, id])),
        })
      else if (b.nextOffset !== null)
        lines.push({ ...footer, message: 'Show more items', load: () => load(scan, row.id, b.nextOffset!) })
    }
    if (results) {
      for (const entry of results.items) push(entry.item, 0, scans.get(entry.scan))
      if (results.load || results.pending)
        lines.push({
          id: 'next',
          depth: 0,
          message: results.pending ? 'Loading…' : 'Show more items',
          pending: results.pending,
          load: results.pending ? undefined : results.load,
        })
    } else for (const r of roots) push(r.item || rowStub(r.volume, r.scan), 0, r.scan, r.volume)
    return { lines, needs: stale.length ? needs.concat(stale) : needs }
  }, [results || roots, branches, expanded, completeRows, settings, scans, app.route.page])
  useEffect(() => {
    // Keep one group reading and at most one queued while WebKit displays the
    // previous rows. Recheck visibility after each reply, so collapsing a level
    // cancels any remaining work without interrupting a manual page request.
    if (!needs.length) return
    const groups = new Map<string, { scan: Scan; nodes: number[] }>()
    let room = expansionBatchSize * 2 - inflight.current.size
    for (const request of needs) {
      if (room <= 0) break
      const { scan, node } = request
      if (inflight.current.has(keyOf(scan.id, node))) continue
      let group = groups.get(scan.id)
      if (!group) {
        group = { scan, nodes: [] }
        groups.set(scan.id, group)
      }
      group.nodes.push(node)
      room--
    }
    for (const { scan, nodes } of groups.values())
      for (let i = 0; i < nodes.length; i += expansionBatchSize)
        void load(scan, nodes.slice(i, i + expansionBatchSize))
  }, [needs])
  useEffect(() => {
    // Keep the expanded tree plus a small allowance for recently closed folders.
    // Dropping a cached branch never changes the underlying index or selection.
    const ids = Object.keys(branches)
    if (ids.length < 24) return
    const visible = new Set(lines.filter((l) => expanded.has(l.id)).map((l) => l.id))
    const discard = ids.filter((id) => !visible.has(id) && !branches[id].pending).slice(0, -8)
    if (!discard.length) return
    update((prev) => {
      const next = { ...prev }
      for (const id of discard) if (!next[id]?.pending) delete next[id]
      return next
    })
  }, [branches, lines, expanded])
  useLayoutEffect(() => {
    if (
      restorePosition.current &&
      !needs.length &&
      !Object.values(branches).some((b) => b.pending) &&
      scroller.current
    ) {
      scroller.current.scrollTop = restorePosition.current
      restorePosition.current = 0
    }
  }, [branches, needs.length])
  const start = Math.max(0, Math.floor((viewport.top - 36) / rowHeight) - 6)
  const visible = lines.slice(start, start + Math.ceil(viewport.height / rowHeight) + 16)
  const currentIndex = useMemo(
    () => (selected ? lines.findIndex((l) => l.id === selected) : -1),
    [lines, selected],
  )
  function choose(line: Line, show?: boolean) {
    if (!line.row) {
      line.load?.()
      return
    }
    if (line.scan && canBrowse(line.scan)) select({ scan: line.scan.id, item: line.row }, show)
    else if (line.volume) go({ page: 'drive', volume: line.volume.id })
  }
  function drill(line: Line) {
    if (!line.row || !line.scan || !canBrowse(line.scan)) {
      choose(line)
      return
    }
    if (line.row.kind === 0) focus(line.scan.id, line.row.id)
    else choose(line, true)
  }
  function move(i: number) {
    const el = scroller.current
    if (i < 0 || i >= lines.length || !el) return
    const line = lines[i]
    if (!line.row) {
      if (line.load) {
        line.load()
        return
      }
      const step = i < currentIndex ? -1 : 1
      while (i >= 0 && i < lines.length && !lines[i].row) i += step
      if (i >= 0 && i < lines.length) move(i)
      return
    }
    choose(line)
    if (i * rowHeight < el.scrollTop) el.scrollTop = i * rowHeight
    else if ((i + 1) * rowHeight + 36 > el.scrollTop + el.clientHeight)
      el.scrollTop = (i + 1) * rowHeight - el.clientHeight + 36
  }
  function keys(e: KeyboardEvent) {
    if (e.target !== e.currentTarget) return
    const line = lines[currentIndex]
    switch (e.key) {
      case 'ArrowDown':
        move(currentIndex + 1)
        break
      case 'ArrowUp':
        move(Math.max(0, currentIndex - 1))
        break
      case 'Home':
        move(0)
        break
      case 'End':
        move(lines.length - 1)
        break
      case 'ArrowRight':
        if (line?.row?.kind === 0) {
          if (results) drill(line)
          else if (!expanded.has(line.id)) open(line.id, true)
          else move(currentIndex + 1)
        }
        break
      case 'ArrowLeft':
        if (line && expanded.has(line.id)) open(line.id, false)
        else if (line?.parent) move(lines.findIndex((l) => l.id === line.parent))
        break
      case 'Enter':
        if (line) drill(line)
        break
      case ' ':
        if (line) choose(line, !app.inspect)
        break
      default:
        return
    }
    e.preventDefault()
  }
  function resize(e: React.PointerEvent, key: string) {
    e.stopPropagation()
    e.preventDefault()
    const start = e.clientX,
      initial = e.currentTarget.parentElement!.clientWidth,
      widths = { ...prefs.widths }
    setDragging(true)
    const move = (ev: PointerEvent) =>
      set({
        widths: {
          ...widths,
          [key]: Math.max(key === 'name' ? 135 : 65, Math.min(700, initial + ev.clientX - start)),
        },
      })
    const end = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      setDragging(false)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
  }
  function value(item: Item, key: string, root?: Volume, s?: Scan) {
    const unread = item.kind >= 5
    const running = root && s && isLive(s)
    if (root && (!s || !canBrowse(s))) {
      if (key === 'allocated' && app.checkingDrives) return '—'
      if (key === 'allocated')
        return <span title="Volume use reported by macOS">{fmt(root.volumeUsed, prefs.units)}</span>
      if (key === 'share')
        return running ? (
          <ScanState scan={s} quiet />
        ) : (
          <button
            className="scan-small"
            onClick={(e) => {
              e.stopPropagation()
              app.begin(root)
            }}
          >
            Scan volume <ArrowRight size={13} />
          </button>
        )
      return '—'
    }
    if (key === 'kind') return kinds[item.kind]
    if (key === 'skips') return num(item.skips)
    if (unread) return key === 'share' ? <span className="status-text">{kinds[item.kind]}</span> : '—'
    if (key === 'allocated' || key === 'logical' || key === 'shared') {
      const val = item[key]
      return (
        <span
          className={key === 'allocated' ? 'bold' : ''}
          title={
            num(val) +
            ' bytes' +
            (item.shared && key === 'allocated'
              ? ' · ' + fmt(item.shared, prefs.units) + ' in files with APFS clones'
              : '')
          }
        >
          {fmt(val, prefs.units)}
        </span>
      )
    }
    if (key === 'files' || key === 'folders') return item.kind === 0 ? num(item[key]) : '—'
    if (root && key === 'modified' && app.route.page === 'overview' && s?.finished)
      return (
        <span title={'Scanned ' + stamp(s.finished)} className="scan-time">
          {when(s.finished)}
        </span>
      )
    if (key === 'modified' || key === 'birth' || key === 'accessed')
      return <span title={itemDate(item[key])}>{date(item[key])}</span>
    if (key === 'uid') return item.uid < 0 ? '—' : item.uid
    if (key === 'share') {
      const percent = share(item, metric)
      if (root) {
        if (running) return <ScanState scan={s} quiet />
        if (app.route.page === 'overview') {
          if (app.checkingDrives) return <span className="status-text">Checking…</span>
          const percent = root.total ? (root.volumeUsed / root.total) * 100 : 0
          return (
            <div className="bar-cell" title="This volume’s share of its physical or virtual capacity">
              <Meter value={percent} colour="var(--slateBar)" />
              <span>{pct(percent)}</span>
            </div>
          )
        }
        return (
          <div className="bar-cell">
            <Meter value={100} />
            <span>100%</span>
          </div>
        )
      }
      return (
        <div
          className="bar-cell"
          title={amount(item[metric], { ...prefs, metric }) + ' · ' + pct(percent) + ' of parent'}
        >
          <Meter value={percent} />
          <span>{pct(percent)}</span>
        </div>
      )
    }
  }
  function expandNext() {
    const pending = lines.filter(
      (l) =>
        l.row?.kind === 0 &&
        l.scan &&
        canBrowse(l.scan) &&
        !expanded.has(l.id) &&
        (l.row.files || l.row.folders || l.row.last === 0 || l.volume),
    )
    if (!pending.length) {
      app.notify('All visible branches are expanded.')
      return
    }
    const depth = pending.reduce((best, line) => Math.min(best, line.depth), Infinity)
    const matched = pending.filter((l) => l.depth === depth)
    expand((prev) => new Set([...prev, ...matched.slice(0, 80).map((l) => l.id)]))
    if (matched.length > 80) app.notify('Opened 80 folders. Use Expand again for the next group.')
  }
  const notes = useMemo(
    () => new Map(app.reviews.map((n) => [n.target + '\0' + n.relative, n])),
    [app.reviews],
  )
  return (
    <div className="tree-panel">
      <div className="table-tools">
        <div className="table-title">{heading}</div>
        {tools}
        <div className="grow" />
        {busy && <Spinner />}
        <button
          className={'filter-chip tree-select ' + (pickMode ? 'on' : '')}
          aria-pressed={pickMode}
          title="Choose files and folders for recovery or comparison"
          onClick={() => picking(!pickMode)}
        >
          {pickMode ? 'Done' : 'Select'}
        </button>
        <MetricSwitch all={!results} />
        <span className="divider" />
        {!results && (
          <>
            <IconButton label="Expand one level" onClick={expandNext}>
              <ChevronsUpDown />
            </IconButton>
            <IconButton label="Collapse all" onClick={() => expand(new Set())}>
              <ChevronsDownUp />
            </IconButton>
          </>
        )}
        <Pop label="View options" trigger={<Columns3 />}>
          <div className="option-title">Columns</div>
          {columnKeys.map((k) => (
            <Option
              key={k}
              selected={prefs.cols.includes(k)}
              onClick={() =>
                set({
                  cols: columnKeys.filter((x) =>
                    x === k ? !prefs.cols.includes(x) : prefs.cols.includes(x),
                  ),
                })
              }
            >
              {columns[k].label}
            </Option>
          ))}
          <hr />
          {!results && (
            <Option selected={foldersOnly} onClick={() => setFoldersOnly(!foldersOnly)}>
              Folders only
            </Option>
          )}
          <Option selected={prefs.hidden} onClick={() => set({ hidden: !prefs.hidden })}>
            Show hidden items
          </Option>
          <Option selected={prefs.shading} onClick={() => set({ shading: !prefs.shading })}>
            Shade by size
          </Option>
          <Option selected={prefs.compact} onClick={() => set({ compact: !prefs.compact })}>
            Compact rows
          </Option>
          <Option
            onClick={() =>
              set({ widths: {}, cols: ['allocated', 'logical', 'share', 'files', 'folders', 'modified'] })
            }
          >
            Reset columns
          </Option>
        </Pop>
      </div>
      <div
        className={'scroller ' + (dragging ? 'dragging' : '')}
        tabIndex={0}
        role="treegrid"
        aria-label="Storage details"
        ref={scroller}
        onScroll={(e) => {
          const { scrollTop: top, clientHeight: height } = e.currentTarget
          view((prev) =>
            prev.height === height &&
            Math.floor((prev.top - 36) / rowHeight) === Math.floor((top - 36) / rowHeight)
              ? prev
              : { top, height },
          )
        }}
        onKeyDown={keys}
      >
        <div className="grid-inner" style={{ minWidth }}>
          <div className="grid-head" role="row" style={{ gridTemplateColumns: template }}>
            {ids.map((k) => {
              const column = columns[k],
                field = k === 'share' ? metric : column.sort
              const enabled = !!field && (!results || !!results.setOrder)
              return (
                <div
                  role="columnheader"
                  key={k}
                  className={'cell ' + k + (current.sort === field && k !== 'share' ? ' sorted' : '')}
                  title={
                    k === 'modified' && app.route.page === 'overview'
                      ? 'Scan time for volumes · Last modification for files and folders'
                      : column.help
                  }
                >
                  <button
                    disabled={!enabled}
                    onClick={() =>
                      field &&
                      setOrder({
                        sort: field,
                        ascending:
                          current.sort === field ? !current.ascending : field === 'name' || field === 'kind',
                      })
                    }
                  >
                    {k === 'modified' && app.route.page === 'overview' ? 'Date' : column.label}
                    {enabled &&
                      k !== 'share' &&
                      current.sort === field &&
                      (current.ascending ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
                  </button>
                  <span
                    className="resizer"
                    onPointerDown={(e) => resize(e, k)}
                    onDoubleClick={() => {
                      const widths = { ...prefs.widths }
                      delete widths[k]
                      set({ widths })
                    }}
                  />
                </div>
              )
            })}
          </div>
          <div className="grid-body" style={{ height: lines.length * rowHeight }}>
            {visible.map((l, index) => {
              const { id, row, depth, scan, volume } = l
              const style = {
                top: (start + index) * rowHeight,
                height: rowHeight,
                gridTemplateColumns: template,
              }
              if (!row)
                return (
                  <div key={id} style={{ ...style, paddingLeft: 25 + depth * 19 }} className="grid-more">
                    {l.pending && <Spinner size={13} />}
                    {l.load ? (
                      <button className="link" onClick={l.load}>
                        {l.message}
                      </button>
                    ) : (
                      l.message
                    )}
                  </div>
                )
              const isFolder = row.kind === 0,
                canOpen = !!(scan && canBrowse(scan) && !results && isFolder)
              const markInfo = scan
                ? notes.get(scan.target + '\0' + row.relative) || row.annotation
                : undefined
              const entry = scan ? { scan: scan.id, item: { ...row, annotation: markInfo } } : undefined
              const isExpanded = expanded.has(id) && canOpen
              const handleMenu = (e: React.MouseEvent) => {
                if (!entry || !scan || !canBrowse(scan)) return
                e.preventDefault()
                e.stopPropagation()
                app.menu(entry, e.clientX, e.clientY)
              }
              const amountSkips = volume ? scan?.skips : row.skips
              return (
                <div
                  role="row"
                  aria-level={depth + 1}
                  aria-expanded={canOpen ? isExpanded : undefined}
                  aria-selected={selected === id}
                  key={id}
                  data-node={row.id}
                  data-scan={scan?.id}
                  className={
                    'grid-row ' +
                    (volume ? 'root-row ' : '') +
                    (selected === id ? 'selected ' : '') +
                    (highlight === id ? 'hot' : '')
                  }
                  style={style}
                  onClick={(event) => {
                    if (
                      entry &&
                      scan?.status === 'complete' &&
                      (event.metaKey || pickMode) &&
                      row.parent > 0 &&
                      [0, 1, 4].includes(row.kind)
                    ) {
                      app.toggleItem(entry)
                      return
                    }
                    scroller.current?.focus({ preventScroll: true })
                    choose(l)
                  }}
                  onDoubleClick={() => drill(l)}
                  onContextMenu={handleMenu}
                >
                  <div
                    className="cell name"
                    role="gridcell"
                    style={{ paddingLeft: (results ? 18 : 12) + Math.min(depth, 12) * 19 }}
                  >
                    {prefs.shading && row.parent !== 0 && (
                      <i
                        className="name-shading"
                        style={{ width: Math.min(100, share(row, metric)) + '%' }}
                      />
                    )}
                    {depth > 0 && <i className="indent" style={{ width: Math.min(depth, 12) * 19 }} />}
                    {!results &&
                      (canOpen ? (
                        <button
                          className="disclose"
                          title={(isExpanded ? 'Collapse ' : 'Expand ') + row.name}
                          aria-label={(isExpanded ? 'Collapse ' : 'Expand ') + row.name}
                          onClick={(e) => {
                            e.stopPropagation()
                            open(id)
                          }}
                          onDoubleClick={(e) => e.stopPropagation()}
                        >
                          <ChevronRight size={15} />
                        </button>
                      ) : (
                        <span className="disclose" />
                      ))}
                    {pickMode &&
                      entry &&
                      scan?.status === 'complete' &&
                      row.parent > 0 &&
                      [0, 1, 4].includes(row.kind) && (
                        <input
                          type="checkbox"
                          className="multi-check"
                          aria-label={'Select ' + row.name}
                          checked={app.isPicked(entry.scan, row.id)}
                          onClick={(e) => e.stopPropagation()}
                          onDoubleClick={(e) => e.stopPropagation()}
                          onChange={() => app.toggleItem(entry)}
                        />
                      )}
                    {!pickMode && entry && app.isPicked(entry.scan, row.id) && (
                      <span className="is-picked" aria-label="In selection">
                        ✓
                      </span>
                    )}
                    {volume ? <Disk volume={volume} size={23} /> : <FileIcon item={row} open={isExpanded} />}
                    <div className="item-name" title={pathForDisplay(row.path)}>
                      <span className="clip">
                        {volume && row.id === 1 ? scan?.label || title(volume) : row.name}
                      </span>
                      {results?.extra && (
                        <small className="clip">
                          {results.extra === 'problem' ? (row.message || 'Skipped') + ' · ' : ''}
                          {pathForDisplay(row.path)}
                        </small>
                      )}
                    </div>
                    {markInfo?.favourite && <Star className="fav" size={13} />}
                    {markInfo?.label && markInfo.label !== 'none' && (
                      <span className={'tag ' + markInfo.label}>{markInfo.label}</span>
                    )}
                    {markInfo?.note && <StickyNote size={13} className="subtle" />}
                    {!!amountSkips && scan && !results && (
                      <button
                        className="mini-warn"
                        title={num(amountSkips) + ' skipped · Review coverage'}
                        onClick={(e) => {
                          e.stopPropagation()
                          focus(scan.id, row.kind === 0 ? row.id : row.parent, 'issues')
                        }}
                      >
                        <TriangleAlert size={13} />
                      </button>
                    )}
                    {volume && scan && canBrowse(scan) && app.route.page === 'overview' && (
                      <button
                        className="to-drive"
                        title="Open volume details"
                        onClick={(e) => {
                          e.stopPropagation()
                          focus(scan.id)
                        }}
                      >
                        <ArrowRight size={14} />
                      </button>
                    )}
                  </div>
                  {ids.slice(1).map((k) => (
                    <div key={k} role="gridcell" className={'cell ' + k}>
                      {value(row, k, volume, scan)}
                    </div>
                  ))}
                  <div className="cell more">
                    {scan && canBrowse(scan) && (
                      <button
                        className="row-action"
                        title="Item actions"
                        onClick={handleMenu}
                        onMouseEnter={() => mark(id)}
                        onMouseLeave={() => mark('')}
                      >
                        <MoreHorizontal size={16} />
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
          {!lines.length && !busy && (
            <Empty
              title={results ? 'No matching items' : 'No drives available'}
              icon={results ? <FolderSearch size={28} /> : <FolderOpen size={28} />}
            />
          )}
        </div>
      </div>
    </div>
  )
}

import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  ChartColumnIncreasing,
  ChevronRight,
  ChevronLeft,
  Clock3,
  FileSearch,
  Filter,
  Files,
  Info,
  ListChecks,
  Pin,
  Star,
  TriangleAlert,
  RefreshCw,
  FolderOpen,
  Copy,
  Search,
  Settings2,
  Trash2,
} from 'lucide-react'
import { mergePages } from '../core/merge'
import { Tree, type Order } from './Tree'
import { Charts } from './Charts'
import {
  useApp,
  call,
  amount,
  colour,
  fmt,
  num,
  pct,
  plural,
  when,
  local,
  indexedVolumes,
  useAsync,
  pathForDisplay,
  errorText,
  type Scan,
  type Selected,
  type Filters,
  type Measure,
} from './model'
import {
  SpinnerLine,
  Empty,
  ErrorBox,
  ScanState,
  MetricSwitch,
  IconButton,
  Disk,
  Dialog,
  Option,
  Pop,
  Meter,
} from './parts'
import { canBrowse, isLive, type Facet, type Difference, type Page, type Label } from '../core/types'

const names: Record<Facet, string> = {
  extension: 'File types',
  age: 'File age',
  owner: 'Owners',
  special: 'Space on disk',
}
const labels: Record<string, string> = {
  week: 'Last 7 days',
  month: '7–30 days',
  half: '30–180 days',
  year: '180–365 days',
  two: '1–2 years',
  old: 'Over 2 years',
  unknown: 'Unknown',
  shared: 'Possibly shared clones',
  cloud: 'Cloud placeholders',
  links: 'Additional hard links',
  sparse: 'Logical size exceeds allocation',
}
const byLabel = (f: Facet, label: string) =>
  f === 'extension'
    ? label
      ? '.' + label
      : 'No extension'
    : f === 'special' && label === 'unknown'
      ? 'Clone information unavailable'
      : labels[label] || label
function Pager({ offset, next, on }: { offset: number; next: number | null; on: (n: number) => void }) {
  const count = next !== null ? next - offset : 100
  return (
    <div className="pager">
      {offset > 0 && (
        <button className="link" onClick={() => on(Math.max(0, offset - count))}>
          <ChevronLeft size={14} />
          Previous
        </button>
      )}
      {next !== null && (
        <button className="link" onClick={() => on(next)}>
          Next <ChevronRight size={14} />
        </button>
      )}
    </div>
  )
}
function GroupView() {
  const { scan, folder, prefs, go } = useApp()
  const [facet, group] = useState<Facet>('extension')
  const [offset, page] = useState(0)
  const s = scan!,
    node = folder!,
    metric = prefs.metric
  const q = { scan: s.id, facet, node: node.id, metric, limit: 100, offset }
  const { data, error } = useAsync(
    () => call('breakdown', q),
    JSON.stringify(q),
    true,
    isLive(s) && node.last === 0 ? Math.floor(s.heartbeat / 30000) : s.finished,
  )
  return (
    <div className="analysis-panel">
      <div className="table-tools">
        <div className="segmented">
          {(Object.keys(names) as Facet[]).map((key) => (
            <button
              key={key}
              className={facet === key ? 'active' : ''}
              onClick={() => {
                group(key)
                page(0)
              }}
            >
              {names[key]}
            </button>
          ))}
        </div>
        <div className="grow" />
        <MetricSwitch all />
      </div>
      {facet === 'special' && (
        <div className="notice">
          <Info />
          These groups may overlap. Shared blocks and snapshots can change how much space is recoverable.
        </div>
      )}
      {facet === 'age' && (
        <div className="notice">
          <Clock3 />
          Grouped by the last modification time at the start of this scan.
        </div>
      )}
      {!data ? (
        error ? (
          <ErrorBox error={error} />
        ) : (
          <SpinnerLine text="Grouping files…" />
        )
      ) : !data.groups.length ? (
        <Empty title="No files in this group" />
      ) : (
        <div className="scroll-content">
          <div className="list-head group-grid">
            <span>{names[facet]}</span>
            <span>Share of folder</span>
            <span>Allocated</span>
            <span>Size</span>
            <span>Files</span>
            <span />
          </div>
          {data.groups.map((g, i) => {
            const percent = node[metric] ? (g[metric] * 100) / node[metric] : 0
            return (
              <button
                key={g.label}
                className="list-row group-grid"
                onClick={() =>
                  go({
                    page: 'search',
                    scan: s.id,
                    node: node.id,
                    filters: { kind: 'files', facet, label: g.label },
                  })
                }
              >
                <span className="row">
                  <i className="key-colour" style={{ backgroundColor: colour(i) }} />
                  <b className="clip">{g.title || byLabel(facet, g.label)}</b>
                </span>
                <div className="bar-cell">
                  <Meter value={percent} colour={colour(i)} />
                  <span>{pct(percent)}</span>
                </div>
                <b>{fmt(g.allocated, prefs.units)}</b>
                <span>{fmt(g.logical, prefs.units)}</span>
                <span>{num(g.files)}</span>
                <ChevronRight size={15} />
              </button>
            )
          })}
          <Pager offset={offset} next={data.nextOffset} on={page} />
        </div>
      )}
    </div>
  )
}
function Candidates() {
  const { scan, folder, prefs, go } = useApp()
  const [minBytes, setMin] = useState(10000000),
    [offset, page] = useState(0),
    [match, pick] = useState<{ logical: number; name: string }>()
  const q = { scan: scan!.id, node: folder!.id, minBytes, offset, limit: 100 }
  const { data, error } = useAsync(
    () => call('duplicate_candidates', q),
    JSON.stringify(q),
    true,
    scan!.finished,
  )
  if (match) return <FileList type="matches" match={match} close={() => pick(undefined)} />
  return (
    <div className="analysis-panel">
      <div className="table-tools">
        <h2>Possible duplicates</h2>
        <div className="grow" />
        <span className="subtle">Minimum size</span>
        <select
          aria-label="Minimum duplicate size"
          value={minBytes}
          onChange={(e) => {
            setMin(+e.target.value)
            page(0)
          }}
        >
          {[1000000, 10000000, 100000000, 1000000000].map((v) => (
            <option key={v} value={v}>
              {fmt(v)}
            </option>
          ))}
        </select>
      </div>
      <div className="notice">
        <Info />
        Matches share a name and logical size. Contents are unchecked.
        <button
          className="link"
          onClick={() => go({ page: 'insights', scan: scan!.id, node: folder!.id, insight: 'duplicates' })}
        >
          Find renamed copies & verify <ArrowRight size={14} />
        </button>
      </div>
      {error ? (
        <ErrorBox error={error} />
      ) : !data ? (
        <SpinnerLine text="Looking for matches…" />
      ) : !data.groups.length ? (
        <Empty title="No matches at this size" icon={<Files />} />
      ) : (
        <div className="scroll-content">
          <div className="list-head matches-grid">
            <span>Name</span>
            <span>Copies</span>
            <span>Each</span>
            <span>Allocated total</span>
            <span>Flagged clones</span>
            <span />
          </div>
          {data.groups.map((g, i) => (
            <button
              className="list-row matches-grid"
              key={i}
              onClick={() => pick({ logical: g.logical, name: g.name })}
            >
              <span className="row">
                <Copy size={16} />
                <strong className="clip">{g.name}</strong>
              </span>
              <span>{num(g.copies)}</span>
              <span>{fmt(g.logical, prefs.units)}</span>
              <b>{fmt(g.allocated, prefs.units)}</b>
              <span>{num(g.shared)}</span>
              <ChevronRight size={15} />
            </button>
          ))}
          <Pager offset={offset} next={data.nextOffset} on={page} />
        </div>
      )}
    </div>
  )
}
function difference(d: Difference, metric: Measure) {
  return metric === 'allocated'
    ? d.allocated - d.priorAllocated
    : metric === 'logical'
      ? d.logical - d.priorLogical
      : d.files - d.priorFiles
}
function Changes() {
  const { scan, scans, route, folder, prefs, begin, go, select, report } = useApp()
  const s = scan!,
    [offset, page] = useState(0)
  const options = scans.filter((t) => t.id !== s.id && t.target === s.target && t.status === 'complete')
  const before =
    options.find((t) => t.id === route.previous) || options.find((t) => t.finished < s.finished) || options[0]
  const relative = route.relative ?? folder!.relative
  const q = { scan: s.id, previous: before?.id, metric: prefs.metric, relative, offset, limit: 100 }
  const { data, error } = useAsync(
    () => call('compare_scans', q),
    JSON.stringify(q),
    !!before && s.status === 'complete',
  )
  if (s.status !== 'complete')
    return <Empty title="Scan in progress">Changes will be available once this scan finishes.</Empty>
  if (!before)
    return (
      <Empty
        title="Compare changes after the next scan"
        icon={<ChartColumnIncreasing size={30} />}
        action={
          <button className="button primary" onClick={() => begin(s.volume, undefined, s)}>
            Rescan {s.label}
          </button>
        }
      >
        Canopy keeps the latest two complete indexes for each target. Pin a scan in history to keep it for
        longer.
      </Empty>
    )
  const diff = (value: number) => (value > 0 ? '+' : '') + amount(value, prefs)
  return (
    <div className="analysis-panel">
      <div className="table-tools">
        <span>Compare</span>
        <select
          aria-label="Earlier scan"
          value={before.id}
          onChange={(e) => {
            page(0)
            go({ ...route, previous: e.target.value })
          }}
        >
          {options.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label} · {when(t.finished)}
            </option>
          ))}
        </select>
        <ArrowRight size={14} />
        <b>{when(s.finished)}</b>
        <div className="grow" />
        <MetricSwitch all />
      </div>
      <div className="notice">
        <button
          className="link"
          onClick={() => {
            page(0)
            go({ ...route, relative: '' })
          }}
        >
          {s.label}
        </button>
        {relative && (
          <>
            <ChevronRight size={12} />
            <button
              className="link clip"
              onClick={() => {
                page(0)
                go({ ...route, relative: relative.split('/').slice(0, -1).join('/') })
              }}
            >
              {relative} · Up one level
            </button>
          </>
        )}
        <div className="grow" />
        <b>Whole scan {diff(s[prefs.metric] - before[prefs.metric])}</b>
      </div>
      {(s.skips || before.skips) > 0 && (
        <div className="notice caution">
          <TriangleAlert />
          Coverage may differ. Check the skipped entries in both scans before interpreting changes.
        </div>
      )}
      {error ? (
        <ErrorBox error={error} />
      ) : !data ? (
        <SpinnerLine />
      ) : (
        <div className="scroll-content">
          <div className="list-head diff-grid">
            <span>Name</span>
            <span>Earlier</span>
            <span>Selected</span>
            <span>Change</span>
            <span />
          </div>
          {data.rows.map((d) => {
            const delta = difference(d, prefs.metric)
            return (
              <button
                key={d.name}
                className="list-row diff-grid"
                onClick={() => {
                  if (d.kind === 0) {
                    go({ ...route, relative: relative ? relative + '/' + d.name : d.name })
                    page(0)
                  } else {
                    const scan = d.current ? s.id : before.id
                    void call('get_item', { scan, node: d.current || d.previous })
                      .then(({ item }) => select({ scan, item }, true))
                      .catch(report)
                  }
                }}
              >
                <span className="row">
                  <b className="clip">{d.name}</b>
                  {!d.current ? (
                    <span className="tag">Removed</span>
                  ) : !d.previous ? (
                    <span className="tag keep">New</span>
                  ) : null}
                </span>
                <span>{d.previous ? amount(d[prefs.metric] - delta, prefs) : '—'}</span>
                <span>{d.current ? amount(d[prefs.metric], prefs) : '—'}</span>
                <strong className={delta > 0 ? 'increase' : delta < 0 ? 'decrease' : 'subtle'}>
                  {diff(delta)}
                </strong>
                <ChevronRight size={14} />
              </button>
            )
          })}
          {!data.rows.length && <Empty title="No items at this level" />}
          <Pager offset={offset} next={data.nextOffset} on={page} />
        </div>
      )}
    </div>
  )
}

function FileList({
  type,
  match,
  close,
}: {
  type: 'search' | 'largest' | 'issues' | 'matches'
  match?: { name: string; logical: number }
  close?: () => void
}) {
  const { route, scan, folder, prefs, scans, modal, go, report } = useApp()
  const f: Filters = type === 'search' ? route.filters || {} : {}
  const metric = prefs.metric === 'files' ? 'allocated' : prefs.metric
  const [sorting, changeOrder] = useState<Order & { metric: Measure }>({
    sort: f.sort || metric,
    ascending: f.ascending ?? false,
    metric,
  })
  const order: Order =
    sorting.metric === metric
      ? { sort: sorting.sort, ascending: sorting.ascending }
      : { sort: metric, ascending: false }
  const setOrder = (value: Order) => changeOrder({ ...value, metric })
  useEffect(() => {
    if (sorting.metric !== metric) setOrder({ sort: metric, ascending: false })
  }, [metric])
  const [list, setList] = useState<Selected[]>([]),
    [pending, loading] = useState(true),
    [error, fail] = useState('')
  const [offset, more] = useState<number | null>(0)
  const generation = useRef(0)
  const merged = useRef<ReturnType<typeof mergePages> | null>(null)
  const all = scan ? [scan] : indexedVolumes(scans)
  const q = { node: route.node || 1, ...f, ...order, metric, hidden: f.hidden ?? prefs.hidden }
  const key = JSON.stringify([q, all.map((s) => s.id), match, type, scan?.finished])
  async function load(next: number, token: number) {
    loading(true)
    fail('')
    try {
      const limit = 100
      if (!next || !merged.current) {
        merged.current = mergePages(
          all.map((s) => s.id),
          order.sort,
          order.ascending,
          async (scan, offset): Promise<Page> => {
            if (generation.current !== token) throw Error('Search cancelled.')
            const base = { scan, node: q.node, limit, offset }
            if (type === 'issues') return call('list_issues', base)
            if (type === 'matches') return call('duplicate_members', { ...base, ...match })
            return call('search_items', { ...q, ...base, ...(type === 'largest' ? { kind: 'files' } : {}) })
          },
        )
      }
      const batch = await merged.current(limit)
      if (generation.current !== token) return
      setList((prev) => (next ? [...prev, ...batch.items] : batch.items))
      more(batch.more ? next + limit : null)
    } catch (e) {
      if (generation.current === token) fail(errorText(e))
    } finally {
      if (generation.current === token) loading(false)
    }
  }
  useEffect(() => {
    setList([])
    more(null)
    const token = ++generation.current
    void load(0, token)
    return () => {
      generation.current++
    }
  }, [key])
  const heading =
    type === 'largest'
      ? 'Largest files'
      : type === 'issues'
        ? num(folder?.skips ?? scan?.skips ?? 0) + ' skipped'
        : type === 'matches'
          ? match?.name
          : 'Results'
  const cancel = () => {
    generation.current++
    loading(false)
    fail('Search cancelled.')
    void local('cancelQuery').catch(report)
  }
  return (
    <>
      {type === 'issues' && (
        <div className="notice">
          <TriangleAlert />
          Protected paths, other mounts and exclusions are listed here.{' '}
          <button className="link" onClick={() => modal('coverage')}>
            Scan coverage
          </button>
        </div>
      )}
      {type === 'largest' && scan && isLive(scan) && (
        <div className="notice">
          <Info />
          Results as of this view.{' '}
          <button className="link" onClick={() => load(0, ++generation.current)}>
            Update list
          </button>
        </div>
      )}
      {type === 'matches' && (
        <div className="notice">
          <button className="link" onClick={close}>
            <ChevronLeft size={14} />
            All candidates
          </button>
          {fmt(match!.logical, prefs.units)} each · Compare these files in Finder before taking action.
        </div>
      )}
      {type === 'search' && (
        <div className="summary search-heading">
          <h1 className="clip">
            {f.search ? '“' + f.search + '”' : f.facet ? byLabel(f.facet, f.label || '') : 'Search results'}
          </h1>
          <span className="subtle clip">
            {scan ? folder?.name || scan.label : plural(all.length, 'indexed volume')}
          </span>
          {f.minBytes !== undefined && <span className="tag">≥ {fmt(f.minBytes, prefs.units)}</span>}
          <div className="grow" />
          <button className="button outline" onClick={() => modal('find')}>
            <Filter />
            Edit search
          </button>
        </div>
      )}
      {error ? (
        <Empty
          title={error === 'Search cancelled.' ? error : 'Couldn’t load results'}
          action={
            <button className="button" onClick={() => load(0, ++generation.current)}>
              Retry
            </button>
          }
        >
          {error !== 'Search cancelled.' ? error : null}
        </Empty>
      ) : pending && !list.length ? (
        <SpinnerLine
          text={type === 'search' ? 'Searching scanned names…' : 'Reading index…'}
          cancel={cancel}
        />
      ) : !list.length ? (
        <Empty
          title={type === 'issues' ? 'No skipped entries' : 'No matching files'}
          icon={<FileSearch size={30} />}
          action={
            type === 'search' ? (
              <button className="button" onClick={() => modal('find')}>
                Change filters
              </button>
            ) : null
          }
        />
      ) : (
        <Tree
          key={key}
          results={{
            items: list,
            extra: type === 'issues' ? 'problem' : 'path',
            pending,
            load: offset === null ? undefined : () => load(offset, generation.current),
            order,
            setOrder: type === 'search' || type === 'largest' ? setOrder : undefined,
          }}
          heading={<h2 className="clip">{heading}</h2>}
          tools={
            <>
              {type === 'search' && (
                <button className="text-action" onClick={() => modal('keep')}>
                  Save search
                </button>
              )}
              {type === 'largest' && (
                <button
                  className="text-action"
                  onClick={() =>
                    go({
                      page: 'search',
                      scan: scan!.id,
                      node: folder!.id,
                      filters: { kind: 'files', minBytes: 1000000001 },
                    })
                  }
                >
                  Over 1 GB
                </button>
              )}
            </>
          }
        />
      )}
    </>
  )
}
export function Results() {
  return <FileList type="search" />
}
export function Analysis() {
  const { tab } = useApp()
  if (tab === 'map') return <Charts />
  if (tab === 'breakdown') return <GroupView />
  if (tab === 'matches') return <Candidates />
  if (tab === 'changes') return <Changes />
  return <FileList type={tab === 'issues' ? 'issues' : 'largest'} />
}

export function History() {
  const { scans, go, refresh, report, prefs, begin, notify } = useApp()
  const [target, pick] = useState('')
  const [maintenance, compressing] = useState('')
  const usage = useAsync(
    () => call('index_storage', { limit: 500 }),
    scans.map((s) => s.id + s.status + s.rev).join(),
  )
  async function compact(s: Scan) {
    compressing(s.id)
    try {
      const r = await local('compactIndex', { scan: s.id, rev: s.rev })
      if (r) {
        await refresh()
        notify(
          r.changed
            ? 'Verified compressed index · estimated saving ' + fmt(r.saved, prefs.units)
            : r.shared
              ? 'Kept the original index. A separate copy could use more space because some blocks are shared or unknown.'
              : 'Already as compact as possible.',
        )
      }
    } catch (e) {
      report(e)
    } finally {
      compressing('')
    }
  }
  const [renaming, rename] = useState<Scan>()
  const [label, changeName] = useState('')
  async function release(s: Scan) {
    try {
      const result = await local('releaseIndex', { scan: s.id, rev: s.rev })
      if (result) {
        await refresh()
        notify('Local index removed · Totals and notes kept')
      }
    } catch (e) {
      report(e)
    }
  }
  const list = target ? scans.filter((s) => s.target === target) : scans
  const points = list
    .filter((s) => ['complete', 'history'].includes(s.status))
    .slice(0, 24)
    .reverse()
  const high = Math.max(1, ...points.map((s) => s.allocated))
  async function edit(s: Scan, changes: { kept?: boolean; label?: string }) {
    try {
      await call('update_scan', { scan: s.id, expected_revision: s.rev, ...changes })
      await refresh()
      notify('Scan updated')
    } catch (e) {
      report(e)
    }
  }
  const targets = Array.from(new Map(scans.map((s) => [s.target, s.path])).entries())
  return (
    <div className="analysis-panel">
      <div className="summary heading-line">
        <h1>Scan history</h1>
        <span className="subtle">{plural(scans.length, 'scan')}</span>
        <div className="grow" />
        <select aria-label="Filter by target" value={target} onChange={(e) => pick(e.target.value)}>
          <option value="">All targets</option>
          {targets.map(([target, path]) => (
            <option value={target} key={target}>
              {pathForDisplay(path)}
            </option>
          ))}
        </select>
      </div>
      <div className="notice">
        <Info />
        {maintenance
          ? 'Checking the compressed copy…'
          : usage.data
            ? fmt(usage.data.allocated, prefs.units) +
              ' allocated · ' +
              fmt(usage.data.privateBytes, prefs.units) +
              ' private. '
            : ''}{' '}
        Canopy retains the latest two unpinned indexes per target, major folder totals and upgraded v1 scans.
      </div>
      {target && points.length > 1 && (
        <div className="timeline" aria-label="Allocated bytes over time">
          {points.map((s) => (
            <button
              key={s.id}
              disabled={!canBrowse(s)}
              title={when(s.finished) + ' · ' + fmt(s.allocated, prefs.units)}
              style={{ height: Math.max(5, (100 * s.allocated) / high) + '%' }}
              onClick={() => go({ page: 'drive', scan: s.id, tab: 'changes' })}
            >
              <b>{fmt(s.allocated, prefs.units)}</b>
              <small>{when(s.finished)}</small>
            </button>
          ))}
        </div>
      )}
      {!list.length ? (
        <Empty
          title="No scans yet"
          action={
            <button className="button primary" onClick={() => go({ page: 'overview' })}>
              Choose a volume
            </button>
          }
        />
      ) : (
        <div className="scroll-content history-list">
          {list.map((s) => (
            <div key={s.id} className="scan-row">
              <Disk volume={s.volume} size={33} />
              <button
                className="history-target"
                title={s.path}
                disabled={s.status === 'history'}
                onClick={() => go({ page: 'drive', scan: s.id })}
              >
                <b className="clip">{s.label}</b>
                <small className="clip">{pathForDisplay(s.path)}</small>
              </button>
              <div className="scan-summary">
                <ScanState scan={s} />
                <small>
                  {when(s.started)} · {s.method === 'legacy' ? 'v1' : s.method}
                  {s.refreshed ? ' (' + num(s.refreshed) + ' paths)' : ''} · {num(s.files)} files ·{' '}
                  {num(s.skips)} skipped
                  {usage.data?.items.find((i) => i.scan === s.id)
                    ? ' · ' +
                      fmt(usage.data.items.find((i) => i.scan === s.id)!.allocated, prefs.units) +
                      ' index'
                    : ''}
                </small>
              </div>
              <div className="history-bytes">
                <b>{fmt(s.allocated, prefs.units)}</b>
                <small>{fmt(s.volume.free, prefs.units)} free at start</small>
              </div>
              <IconButton
                label={s.kept ? 'Unpin scan' : 'Keep this index'}
                className={s.kept ? 'chosen' : ''}
                disabled={s.status !== 'complete'}
                onClick={() => edit(s, { kept: !s.kept })}
              >
                <Pin />
              </IconButton>
              <Pop label={'Actions for ' + s.label} trigger={<Settings2 />}>
                {(close) => (
                  <>
                    <Option
                      onClick={() => {
                        close()
                        pick(s.target)
                      }}
                    >
                      <Clock3 />
                      Show this target
                    </Option>
                    <Option
                      onClick={() => {
                        close()
                        go({ page: 'drive', scan: s.id, tab: 'changes' })
                      }}
                      disabled={s.status !== 'complete'}
                    >
                      <ChartColumnIncreasing />
                      Compare
                    </Option>
                    <Option
                      onClick={() => {
                        close()
                        rename(s)
                        changeName(s.label)
                      }}
                      disabled={s.status !== 'complete'}
                    >
                      <FolderOpen />
                      Rename
                    </Option>
                    <Option
                      onClick={() => {
                        close()
                        begin(s.volume, undefined, s)
                      }}
                      disabled={isLive(s)}
                    >
                      <RefreshCw />
                      Rescan
                    </Option>
                    <hr />
                    <Option
                      disabled={s.status !== 'complete'}
                      onClick={() => {
                        close()
                        go({ page: 'insights', scan: s.id })
                      }}
                    >
                      <Clock3 />
                      Storage timeline
                    </Option>
                    <Option
                      disabled={!!maintenance || s.status !== 'complete' || !!s.compacted}
                      onClick={() => {
                        close()
                        void compact(s)
                      }}
                    >
                      <RefreshCw />
                      {s.compacted ? 'Compressed' : 'Compress index…'}
                    </Option>
                    <Option
                      onClick={() => {
                        close()
                        void release(s)
                      }}
                      disabled={!!s.kept || s.status !== 'complete'}
                    >
                      <Trash2 />
                      Remove index…
                    </Option>
                  </>
                )}
              </Pop>
            </div>
          ))}
        </div>
      )}
      {renaming && (
        <Dialog title="Rename scan" close={() => rename(undefined)}>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (label.trim()) {
                rename(undefined)
                void edit(renaming, { label: label.trim() })
              }
            }}
          >
            <label>
              Scan name
              <input
                autoFocus
                required
                maxLength={160}
                value={label}
                onChange={(e) => changeName(e.target.value)}
              />
            </label>
            <div className="dialog-actions">
              <button type="button" className="button outline" onClick={() => rename(undefined)}>
                Cancel
              </button>
              <button className="button primary" disabled={!label.trim()}>
                Rename scan
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  )
}
export function Reviews() {
  const { reviews, scans, presets, select, focus, go, report } = useApp()
  const [filter, change] = useState<Label | 'any' | 'favourite'>('any')
  const items = reviews.filter(
    (n) =>
      (n.favourite || n.note || n.label !== 'none') &&
      (filter === 'any' || (filter === 'favourite' ? n.favourite : n.label === filter)),
  )
  return (
    <div className="analysis-panel">
      <div className="summary heading-line">
        <h1>Review list</h1>
        <span className="subtle">{plural(items.length, 'item')}</span>
        <div className="grow" />
        <select
          value={filter}
          aria-label="Filter review list"
          onChange={(e) => change(e.target.value as typeof filter)}
        >
          <option value="any">All reviewed items</option>
          <option value="favourite">Favourites</option>
          <option value="review">For review</option>
          <option value="keep">Keep</option>
          <option value="archive">Consider archiving</option>
          <option value="resolved">Resolved</option>
        </select>
      </div>
      {!!presets.length && (
        <div className="saved-searches">
          <b>Saved searches</b>
          {presets.map((p) => (
            <button
              key={p.id}
              className="filter-chip"
              onClick={() => go({ page: 'search', filters: p.filters })}
            >
              <Search size={13} />
              {p.name}
            </button>
          ))}
        </div>
      )}
      {!items.length ? (
        <Empty title="No items here yet" icon={<ListChecks size={32} />}>
          Select a file or folder and open Info to write a note, set a review label or mark a favourite.
        </Empty>
      ) : (
        <div className="scroll-content">
          {items.map((n) => {
            const s =
              scans.find((x) => x.target === n.target && x.status === 'complete') ||
              scans.find((x) => x.target === n.target && canBrowse(x))
            return (
              <button
                key={n.target + n.relative}
                className="review-row"
                disabled={!s}
                onClick={async () => {
                  if (!s) return
                  try {
                    const { item } = await call('get_item', { scan: s.id, relative: n.relative })
                    focus(s.id, item.kind === 0 ? item.id : item.parent)
                    select({ scan: s.id, item }, true)
                  } catch (e) {
                    report(e)
                  }
                }}
              >
                {n.favourite ? <Star size={20} className="fav" /> : <ListChecks size={19} />}
                <div className="review-name">
                  <b className="clip">{n.relative.split('/').pop() || s?.label}</b>
                  <small className="clip">
                    {s?.label} · {n.relative || 'Root'}
                  </small>
                </div>
                <span className="review-note clip">{n.note}</span>
                {n.label !== 'none' && <span className={'tag ' + n.label}>{n.label}</span>}
                <small>{when(n.updated)}</small>
                <ArrowRight size={14} />
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

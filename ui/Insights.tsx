import { useState, type ReactNode } from 'react'
import {
  Activity,
  ArrowUpRight,
  ChartSpline,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CodeXml,
  CopyCheck,
  FolderOpen,
  Info,
  Layers,
  LayoutGrid,
  ShieldCheck,
  TriangleAlert,
  Plus,
  Check,
} from 'lucide-react'
import type { Interval } from '../core/history'
import {
  useApp,
  call,
  useAsync,
  fmt,
  when,
  stamp,
  plural,
  num,
  pathForDisplay,
  colour,
  type Route,
  type Scan,
} from './model'
import { SpinnerLine, Empty, ErrorBox, IconButton } from './parts'
import { Duplicates } from './Duplicates'

const tabs = [
  ['timeline', 'Timeline', ChartSpline],
  ['developer', 'Developer', CodeXml],
  ['apps', 'Applications', LayoutGrid],
  ['system', 'System', Layers],
  ['duplicates', 'Copies', CopyCheck],
  ['coverage', 'Coverage', ShieldCheck],
] as const
export type Scope = { s: Scan; node: number; relative: string }
export function Insights() {
  const { scans, route, go, focus, begin } = useApp()
  const completed = scans.filter((v) => v.status === 'complete')
  const s =
    completed.find((v) => v.id === route.scan) ||
    completed.find((v) => v.volume.role === 'Data' && v.volume.mount === v.path) ||
    completed[0]
  const node = route.scan === s?.id ? route.node || 1 : 1
  const info = useAsync(() => call('get_item', { scan: s.id, node }), s?.id + '/' + node, !!s)
  const view = route.insight || 'timeline'
  const folder = info.data?.item
  if (!s)
    return (
      <Empty
        title="Start with a scan"
        action={
          <button className="button primary" onClick={() => begin()}>
            Scan folder
          </button>
        }
      >
        Choose a folder or drive to build a local index.
      </Empty>
    )
  const set = (insight: Route['insight'], scan = s.id, folderNode = node) =>
    go({ page: 'insights', insight, scan, node: folderNode }, true)
  const scope = { s, node, relative: folder?.relative || '' }
  return (
    <div className="analysis-panel insights">
      <div className="summary heading-line">
        <h1>Storage insights</h1>
        <div className="grow" />
        <select aria-label="Insight scan" value={s.id} onChange={(e) => set(view, e.target.value, 1)}>
          {completed.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label} · {when(t.finished)}
              {t.method === 'legacy' ? ' · v1' : ''}
            </option>
          ))}
        </select>
      </div>
      <div className="insight-focus">
        <button className="link clip" onClick={() => focus(s.id, node)} title={folder?.path}>
          <FolderOpen size={14} />
          {pathForDisplay(folder?.path || s.path)}
        </button>
        {node !== 1 && (
          <button className="link" onClick={() => set(view, s.id, 1)}>
            Whole scan
          </button>
        )}
        <div className="grow" />
        <span>{plural(folder?.files ?? s.files, 'file')}</span>
        {(folder?.skips ?? s.skips) > 0 && (
          <button className="link skip-link" onClick={() => set('coverage')}>
            <TriangleAlert size={13} />
            {num(folder?.skips ?? s.skips)} skipped
          </button>
        )}
      </div>
      <div className="insight-tabs" role="tablist">
        {tabs.map(([id, label, Icon]) => (
          <button key={id} role="tab" aria-selected={id === view} onClick={() => set(id)}>
            <Icon size={15} />
            {label}
          </button>
        ))}
      </div>
      <div className="insight-scroll" key={view + s.id + node}>
        {info.error ? (
          <ErrorBox error={info.error} />
        ) : !folder ? (
          <SpinnerLine />
        ) : view === 'timeline' ? (
          <Timeline {...scope} />
        ) : view === 'developer' ? (
          <Developer {...scope} />
        ) : view === 'apps' ? (
          <Applications {...scope} />
        ) : view === 'system' ? (
          <System {...scope} />
        ) : view === 'coverage' ? (
          <Coverage {...scope} />
        ) : (
          <Duplicates {...scope} />
        )}
      </div>
    </div>
  )
}
export function Note({ children, warn = false }: { children: ReactNode; warn?: boolean }) {
  return (
    <div className={'tip-box ' + (warn ? 'warn' : '')}>
      <Info size={15} />
      <span>{children}</span>
    </div>
  )
}
export function Stats({ items }: { items: [string, string, string?][] }) {
  return (
    <div className="insight-stats">
      {items.map(([label, value, hint]) => (
        <div key={label}>
          <span>{label}</span>
          <strong title={value}>{value}</strong>
          {hint && <small>{hint}</small>}
        </div>
      ))}
    </div>
  )
}
export function PageNav({
  offset,
  step,
  total,
  next,
  onChange,
}: {
  offset: number
  step: number
  total: number
  next: number | null
  onChange: (n: number) => void
}) {
  return total > step ? (
    <div className="space-pagination">
      <IconButton
        label="Previous results"
        disabled={!offset}
        onClick={() => onChange(Math.max(0, offset - step))}
      >
        <ChevronLeft />
      </IconButton>
      {num(offset + 1)}–{num(Math.min(offset + step, total))} of {num(total)}
      <IconButton
        label="Next results"
        disabled={next === null}
        onClick={() => next !== null && onChange(next)}
      >
        <ChevronRight />
      </IconButton>
    </div>
  ) : null
}
export function GoItem({
  scan,
  node,
  children,
  add = false,
}: {
  scan: string
  node: number
  children: ReactNode
  add?: boolean
}) {
  const { focus, select, toggleItem, isPicked, report } = useApp()
  const picked = isPicked(scan, node)
  async function open(mark: boolean) {
    try {
      const { item } = await call('get_item', { scan, node })
      if (mark) {
        toggleItem({ scan, item })
        return
      }
      focus(scan, item.kind === 0 ? item.id : item.parent)
      if (item.kind !== 0) select({ scan, item }, true)
    } catch (e) {
      report(e)
    }
  }
  return (
    <div className="insight-entry">
      <button className="item-link" onClick={() => void open(false)}>
        {children}
      </button>
      {add && node !== 1 && (
        <IconButton
          label={picked ? 'Remove from selection' : 'Add to recovery'}
          onClick={() => void open(true)}
        >
          {picked ? <Check /> : <Plus />}
        </IconButton>
      )}
    </div>
  )
}
function Timeline({ s, relative, node }: Scope) {
  const { prefs, go } = useApp()
  const [period, pick] = useState<Interval>('previous')
  const key = s.id + period + relative
  const input = { scan: s.id, relative, period }
  const chart = useAsync(() => call('storage_timeline', { ...input, limit: 90 }), key)
  const table = useAsync(() => call('explain_growth', { ...input, limit: 40 }), key)
  const series = chart.data,
    detail = table.data
  const signed = (n: number | null) => (n === null ? '—' : (n > 0 ? '+' : '') + fmt(n, prefs.units))
  if (chart.error) return <ErrorBox error={chart.error} />
  if (!series) return <SpinnerLine text="Reading folder history…" />
  const max = Math.max(1, ...series.points.map((p) => p.value?.allocated ?? 0))
  const interval =
    series.elapsed < 60000
      ? 'less than 1 min'
      : series.elapsed < 86400000
        ? Math.max(0, Math.round(series.elapsed / 60000)) + ' min'
        : (series.elapsed / 86400000).toFixed(1) + ' days'
  const largest = Math.max(1, ...(detail?.changes || []).map((r) => Math.abs(r.delta)))
  return (
    <>
      <div className="insight-controls">
        <h2>What changed?</h2>
        <div className="grow" />
        <div className="segmented">
          {(['previous', 'day', 'week', 'month'] as const).map((v, i) => (
            <button
              className={period === v ? 'active' : ''}
              aria-pressed={period === v}
              key={v}
              onClick={() => pick(v)}
            >
              {['Last scan', 'Day', 'Week', 'Month'][i]}
            </button>
          ))}
        </div>
      </div>
      <Stats
        items={[
          [
            'Folder allocation',
            series.now.value ? fmt(series.now.value.allocated, prefs.units) : '—',
            when(s.finished),
          ],
          [
            'Change',
            signed(series.delta),
            series.before ? interval + ' between scans' : 'Waiting for a baseline',
          ],
          ['Container free change', signed(detail?.freeChange ?? null), 'Whole disk group, at scan start'],
        ]}
      />
      {series.points.length > 1 ? (
        <div className="bar-history" aria-label="Allocation history">
          {series.points.map((p) => (
            <button
              disabled={!p.available || !p.value}
              key={p.scan}
              title={stamp(p.at) + ' · ' + (p.value ? fmt(p.value.allocated, prefs.units) : p.state)}
              onClick={() => go({ page: 'drive', scan: p.scan, tab: 'changes' })}
            >
              <i
                style={{ height: Math.max(2, (100 * (p.value?.allocated || 0)) / max) + '%' }}
                className={!p.value ? 'gap' : p.scan === s.id ? 'now' : ''}
              />
              {series.points.length <= 9 && <small>{when(p.at)}</small>}
            </button>
          ))}
        </div>
      ) : (
        <Note>Scan this same location again to see how its size changes over time.</Note>
      )}
      {series.before && !series.enough && (
        <Note>This history covers {interval}. The earliest available scan is used for this comparison.</Note>
      )}
      {table.error ? (
        <ErrorBox error={table.error} />
      ) : !detail ? (
        <SpinnerLine text="Following changes through folders…" />
      ) : (
        <>
          {detail.previous && (
            <div className="insight-controls">
              <h2>Largest changes</h2>
              <span className="subtle">
                {when(detail.started!)} → {when(detail.ended)}
              </span>
              <div className="grow" />
              {detail.detail && (
                <button
                  className="link"
                  onClick={() =>
                    go({
                      page: 'drive',
                      scan: s.id,
                      node,
                      tab: 'changes',
                      previous: detail.previous!,
                      relative,
                    })
                  }
                >
                  Compare scans <ArrowUpRight size={14} />
                </button>
              )}
            </div>
          )}
          {detail.detail && !detail.changes.length && (
            <Note>No size or file count changes were found in this folder.</Note>
          )}
          {detail.changes.map((r) => (
            <GoItem
              key={r.relative}
              node={r.current ?? r.previous!}
              scan={r.current ? s.id : detail.previous!}
            >
              <div className="space-copy" title={r.relative}>
                <strong className="clip">{r.name}</strong>
                <small className="clip">{r.relative}</small>
              </div>
              <span className="space-category">{r.category}</span>
              <span className="micro-track">
                <i
                  style={{
                    width: (Math.abs(r.delta) * 100) / largest + '%',
                    background: r.delta >= 0 ? 'var(--slateBar)' : 'var(--accent)',
                  }}
                />
              </span>
              <span className="space-amount">
                {signed(r.delta)}
                <small>{r.change}</small>
              </span>
            </GoItem>
          ))}
          {detail.previous && (
            <Note>
              {detail.notice}{' '}
              {detail.skips || detail.previousSkips
                ? num(detail.previousSkips || 0) +
                  ' → ' +
                  num(detail.skips || 0) +
                  ' skipped entries across these scans.'
                : ''}
            </Note>
          )}
        </>
      )}
    </>
  )
}
function Developer({ s, node }: Scope) {
  const { prefs } = useApp()
  const [view, setView] = useState('all'),
    [days, age] = useState(90),
    [offset, step] = useState(0)
  const limit = 40
  const query = useAsync(
    () => call('developer_storage', { scan: s.id, node, view, days, offset, limit }),
    [s.id, node, view, days, offset].join(),
  )
  const data = query.data
  return (
    <>
      <div className="insight-controls">
        <h2>Projects & tools</h2>
        <div className="grow" />
        <select
          aria-label="Developer category"
          value={view}
          onChange={(e) => {
            setView(e.target.value)
            step(0)
          }}
        >
          <option value="all">All developer storage</option>
          <option value="projects">Projects</option>
          <option value="caches">Caches</option>
          <option value="roblox">Roblox</option>
          <option value="stale">Inactive projects & caches</option>
        </select>
        <select
          aria-label="Inactivity threshold"
          value={days}
          onChange={(e) => {
            age(Number(e.target.value))
            step(0)
          }}
        >
          {[30, 60, 90, 180, 365].map((n) => (
            <option key={n} value={n}>
              {n} days inactive
            </option>
          ))}
        </select>
      </div>
      {query.error ? (
        <ErrorBox error={query.error} />
      ) : !data ? (
        <SpinnerLine text="Checking project markers and newest changes. Large scans may take a minute…" />
      ) : (
        <>
          <Stats
            items={[
              ['Matches', num(data.total), 'At least 1 MB'],
              ['Allocated', fmt(data.allocated, prefs.units), 'Nested folders counted once'],
              ['Inactivity threshold', days + ' days', 'From the newest indexed edit'],
            ]}
          />
          <Note>{data.notice}</Note>
          <PageNav offset={offset} step={limit} next={data.nextOffset} total={data.total} onChange={step} />
          {data.items.map((row) => (
            <GoItem key={row.node} scan={s.id} node={row.node} add>
              <div className="space-copy" title={row.path}>
                <strong className="clip">{row.name}</strong>
                <small className="clip">{pathForDisplay(row.path)}</small>
                <small>{row.hint}</small>
              </div>
              <span className="space-category">{row.category}</span>
              <span className="space-amount">
                {fmt(row.allocated, prefs.units)}
                <small className={row.stale ? 'inactive' : ''}>
                  {row.ageDays !== null
                    ? (row.stale ? 'Inactive · ' : '') + row.ageDays + 'd since edit'
                    : num(row.files) + ' files'}
                </small>
              </span>
            </GoItem>
          ))}
          {data.total === 0 && (
            <Empty title="No matches here">Try the whole Data volume or a different category.</Empty>
          )}
          <PageNav offset={offset} step={limit} next={data.nextOffset} total={data.total} onChange={step} />
        </>
      )}
    </>
  )
}
function Applications({ s, node }: Scope) {
  const { prefs } = useApp()
  const [search, find] = useState(''),
    [open, toggle] = useState(''),
    [offset, step] = useState(0)
  const limit = 40
  const q = useAsync(
    () => call('application_storage', { scan: s.id, node, search, offset, limit }),
    [s.id, node, offset, search].join(),
  )
  const data = q.data
  return (
    <>
      <div className="insight-controls">
        <h2>Application footprint</h2>
        <div className="grow" />
        <input
          className="space-search"
          type="search"
          placeholder="Filter applications"
          aria-label="Filter applications"
          value={search}
          onChange={(e) => {
            find(e.target.value)
            step(0)
          }}
        />
      </div>
      {q.error ? (
        <ErrorBox error={q.error} />
      ) : !data ? (
        <SpinnerLine />
      ) : (
        <>
          <Stats
            items={[
              ['Applications & data groups', num(data.total)],
              ['Combined allocation', fmt(data.allocated, prefs.units)],
            ]}
          />
          <Note>{data.notice}</Note>
          <PageNav offset={offset} step={limit} next={data.nextOffset} total={data.total} onChange={step} />
          {data.items.map((r, i) => {
            const key = r.name + ':' + i
            return (
              <div key={key} className="app-group">
                <button
                  className="expand-space"
                  aria-expanded={open === key}
                  onClick={() => toggle(open === key ? '' : key)}
                >
                  {open === key ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                  <LayoutGrid size={19} style={{ color: colour(i) }} />
                  <div className="space-copy">
                    <strong className="clip">{r.name}</strong>
                    <small>
                      {r.confidence === 'unlinked'
                        ? 'Data only'
                        : r.confidence === 'possible'
                          ? 'Possible match'
                          : 'Name match'}{' '}
                      · {plural(r.parts.length, 'location')}
                    </small>
                  </div>
                  <span className="space-amount">
                    {fmt(r.bundle, prefs.units)}
                    <small>App</small>
                  </span>
                  <span className="space-amount">
                    {fmt(r.data, prefs.units)}
                    <small>Data</small>
                  </span>
                  <span className="space-amount">
                    {fmt(r.allocated, prefs.units)}
                    <small>Combined</small>
                  </span>
                </button>
                {open === key && (
                  <div className="app-nested">
                    {r.parts.map((part) => (
                      <GoItem key={part.node} scan={s.id} node={part.node} add>
                        <div className="space-copy" title={part.path}>
                          <strong>{part.category}</strong>
                          <small className="clip">{pathForDisplay(part.path)}</small>
                        </div>
                        <span className="space-amount">{fmt(part.allocated, prefs.units)}</span>
                      </GoItem>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
          {!data.total && (
            <Empty title="No app data in this view">
              Choose a scan containing Applications or Library folders.
            </Empty>
          )}
          <PageNav offset={offset} step={limit} next={data.nextOffset} total={data.total} onChange={step} />
        </>
      )}
    </>
  )
}

function System({ s, node }: Scope) {
  const { prefs } = useApp()
  const [refresh, reload] = useState(0)
  const q = useAsync(
    () => call('system_storage', { scan: s.id, node, limit: 200 }),
    [s.id, node, refresh].join(),
  )
  const data = q.data
  if (q.error) return <ErrorBox error={q.error} />
  if (!data) return <SpinnerLine text="Checking system storage and APFS volumes…" />
  const text = (n: number | null | undefined) => (n == null ? 'Unavailable' : fmt(n, prefs.units))
  return (
    <>
      <div className="insight-controls">
        <h2>System storage</h2>
        <span className="subtle">{data.mounted ? 'Live · ' + when(data.observed) : 'Drive offline'}</span>
        <div className="grow" />
        <button className="button outline" onClick={() => reload(refresh + 1)}>
          <Activity />
          Refresh
        </button>
      </div>
      <Stats
        items={[
          ['Volume in use', text(data.volumeUsed)],
          ['Container free', text(data.free)],
          [
            'Swap used',
            text(data.swap?.used),
            data.swap ? 'of ' + text(data.swap.total) : 'Internal disk only',
          ],
          ['APFS snapshots', data.snapshots ? num(data.snapshots.length) : 'Unavailable', 'Selected volume'],
        ]}
      />
      <Note>{data.notice}</Note>
      {data.members.length > 0 && (
        <>
          <h3>Charges by volume</h3>
          <div className="member-track">
            {data.members.map((m, i) => (
              <i
                key={m.id}
                title={m.name + ' · ' + text(m.allocated)}
                style={{
                  width: (100 * m.allocated) / Math.max(1, data.used || 0) + '%',
                  background: colour(i),
                }}
              />
            ))}
          </div>
          <div className="member-list">
            {data.members.map((m, i) => (
              <div key={m.id} title={m.mount}>
                <i style={{ background: colour(i) }} />
                <span className="clip">
                  {m.name} {m.role && m.role !== m.name ? '· ' + m.role : ''}
                </span>
                <b>{text(m.allocated)}</b>
              </div>
            ))}
            {!!data.unassigned && (
              <div>
                <i />
                <span>Other & unassigned</span>
                <b>{text(data.unassigned)}</b>
              </div>
            )}
          </div>
        </>
      )}
      {!!data.snapshots?.length && (
        <details>
          <summary>View snapshots ({num(data.snapshots.length)})</summary>
          {data.snapshots.map((r) => (
            <p key={r.name} className="space-detail">
              {r.name} {r.purgeable === true ? ' · purgeable' : ''}
            </p>
          ))}
        </details>
      )}
      <h3>Indexed caches, logs & temporary folders · {when(data.indexedAt)}</h3>
      {data.items.length === 0 && <Note>No matching system paths in the selected branch.</Note>}
      {data.items.map((r) => (
        <GoItem key={r.node} scan={s.id} node={r.node}>
          <span className="space-copy" title={r.path}>
            <strong>{r.name}</strong>
            <small className="clip">{pathForDisplay(r.path)}</small>
          </span>
          <span className="space-amount">{text(r.allocated)}</span>
        </GoItem>
      ))}
    </>
  )
}
function Coverage({ s, node }: Scope) {
  const { focus, report } = useApp()
  const q = useAsync(() => call('scan_coverage', { scan: s.id, node, limit: 200 }), s.id + '-' + node)
  const data = q.data
  if (q.error) return <ErrorBox error={q.error} />
  if (!data) return <SpinnerLine text="Checking scan coverage…" />
  return (
    <>
      <div className="insight-controls">
        <h2>Scan coverage</h2>
        <div className="grow" />
        <button className="button outline" onClick={() => focus(s.id, node, 'issues')}>
          All skipped paths <ArrowUpRight />
        </button>
        {data.access > 0 && (
          <button className="button primary" onClick={() => window.canopy.run('privacy').catch(report)}>
            Privacy settings
          </button>
        )}
      </div>
      <Stats
        items={[
          ['Indexed files', num(data.files)],
          ['Skipped entries', num(data.gaps)],
          ['Access denied', num(data.access)],
          ['Other errors', num(data.errors - data.access)],
        ]}
      />
      {data.gaps ? (
        <Note warn>{data.notice}</Note>
      ) : (
        <Note>
          No known gaps in this branch at scan time. Cloud-only files may have little or no local allocation.
        </Note>
      )}
      {data.access > 0 && (
        <Note>
          To extend desktop coverage, open Full Disk Access, add Canopy 2, relaunch it and rescan from the
          app. Canopy cannot grant itself access. The MCP host may have different permissions.
        </Note>
      )}
      {data.items.map((row) => (
        <details key={row.area + row.category} className="coverage-row">
          <summary>
            <b>{row.area}</b> · {row.category}
            <span>{num(row.count)}</span>
          </summary>
          <p>{row.guidance}</p>
          {row.examples.map((r) => (
            <GoItem key={r.node} scan={s.id} node={r.node}>
              <span className="space-copy">
                <strong className="clip" title={r.path}>
                  {pathForDisplay(r.path)}
                </strong>
                <small>{r.message}</small>
              </span>
              <ArrowUpRight size={14} />
            </GoItem>
          ))}
        </details>
      ))}
    </>
  )
}

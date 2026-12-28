import { useState, useEffect } from 'react'
import { CheckCircle2, FileSearch, ShieldCheck } from 'lucide-react'
import type { Result } from '../core/api'
import type { Ref } from '../core/recovery'
import { GoItem, Note, PageNav, Stats, type Scope } from './Insights'
import { SpinnerLine, Empty, ErrorBox } from './parts'
import { call, useApp, useAsync, indexedVolumes, fmt, plural, when, pathForDisplay, num } from './model'

type Match = Result<'find_duplicate_sets'>['groups'][number]['members'][number]
type Job = Result<'duplicate_check_status'>
const ongoing = (v?: Job) => !!v && ['queued', 'running', 'cancelling'].includes(v.status)
export function Verification({ items, existing }: { items: Ref[]; existing?: string }) {
  const { report, prefs } = useApp()
  const [job, setJob] = useState<Job>()
  const data = job?.result
  const [launching, work] = useState(false)
  const busy = launching || ongoing(job)
  useEffect(() => {
    if (!existing) return
    void call('duplicate_check_status', { id: existing }).then(setJob).catch(report)
  }, [existing])
  useEffect(() => {
    if (!job || !ongoing(job)) return
    const id = setTimeout(
      () => void call('duplicate_check_status', { id: job.id }).then(setJob).catch(report),
      1100,
    )
    return () => clearTimeout(id)
  }, [job])
  const cancel = async () => {
    if (!job) return
    try {
      setJob(await call('cancel_duplicate_check', { id: job.id }))
    } catch (e) {
      report(e)
    }
  }
  async function compare() {
    work(true)
    try {
      setJob(await call('start_duplicate_check', { items: items.map(({ scan, node }) => ({ scan, node })) }))
    } catch (e) {
      report(e)
    } finally {
      work(false)
    }
  }
  return (
    <div className="verification">
      {!existing && (
        <button className="button outline" disabled={busy || items.length < 2} onClick={() => void compare()}>
          <ShieldCheck />
          {busy ? 'Reading contents…' : data ? 'Verify again' : 'Verify ' + plural(items.length, 'file')}
        </button>
      )}
      {job && ongoing(job) && (
        <div className="check-state">
          <progress max={job.files} value={job.checked} />
          <span>
            {num(job.checked)} of {plural(job.files, 'file')} · {fmt(job.processed, prefs.units)} of{' '}
            {fmt(job.bytes, prefs.units)} checked
          </span>
          <button disabled={job.status === 'cancelling'} onClick={() => void cancel()} className="link">
            Cancel check
          </button>
        </div>
      )}
      {job?.status === 'failed' && <Note warn>{job.reason}</Note>}
      {job?.status === 'cancelled' && <Note>Comparison cancelled. No result was recorded.</Note>}
      {data && (
        <div className="proof">
          <strong>
            {data.allMatch
              ? 'All contents match'
              : data.matchingGroups
                ? plural(data.matchingGroups, 'matching group')
                : 'Contents differ'}{' '}
            · {when(data.observed)}
          </strong>
          {data.members.map((v) => (
            <div key={v.scan + '/' + v.node} className="proof-line">
              <span className={'proof-label ' + (v.matches ? 'match' : '')}>
                {v.matches ? 'Group ' + v.group : 'Unique here'}
              </span>
              <span className="clip" title={v.path}>
                {existing ? pathForDisplay(v.path) : v.name}
              </span>
              <span>
                {[
                  v.hardLink ? 'Hard link' : '',
                  v.sameStream ? 'Shared clone' : '',
                  v.onAnotherDrive ? 'Separate disk' : '',
                ]
                  .filter(Boolean)
                  .join(' · ') || '—'}
              </span>
            </div>
          ))}
          <small>{data.notice}</small>
        </div>
      )}
    </div>
  )
}
function RecentChecks() {
  const { prefs } = useApp()
  const [open, pick] = useState<string>()
  const [revision, update] = useState(0)
  const list = useAsync(() => call('list_duplicate_checks', { limit: 12 }), 'recent', true, revision)
  return (
    <details
      className="check-history"
      onToggle={(e) => {
        if (e.currentTarget.open) update((n) => n + 1)
      }}
    >
      <summary>Recent content checks</summary>
      {list.data?.checks.map((r) => (
        <div key={r.id}>
          <button
            className="expand-space"
            onClick={() => pick(open === r.id ? undefined : r.id)}
            aria-expanded={open === r.id}
          >
            <ShieldCheck size={16} />
            <span>{when(r.created)}</span>
            <span>
              {plural(r.files, 'file')} · {fmt(r.bytes, prefs.units)}
            </span>
            <div className="grow" />
            <span>{r.status}</span>
          </button>
          {open === r.id && <Verification items={[]} existing={r.id} />}
        </div>
      ))}
      {!list.data?.checks.length && <Note>Content checks will appear here.</Note>}
    </details>
  )
}
function Members({ rows }: { rows: Match[] }) {
  const { prefs } = useApp()
  return (
    <div className="copy-list">
      {rows.map((item) => (
        <GoItem key={item.scan + item.node} scan={item.scan} node={item.node} add>
          <div className="space-copy" title={item.path}>
            <strong className="clip">{item.name}</strong>
            <small className="clip">{pathForDisplay(item.path)}</small>
          </div>
          <span className="space-category">{item.drive}</span>
          <span className="space-amount">
            {fmt(item.allocated, prefs.units)}
            <small>allocated</small>
          </span>
        </GoItem>
      ))}
    </div>
  )
}
export function Duplicates({ s, node }: Scope) {
  const { scans, prefs, route, basket, go } = useApp()
  const source = route.relative
  const [across, scope] = useState('here')
  const [size, min] = useState(100)
  const [offset, step] = useState(0)
  const [expanded, expand] = useState<number>()
  const others = indexedVolumes(scans).filter((t) => t.volume.id !== s.volume.id)
  const choices = others.filter((t) => across === 'all' || across === 'cross' || across === t.id)
  const roots = [{ scan: s.id, node }, ...choices.map((t) => ({ scan: t.id, node: 1 }))].slice(0, 20)
  const params = JSON.stringify({ roots, size, across, offset, source })
  const limit = 12
  const q = useAsync(
    () =>
      call('find_duplicate_sets', {
        roots,
        crossVolume: across === 'cross' || choices.some((t) => t.id === across),
        minBytes: size * 1e6,
        offset,
        limit,
      }),
    params,
    !source,
  )
  const results = useAsync(
    async () => {
      const { item } = await call('get_item', { scan: s.id, relative: source })
      return call('locate_copies', {
        source: { scan: s.id, node: item.id },
        roots: choices.length && across !== 'all' ? roots.slice(1) : roots,
        limit,
        offset,
      })
    },
    params,
    !!source,
  )
  const data = q.data
  const hits = results.data
  const selected = basket
    .filter((v) => [1, 4].includes(v.item.kind))
    .map((v) => ({ scan: v.scan, node: v.item.id }))
  return (
    <>
      <div className="insight-controls">
        <h2>{source ? 'Find other copies' : 'Compare files'}</h2>
        <div className="grow" />
        {!source && (
          <select
            aria-label="Minimum file size"
            value={size}
            onChange={(e) => {
              min(Number(e.target.value))
              step(0)
            }}
          >
            {[1, 10, 100, 500, 1000].map((n) => (
              <option key={n} value={n}>
                {n} MB or larger
              </option>
            ))}
          </select>
        )}
        <select
          aria-label="Drives to compare"
          value={across}
          onChange={(e) => {
            scope(e.target.value)
            step(0)
            expand(undefined)
          }}
        >
          <option value="here">Selected location</option>
          {!!others.length && (
            <>
              <option value="all">Include other volumes</option>
              <option value="cross">Across volumes only</option>
            </>
          )}
          {others.map((t) => (
            <option key={t.id} value={t.id}>
              {source ? 'On ' : 'Compare with '}
              {t.label}
            </option>
          ))}
        </select>
      </div>
      <Note>
        Names can differ. Size matches are candidates only. Choosing Verify reads the listed local files and
        their resource forks. Canopy checks for hard links and clones, and flags matches on a separate
        physical disk.
      </Note>
      <RecentChecks />
      {selected.length > 1 && (
        <div className="selected-verification">
          <h3>Compare selected files</h3>
          <Verification key={JSON.stringify(selected)} items={selected} />
        </div>
      )}
      {source ? (
        results.error ? (
          <ErrorBox error={results.error} />
        ) : !hits ? (
          <SpinnerLine text="Looking for copies…" />
        ) : (
          <>
            <div className="insight-controls">
              <h3>{hits.source.name}</h3>
              <div className="grow" />
              <button
                className="link"
                onClick={() => go({ page: 'insights', scan: s.id, insight: 'duplicates' })}
              >
                All size groups
              </button>
            </div>
            <Members rows={[hits.source, ...hits.candidates]} />
            {hits.candidates.length ? (
              <Verification key={params} items={[hits.source, ...hits.candidates]} />
            ) : (
              <Note>No other files of the same size in this selection.</Note>
            )}
            {(offset > 0 || hits.nextOffset !== null) && (
              <div className="insight-controls">
                <button className="button outline" disabled={!offset} onClick={() => step(offset - limit)}>
                  Previous
                </button>
                <button
                  className="button outline"
                  disabled={hits.nextOffset === null}
                  onClick={() => step(hits.nextOffset!)}
                >
                  More candidates
                </button>
              </div>
            )}
          </>
        )
      ) : q.error ? (
        <ErrorBox error={q.error} />
      ) : !data ? (
        <SpinnerLine text="Comparing indexed sizes…" />
      ) : (
        <>
          <Stats
            items={[
              ['Candidate groups', num(data.total)],
              ['Minimum size', fmt(size * 1e6, prefs.units)],
              ['Scans compared', num(roots.length)],
            ]}
          />
          <PageNav offset={offset} step={limit} next={data.nextOffset} total={data.total} onChange={step} />
          {data.groups.map((g) => (
            <div key={g.logical} className="app-group">
              <button
                className="expand-space"
                aria-expanded={expanded === g.logical}
                onClick={() => expand(expanded === g.logical ? undefined : g.logical)}
              >
                {expanded === g.logical ? <CheckCircle2 size={17} /> : <FileSearch size={17} />}
                <div className="space-copy">
                  <strong>{fmt(g.logical, prefs.units)} each</strong>
                  <small className="clip">
                    {g.members
                      .slice(0, 3)
                      .map((r) => r.name)
                      .join(' · ')}
                  </small>
                </div>
                <span className="space-amount">
                  {plural(g.count, 'file')}
                  <small>{plural(g.volumes, 'volume')}</small>
                </span>
              </button>
              {expanded === g.logical && (
                <div className="app-nested">
                  {g.count > g.members.length && (
                    <Note>
                      Showing {g.members.length} examples from {num(g.count)} files. Use Find copies in the
                      file inspector to page through more matches.
                    </Note>
                  )}
                  <Members rows={g.members} />
                  <Verification key={params + g.logical} items={g.members} />
                </div>
              )}
            </div>
          ))}
          {!data.total && (
            <Empty title="No candidate groups">Try a smaller minimum size or include another volume.</Empty>
          )}
        </>
      )}
    </>
  )
}

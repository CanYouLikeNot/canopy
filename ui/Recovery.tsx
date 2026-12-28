import { useState, type ReactNode } from 'react'
import {
  Archive,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  FolderOpen,
  ListChecks,
  LockKeyhole,
  Plus,
  RefreshCw,
  ShieldCheck,
  Undo2,
  X,
} from 'lucide-react'
import type { Plan, ActionKind } from '../core/plans'
import type { ReviewBroker } from '../desktop/operations'
import {
  call,
  local,
  useApp,
  useAsync,
  fmt,
  when,
  stamp,
  num,
  plural,
  errorText,
  type Selected,
} from './model'
import { IconButton, Empty, SpinnerLine, ErrorBox } from './parts'
import { Note, Stats } from './Insights'
import { Verification } from './Duplicates'
const actions: Record<ActionKind, string> = {
  archive: 'Archive a verified copy',
  move: 'Move on the same volume',
  bin: 'Move to Bin',
  archive_bin: 'Archive, verify, then move originals to Bin',
}
const info: Record<ActionKind, string> = {
  archive:
    'Choose an existing folder on a mounted external drive or disk image. Canopy verifies file contents and resource forks. Originals stay in place.',
  move: 'The original paths will change. Existing destinations are never overwritten. Moving on the same volume does not release storage.',
  bin: 'Items stay in the Bin until you empty it yourself. Canopy cannot permanently delete files or empty the Bin.',
  archive_bin:
    'Requires a different physical disk. Each copy is verified before the original goes to the Bin. If any check fails the operation stops. Inspect the receipt before retrying.',
}
const statusText: Record<Plan['status'], string> = {
  draft: 'Draft',
  review: 'Needs your review',
  running: 'In progress',
  completed: 'Completed',
  partial: 'Check receipt',
  failed: 'Stopped',
  cancelled: 'Cancelled',
  restoring: 'Restoring',
  restored: 'Restored',
}
type Preview = Awaited<ReturnType<ReviewBroker['preview']>>
function refs(list: Selected[]) {
  return list.map(({ scan, item }) => ({ scan, node: item.id }))
}
export function SelectionBar() {
  const { basket, go, prefs, clearItems } = useApp()
  const paths = basket.map((v) => v.item.path.replace(/^\/System\/Volumes\/Data\//, '/'))
  const sizes = basket.reduce(
    (n, v, i) =>
      n +
      (paths.some((p, j) => i !== j && (paths[i].startsWith(p + '/') || (paths[i] === p && j < i)))
        ? 0
        : v.item.allocated),
    0,
  )
  return (
    <div className="selection-bar">
      <ListChecks size={17} />
      <b>{num(basket.length)} selected</b>
      <span className="clip">{fmt(sizes, prefs.units)} allocated · Check private space in Recovery</span>
      <div className="grow" />
      <button className="link" onClick={clearItems}>
        Clear
      </button>
      <button className="button primary" onClick={() => go({ page: 'recovery' })}>
        Review selection <ArrowRight />
      </button>
    </div>
  )
}
function Editor({
  initial,
  list,
  children,
  onSaved,
}: {
  initial?: Plan
  list: { scan: string; node: number }[]
  children?: ReactNode
  onSaved: (p: Plan) => void
}) {
  const { report, notify } = useApp()
  const [action, act] = useState<ActionKind>(initial?.action || 'archive')
  const [name, rename] = useState(initial?.name || 'Storage review · ' + when(Date.now()))
  const [note, edit] = useState(initial?.note || '')
  const [destination, setDest] = useState(initial?.destination || '')
  const [busy, wait] = useState(false)
  async function save() {
    wait(true)
    try {
      const saved = await call('save_cleanup_plan', {
        name,
        action,
        note,
        items: list.map(({ scan, node }) => ({ scan, node })),
        destination: action === 'bin' ? undefined : destination || undefined,
        id: initial?.id,
        expected_revision: initial?.rev ?? 0,
      })
      notify('Draft saved. No files were changed.')
      onSaved(saved)
    } catch (e) {
      report(e)
    } finally {
      wait(false)
    }
  }
  return (
    <div className="draft-fields">
      <h2>{initial ? 'Edit draft' : 'Save a recovery plan'}</h2>
      <label>
        Plan name
        <input value={name} maxLength={160} onChange={(e) => rename(e.target.value)} />
      </label>
      <label>
        Action
        <select
          aria-label="Action"
          value={action}
          onChange={(e) => {
            act(e.target.value as ActionKind)
            setDest('')
          }}
        >
          {Object.entries(actions).map(([key, label]) => (
            <option value={key} key={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <Note warn={action === 'archive_bin' || action === 'bin'}>{info[action]}</Note>
      {action !== 'bin' && (
        <div className="dest-field">
          <button
            className="button outline"
            onClick={() =>
              void local('pickDestination')
                .then((p) => p && setDest(p))
                .catch(report)
            }
          >
            <FolderOpen />
            Choose destination
          </button>
          <span>{destination || 'Can be chosen later'}</span>
        </div>
      )}
      <label>
        Note
        <textarea
          aria-label="Note"
          rows={2}
          placeholder="Why are you considering this?"
          value={note}
          maxLength={2000}
          onChange={(e) => edit(e.target.value)}
        />
      </label>
      <div className="insight-controls">
        {children}
        <div className="grow" />
        <button
          className="button primary"
          disabled={busy || !name.trim() || !list.length}
          onClick={() => void save()}
        >
          <Archive />
          {initial ? 'Save changes' : 'Save draft'}
        </button>
      </div>
    </div>
  )
}
function Selection() {
  const { basket, toggleItem, go, clearItems, prefs, refresh, report } = useApp()
  const [cap, check] = useState(100000)
  const selected = refs(basket)
  const query = useAsync(
    () => call('estimate_recovery', { items: selected, maxEntries: cap }),
    JSON.stringify({ selected, cap }),
    !!basket.length,
  )
  const data = query.data
  const amount = (n: number) => fmt(n, prefs.units)
  if (!basket.length)
    return (
      <Empty
        title="Choose what to review"
        action={
          <button className="button primary" onClick={() => go({ page: 'overview' })}>
            Browse drives <ArrowRight />
          </button>
        }
      >
        Use Select in a folder tree, ⌘‑click a row, or choose Add to recovery in the item menu. Review up to
        25 files or folders together.
      </Empty>
    )
  const files = basket.filter((v) => [1, 4].includes(v.item.kind))
  return (
    <>
      <div className="insight-controls">
        <h2>{plural(basket.length, 'item')} selected</h2>
        <div className="grow" />
        <button className="link" onClick={clearItems}>
          Clear selection
        </button>
      </div>
      {query.error ? (
        <Note warn>{query.error}</Note>
      ) : !data ? (
        <SpinnerLine text="Measuring live private and shared blocks…" />
      ) : (
        <>
          <Stats
            items={[
              ['Allocated', amount(data.allocated)],
              [
                'Estimated private',
                amount(data.privateBytes),
                data.partial ? 'Partial measurement' : 'Before snapshot effects',
              ],
              ['Shared or unknown', amount(data.unknownBytes)],
              ['Retained by links', amount(data.retainedByLinks)],
            ]}
          />
          <Note warn={data.partial}>
            {data.notice} {data.overlaps > 0 && 'Remove nested selections before saving. '}{' '}
            {data.partial && 'Measurement incomplete. ' + num(data.skipped) + ' skipped. '}
            {cap > 0 && data.byVolume.some((g) => g.truncated) && (
              <button className="link" onClick={() => check(0)}>
                Measure all entries
              </button>
            )}
          </Note>
          <details className="space-breakdown">
            <summary>Breakdown by volume</summary>
            {data.byVolume.map((r) => (
              <div className="proof" key={r.volume}>
                <b>
                  {r.name} · {amount(r.allocated)} allocated
                </b>
                <span>
                  {amount(r.privateBytes)} private · {amount(r.cloneBytes)} in clones ·{' '}
                  {amount(r.selectedCloneGroupsBytes)} in fully selected clone groups ·{' '}
                  {num(r.hardLinkGroups)} hard-link groups
                </span>
              </div>
            ))}
          </details>
        </>
      )}
      {basket.map((v) => (
        <div className="review-item" key={v.scan + v.item.id}>
          <div className="space-copy">
            <b className="clip">{v.item.name}</b>
            <small className="wrap-path">{v.item.path}</small>
          </div>
          <b>{amount(v.item.allocated)}</b>
          <IconButton label={'Remove ' + v.item.name} onClick={() => toggleItem(v)}>
            <X />
          </IconButton>
        </div>
      ))}
      {files.length > 1 && <Verification items={refs(files)} key={JSON.stringify(refs(files))} />}
      <Editor
        list={selected}
        onSaved={(p) => {
          void refresh().catch(report)
          clearItems()
          go({ page: 'recovery', plan: p.id })
        }}
      />
    </>
  )
}
function ReceiptPanel({ p }: { p: Plan }) {
  const { prefs, report } = useApp()
  const [probe, check] = useState(0)
  const capacity = useAsync(() => call('verify_recovery', { id: p.id }), p.id + ':' + probe, probe > 0)
  const receipt = p.receipt
  if (!receipt) return null
  return (
    <>
      <div className="insight-controls">
        <h2>Action receipt</h2>
        <span className="subtle">{stamp(receipt.started)}</span>
        <div className="grow" />
        {receipt.finished && (
          <button className="button outline" onClick={() => check(probe + 1)}>
            <RefreshCw />
            Check free space
          </button>
        )}
      </div>
      {receipt.error && <Note warn>{receipt.error}</Note>}
      {receipt.rows.map((r) => (
        <div className="receipt-row" key={r.source}>
          <strong>
            {r.restored ? 'Restored' : r.confirmed ? 'Confirmed' : r.error ? 'Check this item' : 'Pending'}{' '}
            {r.verified && '· Verified archive'}
          </strong>
          <div className="wrap-path">{r.source}</div>
          {r.archive && <div className="wrap-path">Archive · {r.archive}</div>}
          {r.target && r.archive !== r.target && <div className="wrap-path">→ {r.target}</div>}
          {r.restoreError && <Note warn>{r.restoreError}</Note>}
          <button
            className="link"
            onClick={() => void local('copy', r.restored ? r.source : r.target || r.source).catch(report)}
          >
            Copy recorded path
          </button>
        </div>
      ))}
      {receipt.finished && receipt.rows.length < p.items.length && (
        <Note>
          {plural(p.items.length - receipt.rows.length, 'item')} unattempted. Review the paths above before
          creating any new plan.
        </Note>
      )}
      <h3>Free space by disk group</h3>
      {[...receipt.space, ...(receipt.restoreSpace || [])].map((r, i) => (
        <div key={i} className="receipt-block">
          <b>
            {r.name}
            {i >= receipt.space.length ? ' · Restore' : ''}
          </b>
          <Stats
            items={[
              ['Before', fmt(r.before, prefs.units)],
              ['After', r.after == null ? 'Unavailable' : fmt(r.after, prefs.units)],
              [
                'Observed change',
                r.delta === null ? '—' : (r.delta > 0 ? '+' : '') + fmt(r.delta, prefs.units),
              ],
            ]}
          />
        </div>
      ))}
      {capacity.error ? (
        <ErrorBox error={capacity.error} />
      ) : capacity.data ? (
        <Note>
          {capacity.data.readings
            .map(
              (r) =>
                r.name + ' · ' + (r.current === null ? 'offline' : fmt(r.current, prefs.units) + ' free now'),
            )
            .join(' / ')}
        </Note>
      ) : null}
      <Note>
        Other disk activity, snapshots and shared APFS blocks can affect this difference. Moving to the Bin
        generally leaves space allocated.
      </Note>
    </>
  )
}

function ReviewPlan({ p }: { p: Plan }) {
  const { prefs, refresh, notify, go, route, basket, clearItems, focus, select, report } = useApp()
  const [editing, edit] = useState(false),
    [list, change] = useState(p.items)
  const [preview, setPreview] = useState<Preview>()
  const [progress, working] = useState('')
  const [error, fail] = useState('')
  const mutable = p.status === 'draft' || p.status === 'review'
  const canUndo =
    p.action !== 'archive' &&
    ['completed', 'partial'].includes(p.status) &&
    p.receipt?.rows.some((r) => r.stamp && r.confirmed && !r.restored)
  async function op(kind: 'previewPlan' | 'confirmPlan' | 'restorePlan' | 'cancel') {
    working(
      kind === 'previewPlan'
        ? 'Checking every selected item and open file…'
        : kind === 'cancel'
          ? 'Cancelling draft…'
          : kind === 'restorePlan'
            ? 'Checking original locations…'
            : 'Waiting for approval and recording the result…',
    )
    fail('')
    setPreview(undefined)
    try {
      if (kind === 'cancel') {
        await call('cancel_cleanup_plan', { id: p.id, expected_revision: p.rev })
        notify('Plan cancelled. Original files remain in place.')
      } else {
        const result = await local(kind, {
          id: p.id,
          rev: p.rev,
          ...(kind === 'confirmPlan' ? { token: preview?.token } : {}),
        })
        if (kind === 'previewPlan') setPreview(result)
        else
          notify(
            result
              ? 'Receipt saved · ' + statusText[(result as Plan).status]
              : 'Cancelled. No action was approved.',
          )
      }
      await refresh(kind === 'confirmPlan' || kind === 'restorePlan')
    } catch (e) {
      fail(errorText(e))
    } finally {
      working('')
    }
  }
  const stale = route.planRev && route.planRev !== p.rev && p.status === 'review'
  const add = () => {
    const extra = basket.filter((v) => !list.some((r) => v.scan === r.scan && r.node === v.item.id))
    if (extra.length + list.length > 25) {
      notify('Choose up to 25 items at a time.')
      return
    }
    change([
      ...list,
      ...extra.map(({ scan, item }) => ({
        scan,
        node: item.id,
        path: item.path,
        drive: 'Selected',
        allocated: item.allocated,
        logical: item.logical,
        files: item.files,
        kind: item.kind,
      })),
    ])
  }
  return (
    <>
      <div className="insight-controls">
        <h2 className="wrap-path">{p.name}</h2>
        <span className="plan-state">
          {statusText[p.status]} · v{p.rev}
        </span>
        <div className="grow" />
        {mutable && !editing && (
          <button
            className="link"
            disabled={!!progress}
            onClick={() => {
              setPreview(undefined)
              edit(true)
            }}
          >
            Edit plan
          </button>
        )}
      </div>
      {stale && (
        <Note warn>
          This link points to an earlier revision. Check the current paths and action carefully.
        </Note>
      )}
      {!editing && (
        <>
          <div className="plan-heading">
            <ShieldCheck size={19} />
            <strong>{actions[p.action]}</strong>
          </div>
          <Note warn={p.action === 'archive_bin' || p.action === 'bin'}>{info[p.action]}</Note>
          {p.note && <p className="plan-note">{p.note}</p>}
          {p.action !== 'bin' && (
            <div className="wrap-path">
              Destination · {p.destination || 'Edit this draft to choose a folder.'}
            </div>
          )}
        </>
      )}
      <h3>{plural((editing ? list : p.items).length, 'source')}</h3>
      {(editing ? list : p.items).map((row) => {
        const current = preview?.items.find((r) => r.source === row.path)
        const reason = preview?.blocks.find((r) => r.path === row.path)?.reason
        return (
          <div className="review-item" key={row.scan + row.node}>
            <div className="space-copy">
              <strong className="wrap-path">{row.path}</strong>
              {current?.target && <small className="wrap-path">→ {current.target}</small>}
              {current?.warnings.map((w) => (
                <small className="warning-text" key={w}>
                  {w}
                </small>
              ))}
              {reason && <small className="warning-text">{reason}</small>}
              <small>
                {row.drive} · {plural(row.files, 'file')} · {fmt(row.allocated, prefs.units)} allocated
              </small>
            </div>
            {editing ? (
              <IconButton label={'Remove ' + row.path} onClick={() => change(list.filter((r) => r !== row))}>
                <X />
              </IconButton>
            ) : (
              <button
                className="link"
                onClick={async () => {
                  try {
                    const { item } = await call('get_item', { scan: row.scan, node: row.node })
                    focus(row.scan, item.kind === 0 ? item.id : item.parent)
                    if (item.kind !== 0) select({ scan: row.scan, item }, true)
                  } catch (e) {
                    report(e)
                  }
                }}
              >
                View in scan
              </button>
            )}
          </div>
        )
      })}
      {editing ? (
        <>
          {basket.length > 0 && (
            <button className="button outline" onClick={add}>
              <Plus />
              Add current selection
            </button>
          )}
          <Editor
            initial={p}
            list={list}
            onSaved={(saved) => {
              edit(false)
              clearItems()
              void refresh()
              go({ page: 'recovery', plan: saved.id }, true)
            }}
          >
            <button
              className="link"
              onClick={() => {
                edit(false)
                change(p.items)
              }}
            >
              Discard edits
            </button>
          </Editor>
        </>
      ) : (
        mutable && (
          <>
            {preview && (
              <>
                <Stats
                  items={[
                    ['Private estimate', fmt(preview.privateBytes, prefs.units)],
                    ['Shared or unknown', fmt(preview.unknownBytes, prefs.units)],
                    ['Logical size', fmt(preview.logical, prefs.units)],
                  ]}
                />
                <Note warn={!preview.allowed}>
                  {preview.allowed
                    ? 'Checks passed at ' +
                      when(preview.at) +
                      '. Review the exact action and every path above. A separate macOS confirmation expires in five minutes.'
                    : preview.blocks.map((v) => v.path + ' · ' + v.reason).join(' / ')}
                </Note>
              </>
            )}
            {!progress && (
              <div className="insight-controls">
                <button className="link" onClick={() => void op('cancel')}>
                  Cancel plan
                </button>
                <div className="grow" />
                <button
                  className={'button ' + (preview?.token ? 'outline' : 'primary')}
                  disabled={p.action !== 'bin' && !p.destination}
                  onClick={() => void op('previewPlan')}
                >
                  <ListChecks />
                  {preview ? 'Check again' : 'Preview plan'}
                </button>
                {preview?.token && preview.rev === p.rev && (
                  <button className="button primary" onClick={() => void op('confirmPlan')}>
                    <LockKeyhole />
                    Review & confirm…
                  </button>
                )}
              </div>
            )}
          </>
        )
      )}
      {progress && <SpinnerLine text={progress} />}
      {error && <Note warn>{error}</Note>}
      {p.receipt && <ReceiptPanel p={p} />}
      {canUndo && !progress && (
        <button className="button outline" onClick={() => void op('restorePlan')}>
          <Undo2 />
          Restore originals…
        </button>
      )}
    </>
  )
}
export function Recovery() {
  const { plans, route, go, basket } = useApp()
  const id = route.plan,
    latest = plans.find((p) => p.id === id)
  const query = useAsync(() => call('get_cleanup_plan', { id }), [id, latest?.rev].join(), !!id)
  const current = query.data
  return (
    <div className="analysis-panel recovery">
      <div className="summary heading-line">
        <h1>Recovery</h1>
        <div className="grow" />
        <span className="safety-label">
          <LockKeyhole size={14} />
          Desktop approval required
        </span>
      </div>
      <div className="recovery-layout">
        <aside role="navigation" className="plan-list" aria-label="Recovery plans">
          <button className={!id ? 'active' : ''} onClick={() => go({ page: 'recovery' })}>
            <Plus size={16} />
            <span className="space-copy">
              <strong>Selection</strong>
              <small>{plural(basket.length, 'item')}</small>
            </span>
            <ChevronRight size={14} />
          </button>
          <h3>Plans & receipts</h3>
          {!plans.length && <p className="subtle">Saved drafts and MCP requests appear here.</p>}
          {plans.map((p) => (
            <button
              className={id === p.id ? 'active' : ''}
              key={p.id}
              onClick={() => go({ page: 'recovery', plan: p.id })}
            >
              {p.status === 'completed' || p.status === 'restored' ? (
                <CheckCircle2 size={15} />
              ) : (
                <Archive size={15} />
              )}
              <span className="space-copy">
                <strong className="clip">{p.name}</strong>
                <small>
                  {statusText[p.status]} · {plural(p.count, 'item')}
                </small>
                <small>{when(p.modified)}</small>
              </span>
            </button>
          ))}
        </aside>
        <div className="insight-scroll">
          {!id ? (
            <Selection />
          ) : query.error ? (
            <ErrorBox error={query.error} />
          ) : current ? (
            <ReviewPlan p={current} key={current.id + current.rev} />
          ) : (
            <SpinnerLine />
          )}
        </div>
      </div>
    </div>
  )
}

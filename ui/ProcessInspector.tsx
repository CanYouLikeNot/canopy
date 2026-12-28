import { useState } from 'react'
import {
  ArrowUpRight,
  ChevronRight,
  Copy,
  ShieldCheck,
  OctagonX,
  Square,
  X,
  CircleAlert,
  CheckCircle2,
} from 'lucide-react'
import { useApp, call, local, useAsync, num, duration, stamp, errorText } from './model'
import { IconButton } from './parts'
import { bytes, delta, percent, rate, ProcessGlyph, Trace } from './ResourceCards'
import { processFamily, type Frame, type ResourceProcess } from '../core/resources'
import type { Series } from './resourceFeed'

type Props = {
  identity: string
  frame: Frame
  series: Series
  pick: (p: ResourceProcess) => void
  close: () => void
  icon?: string
  refresh: () => void
  paused: boolean
  stale: boolean
}
type StopResult = { sent: boolean; outcome: 'cancelled' | 'exited' | 'running' | 'unconfirmed' }
export function ProcessInspector({
  identity,
  frame,
  series,
  pick,
  close,
  icon,
  refresh,
  paused,
  stale,
}: Props) {
  const { copy, notify, route } = useApp()
  const p = frame.processes.find((r) => r.identity === identity)
  const detail = useAsync(
    () => call('get_process', { pid: p!.pid, identity, include_path: true }),
    identity,
    !!p,
    0,
  )
  const [sending, send] = useState(false)
  const [tree, showTree] = useState(false)
  const [limit, more] = useState(45)
  const [result, setResult] = useState<{ message: string; error: boolean }>()
  const suggested = route.processIdentity === identity && route.suggestion
  async function request(mode: 'terminate' | 'kill') {
    if (sending || !p || p.protectedReason || paused || stale) return
    send(true)
    setResult(undefined)
    try {
      const answer: StopResult = await local('reviewProcessStop', { identity, mode })
      if (!answer.sent) {
        notify('Cancelled · No signal sent')
        return
      }
      const signal = mode === 'terminate' ? 'SIGTERM' : 'SIGKILL'
      const text =
        answer.outcome === 'exited'
          ? 'The selected process exited.'
          : answer.outcome === 'running'
            ? 'The process was still running after the request.'
            : 'Exit could not be confirmed.'
      const message = signal + ' sent to PID ' + p.pid + '. ' + text
      setResult({ message, error: answer.outcome !== 'exited' })
      notify(message)
    } catch (e) {
      setResult({ message: errorText(e), error: true })
    } finally {
      send(false)
      refresh()
    }
  }
  const status = result && (
    <div role="status" className={'stop-result ' + (result.error ? 'warning' : '')}>
      {result.error ? <CircleAlert size={15} /> : <CheckCircle2 size={15} />}
      <span>{result.message}</span>
    </div>
  )
  const title = (
    <div className="process-title">
      <h2>Process details</h2>
      <span className="grow" />
      <IconButton label="Close process details" onClick={close} disabled={sending}>
        <X />
      </IconButton>
    </div>
  )
  if (!p)
    return (
      <aside className="process-detail" aria-label="Process details">
        {title}
        <div className="process-scroll">
          {status}
          <h3>Process no longer visible</h3>
          <p>
            PID {identity.split('-')[0]} has exited or changed identity. Select a current row to inspect it. A
            restarted service will appear as a new process.
          </p>
          <button className="button outline" onClick={close}>
            Back to the list
          </button>
        </div>
      </aside>
    )
  const family = processFamily(frame.processes, p)
  const parent = family.ancestors[0]
  const host = frame.processes.find((r) => r.pid === p.hostPid)
  const path = detail.data?.executable
  const vm =
    frame.selectedMemory?.identity === identity
      ? frame.selectedMemory
      : detail.data && frame.at <= detail.data.at
        ? detail.data.memoryDetails
        : null
  const values = series.processes.get(p.identity) || []
  const first = values.length ? series.points.at(-values.length)?.at : undefined
  const related = (r: ResourceProcess, label?: string) => (
    <button
      className="process-link"
      key={r.identity}
      onClick={() => pick(r)}
      title={'Inspect ' + r.name + ' · PID ' + r.pid}
    >
      {label && <span>{label}</span>}
      <b className="clip">{r.name}</b>
      <span>{r.pid}</span>
      <ChevronRight size={13} />
    </button>
  )
  return (
    <aside className="process-detail" aria-label="Process details">
      {title}
      <div className="process-scroll">
        <div className="process-id">
          <ProcessGlyph row={p} src={icon} />
          <div>
            <h2 title={p.name}>{p.name}</h2>
            <span>
              PID {p.pid} · {p.mine ? 'My account' : p.uid === 0 ? 'System' : 'UID ' + p.uid}
            </span>
          </div>
          <IconButton label="Copy PID" onClick={() => copy(String(p.pid))}>
            <Copy />
          </IconButton>
        </div>
        {p.group !== p.name && (
          <p className="process-host">
            {p.group} · {p.hostPid ? 'Host attribution' : 'App group'}
          </p>
        )}
        {detail.data?.service && (
          <div className="service-name">
            <span>Service label</span>
            <code>{detail.data.service}</code>
          </div>
        )}
        {suggested && !result && (
          <div className="stop-suggestion" role="status">
            <CircleAlert size={15} />
            {'Review requested · ' +
              (suggested === 'kill' ? 'Force Kill' : 'Terminate') +
              '. No signal sent.'}
          </div>
        )}
        {status}
        <div className="segmented detail-tabs">
          <button className={!tree ? 'active' : ''} aria-pressed={!tree} onClick={() => showTree(false)}>
            Details
          </button>
          <button className={tree ? 'active' : ''} aria-pressed={tree} onClick={() => showTree(true)}>
            Process tree
          </button>
        </div>
        {tree ? (
          <div className="family-tree">
            {family.ancestors.length > 0 && (
              <>
                <h3>Parent chain</h3>
                {[...family.ancestors].reverse().map((r, i) => (
                  <div className="family-parent" key={r.identity} style={{ paddingLeft: Math.min(i, 4) * 9 }}>
                    {related(r)}
                  </div>
                ))}
              </>
            )}
            <h3>Selected branch</h3>
            <p>
              {bytes(family.memory)} ·{' '}
              {family.entries.length === 1 ? 'One process' : num(family.entries.length) + ' processes'}
              {family.limited ? ' · ' + num(family.limited) + ' limited' : ''}
            </p>
            <div className="branch-list">
              {family.entries.slice(0, limit).map(({ process: r, depth }) => (
                <button
                  key={r.identity}
                  className={'process-link' + (!depth ? ' current' : '')}
                  aria-current={!depth ? 'true' : undefined}
                  style={{ paddingLeft: Math.min(5, depth) * 10 + 4 }}
                  disabled={!depth}
                  title={r.name + ' · PID ' + r.pid + ' · ' + bytes(r.memory)}
                  onClick={() => pick(r)}
                >
                  {depth > 0 && <span className="family-stem" />}
                  <b className="clip">{r.name}</b>
                  <span>{r.pid}</span>
                  <span>{bytes(r.memory)}</span>
                </button>
              ))}
            </div>
            {family.entries.length > limit && (
              <button className="text-action" onClick={() => more((n) => n + 45)}>
                Show more
              </button>
            )}
            <p>
              The branch total includes the selected process and its descendants. A stop request only targets
              the selected PID.
            </p>
          </div>
        ) : (
          <>
            {p.memory !== null && (
              <div className="detail-chart">
                <span>Memory footprint</span>
                <div>
                  <strong>{bytes(p.memory, 2)}</strong>
                  <span title="Change since baseline" className={(p.change ?? 0) > 0 ? 'rising' : 'falling'}>
                    {delta(p.change)}
                  </span>
                </div>
                <Trace values={values} label="Recent memory footprint" />
                <div className="process-axis">
                  <span>
                    {first && first !== frame.at ? duration(frame.at - first) + ' ago' : 'First reading'}
                  </span>
                  <span>{paused ? 'Paused' : 'Latest'}</span>
                </div>
              </div>
            )}
            <dl className="process-facts">
              <div>
                <dt>Resident RAM</dt>
                <dd>{bytes(p.resident ?? detail.data?.supplementaryResident ?? null)}</dd>
              </div>
              <div>
                <dt>Peak footprint</dt>
                <dd>{bytes(p.peak)}</dd>
              </div>
              {vm && (
                <>
                  <div>
                    <dt>Compressed</dt>
                    <dd>{bytes(vm.compressed)}</dd>
                  </div>
                  <div>
                    <dt>Peak resident</dt>
                    <dd>{bytes(vm.residentPeak)}</dd>
                  </div>
                  {vm.graphics !== undefined && vm.graphics >= 0 && (
                    <div>
                      <dt>Graphics charge</dt>
                      <dd>{bytes(vm.graphics)}</dd>
                    </div>
                  )}
                  <div>
                    <dt>Reusable</dt>
                    <dd>{bytes(vm.reusable)}</dd>
                  </div>
                  {!!vm.media && vm.media > 0 && (
                    <div>
                      <dt>Media charge</dt>
                      <dd>{bytes(vm.media)}</dd>
                    </div>
                  )}
                  {!!vm.neural && vm.neural > 0 && (
                    <div>
                      <dt>Neural charge</dt>
                      <dd>{bytes(vm.neural)}</dd>
                    </div>
                  )}
                </>
              )}
              <div>
                <dt>CPU</dt>
                <dd>{percent(p.cpu)}</dd>
              </div>
              <div>
                <dt>Threads</dt>
                <dd>{p.threads === null ? '—' : num(p.threads)}</dd>
              </div>
              <div>
                <dt>Reading</dt>
                <dd>{rate(p.readRate)}</dd>
              </div>
              <div>
                <dt>Writing</dt>
                <dd>{rate(p.writeRate)}</dd>
              </div>
              <div>
                <dt>Read since launch</dt>
                <dd>{bytes(p.readBytes)}</dd>
              </div>
              <div>
                <dt>Written since launch</dt>
                <dd>{bytes(p.writtenBytes)}</dd>
              </div>
              <div>
                <dt>Runtime</dt>
                <dd>{duration(frame.at - p.started)}</dd>
              </div>
              <div>
                <dt>CPU time</dt>
                <dd>{p.cpuTimeMs === null ? '—' : duration(p.cpuTimeMs)}</dd>
              </div>
              <div>
                <dt>Started</dt>
                <dd>{stamp(p.started)}</dd>
              </div>
              <div>
                <dt>State</dt>
                <dd>{p.state}</dd>
              </div>
            </dl>
            {vm && (
              <p className="vm-note">
                Memory categories overlap. Graphics and media are amounts charged by macOS.
              </p>
            )}
            {p.memory === null && (
              <p>
                macOS limits the counters for this process. Any available resident reading was checked when
                you opened these details.
              </p>
            )}
            {detail.error && <p className="detail-warning">{detail.error}</p>}
            {path && (
              <div className="process-path">
                <div>
                  <b>Executable</b>
                  <IconButton label="Copy executable path" onClick={() => copy(path)}>
                    <Copy />
                  </IconButton>
                </div>
                <code dir="auto">{path}</code>
              </div>
            )}
            {(parent || host || family.entries.length > 1) && (
              <div className="process-relations">
                {parent && related(parent, 'Parent')}
                {host && host !== parent && related(host, 'Host')}
                {family.entries.length > 1 && (
                  <button
                    className="text-action"
                    onClick={(e) => {
                      e.currentTarget.closest('.process-scroll')?.scrollTo(0, 0)
                      showTree(true)
                    }}
                  >
                    <ArrowUpRight size={14} />
                    View branch · {num(family.entries.length)} processes · {bytes(family.memory)}
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
      <div className="process-actions">
        {p.protectedReason ? (
          <p>
            <ShieldCheck size={16} />
            {p.protectedReason}
          </p>
        ) : (
          <>
            <p>
              {paused || stale
                ? 'Resume live readings to review this process.'
                : 'Only this PID will be targeted. Unsaved work could be lost. A service may restart.'}
            </p>
            <div>
              <button
                className="button outline"
                disabled={paused || stale || sending}
                onClick={() => request('terminate')}
                title="Ask the process to exit with SIGTERM"
              >
                <Square size={13} />
                Terminate…
              </button>
              <button
                className="button outline destructive"
                disabled={paused || stale || sending}
                onClick={() => request('kill')}
                title="Force an immediate exit with SIGKILL"
              >
                <OctagonX size={14} />
                Force Kill…
              </button>
            </div>
          </>
        )}
      </div>
    </aside>
  )
}

import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Activity,
  ChevronDown,
  Info,
  Layers,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  TrendingUp,
  X,
  List,
} from 'lucide-react'
import { num, useApp } from './model'
import { IconButton, SpinnerLine } from './parts'
import { compareResources, matchesProcess, type ResourceProcess, type ResourceSort } from '../core/resources'
import { ResourceCards, ResourceGuide, clockTime } from './ResourceCards'
import { useResourceFeed } from './resourceFeed'
import { ProcessInspector } from './ProcessInspector'
import { ResourceTable, type Line } from './ResourceTable'

export function ResourceMonitor() {
  const { prefs, set, route } = useApp()
  const [tools, toolbar] = useState<HTMLElement | null>(null)
  const [guide, explain] = useState(false)
  const [search, find] = useState('')
  const [scope, filter] = useState('all')
  const [growing, growth] = useState(false)
  const [open, expand] = useState<Set<string>>(new Set())
  const [grouped, group] = useState(!route.processIdentity)
  const [sort, order] = useState<ResourceSort>('memory')
  const [ascending, direction] = useState(false)
  const [selected, select] = useState(route.processIdentity)
  const [target, focus] = useState(route.processIdentity)
  const [icon, showIcon] = useState<string>()
  const [revision, rerender] = useState(0)
  const interval = [1, 2, 5, 10].includes(prefs.sampleEvery) ? prefs.sampleEvery : 0
  const feed = useResourceFeed(interval * 1000, selected)
  const { frame, paused, error, busy, series } = feed
  const groups = useMemo(() => new Map(frame?.groups.map((g) => [g.groupId, g])), [frame])
  const current = frame?.processes.find((p) => p.identity === selected)
  function resetScroll() {
    rerender((x) => x + 1)
    focus(undefined)
  }
  function changeOrder(col: ResourceSort, toggle = false) {
    if (col === 'pid') group(false)
    direction(toggle && col === sort ? !ascending : col === 'name' || col === 'pid')
    order(col)
    resetScroll()
  }
  function clear() {
    find('')
    filter('all')
    growth(false)
    resetScroll()
  }
  function locate(key?: string) {
    clear()
    if (key) group(false)
    select(key)
    focus(key)
  }
  function pick(p: ResourceProcess) {
    select(p.identity)
    focus(undefined)
  }
  useLayoutEffect(() => {
    toolbar(document.getElementById('monitor-tools'))
  }, [])
  useEffect(() => {
    const help = () => explain(true)
    const openTarget = (e: Event) => {
      locate((e as CustomEvent).detail)
      feed.refresh()
    }
    window.addEventListener('canopy-resource-help', help)
    window.addEventListener('canopy-resource-focus', openTarget)
    return () => {
      window.removeEventListener('canopy-resource-help', help)
      window.removeEventListener('canopy-resource-focus', openTarget)
    }
  }, [])
  useEffect(() => {
    const close = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return
      if (e.target === document.getElementById('process-search') && search) {
        find('')
        resetScroll()
      } else {
        select(undefined)
        focus(undefined)
      }
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [search])
  const lines = useMemo(() => {
    if (!frame) return []
    const text = search.trim()
    const keep = (p: ResourceProcess) => scope === 'all' || (scope === 'mine' ? p.mine : p.kind === scope)
    const compare = compareResources(sort, ascending)
    const out: Line[] = []
    if (!grouped || text) {
      for (const p of frame.processes
        .filter((p) => keep(p) && matchesProcess(p, text) && (!growing || (p.change ?? 0) > 0))
        .sort(compare))
        out.push({ key: p.identity, row: p })
    } else {
      for (const g of frame.groups
        .filter((g) => keep(g.members[0]) && (!growing || (g.change ?? 0) > 0))
        .sort(compare)) {
        if (g.members.length === 1) {
          const p = g.members[0]
          out.push({ key: p.identity, row: p })
        } else {
          out.push({ key: g.groupId, row: g })
          if (open.has(g.groupId))
            for (const p of [...g.members].sort(compare)) out.push({ key: p.identity, row: p, child: true })
        }
      }
    }
    return out
  }, [frame, grouped, search, scope, growing, ascending, sort, open])
  const controls =
    tools &&
    createPortal(
      <>
        <span className={'monitor-state ' + (paused || error ? 'stopped' : '')}>
          <i />
          {error ? 'Stale' : paused ? 'Paused' : 'Live'}
        </span>
        <label className="monitor-select">
          <select
            aria-label="Sampling interval"
            title="Auto updates every two seconds, or every five when memory pressure or CPU use is high."
            value={interval}
            onChange={(e) => set({ sampleEvery: Number(e.target.value) })}
          >
            <option value={0}>{interval ? 'Auto' : 'Auto · ' + feed.automaticSeconds + 's'}</option>
            {[1, 2, 5, 10].map((n) => (
              <option key={n} value={n}>
                Every {n}s
              </option>
            ))}
          </select>
          <ChevronDown size={12} />
        </label>
        <button
          className={'button ' + (paused ? 'primary' : 'outline')}
          onClick={feed.toggle}
          aria-label={paused ? 'Resume readings' : 'Pause readings'}
        >
          {paused ? <Play /> : <Pause />}
          {paused ? 'Resume' : 'Pause'}
        </button>
        <IconButton label="Refresh readings" onClick={feed.refresh} disabled={busy}>
          <RefreshCw className={busy ? 'spin' : ''} />
        </IconButton>
        <span className="divider" />
        <IconButton label="About resource readings" onClick={() => explain(true)} disabled={!frame}>
          <Info />
        </IconButton>
      </>,
      tools,
    )
  if (!frame)
    return (
      <>
        {controls}
        {error ? (
          <div className="process-empty">
            <b>{error}</b>
            <button className="button" onClick={feed.refresh}>
              Retry
            </button>
          </div>
        ) : (
          <SpinnerLine text="Reading live memory and CPU…" />
        )}
      </>
    )
  return (
    <div className="resources" data-reading={frame.at} data-paused={paused}>
      {controls}
      <div className="resource-overview">
        <div className="resource-heading">
          <h1>Memory &amp; activity</h1>
          <span className="subtle">{num(frame.coverage.listed)} processes</span>
          <div className="grow" />
          <span className="baseline-time">Baseline {clockTime(frame.baselineAt || frame.at)}</span>
          <button
            className="reset-baseline"
            title="Measure memory changes from a fresh reading"
            onClick={feed.baseline}
            disabled={busy}
          >
            <RotateCcw size={13} />
            Reset baseline
          </button>
        </div>
        <ResourceCards frame={frame} series={series} explain={() => explain(true)} order={changeOrder} />
      </div>
      {error && (
        <div role="alert" className="resource-error">
          {error} Showing the last successful reading.{' '}
          <button className="text-action" onClick={feed.refresh}>
            Retry
          </button>
        </div>
      )}
      <div className="process-tools">
        <div className="segmented" aria-label="Table view">
          <button
            className={grouped && !search.trim() ? 'active' : ''}
            aria-pressed={grouped && !search.trim()}
            onClick={() => {
              if (sort === 'pid') changeOrder('memory')
              group(true)
              find('')
              resetScroll()
            }}
          >
            <Layers />
            By app
          </button>
          <button
            className={!grouped || search.trim() ? 'active' : ''}
            aria-pressed={!grouped || !!search.trim()}
            onClick={() => {
              group(false)
              resetScroll()
            }}
          >
            <List />
            Processes
          </button>
        </div>
        <label className="monitor-select scope">
          <select
            aria-label="Process filter"
            value={scope}
            onChange={(e) => {
              filter(e.target.value)
              resetScroll()
            }}
          >
            <option value="all">All processes</option>
            <option value="mine">My processes</option>
            <option value="application">Applications</option>
            <option value="service">Services</option>
            <option value="system">System &amp; others</option>
          </select>
          <ChevronDown size={13} />
        </label>
        <button
          className={'filter-chip growing ' + (growing ? 'on' : '')}
          aria-pressed={growing}
          title="Only show memory increases since the baseline"
          onClick={() => {
            growth(!growing)
            if (!growing) changeOrder('change')
            resetScroll()
          }}
        >
          <TrendingUp size={14} /> <span>Growing</span>
        </button>
        <div className="grow" />
        <button
          className="compact-reset"
          title="Reset baseline"
          aria-label="Reset baseline"
          onClick={feed.baseline}
          disabled={busy}
        >
          <RotateCcw size={14} />
        </button>
        <div className="process-search">
          <Search size={14} />
          <input
            aria-label="Search by app, process or PID"
            id="process-search"
            type="text"
            placeholder="App, process or PID"
            spellCheck={false}
            value={search}
            onChange={(e) => {
              find(e.target.value)
              resetScroll()
            }}
          />
          {search ? (
            <IconButton
              label="Clear process search"
              onClick={() => {
                find('')
                resetScroll()
              }}
            >
              <X size={14} />
            </IconButton>
          ) : (
            <kbd>⌘ F</kbd>
          )}
        </div>
      </div>
      <div className="process-split">
        <ResourceTable
          lines={lines}
          groups={groups}
          selected={current}
          selectedKey={selected}
          onIcon={showIcon}
          expanded={open}
          sort={sort}
          direction={ascending}
          onSort={(col) => changeOrder(col, true)}
          focusKey={target}
          revision={revision}
          expand={(id) =>
            expand((prev) => {
              const next = new Set(prev)
              if (!next.delete(id)) next.add(id)
              return next
            })
          }
          pick={pick}
          onClear={clear}
        />
        {selected && (
          <ProcessInspector
            key={selected}
            identity={selected}
            icon={icon}
            frame={frame}
            series={series}
            pick={(r) => locate(r.identity)}
            close={() => {
              select(undefined)
              focus(undefined)
            }}
            paused={paused}
            stale={!!error}
            refresh={feed.refresh}
          />
        )}
      </div>
      <footer className="process-footer">
        <Activity size={13} />
        <span>
          {paused ? 'Paused at' : 'Updated'} {clockTime(frame.at)}
        </span>
        <span className="divider" />
        <span className="clip" title="Rows include expanded children. Group totals already include them.">
          {num(lines.length)} rows · {num(frame.coverage.limited)} processes with limited data
        </span>
        <div className="grow" />
        <span className="memory-hint">Footprints can include swap</span>
        <button onClick={() => explain(true)}>
          <Info size={13} />
          How to read this
        </button>
      </footer>
      {guide && <ResourceGuide frame={frame} close={() => explain(false)} />}
    </div>
  )
}

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ArrowDown, ArrowUp, ChevronRight, LockKeyhole, SearchX } from 'lucide-react'
import { local, num } from './model'
import { bytes, delta, percent, ProcessGlyph, clockTime } from './ResourceCards'
import type { ResourceProcess, ResourceGroup, ResourceRecord, ResourceSort } from '../core/resources'
type Column = [ResourceSort, string, string]
const columns: Column[] = [
  ['name', 'Process', 'App, service or process name'],
  ['memory', 'Memory', 'macOS physical footprint including compressed and swapped charges'],
  [
    'change',
    'Change',
    'Difference in footprint since the baseline. A dash means the comparison is unavailable.',
  ],
  ['resident', 'Resident', 'Pages currently resident in RAM, including shared pages'],
  ['cpu', 'CPU', 'Percent of a single logical core'],
  ['threads', 'Threads', 'Current number of threads'],
  ['readRate', 'Read/s', 'Measured disk reads per second'],
  ['writeRate', 'Write/s', 'Measured disk writes per second'],
  ['pid', 'PID', 'Individual process identifier'],
]
export type Line = { key: string; row: ResourceRecord; child?: boolean }
function origin(row: ResourceRecord, child: boolean) {
  if ('members' in row) {
    if (row.kind !== 'service' || row.members.length < 3) return ''
    const parents = new Map<string, number>()
    for (const item of row.members)
      if (item.parentName && item.parent > 1)
        parents.set(item.parentName, (parents.get(item.parentName) || 0) + 1)
    const top = [...parents].sort((a, b) => b[1] - a[1])[0]
    return top && top[1] >= 2 ? top[1] + ' started by ' + top[0] : ''
  }
  if (!child && row.parent <= 1) return ''
  const parent = row.parentName && row.parent > 1 ? row.parentName + ' (' + row.parent + ')' : ''
  return (parent ? parent + ' · ' : '') + 'Started ' + clockTime(row.started)
}
const height = 39
function main(g: ResourceGroup, cache: Map<string, string>) {
  // One bundle can have several command-line instances as well as a
  // registered Mac app. Reuse a live icon when a newer helper starts.
  const existing = g.members.find((p) => cache.get(p.identity))
  if (existing) return existing
  const candidates = g.members.filter((p) => p.name === g.name)
  if (!candidates.length) return g.members.find((p) => p.parent === 1 && !p.hostPid) || g.members[0]
  return candidates.slice(0, 6).find((p) => !cache.has(p.identity)) || candidates[0]
}
// Load small icons for visible apps only. Cache negative replies too so a
// command-line process never causes a steady stream of Launch Services calls.
function useIcons(rows: Line[], byId: Map<string, ResourceGroup>, selected?: ResourceProcess) {
  const cache = useRef(new Map<string, string>())
  const [, changed] = useState(0)
  const visible = new Map<string, ResourceProcess>()
  for (const row of [...rows.map((r) => r.row), ...(selected ? [selected] : [])]) {
    if (row.kind === 'application' && !visible.has(row.groupId)) {
      const group = byId.get(row.groupId)
      if (group) visible.set(group.groupId, main(group, cache.current))
    }
  }
  const requests = Array.from(visible.values())
    .filter((p) => p.pid > 1 && !cache.current.has(p.identity))
    .slice(0, 32)
  const ids = requests.map((r) => r.identity).join('/')
  useEffect(() => {
    if (!requests.length) return
    let cancelled = false
    void local(
      'resourceIcons',
      requests.map((p) => p.pid),
    )
      .then((values: Record<string, string>) => {
        if (cancelled) return
        const memo = cache.current
        for (const r of requests) {
          const image = values[String(r.pid)]
          memo.set(r.identity, image?.startsWith('data:image/png;base64,') ? image : '')
        }
        // Keep enough room for all candidates currently on screen. A
        // very tall window must not cause repeated evictions and retries.
        const capacity = Math.max(144, visible.size * 6)
        while (memo.size > capacity) memo.delete(memo.keys().next().value!)
        changed((c) => c + 1)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [ids])
  return (row: ResourceRecord) => cache.current.get(visible.get(row.groupId)?.identity || '') || undefined
}
type Props = {
  lines: Line[]
  groups: Map<string, ResourceGroup>
  selected?: ResourceProcess
  selectedKey?: string
  onIcon: (value: string | undefined) => void
  expanded: Set<string>
  direction: boolean
  sort: ResourceSort
  focusKey?: string
  revision: number
  onSort: (column: ResourceSort) => void
  expand: (id: string) => void
  pick: (p: ResourceProcess) => void
  onClear: () => void
}
export function ResourceTable({
  lines,
  groups,
  selected,
  selectedKey,
  onIcon,
  expanded,
  direction,
  sort,
  focusKey,
  revision,
  onSort,
  expand,
  pick,
  onClear,
}: Props) {
  const scroll = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState(0)
  const [rows, setRows] = useState(24)
  const [active, setActive] = useState<string>()
  const [focused, focus] = useState(false)
  const [filterRevision, setFilterRevision] = useState(revision)
  if (revision !== filterRevision) {
    setFilterRevision(revision)
    setPosition(0)
    setActive(undefined)
  }
  useLayoutEffect(() => {
    const node = scroll.current!
    const observer = new ResizeObserver(() => {
      setRows(Math.ceil(node.clientHeight / height) + 1)
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  function show(i: number, force = false) {
    const node = scroll.current
    if (!node || i < 0) return
    const top = i * height
    if (force || top < node.scrollTop) node.scrollTop = top
    else if (top + height > node.scrollTop + node.clientHeight - 33)
      node.scrollTop = top + height + 33 - node.clientHeight
    setPosition(node.scrollTop)
  }
  useLayoutEffect(() => {
    show(0, true)
  }, [revision])
  const index = lines.findIndex((r) => r.key === active)
  const focusedIndex = lines.findIndex((r) => r.key === focusKey)
  useLayoutEffect(() => {
    if (focusKey && focusedIndex >= 0) {
      show(focusedIndex)
      setActive(focusKey)
    }
  }, [focusKey, revision, focusedIndex >= 0])
  const start = Math.max(0, Math.min(Math.floor(position / height) - 5, lines.length - rows))
  const display = lines.slice(start, start + rows + 10)
  const image = useIcons(display, groups, selected)
  const selectedIcon = selected && image(selected)
  useEffect(() => {
    onIcon(selectedIcon)
  }, [selectedIcon, onIcon])
  const largest = lines.reduce((n, line) => Math.max(n, line.row.memory ?? 0), 1)
  function choose(line: Line) {
    const { row } = line
    setActive(line.key)
    if ('members' in row) expand(row.groupId)
    else pick(row)
  }
  function navigate(e: KeyboardEvent) {
    if (!lines.length) return
    let next = index
    switch (e.key) {
      case 'ArrowDown':
        next = index + 1
        break
      case 'ArrowUp':
        next = index - 1
        break
      case 'PageDown':
        next = index + Math.max(1, rows - 3)
        break
      case 'PageUp':
        next = index - Math.max(1, rows - 3)
        break
      case 'Home':
        next = 0
        break
      case 'End':
        next = lines.length - 1
        break
      case 'ArrowLeft':
      case 'ArrowRight': {
        const line = lines[index]
        if (!line) return
        if (line.child && e.key === 'ArrowLeft') next = lines.findIndex((r) => r.key === line.row.groupId)
        else if ('members' in line.row && expanded.has(line.key) !== (e.key === 'ArrowRight'))
          expand(line.key)
        else if ('members' in line.row && e.key === 'ArrowRight') next++
        else return
        break
      }
      case 'Enter':
      case ' ':
        if (index >= 0) choose(lines[index])
        e.preventDefault()
        return
      default:
        return
    }
    e.preventDefault()
    next = Math.max(0, Math.min(lines.length - 1, next))
    setActive(lines[next].key)
    show(next)
  }
  return (
    <div
      className="process-table"
      tabIndex={0}
      ref={scroll}
      onScroll={(e) => setPosition(e.currentTarget.scrollTop)}
      onKeyDown={navigate}
      onFocus={(e) => {
        if (e.target === e.currentTarget) {
          focus(true)
          if (index < 0) setActive(lines[Math.min(lines.length - 1, Math.floor(position / height))]?.key)
        }
      }}
      onBlur={() => focus(false)}
      role="treegrid"
      aria-label="Resource use by process"
      aria-rowcount={lines.length + 1}
      aria-activedescendant={
        index >= start && index < start + display.length ? 'process-row-' + index : undefined
      }
    >
      <div className="process-head" role="row" aria-rowindex={1}>
        {columns.map(([k, title, description]) => (
          <button
            key={k}
            role="columnheader"
            data-order={k}
            data-field={k}
            title={description}
            aria-sort={sort === k ? (direction ? 'ascending' : 'descending') : 'none'}
            onClick={() => onSort(k)}
          >
            {title}
            {sort === k && (direction ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
          </button>
        ))}
      </div>
      {!lines.length ? (
        <div className="process-empty">
          <SearchX size={30} />
          <b>No matching processes</b>
          <button className="text-action" onClick={onClear}>
            Clear filters
          </button>
        </div>
      ) : (
        <div className="process-viewport" role="rowgroup" style={{ height: lines.length * height }}>
          {display.map((line, i) => {
            const { row, child, key } = line
            const group = 'members' in row
            const label = origin(
              row,
              !!child || (!group && (groups.get(row.groupId)?.members.length || 0) > 1),
            )
            const chosen = selectedKey === key
            const highlighted = active === key && focused
            const detail = group
              ? row.members.length + ' processes' + (row.limited ? ', ' + row.limited + ' limited' : '')
              : 'PID ' + row.pid
            return (
              <div
                key={key}
                style={{ top: (start + i) * height, height }}
                className={'process-row' + (child ? ' member' : '') + (highlighted ? ' focused' : '')}
                role="row"
                id={'process-row-' + (start + i)}
                aria-rowindex={start + i + 2}
                aria-level={child ? 2 : 1}
                aria-expanded={group ? expanded.has(key) : undefined}
                aria-selected={chosen}
                data-pid={group ? undefined : row.pid}
                data-group={group ? row.name : undefined}
                onMouseDown={(e) => {
                  if (e.button === 0) scroll.current?.focus({ preventScroll: true })
                }}
                onClick={() => choose(line)}
              >
                {columns.map(([k]) => {
                  if (k === 'name')
                    return (
                      <div
                        key={k}
                        role="gridcell"
                        data-field={k}
                        className="process-name"
                        title={[row.name, detail, label].filter(Boolean).join(' · ')}
                      >
                        <span className="resource-caret">{group && <ChevronRight size={14} />}</span>
                        <ProcessGlyph row={row} src={image(row)} />
                        <span className="process-text">
                          <b className="clip" dir="auto">
                            {row.name}
                          </b>
                          {label && <small className="clip">{label}</small>}
                        </span>
                        {group ? (
                          <span className="process-count">{num(row.members.length)}</span>
                        ) : row.protectedReason ? (
                          <LockKeyhole className="resource-lock" size={11} aria-label={row.protectedReason} />
                        ) : null}
                        {group && row.limited > 0 && (
                          <span
                            className="partial-count"
                            title={row.limited + ' processes have limited counters'}
                          >
                            ◌
                          </span>
                        )}
                      </div>
                    )
                  if (k === 'memory')
                    return (
                      <div
                        key={k}
                        role="gridcell"
                        data-field={k}
                        className="footprint"
                        title={row.memory === null ? 'Unavailable' : num(row.memory) + ' bytes'}
                      >
                        <div className="ram-rank">
                          <i
                            style={{
                              transform:
                                'scaleX(' + Math.round((100 * (row.memory ?? 0)) / largest) / 100 + ')',
                            }}
                          />
                        </div>
                        <b>{bytes(row.memory)}</b>
                      </div>
                    )
                  const value =
                    k === 'change'
                      ? delta(row.change)
                      : k === 'cpu'
                        ? percent(row.cpu)
                        : k === 'threads'
                          ? row.threads === null
                            ? '—'
                            : num(row.threads)
                          : k === 'pid'
                            ? group
                              ? '—'
                              : row.pid
                            : k === 'resident'
                              ? bytes(row.resident)
                              : bytes(row[k])
                  return (
                    <div
                      role="gridcell"
                      key={k}
                      data-field={k}
                      className={
                        value === '—'
                          ? 'unavailable'
                          : k === 'change' && row.change
                            ? row.change > 0
                              ? 'rising'
                              : 'falling'
                            : ''
                      }
                    >
                      {value}
                    </div>
                  )
                })}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

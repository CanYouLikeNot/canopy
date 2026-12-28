import { useId, type CSSProperties } from 'react'
import {
  Activity,
  AppWindow,
  ArrowDownLeft,
  ArrowUpRight,
  ChevronRight,
  Cpu,
  HardDrive,
  Layers,
  MemoryStick,
  Server,
  ShieldCheck,
  Terminal,
} from 'lucide-react'
import { fmt, pct, num } from './model'
import { Dialog } from './parts'
import type { Frame, Metric, ResourceRecord, ResourceSort } from '../core/resources'
import type { Series } from './resourceFeed'

export const bytes = (v: Metric, precision = 1) => (v === null ? '—' : fmt(v, 'binary', precision))
export const rate = (v: Metric) => (v === null ? '—' : v === 0 ? '0 B/s' : bytes(v) + '/s')
export const percent = (v: Metric) => (v === null ? '—' : pct(v))
export const delta = (v: Metric) => (v === null ? '—' : (v > 0 ? '+' : '') + bytes(v))
const timeFormatter = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})
export const clockTime = (ms: number) => timeFormatter.format(ms)
const palette = ['#4faad9', '#9674d8', '#31a389', '#da9150', '#628fd4', '#ce7396']
export function ProcessGlyph({ row, src }: { row: ResourceRecord; src?: string }) {
  if (src) return <img className="process-glyph" src={src} alt="" draggable={false} />
  const shade = row.name.split('').reduce((a, b) => a + b.charCodeAt(0), 0) % palette.length
  const Glyph =
    row.kind === 'application'
      ? AppWindow
      : row.kind === 'system'
        ? ShieldCheck
        : /node|python|sh$|ruby|^go|tsserver|java|codex/i.test(row.name)
          ? Terminal
          : Server
  return (
    <span className="process-glyph fallback" style={{ '--glyph': palette[shade] } as CSSProperties}>
      <Glyph size={15} />
    </span>
  )
}
export function Trace({
  values,
  limit,
  alternate,
  label,
}: {
  values: Metric[]
  limit?: number
  alternate?: Metric[]
  label: string
}) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '')
  const all = [...values, ...(alternate || [])].filter((v): v is number => v !== null)
  const high = Math.max(...all, 0)
  const low = Math.min(...all, high)
  const spread = Math.max(1, high - low)
  const min = limit || alternate ? 0 : Math.max(0, low - Math.max(spread * 0.15, high * 0.003))
  const max = limit || Math.max(min + 1, high + Math.max(spread * 0.15, high * 0.003))
  const draw = (data: Metric[], secondary = false) => {
    let path = '',
      first = 0,
      last = 0,
      y = 0,
      started = false,
      area = ''
    function close() {
      if (path) area += path + ' L' + last + ' 42 L' + first + ' 42 Z '
    }
    let stroke = ''
    data.forEach((n, i) => {
      if (n === null) {
        close()
        stroke += path + ' '
        path = ''
        started = false
        return
      }
      const x =
        Math.round(
          100 * (4 + (212 * (i + 1 - Math.max(4, data.length))) / Math.max(3, data.length - 1) + 212),
        ) / 100
      y = Math.round(10 * (36 - (31 * (n - min)) / Math.max(1, max - min))) / 10
      if (!started) first = x
      path += (started ? ' L' : 'M') + x + ' ' + y
      last = x
      started = true
    })
    close()
    stroke += path
    if (!stroke.trim()) return null
    return (
      <g className={secondary ? 'secondary-trace' : ''}>
        {!secondary && <path fill={'url(#wash' + id + ')'} d={area} />}
        <path
          className="trace-line"
          d={stroke}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
        {started && <circle cx={last} cy={y} r="2.5" fill="currentColor" />}
      </g>
    )
  }
  return (
    <svg
      className="resource-trace"
      viewBox="0 0 220 42"
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
    >
      <defs>
        <linearGradient id={'wash' + id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity=".28" />
          <stop offset="100%" stopColor="currentColor" stopOpacity=".015" />
        </linearGradient>
      </defs>
      <path
        d="M0 39H220 M0 21H220 M0 3H220"
        stroke="currentColor"
        strokeDasharray="2 4"
        opacity=".18"
        vectorEffect="non-scaling-stroke"
      />
      {draw(values)}
      {alternate && draw(alternate, true)}
    </svg>
  )
}
export function MemoryBar({ memory: m }: { memory: Frame['memory'] }) {
  const parts = [
    ['other', 'Apps & other', m.otherUsed, 0],
    ['wired', 'Wired', m.wired, m.otherUsed],
    ['compressed', 'Compressed', m.compressed, m.otherUsed + m.wired],
    ['available', 'Available', m.available, m.used],
  ] as const
  return (
    <>
      <div className="physical-bar" aria-label="Physical memory breakdown">
        {/* The segments overlap. Move their starting edges in roughly
            one-pixel steps so page changes do not animate the layout. */}
        {parts.map(([id, label, n, start]) => (
          <i
            key={id}
            className={'ram-' + id}
            title={label + ' · ' + bytes(n)}
            style={{ transform: 'translateX(' + Math.round((400 * start) / m.total) / 4 + '%)' }}
          />
        ))}
      </div>
      <div className="physical-labels">
        {parts.map(([id, label, n]) => (
          <span key={id} title={label + ' · ' + bytes(n)}>
            <i className={'ram-' + id} />
            <span>{label}</span>
            <b>{bytes(n)}</b>
          </span>
        ))}
      </div>
    </>
  )
}
export function ResourceCards({
  frame: f,
  series,
  explain,
  order,
}: {
  frame: Frame
  series: Series
  explain: () => void
  order: (key: ResourceSort) => void
}) {
  const m = f.memory
  const points = series.points
  const disk = f.disk
  const diskSort = (disk.readRate ?? 0) >= (disk.writeRate ?? 0) ? 'readRate' : 'writeRate'
  return (
    <div className="resource-cards">
      <button
        className="resource-card memory-card"
        title="Understand physical memory and memory pressure"
        onClick={explain}
      >
        <span className="resource-card-label">
          <MemoryStick /> Physical memory <span className="grow" />
          <span className={'pressure ' + m.pressure}>
            <i />
            {m.pressure === 'normal'
              ? 'Normal'
              : m.pressure === 'warning'
                ? 'Elevated'
                : m.pressure === 'critical'
                  ? 'Critical'
                  : 'Unknown'}{' '}
            pressure
          </span>
        </span>
        <strong className="resource-stat">
          {bytes(m.used)}
          <small>of {bytes(m.total)} in use</small>
        </strong>
        <MemoryBar memory={m} />
      </button>
      <button
        className="resource-card cpu-card"
        onClick={() => order('cpu')}
        title="Sort by CPU usage · 100% for one core in the table"
      >
        <span className="resource-card-label">
          <Cpu /> CPU <ChevronRight className="jump" />
        </span>
        <strong className="resource-stat">{percent(f.cpu.usage)}</strong>
        <Trace values={points.map((p) => p.cpu)} limit={100} label="Recent CPU use across all cores" />
        <span className="metric-note">{f.cpu.cores} logical cores</span>
      </button>
      <button className="resource-card swap-card" onClick={explain} title="Swap in use on the startup disk">
        <span className="resource-card-label">
          <Layers /> Swap used <ChevronRight className="jump" />
        </span>
        <strong className="resource-stat">{bytes(m.swapUsed)}</strong>
        <Trace values={points.map((p) => p.swap)} label="Recent swap use" />
        <span className="metric-note">{bytes(m.swapCapacity)} allocated</span>
      </button>
      <button
        className="resource-card io-card"
        onClick={() => order(diskSort)}
        title="Sort by the busiest disk direction for measured processes"
      >
        <span className="resource-card-label">
          <HardDrive /> Disk activity <ChevronRight className="jump" />
        </span>
        <strong className="resource-stat">
          {disk.readRate === null || disk.writeRate === null ? '—' : rate(disk.readRate + disk.writeRate)}
        </strong>
        <Trace
          values={points.map((p) => p.read)}
          alternate={points.map((p) => p.write)}
          label="Recent reads and writes per second"
        />
        <span className="metric-note io-legend">
          <ArrowDownLeft />
          {bytes(disk.readRate)}
          <ArrowUpRight />
          {bytes(disk.writeRate)}
        </span>
      </button>
    </div>
  )
}

export function ResourceGuide({ frame: f, close }: { frame: Frame; close: () => void }) {
  const m = f.memory
  return (
    <Dialog title="Understanding memory & activity" close={close}>
      <div className="ram-guide">
        <h3>Physical memory</h3>
        <p>
          {bytes(m.used)} in use out of {bytes(m.total)}. The estimate treats free, file-backed and purgeable
          pages as available. Wired memory stays in RAM. Compressed memory is the space occupied by compressed
          pages.
        </p>
        <MemoryBar memory={m} />
        <p>
          macOS reports <b>{m.pressure === 'warning' ? 'elevated' : m.pressure} pressure</b>. High pressure is
          more significant than a high usage percentage. Swap is disk space used for memory pages and can stay
          in use after demand falls.
        </p>
        <p>
          Swap in {rate(m.swapInRate)} · Swap out {rate(m.swapOutRate)}
        </p>
        <h3>Reading the process list</h3>
        <p>
          <b>Memory</b> is the footprint macOS charges to each process. It can include compressed or swapped
          pages. <b>Resident</b> includes shared pages currently in RAM. Totals can exceed installed RAM.
          Quitting rarely frees exactly the number shown.
        </p>
        <p>
          Groups combine an account’s processes by app bundle name or executable name. Some system helpers are
          attributed to their host. Expand a group to see its members. Bars compare each footprint to the
          largest visible entry.
        </p>
        <p>
          <b>Change</b> compares memory with your baseline. A dash means the process is new or a reading is
          missing. A group includes changes in membership. Reset the baseline before starting a task.
        </p>
        <h3>CPU and disk activity</h3>
        <p>
          Auto updates every two seconds. It switches to five seconds under elevated memory pressure or heavy
          CPU use. Choose a fixed interval in the toolbar to override this.
        </p>
        <p>
          Each process can use 100% per logical core. The CPU card is across all {f.cpu.cores} cores. User{' '}
          {percent(f.cpu.user)} · System {percent(f.cpu.system)}. Disk rates cover processes visible at both
          readings.
        </p>
        <p>
          <Activity size={14} /> {num(f.coverage.measured)} processes report memory. {num(f.coverage.limited)}{' '}
          have limited readings, and {num(f.coverage.skipped)} changed during sampling. Charts keep up to 45
          readings in this window. Sampling stops when you leave this page.
        </p>
      </div>
      <div className="dialog-actions">
        <button className="button primary" onClick={close}>
          Done
        </button>
      </div>
    </Dialog>
  )
}

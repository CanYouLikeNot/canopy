import { useEffect, useRef, useState, useId, type ReactNode, type ButtonHTMLAttributes } from 'react'
import {
  Check,
  ChevronDown,
  LoaderCircle,
  TriangleAlert,
  File,
  FileImage,
  FileVideo,
  FileAudio,
  FileCode,
  FileText,
  FileArchive,
  Database,
  Cloud,
  Link2,
  HardDrive,
  ShieldAlert,
  Package,
  Pause,
  Play,
  Square,
  X,
  ArrowRight,
  Info,
} from 'lucide-react'
import {
  call,
  fmt,
  useApp,
  num,
  when,
  duration,
  pathForDisplay,
  plural,
  type Volume,
  type Scan,
  type Item,
  type Prefs,
} from './model'
import { isLive } from '../core/types'

export function IconButton({
  label,
  children,
  className = '',
  ...props
}: { label: string; children: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" aria-label={label} title={label} className={'iconBtn ' + className} {...props}>
      {children}
    </button>
  )
}
export function Spinner({ size = 16 }: { size?: number }) {
  return <LoaderCircle size={size} className="spin" />
}
export function SpinnerLine({ text = 'Loading…', cancel }: { text?: string; cancel?: () => void }) {
  return (
    <div className="loading">
      <Spinner />
      {text}
      {cancel && (
        <button className="link" onClick={cancel}>
          Cancel
        </button>
      )}
    </div>
  )
}
export function Empty({
  title,
  children,
  icon = <Info size={30} />,
  action,
}: {
  title: string
  children?: ReactNode
  icon?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="empty">
      <div>{icon}</div>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  )
}
export function ErrorBox({ error }: { error: string }) {
  return (
    <Empty title="Couldn’t load this view" icon={<TriangleAlert size={30} />}>
      {error}
    </Empty>
  )
}
export function Dialog({
  title,
  close,
  children,
  wide = false,
}: {
  title: string
  close: () => void
  children: ReactNode
  wide?: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      aria-label={title}
      className={wide ? 'wide' : ''}
      ref={dialog}
      onCancel={close}
      onMouseDown={(e) => {
        if (e.target === dialog.current) {
          const r = dialog.current!.getBoundingClientRect()
          if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close()
        }
      }}
    >
      <div className="dialog-head">
        <h2>{title}</h2>
        <IconButton label="Close" onClick={close}>
          <X />
        </IconButton>
      </div>
      <div className="dialog-body">{children}</div>
    </dialog>
  )
}
export function Pop({
  label,
  trigger,
  children,
  className = '',
  align = 'right',
  arrow = false,
}: {
  label: string
  trigger: ReactNode
  children: ReactNode | ((close: () => void) => ReactNode)
  className?: string
  align?: 'left' | 'right'
  arrow?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    const out = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('pointerdown', out, true)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointerdown', out, true)
      window.removeEventListener('keydown', key)
    }
  }, [open])
  return (
    <div className="pop" ref={ref}>
      <button
        title={label}
        aria-label={label}
        aria-expanded={open}
        className={className || 'iconBtn'}
        onClick={() => setOpen(!open)}
      >
        {trigger}
        {arrow && <ChevronDown size={13} />}
      </button>
      {open && (
        <div className={'popup ' + align}>
          {typeof children === 'function' ? children(() => setOpen(false)) : children}
        </div>
      )}
    </div>
  )
}
export function Option({
  children,
  selected,
  onClick,
  disabled = false,
}: {
  children: ReactNode
  selected?: boolean
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <button className="option" disabled={disabled} onClick={onClick}>
      {selected !== undefined && (selected ? <Check size={15} /> : <i style={{ width: 15 }} />)}
      {children}
    </button>
  )
}
export function Disk({ volume, size = 22 }: { volume: Volume; size?: number }) {
  const id = useId().replace(/[^a-z0-9]/gi, '')
  const [light, shade, base] =
    volume.kind === 'external'
      ? ['#ffe296', '#ffa62c', '#b16b0c']
      : volume.kind === 'internal'
        ? ['#f6f8fa', '#aeb9c2', '#657481']
        : volume.kind === 'network'
          ? ['#beeed9', '#68bdaf', '#298777']
          : ['#cae3ff', '#8aaef9', '#4976ce']
  return (
    <svg className="disk" width={size} height={size} viewBox="0 0 56 56" fill="none" aria-hidden>
      <defs>
        <linearGradient id={'d' + id} x1=".5" y1="0" x2=".5" y2="1">
          <stop stopColor={light} />
          <stop offset="1" stopColor={shade} />
        </linearGradient>
        <linearGradient id={'b' + id} x1="0" x2=".4" y2="1">
          <stop stopColor={shade} />
          <stop offset="1" stopColor={base} />
        </linearGradient>
      </defs>
      <path d="M4 32h48v11q0 6-6 6H10q-6 0-6-6z" fill={'url(#b' + id + ')'} stroke={base} strokeWidth="1.3" />
      <path
        d="M9 11q.9-4 5-4h28q4.1 0 5 4l5 22q.4 4-4 4H8q-4.4 0-4-4z"
        fill={'url(#d' + id + ')'}
        stroke={base}
        strokeWidth="1.05"
      />
      <path d="M10 12q1-4 5-4h26q4 0 5 4" stroke="#fff" strokeWidth="1.7" opacity=".75" />
      <path d="M11 43h19" stroke={base} strokeWidth="3" strokeLinecap="round" />
      <path d="M11 43h19" stroke="#183548" strokeWidth="2.5" strokeLinecap="round" opacity=".7" />
      <circle cx="45" cy="43" r="2.2" fill="#b3ffda" />
      {size >= 36 && (
        <g opacity=".74">
          <path d="M20 26l7-11q1-1 2 0l7 11z" fill={base} />
          <path d="M21 29h14" stroke={base} strokeWidth="2.6" strokeLinecap="round" />
        </g>
      )}
    </svg>
  )
}
export function FolderIcon({ open = false }: { open?: boolean }) {
  return (
    <svg width="21" height="19" viewBox="0 0 24 20" className="folder-ico" aria-hidden>
      <path
        fill="#3c9edb"
        d="M1 4c0-1.7.9-2.6 2.5-2.6h5.8c1.5 0 1.9 2 3.9 2H21c1 0 1.8.9 1.8 2.2v10.5c0 1.4-.8 2.2-2.2 2.2H3.2C1.8 18.3 1 17.5 1 16z"
      />
      <path d="M2.3 5h19v8h-19z" fill="#e2f5ff" />
      <path
        fill={open ? '#7cd2fa' : '#62bcf2'}
        d={
          open
            ? 'M3.6 8q.2-1.2 2-1.2H22q1.7 0 1.4 1.6l-1.8 8q-.4 1.6-1.6 1.6H2.6q-1.6 0-1.1-1.7Z'
            : 'M1 8q0-1.6 1.7-1.6h18.5q1.7 0 1.7 1.6v8.3q0 1.7-1.7 1.7H2.7Q1 18 1 16.3Z'
        }
        stroke="#419fe1"
        strokeWidth=".5"
      />
      <path d={open ? 'M5 7.3H22' : 'M2.5 7h19'} stroke="#a3e4ff" strokeLinecap="round" />
    </svg>
  )
}
export function FileIcon({ item, open }: { item: Item; open?: boolean }) {
  const t = item.ext
  if (item.kind === 0) return <FolderIcon open={open} />
  if (item.kind === 2 || item.kind === 4) return <Link2 size={17} />
  if (item.kind === 5) return <HardDrive size={17} />
  if (item.kind === 6) return <ShieldAlert size={17} className="warn" />
  if (item.kind === 7 || item.flags & 2) return <Cloud size={17} />
  if (/^(png|heif|heic|jpg|jpeg|tiff|gif|svg|psd|webp)$/.test(t))
    return <FileImage color="#af73ca" size={17} />
  if (/^(mp4|mov|avi|mkv|m4v|webm)$/.test(t)) return <FileVideo color="#8b80df" size={17} />
  if (/^(wav|m4a|mp3|aac|ogg)$/.test(t)) return <FileAudio color="#d9748c" size={17} />
  if (/^(db|sql|sqlite|sqlite3|raw|img|iso)$/.test(t)) return <Database color="#6c89a6" size={17} />
  if (/^(zip|gz|rar|7z|bz2|tgz|xz|tar|zst)$/.test(t)) return <FileArchive color="#d39237" size={17} />
  if (/^(c|py|js|jsx|ts|tsx|rb|swift|m|json|html|lua|luau|css)$/.test(t))
    return <FileCode color="#4f9d8b" size={17} />
  if (/^(dmg|pkg|xip)$/.test(t)) return <Package color="#be8d56" size={17} />
  if (t === 'pdf' || t === 'docx') return <FileText color={t === 'pdf' ? '#d76356' : '#4f85d9'} size={17} />
  return <File size={17} className="subtle" />
}
export function Meter({ value, colour }: { value: number; colour?: string }) {
  return (
    <span className="meter">
      <span
        style={{
          width: Math.max(0, Math.min(value, 100)) + '%',
          backgroundColor: colour,
          minWidth: value > 0 ? '2px' : '0',
        }}
      />
    </span>
  )
}
export function ScanState({ scan, quiet = false }: { scan: Scan; quiet?: boolean }) {
  const { refresh, report } = useApp()
  async function control(action: string) {
    try {
      await call('control_scan', { scan: scan.id, action })
      await refresh()
    } catch (e) {
      report(e)
    }
  }
  if (!isLive(scan))
    return (
      <span className={'state ' + scan.status}>
        {scan.status === 'complete' ? (
          <>
            <Check size={14} />
            Scanned {when(scan.finished)}
          </>
        ) : scan.status === 'history' ? (
          'Totals only'
        ) : scan.status === 'failed' ? (
          scan.message
        ) : (
          'Cancelled'
        )}
      </span>
    )
  if (quiet)
    return (
      <span className="state running">
        {scan.status === 'paused' ? <Pause size={13} /> : <Spinner size={13} />}
        {scan.status === 'running' ? 'Scanning' : scan.status === 'paused' ? 'Paused' : 'Queued'}
      </span>
    )
  const paused = scan.status === 'paused' || scan.action === 'pause'
  return (
    <div className="scanstate">
      <ScanState scan={scan} quiet />
      <span title={scan.current} className="clip">
        {scan.status === 'queued'
          ? 'Waiting for the current scan'
          : num(scan.files) +
            ' files · ' +
            duration(Date.now() - scan.started) +
            (scan.current ? ' · ' + pathForDisplay(scan.current) : '')}
      </span>
      {scan.status !== 'queued' && (
        <IconButton
          label={paused ? 'Resume scan' : 'Pause scan'}
          onClick={() => control(paused ? 'resume' : 'pause')}
        >
          {paused ? <Play /> : <Pause />}
        </IconButton>
      )}
      <IconButton
        label="Cancel scan"
        onClick={() => {
          if (confirm('Stop this scan and discard its unfinished index? Earlier scans stay available.'))
            control('cancel')
        }}
      >
        <Square size={13} />
      </IconButton>
    </div>
  )
}
export function StorageBar({ list, compact = false }: { list: Volume[]; compact?: boolean }) {
  const { prefs } = useApp()
  const v = list[0]
  const segments = list.map((s, i) => ({
    name: s.mount === '/System/Volumes/Data' ? 'Data' : s.name,
    value: s.volumeUsed,
    color: i === 0 ? 'var(--accent)' : i === 1 ? 'var(--violet)' : '#64a5db',
  }))
  const rest = v.used - segments.reduce((t, s) => t + s.value, 0)
  if (rest > 0)
    segments.push({
      name: v.kind === 'internal' ? 'System & other' : 'Other',
      value: rest,
      color: 'var(--mutedBar)',
    })
  return (
    <div className={'storage ' + (compact ? 'small' : '')}>
      <div className="usage-bar">
        {segments.map((s, i) => (
          <span
            key={i}
            title={s.name + ' · ' + fmt(s.value, prefs.units)}
            style={{ background: s.color, width: (100 * s.value) / Math.max(v.total, 1) + '%' }}
          />
        ))}
      </div>
      {!compact && (
        <div className="legend">
          {segments
            .filter((s) => s.value / v.total > 0.001)
            .map((s, i) => (
              <span key={i} title={s.name + ' · ' + fmt(s.value, prefs.units)}>
                <i style={{ background: s.color }} />
                <span className="clip">{s.name}</span>
                <b>{fmt(s.value, prefs.units)}</b>
              </span>
            ))}
          <span className="free">
            <i />
            {fmt(v.free, prefs.units)} free
          </span>
        </div>
      )}
    </div>
  )
}
export function ScanInfo({ s }: { s: Scan }) {
  const { prefs, go } = useApp()
  return (
    <div className="coverage-note">
      <div>
        <b>
          {plural(s.files, 'file')} · {plural(s.folders, 'folder')}
        </b>{' '}
        · {fmt(s.allocated, prefs.units)} allocated
      </div>
      <div>
        {num(s.errors)} access or read errors · {num(s.skips - s.errors)} other skips
      </div>
      <button className="link" onClick={() => go({ page: 'drive', scan: s.id, tab: 'issues' })}>
        Review coverage <ArrowRight size={14} />
      </button>
    </div>
  )
}
export function MetricSwitch({ all = false }: { all?: boolean }) {
  const { prefs, set } = useApp()
  const options: Prefs['metric'][] = all ? ['allocated', 'logical', 'files'] : ['allocated', 'logical']
  const metric = !all && prefs.metric === 'files' ? 'allocated' : prefs.metric
  return (
    <div className="segmented">
      {options.map((m) => (
        <button
          key={m}
          aria-pressed={metric === m}
          className={metric === m ? 'active' : ''}
          onClick={() => set({ metric: m })}
        >
          {m === 'allocated' ? 'On disk' : m === 'logical' ? 'Logical' : 'Files'}
        </button>
      ))}
    </div>
  )
}

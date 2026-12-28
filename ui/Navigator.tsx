import { useEffect, useRef, useState } from 'react'
import { ChevronRight, ChevronDown, PanelLeftClose, ArrowDownWideNarrow, ArrowDownAZ } from 'lucide-react'
import { useApp, call, liveKey, useAsync, amount, type Item } from './model'
import { FileIcon, Disk, IconButton, Spinner } from './parts'

function Branch({ item, level, alpha }: { item: Item; level: number; alpha: boolean }) {
  const { scan, tab, prefs, trail, folder, focus, menu } = useApp()
  const isCurrent = folder?.id === item.id
  const onPath = trail.some((x) => x.id === item.id)
  const [open, expand] = useState(level === 0 || onPath)
  const [limit, more] = useState(80)
  const [retry, bump] = useState(0)
  const canOpen = !!(item.folders || item.last === 0)
  const active = open && canOpen
  const s = scan!,
    metric = prefs.metric
  const req = {
    scan: s.id,
    node: item.id,
    kind: 'folders',
    sort: alpha ? 'name' : metric,
    ascending: alpha,
    limit,
    hidden: prefs.hidden,
    metric,
  }
  const { data, loading, error } = useAsync(
    () => call('list_children', req),
    JSON.stringify([req, retry]),
    active,
    item.last === 0 ? liveKey(s) : 0,
  )
  const value = item[metric]
  const total =
    metric === 'files' ? item.parentFiles : metric === 'allocated' ? item.parentBytes : item.parentLogical
  const percent = level && total ? Math.min(100, (value / total) * 100) : 0
  useEffect(() => {
    if (onPath) expand(true)
  }, [onPath])
  function go() {
    focus(s.id, item.id, tab)
  }
  return (
    <>
      <div
        className={'nav-branch ' + (isCurrent ? 'active' : '')}
        role="treeitem"
        aria-level={level + 1}
        aria-expanded={canOpen ? open : undefined}
        aria-selected={isCurrent}
        onContextMenu={(e) => {
          e.preventDefault()
          menu({ scan: s.id, item }, e.clientX, e.clientY)
        }}
        style={{ paddingLeft: 6 + Math.min(level, 12) * 14 }}
      >
        {!!level && <i className="shade" style={{ width: percent + '%' }} />}
        {canOpen ? (
          <button
            className="twist"
            onClick={() => expand(!open)}
            aria-label={(open ? 'Close branch ' : 'Open branch ') + item.name}
          >
            {loading && active && !data ? (
              <Spinner size={12} />
            ) : open ? (
              <ChevronDown size={13} />
            ) : (
              <ChevronRight size={13} />
            )}
          </button>
        ) : (
          <span className="twist" />
        )}
        <button
          title={item.path}
          className="branch-name"
          onDoubleClick={() => expand(!open)}
          onClick={go}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') {
              expand(true)
              e.preventDefault()
            }
            if (e.key === 'ArrowLeft') {
              if (open) expand(false)
              else if (item.parent) focus(s.id, item.parent, tab)
              e.preventDefault()
            }
          }}
        >
          {level ? <FileIcon item={item} open={open} /> : <Disk volume={s.volume} size={18} />}
          <span className="clip">{item.name}</span>
          <small>{amount(value, prefs)}</small>
        </button>
      </div>
      {active && error && (
        <button className="nav-message" onClick={() => bump((v) => v + 1)}>
          Retry opening folder
        </button>
      )}
      {active &&
        data?.items.map((child) => <Branch key={child.id} item={child} level={level + 1} alpha={alpha} />)}
      {active && data?.nextOffset != null && limit < 2000 && (
        <button className="nav-message" onClick={() => more(Math.min(2000, limit + 120))}>
          Show more folders…
        </button>
      )}
      {active && data?.nextOffset != null && limit === 2000 && (
        <button className="nav-message" onClick={() => focus(s.id, item.id)}>
          Browse all in folder tree
        </button>
      )}
    </>
  )
}
export function Navigator() {
  const { prefs, set, scan } = useApp()
  const [alpha, sort] = useState(false)
  const root = useAsync(() => call('get_item', { scan: scan!.id, node: 1 }), scan!.id, true, liveKey(scan))
  const aside = useRef<HTMLElement>(null)
  function resize(e: React.PointerEvent) {
    e.preventDefault()
    const left = aside.current!.getBoundingClientRect().left
    const move = (event: PointerEvent) =>
      set({ navWidth: Math.max(200, Math.min(490, event.clientX - left)) })
    const end = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
  }
  return (
    <aside ref={aside} className="folder-nav" style={{ width: prefs.navWidth }}>
      <div className="nav-head">
        <b>Folders</b>
        <div className="grow" />
        <IconButton
          label={alpha ? 'Sort folders by size' : 'Sort folders by name'}
          onClick={() => sort(!alpha)}
        >
          {alpha ? <ArrowDownWideNarrow /> : <ArrowDownAZ />}
        </IconButton>
        <IconButton label="Hide folder navigator" onClick={() => set({ navigator: false })}>
          <PanelLeftClose />
        </IconButton>
      </div>
      <div className="scroll-content" role="tree" aria-label="Folder navigator">
        {root.data ? (
          <Branch item={root.data.item} level={0} alpha={alpha} />
        ) : root.error ? (
          <span>{root.error}</span>
        ) : (
          <Spinner />
        )}
      </div>
      <div
        role="separator"
        aria-label="Resize folder navigator"
        className="nav-resize"
        onPointerDown={resize}
        onDoubleClick={() => set({ navWidth: 275 })}
      />
    </aside>
  )
}

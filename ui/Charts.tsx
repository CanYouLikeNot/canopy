import { useEffect, useRef, useState } from 'react'
import { ChevronRight, CornerLeftUp, Grid2X2, ChartBar, ChartPie, ArrowRight } from 'lucide-react'
import {
  useApp,
  call,
  liveKey,
  amount,
  num,
  fmt,
  pct,
  colour,
  useAsync,
  type Item,
  type Measure,
} from './model'
import { SpinnerLine, Empty, ErrorBox, Meter, MetricSwitch, IconButton } from './parts'

type Tile = { name: string; value: number; item?: Item; colour: string; children?: Tile[] }
type Area = { left: number; top: number; width: number; height: number }
type Box = Area & { tile: Tile }
const sum = (list: Tile[]) => list.reduce((n, b) => n + b.value, 0)
// Split at a weight close to half along the longest side. Empty files have
// no area. Tiny children are combined so the view is still usable at 1×.
export function pack(nodes: Tile[], rect: Area): Box[] {
  if (!nodes.length || rect.width <= 0 || rect.height <= 0) return []
  if (nodes.length === 1) return [{ ...rect, tile: nodes[0] }]
  const total = sum(nodes)
  let edge = 1,
    weight = nodes[0].value
  while (
    edge < nodes.length - 1 &&
    Math.abs(weight + nodes[edge].value - total / 2) < Math.abs(weight - total / 2)
  ) {
    weight += nodes[edge].value
    edge++
  }
  const x = rect.width > rect.height
  const split = ((x ? rect.width : rect.height) * weight) / total
  const a = x ? { ...rect, width: split } : { ...rect, height: split }
  const b = x
    ? { ...rect, left: rect.left + split, width: rect.width - split }
    : { ...rect, top: rect.top + split, height: rect.height - split }
  return [...pack(nodes.slice(0, edge), a), ...pack(nodes.slice(edge), b)]
}
function tiles(parent: Item, children: Item[], metric: Measure, limit: number, shade?: string) {
  const list: Tile[] = children
    .filter((r) => r[metric] > 0)
    .slice(0, limit)
    .map((item, i) => ({ item, value: item[metric], name: item.name, colour: shade || colour(i) }))
  const left = parent[metric] - sum(list)
  if (left > 0) list.push({ name: 'Other items', value: left, colour: shade || '#8a9ba7' })
  return list
}
export function Charts() {
  const { scan, folder, prefs, focus, select, menu, notify, set } = useApp()
  const mode = prefs.chart
  const view = (chart: typeof mode) => {
    on(undefined)
    set({ chart })
  }
  const [depth, levels] = useState(true)
  const [hover, on] = useState<Tile>()
  const ref = useRef<HTMLDivElement>(null)
  const [box, size] = useState({ width: 800, height: 500 })
  const metric = prefs.metric,
    s = scan!,
    item = folder!
  const { data, error } = useAsync(
    async () => {
      const request = (node: number, limit: number) =>
        call('list_children', { scan: s.id, node, limit, metric, sort: metric, hidden: prefs.hidden })
      const rows = await request(item.id, 100)
      const set = tiles(item, rows.items, metric, mode === 'map' ? 45 : 14)
      if (mode === 'map' && depth) {
        await Promise.all(
          set.slice(0, 10).map(async (tile) => {
            if (tile.item?.kind === 0 && tile.value > item[metric] * 0.025) {
              const r = await request(tile.item.id, 40)
              const children = tiles(tile.item, r.items, metric, 18, tile.colour)
              // A single home folder often fills almost all of Users. Preserve the
              // smaller siblings and show one extra level in the dominant branch.
              const first = children[0]
              if (
                first?.item?.kind === 0 &&
                first.value > tile.value * 0.78 &&
                first.value > item[metric] * 0.2
              ) {
                const more = await request(first.item.id, 40)
                const deeper = tiles(first.item, more.items, metric, 20, tile.colour)
                if (deeper.length > 1) {
                  tile.children = [
                    ...deeper.map((child) => ({ ...child, name: first.name + ' / ' + child.name })),
                    ...children.slice(1),
                  ].sort((a, b) => b.value - a.value)
                } else tile.children = children
              } else tile.children = children
            }
          }),
        )
      }
      return set
    },
    [item.id, metric, depth, mode, prefs.hidden].join('/'),
    true,
    liveKey(s),
  )
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const obs = new ResizeObserver(() => size({ width: el.clientWidth, height: el.clientHeight }))
    obs.observe(el)
    return () => obs.disconnect()
  }, [!!data])
  function drill(t: Tile) {
    if (!t.item) {
      focus(s.id, item.id)
      notify('Open the remaining entries in the folder tree.')
      return
    }
    if (t.item.kind === 0) focus(s.id, t.item.id, 'map')
    else select({ scan: s.id, item: t.item }, true)
  }
  const total = item[metric]
  function hint(t: Tile) {
    return (
      t.name +
      ' · ' +
      amount(t.value, prefs) +
      ' · ' +
      pct((100 * t.value) / Math.max(total, 1)) +
      (t.item?.kind === 0 ? ' · Click to focus' : '')
    )
  }
  const interaction = (t: Tile) => ({
    title: hint(t),
    onMouseEnter: () => on(t),
    onMouseLeave: () => on(undefined),
    onClick: () => drill(t),
    onContextMenu: (e: React.MouseEvent) => {
      if (t.item) {
        e.preventDefault()
        menu({ scan: s.id, item: t.item }, e.clientX, e.clientY)
      }
    },
  })
  function block(b: Box, index: number) {
    const { tile: t, left, top, width: w, height: h } = b
    if (w < 3 || h < 3) return null
    const inside = w > 112 && h > 98 && t.children && t.children.length > 1
    const inner = inside ? pack(t.children!, { left: 3, top: 35, width: w - 9, height: h - 41 }) : []
    return (
      <div
        className="map-tile"
        key={index}
        style={{ left: left + 1, top: top + 1, width: w - 2, height: h - 2, backgroundColor: t.colour }}
      >
        <button className={'map-head ' + (inside ? 'nested' : '')} {...interaction(t)}>
          {w > 44 && h > 24 && <b className="clip">{t.name}</b>}
          {((w > 75 && h > 47 && !inside) || (inside && w > 190)) && <span>{amount(t.value, prefs)}</span>}
        </button>
        {inner.map(
          ({ tile, left, top, width, height }, i) =>
            width > 3 &&
            height > 3 && (
              <button
                key={i}
                className="sub-tile"
                style={{
                  top,
                  left,
                  width: width - 2,
                  height: height - 2,
                  background:
                    i % 4 === 0
                      ? '#002c3938'
                      : i % 4 === 1
                        ? '#f4ffff17'
                        : i % 4 === 2
                          ? '#031d3524'
                          : '#e5ffff30',
                }}
                {...interaction(tile)}
              >
                {width > 45 && height > 20 && (
                  <b className="clip">{width < 190 ? tile.name.split(' / ').at(-1) : tile.name}</b>
                )}
                {width > 76 && height > 42 && <span>{amount(tile.value, prefs)}</span>}
              </button>
            ),
        )}
      </div>
    )
  }
  let at = 0
  const gradient = data
    ?.map((t) => {
      const from = at
      at += (t.value / total) * 100
      return t.colour + ' ' + from + '% ' + at + '%'
    })
    .join(',')
  return (
    <div className="chart-panel">
      <div className="table-tools">
        <IconButton
          label="Enclosing folder"
          disabled={!item.parent}
          onClick={() => focus(s.id, item.parent, 'map')}
        >
          <CornerLeftUp />
        </IconButton>
        <div className="segmented">
          <button className={mode === 'map' ? 'active' : ''} onClick={() => view('map')}>
            <Grid2X2 />
            Treemap
          </button>
          <button className={mode === 'bar' ? 'active' : ''} onClick={() => view('bar')}>
            <ChartBar />
            Bars
          </button>
          <button className={mode === 'pie' ? 'active' : ''} onClick={() => view('pie')}>
            <ChartPie />
            Pie
          </button>
        </div>
        {mode === 'map' && (
          <label className="check">
            <input type="checkbox" checked={depth} onChange={(e) => levels(e.target.checked)} />
            Show subfolders
          </label>
        )}
        <div className="grow" />
        <MetricSwitch all />
      </div>
      {!data ? (
        error ? (
          <ErrorBox error={error} />
        ) : (
          <SpinnerLine />
        )
      ) : !data.length ? (
        <Empty title="No measurable items">Try another measure, or open a different folder.</Empty>
      ) : mode === 'map' ? (
        <div ref={ref} className="map-container">
          {pack(data, { left: 0, top: 0, ...box }).map(block)}
        </div>
      ) : (
        <div className={'graph-container ' + mode}>
          {mode === 'pie' && (
            <div className="donut" style={{ background: 'conic-gradient(' + gradient + ')' }}>
              <div>
                <strong>{amount(hover?.value ?? total, prefs)}</strong>
                <small className="clip">{hover?.name || item.name}</small>
              </div>
            </div>
          )}
          <div className="graph-list">
            {data.map((t, i) => (
              <button key={i} {...interaction(t)}>
                <i style={{ background: t.colour }} />
                <span className="clip">{t.name}</span>
                {mode === 'bar' && <Meter value={(100 * t.value) / total} colour={t.colour} />}
                <strong>{amount(t.value, prefs)}</strong>
                <small>{pct((100 * t.value) / total)}</small>
                <ChevronRight size={14} />
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="chart-caption">
        {hover ? (
          <>
            <b className="clip">{hover.name}</b>
            <span>
              {amount(hover.value, prefs)} · {pct((100 * hover.value) / total)}
            </span>
          </>
        ) : (
          <>
            <span>Click a folder to focus. Right-click for actions.</span>
            <div className="grow" />
            <span>
              {fmt(item.allocated, prefs.units)} allocated · {num(item.files)} files
            </span>
          </>
        )}
        <button className="link" onClick={() => focus(s.id, item.id)}>
          Folder tree <ArrowRight size={13} />
        </button>
      </div>
    </div>
  )
}

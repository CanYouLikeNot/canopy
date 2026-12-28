import type { Item, Page, Sort } from './types'

export type Hit = { scan: string; item: Item }
type Cursor = { scan: string; offset: number | null; items: Item[]; pos: number }

// Match SQLite's built-in NOCASE collation (ASCII case folding, UTF-8 order)
// so the next page of a cross-volume search cannot jump ahead of the first.
const encoder = new TextEncoder()
function compareName(a: string, b: string) {
  const lower = (s: string) => encoder.encode(s.replace(/[A-Z]/g, (c) => c.toLowerCase()))
  const x = lower(a),
    y = lower(b)
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i]
  return x.length - y.length
}

export function mergePages(
  sources: string[],
  field: Sort,
  ascending: boolean,
  fetch: (scan: string, offset: number) => Promise<Page>,
) {
  const streams: Cursor[] = sources.map((scan) => ({ scan, offset: 0, items: [], pos: 0 }))
  function compare(a: Item, b: Item) {
    const x = a[field],
      y = b[field]
    return (ascending ? 1 : -1) * (typeof x === 'string' ? compareName(x, String(y)) : x - Number(y))
  }
  return async function nextPage(limit: number) {
    const items: Hit[] = []
    while (items.length < limit) {
      let best: Cursor | undefined
      for (const stream of streams) {
        if (stream.pos === stream.items.length && stream.offset !== null) {
          const result = await fetch(stream.scan, stream.offset)
          if (result.nextOffset !== null && (!result.items.length || result.nextOffset <= stream.offset))
            throw Error('Index page did not advance.')
          stream.items = result.items
          stream.offset = result.nextOffset
          stream.pos = 0
        }
        if (
          stream.pos < stream.items.length &&
          (!best || compare(stream.items[stream.pos], best.items[best.pos]) < 0)
        )
          best = stream
      }
      if (!best) break
      items.push({ scan: best.scan, item: best.items[best.pos++] })
    }
    return { items, more: streams.some((s) => s.pos < s.items.length || s.offset !== null) }
  }
}

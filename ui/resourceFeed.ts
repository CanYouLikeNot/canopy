import { useEffect, useRef, useState } from 'react'
import {
  automaticIntervalMs,
  baselineOf,
  measure,
  type Frame,
  type Metric,
  type RawSample,
  type Baseline,
} from '../core/resources'
import { errorText, local } from './model'

export type Point = { at: number; used: number; cpu: Metric; swap: Metric; read: Metric; write: Metric }
export type Series = { points: Point[]; processes: Map<string, number[]> }
// Each chart renders at most this many points. Keep the per-process arrays
// at the same bound, even while no process is selected.
const historySize = 45
function record(history: Series, frame: Frame) {
  const points = history.points
  points.push({
    at: frame.at,
    used: frame.memory.used,
    cpu: frame.cpu.usage,
    swap: frame.memory.swapUsed,
    read: frame.disk.readRate,
    write: frame.disk.writeRate,
  })
  if (points.length > historySize) points.shift()
  const alive = new Set<string>()
  for (const p of frame.processes) {
    if (p.memory === null) continue
    alive.add(p.identity)
    let line = history.processes.get(p.identity)
    if (!line) history.processes.set(p.identity, (line = []))
    line.push(p.memory)
    if (line.length > historySize) line.shift()
  }
  for (const id of history.processes.keys()) if (!alive.has(id)) history.processes.delete(id)
}
// One awaited read at a time. The native host calls the shared collector on
// a utility queue. Nothing is written to the catalogue or to browser storage.
export function useResourceFeed(interval: number, selected?: string) {
  const focus = useRef(selected)
  focus.current = selected
  const [frame, setFrame] = useState<Frame>()
  const [paused, setPaused] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const history = useRef<Series>({ points: [], processes: new Map() })
  const base = useRef<Baseline | undefined>(undefined)
  const reset = useRef(false)
  const control = useRef<
    ((action: 'pause' | 'resume' | 'refresh' | 'baseline' | 'interval') => void) | undefined
  >(undefined)
  const cadence = useRef(interval)
  const automatic = useRef<2000 | 5000>(2000)
  useEffect(() => {
    let closed = false,
      reading = false,
      hold = false,
      occluded = false,
      rerun = false
    let prior: RawSample | undefined
    let timer: number | undefined
    function cancel() {
      window.clearTimeout(timer)
      timer = undefined
    }
    function schedule(delay: number) {
      cancel()
      if (!hold && !closed && !document.hidden && !occluded)
        timer = window.setTimeout(() => void read(), delay)
    }
    async function read(manual = false) {
      if (closed || (!manual && (hold || document.hidden || occluded))) return
      cancel()
      if (reading) {
        rerun = true
        return
      }
      reading = true
      if (manual) setBusy(true)
      const start = performance.now()
      let next = cadence.current || automatic.current
      try {
        const raw: RawSample = await local('resourceSnapshot', { identity: focus.current })
        if (closed || (!manual && (hold || document.hidden || occluded))) return
        let fresh = measure(raw, prior, base.current)
        if (!base.current || reset.current) {
          base.current = baselineOf(fresh)
          reset.current = false
          fresh = measure(raw, prior, base.current)
        }
        automatic.current = automaticIntervalMs(fresh.cpu.usage, fresh.memory.pressure, automatic.current)
        next = prior ? cadence.current || automatic.current : 650
        prior = raw
        record(history.current, fresh)
        setFrame(fresh)
        setError('')
      } catch (e) {
        if (!closed) setError(errorText(e))
        next = Math.max(3000, cadence.current)
      } finally {
        reading = false
        if (!closed) {
          if (manual) setBusy(false)
          if (rerun) {
            rerun = false
            void read(true)
          } else schedule(Math.max(240, next - (performance.now() - start)))
        }
      }
    }
    control.current = (action) => {
      if (action === 'pause' || action === 'resume') {
        hold = action === 'pause'
        setPaused(hold)
        cancel()
        prior = undefined
        if (!hold) void read()
      } else if (action === 'interval') {
        if (!reading) schedule(cadence.current || automatic.current)
      } else {
        if (action === 'baseline') reset.current = true
        void read(true)
      }
    }
    const refresh = () => control.current?.('refresh')
    const visibility = () => {
      cancel()
      prior = undefined
      if (!hold && !document.hidden && !occluded && !reading) void read()
    }
    const unsub = window.canopy.receive((event, value) => {
      if (event === 'resourceVisibility') {
        occluded = value === 'hidden'
        visibility()
      }
    })
    window.addEventListener('canopy-resource-refresh', refresh)
    document.addEventListener('visibilitychange', visibility)
    void read(true)
    return () => {
      closed = true
      cancel()
      control.current = undefined
      unsub()
      window.removeEventListener('canopy-resource-refresh', refresh)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [])
  useEffect(() => {
    cadence.current = interval
    control.current?.('interval')
  }, [interval])
  return {
    frame,
    paused,
    busy,
    error,
    series: history.current,
    automaticSeconds: automatic.current / 1000,
    toggle: () => control.current?.(paused ? 'resume' : 'pause'),
    refresh: () => control.current?.('refresh'),
    baseline: () => control.current?.('baseline'),
  }
}

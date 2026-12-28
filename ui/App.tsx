import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { AlertCircle, X } from 'lucide-react'
import {
  Context,
  start,
  defaults,
  call,
  local,
  errorText,
  useAsync,
  liveKey,
  rootScan,
  fullPath,
  type Selected,
  type Volume,
  type Scan,
  type Route,
  type Item,
  type Model,
  type Sync,
  type Prefs,
  type Modal,
  type Annotation,
  type Tab,
} from './model'
import { canBrowse, isLive } from '../core/types'
import { SpinnerLine, Empty, IconButton, ErrorBox } from './parts'
import { Toolbar, Sidebar, Overview, DriveHeader, NoScan, StatusBar, ItemActions } from './Shell'
import { Tree } from './Tree'
import { Navigator } from './Navigator'
import { Analysis, History, Reviews, Results } from './Analysis'
import { Inspector, Dialogs, type Request } from './Panels'
import { Insights } from './Insights'
import { Recovery, SelectionBar } from './Recovery'
import { ResourceMonitor } from './ResourceMonitor'
import { monitorLink } from '../core/resources'
import './style.css'

type Navigation = { list: Route[]; at: number }
function initNavigation(): Navigation {
  try {
    const stored = JSON.parse(localStorage.getItem('last') || 'null')
    if (stored?.page === 'drive' && (stored.scan || stored.volume)) return { list: [start, stored], at: 1 }
  } catch {}
  return { list: [start], at: 0 }
}
function initPrefs(): Prefs {
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem('prefs') || '{}') }
  } catch {
    return defaults
  }
}
function App() {
  const [nav, navigate] = useState<Navigation>(initNavigation)
  const route = nav.list[nav.at]
  const [prefs, change] = useState<Prefs>(initPrefs)
  const [sync, update] = useState<Sync>({
    changes: 0,
    watches: [],
    plans: [],
    scans: [],
    reviews: [],
    presets: [],
    cacheBytes: 0,
  })
  const [drives, updateDrives] = useState<Volume[]>([])
  const [loaded, done] = useState(false)
  const [driveError, failed] = useState('')
  const [basket, fill] = useState<Selected[]>([])
  const [selection, choose] = useState<Selected>()
  const [inspect, show] = useState(false)
  const [modal, dialog] = useState<Modal>()
  const [request, setRequest] = useState<Request>({})
  const [context, position] = useState<{ v: Selected; x: number; y: number }>()
  const [message, setMessage] = useState<{ text: string; error?: boolean }>()
  const [build, version] = useState('')
  const [exporting, progress] = useState('')
  const events = useRef<(op: string, value?: string) => void>(() => {})
  const latest = useRef(0)
  const { scans } = sync
  const target = drives.find((v) => v.id === route.volume)
  const scan = route.scan
    ? scans.find((s) => s.id === route.scan)
    : route.volume
      ? rootScan(route.volume, scans)
      : undefined
  const volume = target || drives.find((v) => v.id === scan?.volume.id) || scan?.volume
  const tab = route.tab || 'tree'
  const root = route.node || 1
  const readable = !!scan && canBrowse(scan)
  const detail = useAsync(
    () => call('get_item', { scan: scan!.id, node: root }),
    [scan?.id, root].join(':'),
    readable,
    liveKey(scan) * 31 + (scan?.rev || 0),
  )
  const folder = detail.data?.item
  const trail = detail.data?.trail || []
  const report = useCallback((e: unknown) => setMessage({ text: errorText(e), error: true }), [])
  const notify = useCallback((text: string) => setMessage({ text }), [])
  const token = useRef('')
  const volumeSequence = useRef(0)
  const inspected = useRef(0)
  const [checkingDrives, checking] = useState(true)
  const refresh = useCallback(async (refreshDrives = false) => {
    const id = ++latest.current
    const request = refreshDrives ? ++volumeSequence.current : 0
    const state: (Sync & { token: string; initial?: Volume[] }) | null = await local('sync', {
      since: token.current,
      initial: !token.current && refreshDrives,
    })
    if (state && id === latest.current) {
      token.current = state.token
      const { initial, ...catalogue } = state
      update(catalogue)
      if (initial?.length && !inspected.current) {
        updateDrives(initial)
        done(true)
      }
    }
    if (request && request === volumeSequence.current) {
      try {
        const output = await call('list_volumes', { refresh: true })
        if (request !== volumeSequence.current) return
        inspected.current = Date.now()
        updateDrives(output.volumes)
        checking(false)
        failed('')
      } catch (e) {
        if (request === volumeSequence.current) failed(errorText(e))
        throw e
      }
    }
  }, [])
  // Routine capacity checks can wake Disk Utility and distort a live RAM
  // reading. Keep the sidebar's last values while monitoring. A real mount
  // event still updates it immediately, and storage rechecks on return.
  const monitoring = useRef(false)
  const refreshStaleCapacity = useCallback(() => {
    if (inspected.current && Date.now() - inspected.current > 90_000) void refresh(true).catch(report)
  }, [refresh, report])
  useEffect(() => {
    const previous = monitoring.current
    monitoring.current = route.page === 'resources'
    if (previous && !monitoring.current) refreshStaleCapacity()
  }, [route.page, refreshStaleCapacity])
  const activeScan = scans.some(isLive)
  useEffect(() => {
    // A stalled worker emits no changes. Only active queues need a recovery tick.
    if (!activeScan) return
    const tick = setInterval(() => void refresh().catch(report), 5200)
    return () => clearInterval(tick)
  }, [activeScan, refresh, report])
  useEffect(() => {
    let closed = false,
      fallback: ReturnType<typeof setInterval> | undefined,
      mountCheck: ReturnType<typeof setInterval> | undefined
    const unsub = window.canopy.receive((op, value) => {
      if (op === 'catalogue') void refresh().catch(report)
      else if (op === 'mounts') void refresh(true).catch(report)
      else if (op === 'activate') {
        if (!monitoring.current) refreshStaleCapacity()
      } else events.current(op, value)
    })
    void local('ready')
      .then(({ url, version: v, notifications }) => {
        if (closed) return
        version(v)
        if (url) events.current('open', url)
        // A portable fallback for the development host or unavailable OS observers.
        if (!notifications) {
          fallback = setInterval(() => void refresh().catch(report), 1600)
          mountCheck = setInterval(
            () =>
              void call('list_volumes')
                .then((o) =>
                  updateDrives((p) => (JSON.stringify(p) === JSON.stringify(o.volumes) ? p : o.volumes)),
                )
                .catch(report),
            5500,
          )
        }
      })
      .catch(report)
    void refresh(true)
      .catch((e) => failed(errorText(e)))
      .finally(() => done(true))
    const capacity = setInterval(() => {
      if (
        !monitoring.current &&
        !document.hidden &&
        document.hasFocus() &&
        Date.now() - inspected.current > 240_000
      )
        void refresh(true).catch(report)
    }, 300000)
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        position(undefined)
        if (!document.querySelector('dialog[open],.popup')) show(false)
      }
    }
    window.addEventListener('keydown', key)
    return () => {
      closed = true
      unsub()
      clearInterval(fallback)
      clearInterval(mountCheck)
      clearInterval(capacity)
      window.removeEventListener('keydown', key)
    }
  }, [refresh, report, refreshStaleCapacity])
  useEffect(() => {
    if (!message) return
    const id = setTimeout(() => setMessage(undefined), message.error ? 8500 : 3200)
    return () => clearTimeout(id)
  }, [message])
  useEffect(() => {
    const body = JSON.stringify(prefs)
    if (localStorage.getItem('prefs') !== body) localStorage.setItem('prefs', body)
  }, [prefs])
  useEffect(() => {
    document.documentElement.dataset.theme = prefs.theme
    void local('theme', prefs.theme).catch(report)
  }, [prefs.theme])
  useEffect(() => {
    if (route.page === 'overview' || route.page === 'drive') {
      const body = JSON.stringify(route)
      if (localStorage.getItem('last') !== body) localStorage.setItem('last', body)
    }
  }, [route])
  const set = (next: Partial<Prefs>) => change((prev) => ({ ...prev, ...next }))
  function reset() {
    position(undefined)
    choose(undefined)
    show(false)
    dialog(undefined)
  }
  function go(value: Route, replace = false) {
    reset()
    navigate((prev) => {
      const at = prev.at
      if (JSON.stringify(prev.list[at]) === JSON.stringify(value)) return prev
      const list = [...prev.list.slice(0, at + (replace ? 0 : 1)), value].slice(-100)
      return { list, at: list.length - 1 }
    })
  }
  function jump(delta: number) {
    const at = nav.at + delta
    if (at < 0 || at >= nav.list.length) return
    reset()
    navigate({ ...nav, at })
  }
  const focus = (scan: string, node = 1, tab: Tab = 'tree') => go({ page: 'drive', scan, node, tab })
  function up() {
    if (scan && folder?.parent) focus(scan.id, folder.parent, tab)
    else if (route.page === 'search') jump(-1)
    else go(start)
  }
  function select(v?: Selected, open?: boolean) {
    choose(v)
    if (typeof open === 'boolean') show(open)
    if (!v) show(false)
  }
  function menu(v: Selected, x: number, y: number) {
    choose(v)
    position({ v, x, y })
  }
  async function queue(request: Request) {
    const result = await call('start_scan', request)
    await refresh()
    focus(result.id)
    notify(result.existing ? 'This scan is already in the queue.' : 'Scan added · ' + result.label)
  }
  async function begin(v?: Volume, path?: string, source?: Scan) {
    try {
      if (!v && !path) {
        const chosen = await local('pickFolder')
        if (chosen) {
          setRequest({ path: chosen })
          dialog('scan')
        }
        return
      }
      const options: Request = {
        volume: v?.id,
        path: path || (source?.path === source?.volume.mount ? undefined : source?.path),
      }
      if (source) {
        options.label = source.label
        options.excludes = source.excludes.map((e) =>
          e.slice(source.path.length + (source.path === '/' ? 0 : 1)),
        )
      }
      await queue(options)
    } catch (e) {
      report(e)
    }
  }
  const isPicked = (scan: string, node: number) => basket.some((v) => v.scan === scan && v.item.id === node)
  function toggleItem(value: Selected) {
    if (isPicked(value.scan, value.item.id)) {
      fill(basket.filter((v) => v.scan !== value.scan || v.item.id !== value.item.id))
      return
    }
    if (basket.length >= 25) return notify('Up to 25 items per selection.')
    if (!value.item.parent || ![0, 1, 4].includes(value.item.kind) || value.item.flags & 2)
      return notify('Choose a local file or folder below the scan root.')
    fill([...basket, value])
  }
  const [following, follow] = useState<{ base: string; next: string; path: string; tab: Tab }>()
  const [refreshing, mark] = useState('')
  async function delta(source: Scan, item?: Item) {
    if (refreshing) return notify('Checking another scan for changes.')
    mark(source.id)
    notify(item ? 'Refreshing ' + item.name : 'Checking the disk journal…')
    try {
      const result = await call('refresh_scan', { scan: source.id, nodes: item ? [item.id] : undefined })
      if (!result.changed) {
        notify('No new changes to apply.')
        return
      }
      await refresh()
      if (scan?.id === source.id && route.page === 'drive')
        follow({ base: source.id, next: result.scan.id, path: folder?.relative || '', tab })
      else go({ page: 'drive', scan: result.scan.id })
      notify(
        'Refreshing ' +
          result.count.toLocaleString('en-GB') +
          (result.count === 1 ? ' path' : ' paths') +
          ' · See Scan history for progress',
      )
    } catch (e) {
      report(e)
    } finally {
      mark('')
    }
  }
  const [since] = useState(Date.now)
  useEffect(() => {
    if (route.page !== 'drive' || !scan || !folder || modal || inspect) return
    const current = following?.base === scan.id ? following : undefined
    const next = current
      ? scans.find((t) => t.id === current.next)
      : scans.find(
          (t) => t.method === 'live' && t.base === scan.id && t.finished >= since && t.status === 'complete',
        )
    if (!next || isLive(next)) return
    if (next.status !== 'complete') {
      if (current) {
        follow(undefined)
        report(next.message || 'Refresh did not complete.')
      }
      return
    }
    let ok = true
    const relative = current?.path ?? folder.relative
    void call('get_item', { scan: next.id, relative })
      .then(({ item }) => {
        if (ok) {
          follow(undefined)
          go(
            {
              page: 'drive',
              scan: next.id,
              node: item.kind === 0 ? item.id : item.parent,
              tab: current?.tab || tab,
            },
            true,
          )
        }
      })
      .catch(() => {
        if (ok) {
          follow(undefined)
          go({ page: 'drive', scan: next.id, tab }, true)
          notify('Previous folder no longer available. Showing root.')
        }
      })
    return () => {
      ok = false
    }
  }, [route, scan?.id, scans, folder?.relative, following, inspect, modal])
  function rescan() {
    if (route.page === 'drive' && volume) {
      if (scan && isLive(scan)) return notify('A scan of this target is already in progress.')
      void begin(volume, undefined, scan)
    } else if (route.page === 'overview') dialog('batch')
    else
      void refresh(true)
        .then(() => notify('Drives refreshed'))
        .catch(report)
  }
  function copy(text: string) {
    void local('copy', text)
      .then(() => notify('Copied to clipboard'))
      .catch(report)
  }
  function reveal(v: Selected) {
    void local('finder', { scan: v.scan, node: v.item.id }).catch(report)
  }
  async function save(v: Selected, edits: Partial<Annotation>) {
    const response = await call('write_review', {
      scan: v.scan,
      node: v.item.id,
      ...edits,
      expected_revision: v.item.annotation?.rev || 0,
    })
    choose((old) =>
      old && old.scan === v.scan && old.item.id === v.item.id
        ? { ...old, item: { ...old.item, annotation: response } }
        : old,
    )
    await refresh()
    notify('Saved in Canopy')
  }
  async function openLink(url: string) {
    const resource = monitorLink.exec(url)
    if (resource) {
      go({ page: 'resources', processIdentity: resource[1], suggestion: resource[2] as Route['suggestion'] })
      window.dispatchEvent(new CustomEvent('canopy-resource-focus', { detail: resource[1] }))
      return
    }
    const recovery = /^canopy:\/\/plan\/([0-9a-f-]{36})\/(\d+)$/.exec(url)
    if (recovery) {
      await refresh()
      go({ page: 'recovery', plan: recovery[1], planRev: Number(recovery[2]) })
      return
    }
    const match = /^canopy:\/\/scan\/([0-9a-f-]{36})\/(\d+)$/.exec(url)
    if (!match) return
    const [, id, n] = match
    const { item } = await call('get_item', { scan: id, node: Number(n) })
    await refresh()
    focus(id, item.kind === 0 ? item.id : item.parent)
    select({ scan: id, item }, true)
  }
  events.current = (op, value) => {
    if (op === 'busy' && value) {
      notify(value)
      return
    }
    if (op === 'open' && value) {
      void openLink(value).catch(report)
      return
    }
    if (op === 'exportProgress') {
      progress(Number(value).toLocaleString('en-GB') + ' rows')
      return
    }
    if (modal || document.querySelector('dialog[open]')) return
    if (route.page === 'resources') {
      if (op === 'find') {
        document.getElementById('process-search')?.focus()
        return
      }
      if (op === 'refresh' || op === 'rescan') {
        window.dispatchEvent(new Event('canopy-resource-refresh'))
        return
      }
      if (op === 'info') {
        window.dispatchEvent(new Event('canopy-resource-help'))
        return
      }
    }
    switch (op) {
      case 'overview':
        go(start)
        break
      case 'tree':
      case 'map':
      case 'largest': {
        const s =
          scan ||
          (selection && scans.find((s) => s.id === selection.scan)) ||
          scans.find((s) => s.volume.mount === '/System/Volumes/Data' && canBrowse(s)) ||
          scans.find(canBrowse)
        if (s) focus(s.id, root, op)
        break
      }
      case 'recovery':
      case 'insights':
        go({ page: op, scan: op === 'insights' ? scan?.id : undefined })
        break
      case 'resources':
        go({ page: 'resources' })
        break
      case 'history':
        go({ page: 'history' })
        break
      case 'sidebar':
        set({ sidebar: !prefs.sidebar })
        break
      case 'settings':
      case 'find':
        dialog(op)
        break
      case 'help':
        dialog('guide')
        break
      case 'export':
        if (scan?.status === 'complete') dialog('export')
        else notify('Open a finished scan to export it.')
        break
      case 'scanFolder':
        void begin()
        break
      case 'scanDrives':
        dialog('batch')
        break
      case 'rescan':
        rescan()
        break
      case 'refresh':
        void refresh(true).catch(report)
        break
      case 'reveal':
        if (selection) reveal(selection)
        break
      case 'copy':
        if (selection) copy(selection.item.path)
        break
      case 'info':
        if (selection) show(!inspect)
        else if (scan && folder) select({ scan: scan.id, item: folder }, true)
        else dialog('coverage')
        break
      case 'back':
        jump(-1)
        break
      case 'forward':
        jump(1)
        break
      case 'up':
        up()
        break
    }
  }
  const model: Model = {
    ...sync,
    basket,
    toggleItem,
    isPicked,
    clearItems: () => fill([]),
    delta,
    route,
    volumes: drives,
    checkingDrives,
    driveError,
    scan,
    volume,
    folder,
    trail,
    tab,
    selection,
    inspect,
    prefs,
    select,
    go,
    focus,
    menu,
    begin,
    modal: dialog,
    set,
    notify,
    refresh,
    report,
    copy,
    reveal,
    save,
  }
  function driveContent() {
    if (!readable || !scan || !volume) return <NoScan />
    if (detail.error) return <ErrorBox error={detail.error} />
    if (!folder) return <SpinnerLine />
    if (tab === 'tree')
      return (
        <Tree
          key={fullPath(scan.id, folder.id)}
          roots={[{ scan, volume, item: folder }]}
          initialOpen="all"
          heading={<h2>Contents</h2>}
          tools={
            <button className="text-action" onClick={() => select({ scan: scan.id, item: folder }, true)}>
              Folder info
            </button>
          }
        />
      )
    return <Analysis key={scan.id + root + tab} />
  }
  return (
    <Context.Provider value={model}>
      <div className="shell">
        <Sidebar />
        <main>
          <Toolbar
            back={() => jump(-1)}
            forward={() => jump(1)}
            canBack={nav.at > 0}
            canForward={nav.at + 1 < nav.list.length}
            up={up}
            rescan={rescan}
          />
          <div className="workspace">
            <section className="body">
              {route.page === 'resources' ? (
                <ResourceMonitor key={JSON.stringify(route)} />
              ) : !loaded ? (
                <SpinnerLine text="Reading mounted drives…" />
              ) : driveError && route.page === 'overview' ? (
                <Empty
                  title="Couldn’t read mounted drives"
                  action={
                    <button className="button" onClick={() => refresh(true).catch(report)}>
                      Retry
                    </button>
                  }
                >
                  {driveError}
                </Empty>
              ) : route.page === 'overview' ? (
                <Overview />
              ) : route.page === 'history' ? (
                <History />
              ) : route.page === 'insights' ? (
                <Insights key={JSON.stringify(route)} />
              ) : route.page === 'recovery' ? (
                <Recovery key={route.plan || 'draft'} />
              ) : route.page === 'reviews' ? (
                <Reviews />
              ) : route.page === 'search' ? (
                <Results key={JSON.stringify(route)} />
              ) : (
                <>
                  <DriveHeader />
                  <div className="drive-layout">
                    {readable && prefs.navigator && <Navigator key={scan!.id} />}
                    <div className="drive-body">{driveContent()}</div>
                  </div>
                </>
              )}
            </section>
            {inspect && selection && scans.some((s) => s.id === selection.scan && canBrowse(s)) && (
              <Inspector key={selection.scan + ':' + selection.item.id} picked={selection} />
            )}
          </div>
          {basket.length > 0 && route.page !== 'recovery' && route.page !== 'resources' && <SelectionBar />}
          {route.page !== 'resources' && <StatusBar />}
        </main>
        {context && <ItemActions {...context} close={() => position(undefined)} />}
        {modal && (
          <Dialogs
            key={modal}
            kind={modal}
            build={build}
            request={request}
            queue={queue}
            progress={progress}
          />
        )}
        {(message || exporting) && (
          <div className={'toast ' + (message?.error ? 'error' : '')} role="status">
            {message?.error && <AlertCircle size={16} />}
            {exporting ? 'Exporting · ' + exporting : message?.text}
            {!exporting && (
              <IconButton label="Dismiss" onClick={() => setMessage(undefined)}>
                <X size={15} />
              </IconButton>
            )}
          </div>
        )}
      </div>
    </Context.Provider>
  )
}
window.addEventListener('unhandledrejection', (e) => console.error(errorText(e.reason)))
createRoot(document.getElementById('root')!).render(<App />)

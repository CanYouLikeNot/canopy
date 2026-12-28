import { join, basename } from 'node:path'
import { homedir } from 'node:os'
import { lstatSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import { ReviewBroker } from './operations'
import { watches } from '../core/live'
import { plans } from '../core/plans'
import { Catalog } from '../core/catalog'
import { execute, api } from '../core/api'
import { volumes, owners, initialDrives } from '../core/volumes'
import { read } from '../core/snapshot'
import { z } from 'zod'
import { resourceSnapshot } from '../core/monitor'

// Only the native bridge requests pre-encoded replies. Structured query rows
// never need to be rebuilt in the main service just to serialise them again.
export class QueryReply {
  constructor(readonly json: string) {}
}
type Pending = { resolve: (v: unknown) => void; reject: (err: Error) => void }
type Slot = { channel: string; worker: Worker; pending: Map<number, Pending>; retire?: NodeJS.Timeout }
type Platform = (
  kind: 'folder' | 'confirm' | 'reveal' | 'copy' | 'privacy' | 'theme' | 'save',
  options: Record<string, any>,
) => Promise<any>

// The system WebKit window and the development Electron harness use the same
// validated command surface. No platform callback is exposed to the page.
export function createService(
  send: (event: string, value?: string) => void,
  platform: Platform,
  workerPath = join(typeof __dirname === 'string' ? __dirname : join(process.cwd(), 'dist'), 'queries.cjs'),
  encodeReplies = false,
) {
  const db = new Catalog()
  const session = randomUUID()
  let maintaining = false,
    watchBusy = false,
    watchTimer: NodeJS.Timeout | undefined
  const reviewInput = { id: z.string().uuid(), rev: z.number().int().positive() }
  const broker = new ReviewBroker(db, async ({ title, detail, button }) => {
    const result = await platform('confirm', {
      type: 'warning',
      buttons: ['Cancel', button],
      cancelId: 0,
      defaultId: 0,
      message: title,
      detail,
      noLink: true,
    })
    return result.response === 1
  })
  let serial = 0
  const queries = new Map<string, Slot>()
  function retire(slot: Slot) {
    if (queries.get(slot.channel) === slot) queries.delete(slot.channel)
    clearTimeout(slot.retire)
    return slot.worker.terminate()
  }
  function query(channel: string, action: string, data: unknown, path?: string) {
    let slot = queries.get(channel)
    if (!slot) {
      // An idle worker can service any channel. Cancellation always owns a whole
      // slot and cannot interrupt a concurrent export, check or live update.
      const idle = Array.from(queries.values()).find((q) => !q.pending.size)
      if (idle) {
        queries.delete(idle.channel)
        idle.channel = channel
        queries.set(channel, idle)
        slot = idle
      }
    }
    if (!slot) {
      const worker = new Worker(workerPath)
      const queue = new Map<number, Pending>()
      const entry: Slot = { channel, worker, pending: queue }
      queries.set(channel, entry)
      slot = entry
      worker.on('message', ({ id, value, json, error, count }) => {
        if (count !== undefined) {
          send('exportProgress', String(count))
          return
        }
        const p = queue.get(id)
        if (!p) return
        queue.delete(id)
        if (error) p.reject(Error(error))
        else p.resolve(typeof json === 'string' ? new QueryReply(json) : value)
        if (!queue.size) {
          if (Array.from(queries.values()).some((q) => q !== entry && !q.pending.size)) void retire(entry)
          else entry.retire = setTimeout(() => void retire(entry), 3600).unref()
        }
      })
      const fail = (e: Error) => {
        clearTimeout(entry.retire)
        for (const p of queue.values()) p.reject(e)
        queue.clear()
        if (queries.get(entry.channel) === entry) queries.delete(entry.channel)
      }
      worker.once('error', fail)
      worker.once('exit', () => fail(Error('Query stopped.')))
    }
    clearTimeout(slot.retire)
    const { worker, pending } = slot
    const id = ++serial
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      worker.postMessage({
        id,
        action,
        data,
        path,
        encode: encodeReplies && (channel === 'tree' || channel === 'analysis' || channel === 'insights'),
      })
    })
  }
  function updateWatcher(enabled: boolean) {
    if (!enabled) {
      clearInterval(watchTimer)
      watchTimer = undefined
      return
    }
    if (watchTimer) return
    watchTimer = setInterval(async () => {
      if (watchBusy || broker.busy || maintaining) return
      watchBusy = true
      send('liveBusy', '1')
      try {
        await query('live', 'pollWatches', {})
      } catch (error) {
        send('busy', error instanceof Error ? error.message : 'Live update failed.')
      } finally {
        watchBusy = false
        send('liveBusy', '0')
      }
    }, 20000)
  }
  async function run(op: string, data: any) {
    switch (op) {
      case 'resourceSnapshot':
        return resourceSnapshot(
          z.strictObject({ identity: z.string().max(79).optional() }).parse(data ?? {}).identity,
        )
      case 'resourceIcons':
        return {}
      case 'reviewProcessStop':
        throw Error('Use the installed Mac window to review a process.')
      case 'open_resource_monitor':
      case 'request_process_stop':
        throw Error('Inspect the process in Resource Monitor.')
      case 'expandBranches':
        return query('tree', op, data)
      case 'sync': {
        db.recover()
        const changes = Number(db.db.prepare('PRAGMA data_version').get()?.data_version)
        const local = db.db.prepare('SELECT total_changes() AS n').get()?.n
        const token = [session, changes, local].join('/')
        if (data?.since === token && !data.initial) return null
        const live = watches(db)
        updateWatcher(live.some((w) => w.enabled))
        const scans = db.scans()
        let initial
        if (data?.initial) {
          try {
            initial = initialDrives(scans)
          } catch {
            initial = []
          }
        }
        return {
          changes,
          token,
          initial,
          watches: live,
          plans: plans(db, { limit: 100 }).plans,
          scans,
          presets: db.presets(),
          reviews: db.notes(),
          cacheBytes: db.db.prepare('SELECT sum(cacheBytes) AS bytes FROM scans').get()?.bytes || 0,
        }
      }
      case 'previewPlan': {
        const { id, rev } = z.strictObject(reviewInput).parse(data)
        return broker.preview(id, rev)
      }
      case 'confirmPlan': {
        const { id, rev, token } = z.strictObject({ ...reviewInput, token: z.string().uuid() }).parse(data)
        return broker.approve(id, rev, token)
      }
      case 'restorePlan': {
        const { id, rev } = z.strictObject(reviewInput).parse(data)
        return broker.restore(id, rev)
      }
      case 'pickDestination': {
        const { filePaths } = await platform('folder', {
          title: 'Choose an existing destination folder',
          properties: ['openDirectory', 'dontAddToRecent'],
        })
        return filePaths[0] || null
      }
      case 'compactIndex': {
        if (maintaining) throw Error('An index is already being compressed.')
        const a = z.strictObject({ scan: z.string().uuid(), rev: z.number().int().positive() }).parse(data)
        const scan = db.scan(a.scan)
        if (scan.status !== 'complete' || scan.rev !== a.rev)
          throw Error('This index has changed. Reload history.')
        maintaining = true
        try {
          const answer = await platform('confirm', {
            type: 'question',
            buttons: ['Cancel', 'Compress index'],
            cancelId: 0,
            defaultId: 0,
            message: 'Compress the Canopy index for “' + scan.label + '”?',
            detail:
              new Date(scan.finished).toLocaleString('en-GB') +
              '\n\nCanopy will verify an identical compressed copy before replacing this local index. Original files and folders stay in place. Shared blocks can affect the actual difference.',
            noLink: true,
          })
          if (answer.response !== 1) return null
          return await query('maintenance', 'compactIndex', a)
        } finally {
          maintaining = false
        }
      }
      case 'releaseIndex': {
        const a = z.strictObject({ scan: z.string().uuid(), rev: z.number().int().positive() }).parse(data)
        const scan = db.scan(a.scan)
        if (scan.kept || scan.rev !== a.rev || scan.status !== 'complete')
          throw Error('This index has changed. Check Scan history and try again.')
        const size = (scan.cacheBytes / 1000000).toLocaleString('en-GB', { maximumFractionDigits: 2 })
        const result = await platform('confirm', {
          type: 'warning',
          buttons: ['Cancel', 'Remove Index'],
          cancelId: 0,
          defaultId: 0,
          message: 'Remove the local index for “' + scan.label + '”?',
          detail:
            'Scanned ' +
            new Date(scan.finished).toLocaleString('en-GB') +
            ' · ' +
            size +
            ' MB\n\nYou’ll keep totals and notes. You’ll lose this folder tree and comparisons that use it. This can’t be undone. Files on the scanned drive stay in place.',
          noLink: true,
        })
        if (result.response !== 1) return null
        return db.releaseIndex(a.scan, a.rev)
      }
      case 'pickFolder': {
        const { filePaths } = await platform('folder', {
          title: 'Choose a folder to scan',
          properties: ['openDirectory', 'dontAddToRecent'],
        })
        return filePaths[0] || null
      }
      case 'finder': {
        const a = z.strictObject({ scan: z.string().uuid(), node: z.number().int().positive() }).parse(data)
        const { scan, item } = read(db, a.scan, (s) => ({ scan: s.scan, item: s.detail(a.node).item }))
        if (!(await volumes(true)).some((v) => v.id === scan.volume.id && v.mount === scan.volume.mount))
          throw Error('The original volume is offline or mounted elsewhere.')
        try {
          lstatSync(item.path)
        } catch {
          throw Error('This path is no longer available. Try rescanning.')
        }
        await platform('reveal', { path: item.path })
        return
      }
      case 'copy':
        await platform('copy', { text: z.string().max(131072).parse(data) })
        return true
      case 'owner':
        return owners([z.number().int().min(-1).max(4294967295).parse(data)])
      case 'privacy':
        return platform('privacy', {})
      case 'theme':
        await platform('theme', { value: z.enum(['light', 'dark', 'system']).parse(data) })
        return true
      case 'export': {
        const format = z.enum(['csv', 'html', 'json']).parse(data.format)
        const scan = db.scan(z.string().uuid().parse(data.scan))
        const file = basename(scan.label)
          .replace(/[^\p{L}\p{N} ._-]/gu, '-')
          .slice(0, 90)
        const target = await platform('save', {
          title: 'Export Canopy report',
          defaultPath: join(
            homedir(),
            'Documents',
            file + ' · ' + new Date().toISOString().slice(0, 10) + '.' + format,
          ),
          filters: [{ name: format.toUpperCase(), extensions: [format] }],
          properties: ['createDirectory', 'dontAddToRecent'],
        })
        if (target.canceled || !target.filePath) return null
        return query('exports', 'exportFile', data, target.filePath)
      }
      case 'cancelQuery': {
        const channel = queries.get('analysis')
        if (channel) {
          await retire(channel)
        }
        return
      }
      case 'execute_cleanup_plan':
        throw Error('Use the Recovery page to review this plan.')
      case 'open_in_canopy':
        throw Error('Pick a saved scan in the sidebar.')
    }
    if (!Object.hasOwn(api, op)) throw Error('Unrecognised Canopy action.')
    if (
      ['search_items', 'breakdown', 'duplicate_candidates', 'duplicate_members', 'compare_scans'].includes(op)
    )
      return query('analysis', op, data)
    if (
      [
        'application_storage',
        'developer_storage',
        'scan_coverage',
        'system_storage',
        'storage_timeline',
        'explain_growth',
        'index_storage',
        'find_duplicate_sets',
      ].includes(op)
    )
      return query('insights', op, data)
    if (['verify_duplicates', 'locate_copies', 'estimate_recovery', 'preview_cleanup_plan'].includes(op))
      return query('verify', op, data)
    if (['refresh_scan', 'scan_changes'].includes(op)) return query('live', op, data)
    if (['list_children', 'get_item', 'list_issues'].includes(op)) return query('tree', op, data)
    return execute(db, op, data)
  }

  return {
    run,
    busy: () =>
      broker.busy ||
      maintaining ||
      watchBusy ||
      [...queries.values()].some((q) => ['live', 'exports'].includes(q.channel) && q.pending.size > 0),
    canSleep: () =>
      !watchTimer &&
      !watchBusy &&
      !broker.hasPreview &&
      !broker.busy &&
      !maintaining &&
      ![...queries.values()].some((q) => q.pending.size > 0),
    stopWatching: () => updateWatcher(false),
    close() {
      clearInterval(watchTimer)
      broker.invalidate()
      for (const q of queries.values()) void retire(q)
      db.close()
    },
  }
}

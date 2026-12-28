// Deliberately outside core/api, the MCP, and the CLI. The native confirmation
// callback exists only in the desktop main process. A preview is single-use.
import { execFile } from 'node:child_process'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { helper } from '../core/paths'
import type { Catalog } from '../core/catalog'
import { inspect, resolveRefs } from '../core/recovery'
import { volumes, identify } from '../core/volumes'
import {
  actionNames,
  plan,
  preflight,
  storePlan,
  summary,
  checkActivity,
  checkItem,
  destination,
  ensureAbsent,
  pathGuard,
  type Plan,
  type Review,
  type ResultRow,
  type Receipt,
  type SpaceReading,
} from '../core/plans'
type Confirmation = { title: string; button: string; detail: string }
type Answer = (message: Confirmation) => Promise<boolean>
type Request = {
  action: 'move' | 'bin' | 'archive' | 'restore'
  source: string
  target: string
  stamp: string
  parent: string
  destinationParent: string
}
type Response = { path: string; confirmed: boolean; verified: boolean; targetStamp?: string }
function invoke(request: Request) {
  const path = join(dirname(helper()), 'canopy-transfer')
  return new Promise<Response>((resolve, reject) => {
    const child = execFile(path, [], { maxBuffer: 262144 }, (err, out, stderr) => {
      if (err) {
        reject(
          Error(
            stderr?.trim().slice(0, 300) ||
              'The operation was interrupted. Check both locations before retrying.',
          ),
        )
        return
      }
      try {
        resolve(JSON.parse(out))
      } catch {
        reject(Error('No receipt returned. Check Finder.'))
      }
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end(JSON.stringify(request))
  })
}
async function space(paths: string[]) {
  const drives = await volumes(true)
  const groups = new Map<string, SpaceReading>()
  for (const path of paths) {
    const mount = identify(path).mount
    const v = drives.find((row) => row.mount === mount)
    if (!v) throw Error('The drive is unavailable.')
    if (!groups.has(v.group))
      groups.set(v.group, { group: v.group, name: v.name, before: v.free, after: null, delta: null })
  }
  return [...groups.values()]
}
async function measureAfter(rows: SpaceReading[]) {
  try {
    const drives = await volumes(true)
    for (const r of rows) {
      const d = drives.find((v) => v.group === r.group)
      if (d) {
        r.after = d.free
        r.delta = d.free - r.before
      }
    }
  } catch {
    /* Keep the receipt even when a drive was ejected before the final reading. */
  }
}
function message(e: unknown) {
  return e instanceof Error ? e.message : 'Operation interrupted. Inspect the recorded paths.'
}
function confirmText(review: Review): Confirmation {
  const p = review.plan
  const lines = review.checks.map((row, i) => {
    const where =
      p.action === 'bin' ? 'Bin' : row.target + (p.action === 'archive_bin' ? ' · then original to Bin' : '')
    return (
      i +
      1 +
      '. ' +
      row.source.path +
      '\n    → ' +
      where +
      (row.warnings.length ? '\n    ' + row.warnings.join(' ') : '')
    )
  })
  const detail =
    lines.join('\n\n') +
    '\n\n' +
    (p.action === 'archive'
      ? 'Originals stay in place.'
      : p.action === 'move'
        ? 'Original paths will change.'
        : 'The Bin is not emptied. Space usually remains allocated until you empty it yourself.') +
    ' Execution stops at the first error. Check the receipt for any completed items.'
  return {
    title:
      'Confirm ' +
      review.checks.length +
      (review.checks.length === 1 ? ' item' : ' items') +
      ' · revision ' +
      p.rev,
    button: actionNames[p.action],
    detail,
  }
}
async function executeApproved(c: Catalog, approved: Review) {
  const p = approved.plan
  const reading = await space([
    ...p.items.map((i) => dirname(i.path)),
    ...(p.destination ? [p.destination] : []),
  ])
  const receipt: Receipt = { started: Date.now(), finished: null, space: reading, rows: [] }
  let running = storePlan(c, { ...p, status: 'running', receipt }, p.rev)
  for (const item of approved.checks) {
    const row: ResultRow = {
      source: item.source.path,
      target: '',
      confirmed: false,
      verified: false,
      parent: item.parent,
      identity: item.identity,
    }
    receipt.rows.push(row)
    try {
      running = storePlan(c, { ...running, receipt }, running.rev)
      await volumes(true)
      const [sel] = resolveRefs(c, [item.source])
      const fresh = await checkItem(c, p, item.source, sel, await destination(c, p))
      if (JSON.stringify(fresh) !== JSON.stringify(item))
        throw Error('The selection changed since approval. Nothing further will run.')
      const params = {
        source: row.source,
        target: item.target,
        parent: item.parent,
        destinationParent: item.destinationParent,
        stamp: item.stamp,
      }
      let result: Response
      if (p.action === 'archive' || p.action === 'archive_bin') {
        row.archive = item.target
        result = await invoke({ ...params, action: 'archive' })
        row.verified = result.verified && result.confirmed && result.path === item.target
        if (!row.verified || !result.targetStamp)
          throw Error('No verified archive receipt. The source was kept.')
        row.target = result.path
        running = storePlan(c, { ...running, receipt }, running.rev)
        if (p.action === 'archive_bin') {
          await volumes(true)
          const target = await destination(c, p)
          if (
            !target ||
            target.signature !== item.destinationParent ||
            target.volume.id !== item.destinationId
          )
            throw Error('Archive drive changed. The source was kept.')
          const ready = await inspect([row.archive])
          if (ready.skipped || ready.stamp !== result.targetStamp)
            throw Error('Verified copy changed. The source was kept.')
          pathGuard(
            c,
            row.source,
            (await volumes()).find((v) => v.id === sel.scan.volume.id) ?? sel.scan.volume,
          )
          await checkActivity(row.source, sel.item.kind === 0)
          if ((await inspect([row.archive])).stamp !== result.targetStamp)
            throw Error('Archive changed before the Bin step.')
          result = await invoke({ ...params, action: 'bin' })
        }
      } else result = await invoke({ ...params, action: p.action })
      row.target = result.path
      row.confirmed = result.confirmed
      if (!row.confirmed)
        throw Error(
          'macOS reported completion but the result could not be rechecked. Inspect Finder before continuing.',
        )
      if (p.action !== 'archive') {
        const current = await inspect([row.target])
        if (current.skipped || current.identity !== row.identity)
          throw Error(
            'Moved item could not be identified for automatic undo. Use Finder to check its location.',
          )
        row.stamp = current.stamp
      }
      running = storePlan(c, { ...running, receipt }, running.rev)
    } catch (e) {
      receipt.error = row.error = message(e)
      break
    }
  }
  await measureAfter(receipt.space)
  receipt.finished = Date.now()
  const status = receipt.error
    ? receipt.rows.some((r) => r.confirmed || r.verified || r.target)
      ? 'partial'
      : 'failed'
    : 'completed'
  return storePlan(c, { ...running, status, receipt }, running.rev)
}
export function undoable(p: Plan) {
  return (
    (p.action !== 'archive' &&
      ['completed', 'partial'].includes(p.status) &&
      p.receipt?.rows.filter((r) => r.confirmed && r.stamp && !r.restored)) ||
    []
  )
}
async function checkRestore(c: Catalog, row: ResultRow) {
  ensureAbsent(row.source)
  const original = identify(dirname(row.source))
  const current = identify(dirname(row.target))
  if (original.signature !== row.parent || original.mount !== current.mount)
    throw Error('The original parent or volume changed. Use Finder to inspect both locations.')
  const volume = (await volumes(true)).find((v) => v.mount === original.mount)
  if (!volume) throw Error('Reconnect the original drive.')
  pathGuard(c, row.source, volume)
  const actual = await inspect([row.target])
  if (
    !row.stamp ||
    actual.stamp !== row.stamp ||
    actual.identity !== row.identity ||
    actual.skipped ||
    actual.protectedEntries
  )
    throw Error('The moved item has changed. Undo is unavailable.')
  await checkActivity(row.target, actual.folders > 0)
  return {
    action: 'restore' as const,
    source: row.target,
    target: row.source,
    stamp: row.stamp,
    parent: current.signature,
    destinationParent: original.signature,
  }
}
export class ReviewBroker {
  private current?: { token: string; review: Review; expires: number }
  busy = false
  constructor(
    readonly c: Catalog,
    private confirm: Answer,
  ) {}
  get hasPreview() {
    return Boolean(this.current && this.current.expires > Date.now())
  }
  invalidate() {
    this.current = undefined
  }
  async preview(id: string, rev: number) {
    if (this.busy) throw Error('Another action is in progress.')
    this.invalidate()
    const review = await preflight(this.c, id, rev)
    const token = review.allowed ? randomUUID() : null
    if (token) this.current = { review, token, expires: Date.now() + 300000 }
    return { ...summary(review), token }
  }
  async approve(id: string, rev: number, token: string) {
    const ticket = this.current
    this.invalidate()
    if (
      this.busy ||
      !ticket ||
      ticket.token !== token ||
      ticket.review.plan.id !== id ||
      ticket.review.plan.rev !== rev ||
      Date.now() >= ticket.expires
    )
      throw Error('Review this exact revision again. The preview is missing or expired.')
    this.busy = true
    try {
      plan(this.c, id, rev)
      if (!(await this.confirm(confirmText(ticket.review)))) return null
      if (Date.now() >= ticket.expires) throw Error('This preview expired. Review the plan again.')
      const live = await preflight(this.c, id, rev)
      if (!live.allowed || live.digest !== ticket.review.digest)
        throw Error('The plan or its files changed after preview. Review again.')
      return await executeApproved(this.c, live)
    } finally {
      this.busy = false
    }
  }
  async restore(id: string, rev: number) {
    if (this.busy) throw Error('Another action is in progress.')
    this.invalidate()
    const p = plan(this.c, id, rev)
    const rows = undoable(p)
    if (!rows.length || !p.receipt) throw Error('There are no verified moves to undo.')
    this.busy = true
    try {
      for (const row of rows) await checkRestore(this.c, row)
      if (
        !(await this.confirm({
          title: 'Restore the original paths?',
          button: 'Restore items',
          detail:
            rows.map((r) => r.target + '\n    → ' + r.source).join('\n\n') +
            '\n\nVerified archive copies stay in place. Existing paths will never be replaced.',
        }))
      )
        return null
      const receipt = p.receipt
      receipt.restoreSpace = await space(rows.map((r) => dirname(r.source)))
      let running = storePlan(this.c, { ...p, receipt, status: 'restoring' }, rev)
      for (const row of rows) {
        try {
          const result = await invoke(await checkRestore(this.c, row))
          if (!result.confirmed || result.path !== row.source)
            throw Error('Recheck the restored path in Finder.')
          row.restored = Date.now()
          delete row.restoreError
          running = storePlan(this.c, { ...running, receipt }, running.rev)
        } catch (e) {
          row.restoreError = message(e)
          break
        }
      }
      await measureAfter(receipt.restoreSpace)
      const status = rows.every((r) => r.restored) ? 'restored' : 'partial'
      return storePlan(this.c, { ...running, receipt, status }, running.rev)
    } finally {
      this.busy = false
    }
  }
}

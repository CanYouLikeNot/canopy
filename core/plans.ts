import { randomUUID, createHash } from 'node:crypto'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, isAbsolute, resolve } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { lstatSync, realpathSync, accessSync, constants, existsSync } from 'node:fs'
import type { Catalog } from './catalog'
import type { Volume } from './types'
import {
  canonical,
  inside,
  distinctRoots,
  resolveRefs,
  inspect,
  reportSpace,
  differentDrive,
  type Ref,
  type Selected,
} from './recovery'
import { identify, volumes } from './volumes'
import { mounted } from './refresh'
import { matchesHint } from './allocation'
const run = promisify(execFile)
export const actions = ['bin', 'move', 'archive', 'archive_bin'] as const
export type ActionKind = (typeof actions)[number]
export type Draft = { name: string; action: ActionKind; items: Ref[]; destination?: string; note?: string }
export const actionNames = {
  bin: 'Move to Bin',
  move: 'Move to folder',
  archive: 'Archive a verified copy',
  archive_bin: 'Archive, verify and move originals to Bin',
}
export type Source = Ref & {
  path: string
  drive: string
  allocated: number
  kind: number
  files: number
  logical: number
}
export type ResultRow = {
  source: string
  target: string
  archive?: string
  verified: boolean
  confirmed: boolean
  stamp?: string
  parent?: string
  identity?: string
  error?: string
  restored?: number
  restoreError?: string
}
export type SpaceReading = {
  group: string
  name: string
  before: number
  after: number | null
  delta: number | null
}
export type Receipt = {
  started: number
  finished: number | null
  rows: ResultRow[]
  space: SpaceReading[]
  error?: string
  restoreSpace?: SpaceReading[]
}
export type Plan = Omit<Draft, 'items'> & {
  items: Source[]
  id: string
  rev: number
  created: number
  modified: number
  status:
    | 'draft'
    | 'review'
    | 'running'
    | 'completed'
    | 'partial'
    | 'failed'
    | 'cancelled'
    | 'restoring'
    | 'restored'
  receipt?: Receipt
}
type Entry = Record<string, unknown>
function decode(row?: Entry): Plan {
  if (!row) throw Error('Plan not found.')
  const p = JSON.parse(String(row.data)) as Plan
  if (p.rev !== row.rev || p.id !== row.id || p.status !== row.status)
    throw Error('Cannot validate this plan.')
  return p
}
export function plan(c: Catalog, id: string, rev?: number) {
  const current = decode(c.db.prepare('SELECT * FROM recovery_plans WHERE id=?').get(id))
  if (rev !== undefined && current.rev !== rev)
    throw Error('The plan has changed. Review the latest revision.')
  return current
}
export function plans(c: Catalog, a: { limit?: number; offset?: number; active?: boolean } = {}) {
  const limit = Math.min(a.limit ?? 40, 200),
    offset = a.offset || 0
  const rows = c.db
    .prepare(
      'SELECT * FROM recovery_plans ' +
        (a.active ? "WHERE status IN ('draft','review','running','restoring') " : '') +
        'ORDER BY modified DESC,rowid DESC LIMIT ? OFFSET ?',
    )
    .all(limit + 1, offset)
  return {
    plans: rows.slice(0, limit).map((r) => {
      const p = decode(r)
      return {
        id: p.id,
        rev: p.rev,
        name: p.name,
        action: p.action,
        count: p.items.length,
        modified: p.modified,
        status: p.status,
        allocated: p.items.reduce((n, i) => n + i.allocated, 0),
      }
    }),
    nextOffset: rows.length > limit ? offset + limit : null,
  }
}
const editable = (p: Plan) => p.status === 'draft' || p.status === 'review'
export function storePlan(c: Catalog, current: Plan, expected: number) {
  return c.transaction(() => {
    const next = { ...current, modified: Date.now(), rev: expected + 1 }
    const values = [next.rev, next.status, next.modified, JSON.stringify(next), next.id] as const
    if (expected) {
      const change = c.db
        .prepare('UPDATE recovery_plans SET rev=?,status=?,modified=?,data=? WHERE id=? AND rev=?')
        .run(...values, expected)
      if (!change.changes) throw Error('The plan has changed. Review it again.')
    } else
      c.db.prepare('INSERT INTO recovery_plans(rev,status,modified,data,id) VALUES(?,?,?,?,?)').run(...values)
    c.db.prepare('DELETE FROM plan_sources WHERE plan=?').run(next.id)
    if (editable(next) || next.status === 'running') {
      for (const id of new Set(next.items.map((i) => i.scan))) {
        if (c.scan(id).status !== 'complete') throw Error('A source scan is no longer retained.')
        c.db.prepare('INSERT INTO plan_sources VALUES(?,?)').run(next.id, id)
      }
    }
    return next
  })
}
const dangerousChars = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/
export function savePlan(c: Catalog, a: Draft & { id?: string; expected_revision: number }) {
  const current = a.id ? plan(c, a.id, a.expected_revision) : null
  if (current && !editable(current)) throw Error('A finalised plan cannot be edited. Create a new plan.')
  if (!current && a.expected_revision !== 0) throw Error('Use revision 0 to create a plan.')
  if (!a.name.trim() || dangerousChars.test(a.name) || a.items.length === 0 || a.items.length > 25)
    throw Error('Enter a name and choose 1 to 25 items.')
  if (
    a.destination &&
    (!isAbsolute(a.destination) ||
      resolve(a.destination) !== a.destination ||
      dangerousChars.test(a.destination))
  )
    throw Error('Choose an exact, absolute destination folder.')
  const selected = resolveRefs(c, a.items)
  if (distinctRoots(selected).length !== selected.length)
    throw Error('Remove duplicate or nested selections before continuing.')
  const items = selected.map(({ ref, item, scan }) => ({
    scan: ref.scan,
    node: ref.node,
    path: item.path,
    drive: scan.volume.name,
    allocated: item.allocated,
    logical: item.logical,
    files: item.files,
    kind: item.kind,
  }))
  return storePlan(
    c,
    {
      id: current?.id ?? randomUUID(),
      rev: 0,
      name: a.name.trim(),
      note: a.note,
      action: a.action,
      destination: a.action === 'bin' ? undefined : a.destination,
      items,
      created: current?.created || Date.now(),
      modified: 0,
      status: 'draft',
    },
    a.expected_revision,
  )
}
export function changePlan(c: Catalog, id: string, rev: number, status: 'review' | 'cancelled') {
  const p = plan(c, id, rev)
  if (!editable(p)) throw Error('Only a draft or pending plan can change.')
  return storePlan(c, { ...p, status }, rev)
}
export function planLink(p: Plan) {
  return 'canopy://plan/' + p.id + '/' + p.rev
}
const backups =
  /(^|\/)(?:\.?TimeMachine|\.?Time Machine|backups?\.backupdb|\.?backups?(?: - .*| \d+)?|.*\.(?:sparsebundle|backupbundle|photoslibrary|photolibrary|keychain-db|timemachine|backup)|\.MobileBackups|\.Spotlight-V100|\.fseventsd|\.Trashes|\.Trash)(?:\/|$)/i
const restricted =
  /(^|\/)(?:\.git|\.hg|\.svn|\.ssh|\.aws|\.gnupg|\.codex|\.config|\.kube|\.docker|\.hermes|\.claude|\.keys|\.password-store|Keychains|CloudStorage|Mobile Documents|iCloud Drive(?: \(Archive\))?|Dropbox|OneDrive[^/]*|Google Drive|[^/]+\.(?:app|framework|xcodeproj|rbxlx?|rbxmx?|xcarchive|xcworkspace|entitlements|mobileprovision|p12|pem|key|dmg|sparseimage)|id_rsa|id_ed25519|\.env(?:\..*)?|RobloxStudioAutosaves|Autosave Information|Mail|Messages)(?:\/|$)/i
function normal(value: string) {
  return canonical(value).normalize('NFC').toLowerCase()
}
function protectedNote(c: Catalog, path: string) {
  const p = normal(path)
  const notes = c.db.prepare(
    "SELECT n.relative,(SELECT s.path FROM scans s WHERE s.target=n.target ORDER BY s.rowid DESC LIMIT 1) AS root FROM notes n WHERE n.label='keep' OR n.favourite=1",
  )
  for (const row of notes.iterate()) {
    if (!row.root) continue
    const kept = normal(join(String(row.root), String(row.relative)))
    if (inside(p, kept) || inside(kept, p)) return true
  }
  return false
}
export function pathGuard(c: Catalog, path: string, v: Volume, destination = false) {
  const p = canonical(path),
    key = normal(p),
    home = normal(homedir())
  const archiveFolder =
    destination && v.kind === 'external' && v.role !== 'Backup' && inside(v.mount, path) && path !== v.mount
  const backupPath = archiveFolder ? path.slice(v.mount.length) : p
  if (dangerousChars.test(path) || path.includes('\ufffd'))
    throw Error('Names with control or ambiguous characters cannot be actioned.')
  if (
    p === '/' ||
    (!destination && p === canonical(v.mount)) ||
    v.aux ||
    v.readOnly ||
    !['internal', 'external', 'image'].includes(v.kind) ||
    ['Backup', 'Preboot', 'VM', 'Recovery', 'System', 'Update'].includes(v.role) ||
    backups.test(backupPath) ||
    (!archiveFolder && backups.test(v.name)) ||
    restricted.test(p)
  )
    throw Error('Protected system, backup, cloud, application, source or private path.')
  if (
    inside(key, normal(c.home)) ||
    inside(normal(c.home), key) ||
    inside(normal(join(homedir(), 'Library/Application Support/Canopy')), key) ||
    inside(normal(join(homedir(), 'Library/Application Support/Canopy 2')), key)
  )
    throw Error('Canopy’s working folders are protected.')
  if (v.kind === 'internal') {
    const temp = normal(realpathSync(tmpdir()))
    if (!(inside(home, key) || inside(temp, key)) || key === home || key === temp)
      throw Error('Only your own folders can be selected on the internal SSD.')
    if (
      [
        '/desktop',
        '/documents',
        '/downloads',
        '/library',
        '/movies',
        '/music',
        '/pictures',
        '/public',
        '/applications',
      ].some((suffix) => key === home + suffix) &&
      !destination
    )
      throw Error('Choose an item inside this protected home folder.')
    if (
      inside(home + '/library', key) &&
      !inside(home + '/library/caches', key) &&
      !inside(home + '/library/logs', key)
    )
      throw Error('Application support, preferences and containers are protected.')
  }
  if (protectedNote(c, path)) throw Error('An overlapping path is marked Keep or is a favourite.')
  for (
    let ancestor = destination ? p : dirname(p);
    ancestor !== dirname(ancestor) && ancestor !== canonical(v.mount) && normal(ancestor) !== home;
    ancestor = dirname(ancestor)
  ) {
    if (
      [
        '.git',
        '.svn',
        '.hg',
        'default.project.json',
        'Package.swift',
        'Cargo.toml',
        'package.json',
        'pyproject.toml',
        'go.mod',
        'aftman.toml',
        'settings.gradle',
        'Gemfile',
        'CMakeLists.txt',
      ].some((n) => existsSync(join(ancestor, n)))
    )
      throw Error('This item is inside a protected project.')
  }
}
export async function checkActivity(path: string, folder: boolean) {
  try {
    await run('/usr/sbin/lsof', ['-nP', '-F', 'p', ...(folder ? ['+D', path] : ['--', path])], {
      timeout: 20000,
      maxBuffer: 1024 * 1024,
    })
  } catch (e) {
    const error = e as { code?: number; stderr?: string; stdout?: string }
    if (error.code === 1 && !error.stderr?.trim() && !error.stdout?.trim()) return
    throw Error('Could not rule out open files. Close apps using this item and retry.')
  }
  throw Error('The item is in use. Close the relevant app before continuing.')
}
export function ensureAbsent(path: string) {
  const existing = lstatSync(path, { throwIfNoEntry: false })
  if (existing) throw Error('The destination already exists. Canopy never overwrites it.')
}
function parentKey(path: string) {
  const parent = dirname(path)
  accessSync(parent, constants.W_OK | constants.X_OK)
  return identify(parent).signature
}
export async function destination(c: Catalog, p: Plan) {
  if (p.action === 'bin') return null
  const path = p.destination
  if (!path) throw Error('Choose a destination folder first.')
  if (!lstatSync(path).isDirectory() || realpathSync(path) !== path)
    throw Error('Choose an existing folder without symbolic links.')
  const { signature, mount } = identify(path)
  const volume = (await volumes()).find((v) => v.mount === mount)
  if (!volume) throw Error('Reconnect the destination drive.')
  pathGuard(c, path, volume, true)
  if (p.action !== 'move' && !['external', 'image'].includes(volume.kind))
    throw Error('Choose a folder on an external drive or mounted archive image.')
  accessSync(path, constants.W_OK | constants.X_OK)
  return { path, volume, signature }
}
export type Checked = {
  source: Source
  target: string
  stamp: string
  identity: string
  parent: string
  destinationParent: string
  destinationId: string
  space: ReturnType<typeof reportSpace>
  warnings: string[]
}
export async function checkItem(
  c: Catalog,
  p: Plan,
  source: Source,
  selection: Selected,
  dest: Awaited<ReturnType<typeof destination>>,
) {
  const { scan, item } = selection
  if (item.path !== source.path || source.node === 1 || !item.parent)
    throw Error('Choose an item below the scan root.')
  if (item.skips || item.flags & 2 || item.kind === 4)
    throw Error('The scan has skipped, cloud-only or linked entries in this item.')
  const { volume } = await mounted(c, scan)
  pathGuard(c, item.path, volume)
  const parent = parentKey(item.path)
  const warnings: string[] = []
  let target = ''
  if (dest) {
    if (p.action === 'move' && dest.volume.id !== volume.id)
      throw Error('Move needs the same volume. Use Archive to make a verified external copy.')
    if (p.action !== 'move' && dest.volume.id === volume.id)
      throw Error('Choose another volume for the archive.')
    if (p.action !== 'move' && !differentDrive(volume, dest.volume)) {
      if (p.action === 'archive_bin')
        throw Error('Archive and Bin requires a demonstrably separate physical disk.')
      warnings.push('A physically independent backup cannot be confirmed.')
    }
    if (p.action !== 'move' && dest.volume.encrypted !== true)
      warnings.push('Destination encryption is unconfirmed or off.')
    target = join(dest.path, basename(item.path))
    if (p.items.some((v) => inside(normal(v.path), normal(target))))
      throw Error('The destination overlaps the selection.')
    if (protectedNote(c, target) || restricted.test(target) || backups.test(basename(target)))
      throw Error('The target is protected.')
    ensureAbsent(target)
  }
  const live = await inspect([item.path])
  if (
    live.skipped ||
    live.cloud ||
    live.protectedEntries ||
    live.hardLinkGroups ||
    live.truncated ||
    !live.identity
  )
    throw Error('Protected, linked, cloud-only or unreadable entries prevent this operation.')
  if (
    !matchesHint(selection.hint, live.identity.split('.')[1]) ||
    live.modified !== item.modified ||
    live.files !== item.files ||
    live.folders !== item.folders + Number(item.kind === 0) ||
    live.logical !== item.logical
  )
    throw Error('This item has changed since the scan. Refresh it and review again.')
  if (live.newest > Date.now() / 1000 - 7 * 86400) warnings.push('Modified in the past seven days.')
  await checkActivity(item.path, item.kind === 0)
  return {
    source,
    target,
    stamp: live.stamp,
    identity: live.identity,
    parent,
    destinationParent: dest?.signature || '',
    destinationId: dest?.volume.id || '',
    space: reportSpace(live),
    warnings,
  }
}
export async function preflight(c: Catalog, id: string, rev: number) {
  const p = plan(c, id, rev)
  if (!editable(p)) throw Error('This plan cannot run again.')
  await volumes(true)
  const checks: Checked[] = [],
    blocks: { path: string; reason: string }[] = []
  const dest = await destination(c, p)
  const selections = resolveRefs(c, p.items)
  if (distinctRoots(selections).length !== p.items.length)
    throw Error('The selection contains overlapping sources.')
  for (let i = 0; i < p.items.length; i++) {
    const source = p.items[i]
    try {
      const check = await checkItem(c, p, source, selections[i], dest)
      if (check.target && checks.some((r) => normal(r.target) === normal(check.target)))
        throw Error('Two items would use the same destination name.')
      checks.push(check)
    } catch (e) {
      blocks.push({ path: source.path, reason: e instanceof Error ? e.message : 'Could not validate item.' })
    }
  }
  const logical = checks.reduce((n, r) => n + r.space.logical, 0)
  if (dest && p.action !== 'move' && dest.volume.free < logical + 128e6)
    blocks.push({
      path: dest.path,
      reason: 'Not enough free space for the logical size plus 128 MB working space.',
    })
  const digest = createHash('sha256').update(JSON.stringify({ p, checks, blocks })).digest('hex')
  plan(c, id, rev)
  return {
    plan: p,
    checks,
    blocks,
    allowed: blocks.length === 0 && p.items.length === checks.length,
    logical,
    privateBytes: checks.reduce((n, i) => n + i.space.privateBytes, 0),
    unknownBytes: checks.reduce((n, i) => n + i.space.unknownBytes, 0),
    digest,
    at: Date.now(),
  }
}
export type Review = Awaited<ReturnType<typeof preflight>>
export function summary(review: Review) {
  const { plan: p, checks, blocks, allowed, logical, privateBytes, unknownBytes, at } = review
  return {
    id: p.id,
    rev: p.rev,
    status: p.status,
    action: p.action,
    at,
    allowed,
    blocks,
    logical,
    privateBytes,
    unknownBytes,
    items: checks.map((r) => ({
      source: r.source.path,
      target: r.target,
      space: r.space,
      warnings: r.warnings,
    })),
    notice:
      'Preview only. No files were changed. The desktop app must show this exact selection for explicit approval. The Bin does not release space immediately.',
  }
}

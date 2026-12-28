import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { startCheck, status as checkStatus, checks, stopCheck } from './checks'
import { refreshScan, changedPaths } from './refresh'
import { setWatch, watches } from './live'
import { estimateRecovery, verifyDuplicates, duplicateSets, locateCopies } from './recovery'
import { coverage, developerStorage, appStorage, systemStorage } from './insights'
import { timeline, growth } from './history'
import { indexReport } from './indexes'
import { actions, savePlan, plan, plans, changePlan, preflight, summary, planLink } from './plans'
import { allocation } from './allocation'
import { Catalog } from './catalog'
import { read } from './snapshot'
import { sorts, facets, labels } from './types'
import { processInfo, processPage, openMonitor, resourceOverview, sampleResources } from './monitor'
import { processKey, resourceSorts } from './resources'
import { owners, volumes, uniqueCapacity } from './volumes'

export const link = (scan: string, node = 1) => 'canopy://scan/' + scan + '/' + node
const id = z.string().uuid()
const number = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const page = { limit: z.number().int().min(1).max(2000).optional(), offset: number.optional() }
const metric = z.enum(['allocated', 'logical', 'files']).optional()
const base = {
  scan: id,
  node: z.number().int().positive().optional().describe('Node number in this scan, 1 is the root.'),
  metric,
}
const region = { ...base, ...page }
const order = { sort: z.enum(sorts).optional(), ascending: z.boolean().optional() }
const kind = z.enum(['files', 'folders', 'all']).optional()
const hidden = z.boolean().optional().describe('Set false to hide dot files and items marked hidden.')
const filters = {
  ...order,
  kind,
  hidden,
  metric,
  search: z.string().max(512).optional().describe('Substring of the item name.'),
  pattern: z.boolean().optional().describe('Match the whole name using * and ? wildcards instead.'),
  minBytes: number.optional(),
  maxBytes: number.optional(),
  since: number.optional().describe('Modified on or after this Unix second.'),
  before: number.optional().describe('Modified before this Unix second.'),
  facet: z.enum(facets).optional(),
  label: z.string().max(256).optional(),
}
const name = z.string().trim().min(1).max(160)
const expected = number.describe('Current rev from the latest read. Use 0 to create.')
const relative = z
  .string()
  .max(32768)
  .describe('Exact path relative to the scan root. Use an empty string for the root.')
const target = z.string().max(131072).optional()
const ref = z.strictObject({ scan: id, node: number.positive() })
const roots = z
  .array(ref)
  .min(1)
  .max(20)
  .describe('Folder references, including the scan root at node 1. Use one scan per target.')
const period = z.enum(['previous', 'day', 'week', 'month']).optional()
const planRevision = { id, expected_revision: expected }
const appPath = join(homedir(), 'Applications/Canopy 2.2.app')
const processId = z.number().int().positive().max(999999999)
const identity = z
  .string()
  .max(79)
  .regex(processKey)
  .describe('Exact identity from list_processes or get_process. A PID alone cannot identify an instance.')
const descriptors = {
  drives:
    'Capacity counts a shared APFS container once. volumeUsed is the space charged to one volume. Images and backup snapshots are separate views.',
  sizes:
    'Sizes in bytes. Allocated is attributed to a path and may include shared blocks. Logical counts file names. Neither predicts space recovered. Times on items are Unix seconds, scan times are milliseconds.',
}
function tool<S extends z.ZodRawShape, R>(
  description: string,
  shape: S,
  run: (c: Catalog, input: z.infer<z.ZodObject<S>>) => R,
  write = false,
) {
  return { description, schema: z.strictObject(shape), run, write }
}
export const api = {
  resource_overview: tool(
    'Measure this Mac’s memory pressure, estimated physical RAM in use, wired and compressed bytes, swap, CPU across all cores, disk rates and largest apps and services. Live readings without scanning files.',
    { limit: z.number().int().min(1).max(20).optional() },
    (_, a) => resourceOverview(a.limit),
  ),
  list_processes: tool(
    'List live resource groups or individual processes. Expand a group by passing groupId. Memory is footprint in bytes. CPU is percent of one core. Use sampleId with nextOffset for consistent pages in this connection for 45 seconds. Missing counters are null.',
    {
      ...page,
      view: z.enum(['groups', 'processes']).optional(),
      scope: z.enum(['all', 'mine', 'applications', 'services', 'system']).optional(),
      groupId: z.string().min(1).max(512).optional(),
      parent: processId.optional().describe('Only direct children of this PID.'),
      family: identity.optional().describe('Include one exact process instance and all its descendants.'),
      search: z.string().max(256).optional().describe('App, process name or exact PID.'),
      sort: z.enum(resourceSorts).optional(),
      ascending: z.boolean().optional(),
      minBytes: number.optional(),
      sampleId: id.optional(),
    },
    (_, a) => processPage(a),
  ),
  get_process: tool(
    'Inspect one live process by PID. Pass its identity to reject replacements. Includes parent, children, service label when available, peak memory, CPU, disk, protection and review eligibility. Executable path is opt-in. No command lines or environment.',
    { pid: processId, identity: identity.optional(), include_path: z.boolean().optional() },
    (_, a) => processInfo(a.pid, a.identity, a.include_path),
  ),
  sample_resources: tool(
    'Observe RAM, CPU and disk over a bounded interval. Returns the largest increases for matching process identities and separates new processes. Optionally follow one exact identity. Leaves no sampler running.',
    {
      samples: z.number().int().min(2).max(10).optional(),
      intervalMs: z.number().int().min(250).max(3000).optional(),
      identity: identity.optional(),
      limit: z.number().int().min(1).max(50).optional(),
    },
    (_, a) => sampleResources(a),
  ),
  open_resource_monitor: tool(
    'Open the installed Canopy Resource Monitor, optionally inspecting one current process. No signal is sent.',
    { identity: identity.optional() },
    (_, a) => openMonitor(a.identity),
    true,
  ),
  request_process_stop: tool(
    'Only when the owner explicitly requests it, open a desktop review for a single verified process. Terminate suggests SIGTERM. Kill suggests SIGKILL and can lose work. Never sends a signal. Only a person in Canopy can confirm. A service may restart.',
    { identity, mode: z.enum(['terminate', 'kill']) },
    (_, a) => openMonitor(a.identity, a.mode),
    true,
  ),
  list_volumes: tool(
    'Read mounted Mac volumes, including external disks, images, backup snapshots and system members. ' +
      descriptors.drives,
    { refresh: z.boolean().optional() },
    async (_, a) => {
      const list = await volumes(a.refresh)
      return {
        volumes: list,
        capacity: uniqueCapacity(list),
        notice: descriptors.drives,
        observed: Date.now(),
      }
    },
  ),
  list_scans: tool(
    'Read saved and active scan summaries, newest first. Reuse the latest relevant index. ' +
      descriptors.sizes,
    { ...page, target },
    (c, a) => {
      const limit = a.limit ?? 60,
        offset = a.offset ?? 0
      const scans = c.scans(a.target, limit + 1, offset)
      return { scans: scans.slice(0, limit), nextOffset: scans.length > limit ? offset + limit : null }
    },
  ),
  scan_status: tool(
    'Read scan progress, coverage, errors and index size. Complete scans can still have gaps. ' +
      descriptors.sizes,
    { scan: id },
    (c, a) => c.scan(a.scan),
  ),
  start_scan: tool(
    'Queue a local metadata-only scan of a mounted volume by id, or an absolute folder path. For the internal SSD choose the Data volume. Scans run one at a time and do not follow symlinks or cross mounts. Returns immediately.',
    {
      volume: z.string().max(8192).optional(),
      path: z.string().max(32768).optional(),
      label: name.optional(),
      excludes: z
        .array(z.string().min(1).max(8192))
        .max(100)
        .optional()
        .describe('Exact relative folder paths to omit.'),
    },
    (c, a) => c.start(a),
    true,
  ),
  control_scan: tool(
    'Pause, resume or cancel an in-progress scan. Cancelling discards only this unfinished index.',
    { scan: id, action: z.enum(['pause', 'resume', 'cancel']) },
    (c, a) => c.control(a.scan, a.action),
    true,
  ),
  update_scan: tool(
    'Rename a saved scan or keep its full index beyond the two latest automatic copies. Read scan_status first.',
    { scan: id, label: name.optional(), kept: z.boolean().optional(), expected_revision: expected },
    (c, a) => {
      if (!a.label && a.kept === undefined) throw Error('Choose a label or a retention setting.')
      return c.setScan(a.scan, a, a.expected_revision)
    },
    true,
  ),
  get_item: tool(
    'Read a file or folder, breadcrumb trail, saved review and issues by scan-local number or relative path. ' +
      descriptors.sizes,
    { ...base, relative: relative.optional() },
    (c, a) =>
      read(c, a.scan, (s) => {
        const node = a.relative !== undefined ? s.resolve(a.relative) : (a.node ?? 1)
        if (!node) throw Error('Path is missing in this scan.')
        return { ...s.detail(node, a.metric), url: link(a.scan, node) }
      }),
  ),
  inspect_allocation: tool(
    'Check live allocation, hard links, APFS clone reference count and private bytes for a specific scanned file. Requires its original drive. Reads only metadata. Never treat this as a safe deletion recommendation.',
    { scan: id, node: z.number().int().positive() },
    (c, a) => allocation(c, a.scan, a.node),
  ),
  list_children: tool(
    'Expand one level of the directory tree, sorted by allocated bytes by default. share is a percentage of the parent. Folder totals already include all descendants.',
    { ...region, ...order, kind, hidden },
    (c, a) => read(c, a.scan, (s) => s.children(a)),
  ),
  search_items: tool(
    'Find files or folders recursively under one node using a name, date range, size or breakdown filters. Use kind files for largest files. Subtree searches include hidden entries by default.',
    { ...region, ...filters },
    (c, a) => read(c, a.scan, (s) => s.search(a)),
  ),
  breakdown: tool(
    'Group files in a branch by extension, age since modification, owner, or special storage properties. Special groups can overlap. Use the label in search_items to drill down.',
    { ...region, facet: z.enum(facets) },
    async (c, a) => {
      const result = read(c, a.scan, (s) => s.groups(a.facet, a.node, a.metric, a.limit, a.offset))
      if (a.facet === 'owner') {
        const users = await owners(result.groups.map((g) => Number(g.label))).catch(
          () => ({}) as Record<string, string>,
        )
        for (const g of result.groups) g.title = users[g.label] || 'UID ' + g.label
      }
      return result
    },
  ),
  list_issues: tool(
    'Show protected, excluded, changed, cloud-only and mount boundary entries. Inspect this before claiming complete coverage.',
    region,
    (c, a) => read(c, a.scan, (s) => s.problems(a)),
  ),
  compare_scans: tool(
    'Compare children at one path in two complete scans of the same target. Includes added and removed items, largest absolute changes first.',
    { scan: id, previous: id, relative: relative.optional(), ...page, metric },
    (c, a) =>
      read(c, a.scan, (s) =>
        read(c, a.previous, (p) => s.compare(p, a.relative || '', a.metric, a.limit, a.offset)),
      ),
  ),
  duplicate_candidates: tool(
    'Group possible duplicates by exact name and logical size. Minimum 1 MB, default 10 MB. This does not verify contents or reclaimable bytes.',
    { ...region, minBytes: number.optional() },
    (c, a) => read(c, a.scan, (s) => s.duplicates(a)),
  ),
  duplicate_members: tool(
    'Read paths in one duplicate candidate group. Match name and logical bytes exactly.',
    { ...region, name: z.string().min(1).max(1024), logical: number.min(1000000) },
    (c, a) => read(c, a.scan, (s) => s.matches(a, a.logical, a.name)),
  ),
  list_reviews: tool(
    'Read path notes, review labels and favourites saved in Canopy. A target identifies a particular volume, root and exclusion set.',
    { target, ...page },
    (c, a) => {
      const limit = a.limit ?? 100,
        offset = a.offset ?? 0
      const notes = c.notes(a.target, limit + 1, offset)
      return { reviews: notes.slice(0, limit), nextOffset: notes.length > limit ? offset + limit : null }
    },
  ),
  write_review: tool(
    'Write an in-app note, review label or favourite for a scanned path. Persists across rescans of the target. Use get_item first and read back the result. The source is never modified.',
    {
      scan: id,
      node: z.number().int().positive(),
      note: z.string().max(8000).optional(),
      favourite: z.boolean().optional(),
      label: z.enum(labels).optional(),
      expected_revision: expected,
    },
    (c, a) =>
      read(c, a.scan, (s) => {
        if (a.note === undefined && a.label === undefined && a.favourite === undefined)
          throw Error('Choose a review field to edit.')
        return c.annotate(s.scan.target, s.relative(s.row(a.node)), a, a.expected_revision)
      }),
    true,
  ),
  list_searches: tool('List named search filters shared with the desktop app.', {}, (c) => ({
    searches: c.presets(),
  })),
  save_search: tool(
    'Save a reusable set of search filters in Canopy. Include id and expected_revision for an update.',
    { id: id.optional(), name, filters: z.strictObject(filters), expected_revision: expected },
    (c, a) => c.savePreset(a.name, a.filters, a.id, a.expected_revision),
    true,
  ),
  scan_changes: tool(
    'Preview disk-journal changes since a Canopy 2 scan. Does not update the tree. If unavailable, start a full scan.',
    { scan: id, ...page },
    async (c, a) => {
      const { paths } = await changedPaths(c, c.scan(a.scan))
      const offset = a.offset || 0,
        limit = Math.min(a.limit ?? 50, 200)
      return {
        count: paths.length,
        paths: paths.slice(offset, offset + limit),
        nextOffset: offset + limit < paths.length ? offset + limit : null,
      }
    },
  ),
  refresh_scan: tool(
    'Create a new incremental scan from the latest completed Canopy 2 index using the disk journal. Supply optional nodes to refresh selected branches instead. Poll scan_status with the returned scan id.',
    { scan: id, nodes: z.array(number.positive()).min(1).max(200).optional() },
    (c, a) => refreshScan(c, a),
    true,
  ),
  list_live_updates: tool(
    'Read live refresh settings and issues. Updates run only with the Canopy desktop app open.',
    {},
    (c) => ({ watches: watches(c) }),
  ),
  set_live_updates: tool(
    'Enable or disable live change tracking for a specific scan target while the desktop app is open. Use only when requested.',
    { scan: id, enabled: z.boolean() },
    (c, a) => setWatch(c, a.scan, a.enabled),
    true,
  ),
  scan_coverage: tool(
    'Group errors, protected paths, cloud entries, exclusions and volume boundaries, with guidance and examples. Unseen sizes are unknown.',
    region,
    (c, a) => coverage(c, a),
  ),
  index_storage: tool(
    'Read total size, attributed allocation, and private space of saved Canopy indexes. Compression and removal are desktop-only.',
    page,
    (c, a) => indexReport(c, a),
  ),
  storage_timeline: tool(
    'Read folder or drive history over retained scans of the same target. Day, week and month mean 1, 7 and 30 days. Check enough and elapsed milliseconds. Missing figures are not zeros.',
    { scan: id, relative: relative.optional(), period, ...page },
    (c, a) => timeline(c, a),
  ),
  explain_growth: tool(
    'Explain changes in disk allocation since a previous scan or a chosen interval. Ranks non-overlapping changes by path, with likely causes, elapsed milliseconds and coverage.',
    { scan: id, relative: relative.optional(), previous: id.optional(), period, limit: page.limit },
    (c, a) => growth(c, a),
  ),
  developer_storage: tool(
    'Identify large developer storage, old projects, Roblox files, Xcode, Docker, build outputs and potentially regenerable caches. Default stale threshold 90 days. Age is not proof of disuse.',
    {
      ...region,
      minBytes: number.optional(),
      days: number.min(1).max(36500).optional(),
      view: z.enum(['all', 'projects', 'stale', 'caches', 'roblox']).optional(),
    },
    (c, a) => developerStorage(c, a),
  ),
  application_storage: tool(
    'Estimate app footprints from indexed bundles, data, caches, preferences, logs and containers. Inspect confidence and individual paths.',
    { ...region, minBytes: number.optional(), search: z.string().max(256).optional() },
    (c, a) => appStorage(c, a),
  ),
  system_storage: tool(
    'Read live system and APFS member charges, snapshot inventory, swap and scanned temporary folders. These figures overlap.',
    region,
    (c, a) => systemStorage(c, a),
  ),
  find_duplicate_sets: tool(
    'Find matching sizes within and across scans, even if names differ. Defaults to 10 MB. First 12 examples per group. Only verify_duplicates compares content.',
    { roots, minBytes: number.min(1000000).optional(), crossVolume: z.boolean().optional(), ...page },
    (c, a) => duplicateSets(c, a),
  ),
  start_duplicate_check: tool(
    'Start a local, cancellable content and resource fork comparison for large files. Only use when a content check is requested. Returns a job id. Read duplicate_check_status until complete.',
    { items: z.array(ref).min(2).max(100) },
    (c, a) => startCheck(c, a.items),
    true,
  ),
  duplicate_check_status: tool(
    'Read file and byte progress for a background comparison and its verified matches when complete. Results describe the verification time.',
    { id },
    (c, a) => checkStatus(c, a.id),
  ),
  list_duplicate_checks: tool(
    'List recent local content verification jobs. Results stay local, and cancelled checks never produce a match.',
    page,
    (c, a) => checks(c, a),
  ),
  cancel_duplicate_check: tool(
    'Stop a specific queued or running content check without changing the selected files.',
    { id },
    (c, a) => stopCheck(c, a.id),
    true,
  ),
  verify_duplicates: tool(
    'Explicitly compare the full local content and resource forks of indexed files by SHA-256. Does not return contents or hashes. Distinguishes hard links, clones and different physical drives. Use only for requested content checks.',
    { items: z.array(ref).min(2).max(50) },
    (c, a) => verifyDuplicates(c, a.items),
  ),
  locate_copies: tool(
    'Find copies of one indexed file in selected folders or drives, including renamed copies. Set verify true only for an authorised content comparison of this page. Check onAnotherDrive.',
    { source: ref, roots, verify: z.boolean().optional(), ...page },
    (c, a) => locateCopies(c, a),
  ),
  estimate_recovery: tool(
    'Measure private, linked, cloned and uncertain bytes for selected files and folders without changing them. Nested paths are counted once. Default cap is 100,000 entries per volume. For a full check use maxEntries 0.',
    { items: z.array(ref).min(1).max(100), maxEntries: number.max(10000000).optional() },
    (c, a) => estimateRecovery(c, a.items, a.maxEntries),
  ),
  list_cleanup_plans: tool(
    'List local drafts, pending reviews and recovery receipts. No operation is approved by reading a plan.',
    { ...page, active: z.boolean().optional() },
    (c, a) => plans(c, a),
  ),
  get_cleanup_plan: tool(
    'Read a plan, exact paths, current revision, execution status and any per-item receipt.',
    { id },
    (c, a) => plan(c, a.id),
  ),
  save_cleanup_plan: tool(
    'Create or revise a draft, supplying the whole selection. Use expected_revision 0 for a new draft. Action archive leaves originals in place. archive_bin requires a verified external copy on a physically independent disk. No file action.',
    {
      id: id.optional(),
      name,
      action: z.enum(actions),
      items: z.array(ref).min(1).max(25),
      destination: z.string().min(1).max(8192).optional(),
      note: z.string().max(2000).optional(),
      expected_revision: expected,
    },
    (c, a) => savePlan(c, a),
    true,
  ),
  preview_cleanup_plan: tool(
    'Check a plan for changes, conflicts, protected items, activity, estimated space and destination safety. This issues no approval.',
    planRevision,
    async (c, a) => summary(await preflight(c, a.id, a.expected_revision)),
  ),
  cancel_cleanup_plan: tool(
    'Mark a draft or pending review cancelled. No files are changed.',
    planRevision,
    (c, a) => changePlan(c, a.id, a.expected_revision, 'cancelled'),
    true,
  ),
  execute_cleanup_plan: tool(
    'Submit this revision for the owner to review and approve in the Mac app. This call never authorises or moves files. It cannot bypass the visible confirmation. Check get_cleanup_plan for the actual result.',
    planRevision,
    async (c, a) => {
      const checked = await preflight(c, a.id, a.expected_revision)
      if (!checked.allowed) throw Error('Review the blockers in preview_cleanup_plan first.')
      const pending = changePlan(c, a.id, a.expected_revision, 'review')
      const url = planLink(pending)
      let opened = false
      if (!process.env.CANOPY_HOME)
        try {
          execFileSync('/usr/bin/open', ['-a', appPath, url])
          opened = true
        } catch {}
      return {
        id: pending.id,
        rev: pending.rev,
        url,
        opened,
        status: 'review',
        executed: false,
        requiresDesktopApproval: true,
        notice: 'Pending explicit owner approval in Canopy. No files were moved.',
      }
    },
    true,
  ),
  verify_recovery: tool(
    'Re-read physical container free space after an action. Compare it with the saved readings. Other disk activity can change the delta.',
    { id },
    async (c, a) => {
      const p = plan(c, a.id)
      if (!p.receipt?.finished) throw Error('No final receipt yet. Review the plan status.')
      const list = await volumes(true)
      const readings = p.receipt.space.map((r) => {
        const current = list.find((v) => v.group === r.group)?.free ?? null
        return { ...r, current, changeFromStart: current === null ? null : current - r.before }
      })
      return {
        id: p.id,
        status: p.status,
        receipt: p.receipt,
        readings,
        observed: Date.now(),
        notice:
          'Each APFS group is counted once. Other writes and snapshots can change actual free space. Items in the Bin still occupy space.',
      }
    },
  ),
  open_in_canopy: tool(
    'Bring the installed Canopy app to a specific saved item on this Mac. This opens the inspector without opening the file.',
    { scan: id, node: base.node },
    (c, a) => {
      const url = read(c, a.scan, (s) => link(a.scan, s.row(a.node ?? 1).id))
      execFileSync('/usr/bin/open', ['-a', appPath, url])
      return { url }
    },
    true,
  ),
}
export type Action = keyof typeof api
export type Result<T extends Action> = Awaited<ReturnType<(typeof api)[T]['run']>>
export async function execute(c: Catalog, name: string, raw: unknown) {
  if (!Object.hasOwn(api, name)) throw Error('Unknown Canopy operation.')
  const tool = api[name as Action]
  const result = tool.schema.safeParse(raw)
  if (!result.success)
    throw Error(result.error.issues.map((i) => i.path.join('.') + ' ' + i.message).join('. '))
  return tool.run(c, result.data as never)
}

import { execFile, execFileSync } from 'node:child_process'
import { basename, dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { promisify } from 'node:util'
import { helper } from './paths'
import type { Volume, DriveKind, Scan } from './types'
const run = promisify(execFile)
type SystemReader = { mounts: (identities: boolean) => string; plist: (input: Buffer) => string }
let reader: SystemReader | null | undefined
function systemReader() {
  if (reader !== undefined) return reader
  try {
    const file = join(dirname(helper()), 'canopy-system.node')
    reader = createRequire(file)(file) as SystemReader
  } catch {
    // Existing scanner-only installations retain the original system tools.
    reader = null
  }
  return reader
}
const opts = { timeout: 12000, maxBuffer: 16 * 1024 * 1024 }
const decode = (s: string) => Buffer.from(s, 'hex').toString('utf8')
export type Mount = {
  mount: string
  device: string
  fs: string
  flags: number
  total: number
  free: number
  uuid?: string
}
export function mounts(identities = false): Mount[] {
  const rows =
    systemReader()?.mounts(identities) ??
    execFileSync(helper(), ['--mounts', identities ? 'identities' : 'list'], {
      ...opts,
      encoding: 'utf8',
    })
  return rows
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((row) => {
      const [flags, total, free, path, source, format, uuid] = row.split('\t')
      return {
        mount: decode(path),
        ...(uuid && { uuid }),
        device: decode(source),
        fs: decode(format),
        flags: +flags,
        total: +total,
        free: +free,
      }
    })
    .filter(
      (m) =>
        m.mount === '/' ||
        m.mount === '/System/Volumes/Data' ||
        /^\/dev\/disk\d/.test(m.device) ||
        (m.mount.startsWith('/Volumes/') &&
          (m.device.includes('@/dev/disk') || !['autofs', 'devfs'].includes(m.fs))),
    )
}
// A starting point for browsing an existing index. Only trust the cached label
// when both mount point and filesystem UUID match the live kernel mount table.
// All actions still obtain their own fresh identities through volumes/identify.
export function initialDrives(scans: Scan[], table?: Mount[]): Volume[] {
  if (!scans.length) return []
  const seen = new Set<string>()
  const result: Volume[] = []
  for (const m of table ?? mounts(true)) {
    if (!m.uuid || seen.has(m.uuid)) continue
    const match = scans.find(
      (s) => s.volume.mount === m.mount && s.volume.id.toUpperCase() === m.uuid && s.path === m.mount,
    )
    if (!match) continue
    result.push({ ...match.volume, device: m.device.slice(5), readOnly: Boolean(m.flags & 1) })
    seen.add(m.uuid)
  }
  return result.sort(
    (a, b) =>
      Number(b.mount === '/System/Volumes/Data') - Number(a.mount === '/System/Volumes/Data') ||
      a.group.localeCompare(b.group) ||
      a.name.localeCompare(b.name),
  )
}
export function identify(path: string) {
  const output = execFileSync(helper(), ['--identify', path], { ...opts, encoding: 'utf8' })
  const pos = output.indexOf('\n')
  return { signature: output.slice(0, pos), mount: output.slice(pos + 1) }
}
type Plist = Record<string, any>
export async function diskutil(...args: string[]): Promise<Plist> {
  const { stdout } = await run('/usr/sbin/diskutil', args, { ...opts, encoding: 'buffer' })
  const system = systemReader()
  if (system) {
    try {
      return JSON.parse(system.plist(stdout))
    } catch {
      /* Non-JSON property types still have the system plutil fallback. */
    }
  }
  return JSON.parse(
    execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], {
      input: stdout,
      encoding: 'utf8',
      ...opts,
    }),
  )
}
export function makeVolume(
  row: Mount,
  info: Plist,
  container: Plist = {},
  member: Plist = {},
  physical: Plist = {},
): Volume {
  const { mount, device, fs, flags } = row
  const isData = mount === '/System/Volumes/Data'
  const system = mount === '/'
  const mountedSnapshot = device.includes('@/dev/disk')
  const local = device.startsWith('/dev/disk')
  const connection = info.BusProtocol || physical.BusProtocol || ''
  const kind: DriveKind = mountedSnapshot
    ? 'snapshot'
    : !local
      ? 'network'
      : connection === 'Disk Image'
        ? 'image'
        : isData || system || info.Internal || physical.Internal
          ? 'internal'
          : 'external'
  const total = Number(container.CapacityCeiling ?? info.APFSContainerSize ?? row.total)
  const free = Number(container.CapacityFree ?? info.APFSContainerFree ?? row.free)
  const used = Math.max(0, total - free)
  const role = system ? 'System' : isData ? 'Data' : mountedSnapshot ? 'Snapshot' : member.Roles?.[0] || ''
  const name = info.VolumeName || member.Name || basename(mount) || (system ? 'Macintosh HD' : mount)
  const disk = physical.DeviceIdentifier || info.ParentWholeDisk || ''
  const id = mountedSnapshot
    ? 'snapshot-' + device
    : info.VolumeUUID ||
      info.DiskUUID ||
      member.APFSVolumeUUID ||
      (local ? 'device-' + device + '-' + mount : 'network-' + mount)
  return {
    id,
    name,
    mount,
    group: mountedSnapshot ? id : container.APFSContainerUUID || info.APFSContainerReference || id,
    device: local ? device.slice(5) : '',
    physical: disk,
    drive: physical.MediaName || physical.IORegistryEntryName || disk || name,
    kind,
    fs: info.FilesystemUserVisibleName || fs.toUpperCase(),
    connection,
    role,
    aux:
      system ||
      (!isData && mount.startsWith('/System/Volumes/')) ||
      ['Preboot', 'Recovery', 'VM', 'Update', 'xART', 'Hardware', 'System'].includes(role) ||
      mount.startsWith('/Library/Developer/CoreSimulator/Volumes/'),
    total,
    free,
    used,
    volumeUsed: Number(member.CapacityInUse ?? info.CapacityInUse ?? used),
    readOnly: Boolean(flags & 1),
    solid: Boolean(info.SolidState || physical.SolidState),
    encrypted: member.FileVault ?? info.FileVault ?? null,
    ...(!info.DeviceIdentifier && local
      ? { warning: 'Disk Utility details unavailable. Using mounted filesystem totals.' }
      : {}),
  }
}
let cached: { stamp: number; fingerprint: string; list: Volume[] } | undefined
let inFlight: Promise<Volume[]> | undefined
let metadata = new Map<string, Plist>()
export async function volumes(refresh = false): Promise<Volume[]> {
  const entries = mounts()
  const fingerprint = entries.map((m) => m.device + '@' + m.mount).join('\n')
  if (!refresh && cached && cached.fingerprint === fingerprint && Date.now() - cached.stamp < 30000)
    return cached.list
  if (inFlight) {
    await inFlight
    if (cached?.fingerprint !== fingerprint) return volumes(true)
    return cached!.list
  }
  if (cached?.fingerprint !== fingerprint) metadata = new Map()
  inFlight = inspect(entries)
    .then((list) => {
      cached = { stamp: Date.now(), fingerprint, list }
      return list
    })
    .finally(() => {
      inFlight = undefined
    })
  return inFlight
}
async function inspect(entries: Mount[]) {
  // Query each underlying physical device once. The two list calls supply
  // APFS member identities, free space, encryption, roles and snapshots.
  const objects = new Map<string, Promise<Plist>>()
  // Disk Utility's APFS inventory can take seconds. Ask for the physical
  // metadata as soon as the faster layout arrives, with one call per device.
  const apfs = diskutil('apfs', 'list', '-plist').catch(() => ({ Containers: [] }))
  const layout = await diskutil('list', '-plist').catch(() => ({ AllDisksAndPartitions: [] }))
  const known = new Map<string, Plist>()
  for (const disk of layout.AllDisksAndPartitions ?? []) {
    for (const v of disk.APFSVolumes ?? []) {
      known.set(v.DeviceIdentifier, { ...v, APFSContainerReference: disk.DeviceIdentifier })
      const store = disk.APFSPhysicalStores?.[0]?.DeviceIdentifier
      if (store && entries.some((row) => row.device === '/dev/' + v.DeviceIdentifier))
        void info(store.replace(/s\d+.*$/, ''))
    }
  }
  function info(device: string) {
    if (!/^disk\d+(s\d+)*$/.test(device)) return Promise.resolve({} as Plist)
    if (metadata.has(device)) return Promise.resolve(metadata.get(device)!)
    if (!objects.has(device))
      objects.set(
        device,
        diskutil('info', '-plist', device)
          .then((d) => {
            if (d.DeviceIdentifier === device && d.WholeDisk) metadata.set(device, d)
            return d
          })
          .catch(() => ({})),
      )
    return objects.get(device)!
  }
  for (const row of entries) {
    if (row.device.startsWith('/dev/') && !known.has(row.device.slice(5))) void info(row.device.slice(5))
  }
  const containers: Plist[] = (await apfs).Containers ?? []
  const result = await Promise.all(
    entries.map(async (row) => {
      const device = row.device.startsWith('/dev/') ? row.device.slice(5) : ''
      const listed = known.get(device)
      const d =
        listed?.VolumeUUID && containers.some((c) => c.ContainerReference === listed.APFSContainerReference)
          ? listed
          : await info(device)
      const c = containers.find(
        (c) =>
          c.ContainerReference === d.APFSContainerReference ||
          c.Volumes?.some((v: Plist) => v.DeviceIdentifier === device),
      )
      const v = c?.Volumes?.find(
        (v: Plist) => v.DeviceIdentifier === device || (row.mount === '/' && v.Roles?.includes('System')),
      )
      const store =
        c?.DesignatedPhysicalStore ||
        d.APFSPhysicalStores?.[0]?.APFSPhysicalStore ||
        d.ParentWholeDisk ||
        device
      const drive = await info(store.replace(/s\d+.*$/, ''))
      return makeVolume(row, d, c, v, drive)
    }),
  )
  const rank = (v: Volume) =>
    v.mount === '/System/Volumes/Data'
      ? -1
      : v.aux
        ? 7
        : ['internal', 'external', 'image', 'network', 'snapshot'].indexOf(v.kind)
  return result.sort(
    (a, b) => rank(a) - rank(b) || a.group.localeCompare(b.group) || a.name.localeCompare(b.name),
  )
}
export function uniqueCapacity(list: Volume[]) {
  const groups = new Map(
    list.filter((v) => v.kind === 'internal' || v.kind === 'external').map((v) => [v.group, v]),
  )
  let free = 0,
    total = 0
  for (const v of groups.values()) {
    free += v.free
    total += v.total
  }
  return { free, total, used: total - free, groups: groups.size }
}
export async function owners(ids: number[]) {
  const out: Record<string, string> = {}
  for (let i = 0; i < ids.length; i += 100) {
    const { stdout } = await run(helper(), ['--owners', ...ids.slice(i, i + 100).map(String)], opts)
    for (const line of stdout.trim().split('\n')) {
      const [uid, name] = line.split('\t')
      if (name) out[uid] = name
    }
  }
  return out
}

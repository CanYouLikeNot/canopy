import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { helper } from './paths'
import type { Catalog } from './catalog'
import { read } from './snapshot'
import { volumes } from './volumes'

type Blocks = {
  allocated: number
  logical: number
  modified: number
  privateBytes: number | null
  cloneReferences: number | null
  hardLinks: number
  offline: boolean
  inode: string
  stream: string | null
}
// Some older indexes did not retain an inode hint. When one is present,
// reject same-size replacements even if they preserved the modification date.
export function matchesHint(hint: number | undefined | null, inode: string) {
  return !hint || (BigInt(inode) & 0xffffffffffffn) === BigInt(hint)
}
export async function allocation(c: Catalog, id: string, node: number) {
  const { item, scan, hint } = read(c, id, (s) => ({
    item: s.item(s.row(node)),
    scan: s.scan,
    hint: s.row(node).inodeHint,
  }))
  if (![1, 4].includes(item.kind)) throw Error('Choose a regular file from this scan.')
  const expected = scan.volume
  const available = (await volumes()).some((v) => v.id === expected.id && v.mount === expected.mount)
  if (!available) throw Error('The original drive is offline or mounted elsewhere.')
  const signature = c.db.prepare('SELECT signature FROM scans WHERE id=?').get(id)?.signature
  if (!signature) throw Error('Unknown scan root.')
  let live: Blocks
  try {
    const { stdout } = await promisify(execFile)(
      helper(),
      ['--allocation', scan.path, String(signature), item.relative],
      { timeout: 15000 },
    )
    live = JSON.parse(stdout)
  } catch {
    throw Error(
      'Could not inspect this file on its original volume. It may have changed, moved or become inaccessible.',
    )
  }
  return {
    ...live,
    volume: expected.id,
    observed: Date.now(),
    changed:
      !matchesHint(hint, live.inode) ||
      live.logical !== item.logical ||
      live.modified !== item.modified ||
      (item.kind === 1 && item.allocated !== live.allocated),
    notice:
      'Live metadata. A matching APFS stream on this volume indicates a full clone. Private bytes are a point-in-time filesystem estimate. Additional hard links and snapshots affect what can be recovered.',
  }
}

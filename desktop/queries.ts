import { parentPort } from 'node:worker_threads'
import { pollWatches } from '../core/live'
import { compactIndex } from '../core/indexes'
import { Catalog } from '../core/catalog'
import { api, execute } from '../core/api'
import { read } from '../core/snapshot'
import { expansionBatchSize, folderPageSize } from '../core/types'
import { z } from 'zod'
import { exportBranch } from '../core/export'

const db = new Catalog()
const branchList = z.array(api.list_children.schema).min(1).max(expansionBatchSize)
function expandBranches(data: unknown) {
  const input = branchList.parse(data)
  const scan = input[0].scan
  if (input.some((q) => q.scan !== scan || (q.limit ?? 0) > folderPageSize))
    throw Error('Choose a single scan and a smaller page.')
  // A single SQLite read transaction serves adjoining folders. Keep a
  // per-folder failure so a missing entry never hides its neighbours.
  return read(db, scan, (s) =>
    input.map((q) => {
      try {
        return s.children(q)
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) }
      }
    }),
  )
}
parentPort!.on('message', async ({ id, action, data, path, encode }) => {
  try {
    const value =
      action === 'expandBranches'
        ? expandBranches(data)
        : action === 'pollWatches'
          ? await pollWatches(db)
          : action === 'compactIndex'
            ? await compactIndex(db, data.scan, data.rev)
            : action === 'exportFile'
              ? exportBranch(db, data, path, (count) => parentPort!.postMessage({ id, count }))
              : await execute(db, action, data)
    if (encode) parentPort!.postMessage({ id, json: JSON.stringify(value ?? null) })
    else parentPort!.postMessage({ id, value })
  } catch (error) {
    parentPort!.postMessage({ id, error: error instanceof Error ? error.message : String(error) })
  }
})

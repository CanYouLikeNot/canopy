// Private pipes to the signed Mac window. Only the native host can reply to
// confirmation requests. The page has no access to file descriptors or IDs.
import { createInterface } from 'node:readline'
import { createService, QueryReply } from './service'
import { workspace } from '../core/paths'

process.umask(0o077)
let nextDialog = 0,
  pending = 0,
  closed = false
let timeout: NodeJS.Timeout | undefined
const dialogs = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
function send(prefix: string, body: unknown) {
  if (closed) return
  const payload = body instanceof QueryReply ? body.json : JSON.stringify(body ?? null)
  process.stdout.write(prefix + ' ' + payload + '\n')
}
const service = createService(
  (event, value) => send('E', { event, value }),
  (kind, options) =>
    new Promise((resolve, reject) => {
      const id = ++nextDialog
      dialogs.set(id, { resolve, reject })
      send('D' + id, { kind, options })
    }),
  __filename,
  true,
)
send('W', workspace())
function rest() {
  clearTimeout(timeout)
  if (closed || pending || dialogs.size) return
  timeout = setTimeout(() => {
    if (pending || closed) return
    if (service.canSleep()) send('Z', null)
    else rest()
  }, 10000).unref()
}
function finish() {
  if (closed) return
  closed = true
  clearTimeout(timeout)
  for (const d of dialogs.values()) d.reject(Error('The Canopy window closed.'))
  dialogs.clear()
  service.stopWatching()
  function drain() {
    if (service.busy()) setTimeout(drain, 250)
    else service.close()
  }
  drain()
}
const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
input.on('line', async (line) => {
  const request = JSON.parse(line)
  if (request.dialog !== undefined) {
    const d = dialogs.get(request.dialog)
    if (!d) return
    dialogs.delete(request.dialog)
    if (request.error) d.reject(Error(request.error))
    else d.resolve(request.result)
    return
  }
  const { id, op, data } = request
  pending++
  try {
    send('R' + id, await service.run(op, data))
  } catch (error) {
    send('F' + id, error instanceof Error ? error.message : 'Canopy could not finish this action.')
  } finally {
    pending--
    rest()
  }
})
input.once('close', finish)
process.stdout.once('error', () => input.close())
rest()

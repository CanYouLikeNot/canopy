// Instrument process launches and compare mount tables, without logging any paths.
import cp from 'node:child_process'
import { basename } from 'node:path'
import { syncBuiltinESMExports } from 'node:module'
import { createHash } from 'node:crypto'
const launches = {}
for (const method of ['execFile', 'execFileSync']) {
  const old = cp[method]
  const replacement = (name, args, ...rest) => {
    const key = [basename(name), args[0]].join(' ')
    launches[key] = (launches[key] || 0) + 1
    return old(name, args, ...rest)
  }
  const custom = Symbol.for('nodejs.util.promisify.custom')
  if (old[custom])
    replacement[custom] = (name, args, ...rest) => {
      const key = [basename(name), args[0]].join(' ')
      launches[key] = (launches[key] || 0) + 1
      return old[custom](name, args, ...rest)
    }
  cp[method] = replacement
}
syncBuiltinESMExports()
const { mounts, volumes } = await import('../core/volumes.ts')
let t = performance.now()
for (let i = 0; i < 20; i++) mounts()
const mountMs = (performance.now() - t) / 20
for (const k of Object.keys(launches)) delete launches[k]
t = performance.now()
const list = await volumes(true)
const fullMs = performance.now() - t
const identity = list.map(
  ({ id, group, mount, fs, physical, role, drive, kind, encrypted, solid, aux, total, readOnly }) => ({
    id,
    group,
    mount,
    fs,
    physical,
    role,
    drive,
    kind,
    encrypted,
    solid,
    aux,
    total,
    readOnly,
  }),
)
const digest = createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 16)
console.log(
  JSON.stringify({
    mountMs,
    fullMs,
    count: list.length,
    digest,
    launches,
    warning: list.filter((v) => v.warning).length,
  }),
)

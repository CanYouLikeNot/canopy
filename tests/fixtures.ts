import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { Catalog } from '../core/catalog'
import { read } from '../core/snapshot'
import { isLive, type Scan } from '../core/types'
import { after } from 'node:test'
export function fixture() {
  process.umask(0o077)
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'canopy-v2-')))
  const root = join(dir, 'samples')
  mkdirSync(root)
  process.env.CANOPY_HOME = join(dir, 'indexes')
  const c = new Catalog()
  after(() => {
    c.close()
    rmSync(dir, { recursive: true, force: true })
  })
  async function complete(input: Scan) {
    for (let i = 0; i < 500; i++) {
      const s = c.scan(input.id)
      if (!isLive(s)) {
        if (s.status !== 'complete') throw Error(s.message || s.status)
        return s
      }
      await delay(30)
    }
    throw Error('Scan timed out')
  }
  const scan = async (path = root) => complete(await c.start({ path }))
  const ref = (s: Scan, path = '') =>
    read(c, s.id, (snap) => {
      const node = snap.resolve(path)
      if (!node) throw Error('Fixture missing ' + path)
      return { scan: s.id, node }
    })
  return { dir, root, c, scan, complete, ref }
}

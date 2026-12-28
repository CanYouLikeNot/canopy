import { existsSync, mkdirSync, realpathSync, lstatSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
export function workspace() {
  const dir = resolve(
    process.env.CANOPY_HOME || join(homedir(), 'Library/Application Support/Canopy/Workspace'),
  )
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const info = lstatSync(dir)
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
    throw Error('Canopy needs a private, owner-only workspace folder.')
  return realpathSync(dir)
}
export function helper() {
  const base = typeof __dirname === 'string' ? __dirname : join(process.cwd(), 'core')
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  const candidates = [
    process.env.CANOPY_NATIVE,
    resources && join(resources, 'canopy-scan'),
    join(base, 'canopy-scan'),
    join(base, '../build/canopy-scan'),
  ]
  const found = candidates.find((s): s is string => Boolean(s && existsSync(s)))
  if (!found) throw Error('Canopy scanner is missing. Restore the Mac app or rebuild.')
  return found
}
export function indexFile(home: string, id: string) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('Invalid scan identifier')
  return join(home, id + '.sqlite')
}

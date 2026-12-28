// The production host has no test interface. Verify the signed executable and
// byte-match the full set of resources used by the isolated window harness.
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'

const app = join(homedir(), 'Applications/Canopy 2.2.app')
const bridge = join(homedir(), 'Library/Application Support/Canopy/Bridge 2.2')
const mcp = join(bridge, 'canopy-mcp.cjs')
const exe = 'Contents/MacOS/Canopy 2.2'
const build = 'out-v22/Canopy 2.2.app'
const harness = 'build/verification-v22/Canopy Test.app'
const opts = { stdio: 'inherit' }
const run = (...args) => execFileSync(process.execPath, args, opts)
function same(a, b) {
  assert.ok(readFileSync(a).equals(readFileSync(b)), a + ' is out of date')
}
if (!existsSync(harness)) run('scripts/package.mjs', '--test')
for (const path of [app, build, harness]) {
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', '--deep', path], opts)
}
same(join(app, exe), join(build, exe))
same(join(app, 'Contents/Info.plist'), join(build, 'Contents/Info.plist'))
assert.ok(!readFileSync(join(app, exe)).includes('private fixture'))
assert.ok(!existsSync(join(app, 'Contents/Frameworks/Electron Framework.framework')))
const folder = 'Contents/Resources'
for (const file of readdirSync(join(build, folder), { recursive: true, withFileTypes: true })) {
  if (!file.isFile()) continue
  const part = join(file.parentPath, file.name).slice(join(build, folder).length + 1)
  same(join(build, folder, part), join(app, folder, part))
  same(join(harness, folder, part), join(app, folder, part))
}
for (const name of ['canopy-mcp.cjs', 'canopy-cli.cjs', 'canopy-verify.cjs'])
  same(join(bridge, name), join('dist', name))
for (const name of ['canopy-scan', 'canopy-system.node', 'canopy-transfer']) {
  if (name !== 'canopy-transfer') same(join(bridge, name), join('build', name))
  same(join(app, folder, name), join('build', name))
}
for (const name of ['desktop.cjs', 'canopy-verify.cjs', 'UI/index.html', 'UI/app.js', 'UI/app.css']) {
  same(join(app, folder, name), join('dist', name.replace(/^UI\//, '')))
}
const readOnly = execFileSync('/usr/bin/nm', [join(bridge, 'canopy-system.node')], { encoding: 'utf8' })
assert.ok(readOnly.includes('canopy_resource_snapshot'))
assert.doesNotMatch(readOnly, /canopy_(submit|prepare)_stop|_proc_signal_with_audittoken|\b_kill\b/)
const windowSymbols = execFileSync('/usr/bin/nm', [join(app, exe)], { encoding: 'utf8' })
assert.ok(windowSymbols.includes('_proc_signal_with_audittoken'))
console.log('Installed app matches the signed production build. The test window uses identical resources.')
if (!process.argv.includes('--files-only')) {
  run('tests/mcp.mjs', mcp)
  run('tests/probe-growth.mjs', '--installed')
  run('--import', 'tsx', 'tests/cli.mjs', bridge)
  run('tests/native.mjs', mcp)
  run('tests/resource-window.mjs')
  run('--import', 'tsx', 'tests/transfers.mjs', '--installed')
  run('tests/inspect.mjs')
  run('scripts/check-codex.mjs', '--open')
  execFileSync('/usr/bin/swiftc', ['-O', 'scripts/check-window.swift', '-o', 'build/check-window'], opts)
  let ready = false
  for (let i = 0; i < 20; i++) {
    try {
      const result = execFileSync('build/check-window', [], { encoding: 'utf8' })
      if (
        result.includes('visible true') &&
        (result.includes('Close info') || !result.includes('Accessible controls'))
      ) {
        console.log(result.trim())
        ready = true
        break
      }
    } catch {}
    await wait(500)
  }
  assert.ok(ready, 'Canopy did not show the Data scan link.')
  console.log('Verified installed Canopy, the standalone MCP, local commands and Codex hand-off.')
}

// Use a private workspace for the real stdio server. Print no process
// names or PIDs. Run without --short to exercise the 45-second timeout.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
process.umask(0o077)
const home = mkdtempSync(join(tmpdir(), 'canopy-performance-probe-'))
const client = new Client({ name: 'Controlled Canopy MCP observation', version: '2.2' })
// No target argument. The fixture allocates and touches a buffer, then
// exits when its private input closes. No signals are used.
const fixture = `
  process.stdin.on('end', () => process.exit(0))
  process.stdin.once('data', () => {
    globalThis.buffer = Buffer.alloc(16 * 1024 * 1024, 0x7b)
    process.stdout.write('allocated')
  })
  process.stdout.write('ready')
  setTimeout(() => process.exit(2), 50_000).unref()
`
const proc = spawn(process.execPath, ['-e', fixture], { stdio: ['pipe', 'pipe', 'ignore'] })
const done = once(proc, 'exit')
try {
  await once(proc.stdout, 'data')
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [
        process.argv.includes('--installed')
          ? join(homedir(), 'Library/Application Support/Canopy/Bridge 2.2/canopy-mcp.cjs')
          : resolve('dist/canopy-mcp.cjs'),
      ],
      env: { CANOPY_HOME: home },
    }),
  )
  const call = async (name, args) => {
    const res = await client.callTool({ name, arguments: args })
    if (res.isError) throw Error(res.content[0].text.slice(0, 130))
    return res.structuredContent
  }
  const page = await call('list_processes', { view: 'processes', search: String(proc.pid) })
  assert.equal(page.total, 1)
  const { identity } = page.processes[0]
  const series = call('sample_resources', { identity, samples: 6, intervalMs: 700, limit: 50 })
  await delay(1250)
  const actual = once(proc.stdout, 'data')
  proc.stdin.write('grow')
  await actual
  const report = await series
  assert.ok(report.targetStillVisible)
  const target = report.series.at(-1).target
  assert.equal(target.pid, proc.pid)
  assert.equal(target.identity, identity)
  assert.ok(target.change > 12 * 1024 * 1024 && target.change < 23 * 1024 * 1024)
  assert.ok(report.largestIncreases.some((x) => x.identity === identity))
  console.log(
    'Six MCP samples of generated process. Allocated 16 MiB. Measured growth in MiB:',
    (target.change / 1048576).toFixed(2),
  )
  proc.stdin.end()
  assert.deepEqual(await done, [0, null])
  const first = await call('list_processes', {
    search: String(proc.pid),
    view: 'processes',
    sampleId: page.sampleId,
  })
  assert.equal(first.processes[0].identity, identity)
  const later = await client.callTool({ name: 'get_process', arguments: { pid: proc.pid, identity } })
  assert.ok(later.isError)
  console.log('Original sample stayed stable after process exit. Live look-up correctly rejected it.')
  if (!process.argv.includes('--short')) {
    await delay(Math.max(0, page.sampleExpiresAt - Date.now() + 300))
    const r = await client.callTool({ name: 'list_processes', arguments: { sampleId: page.sampleId } })
    assert.ok(r.isError)
    assert.match(r.content[0].text, /expired/i)
    console.log('Same connection rejected sample after 45 s.')
  }
} finally {
  if (proc.exitCode === null) proc.stdin.end()
  await done
  await client.close()
  rmSync(home, { force: true, recursive: true })
}

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { toolSpec } from '../core/contract.ts'
process.umask(0o077)
const temp = mkdtempSync(join(tmpdir(), 'canopy-cli-'))
const env = { CANOPY_HOME: join(temp, 'db'), TMPDIR: tmpdir() }
const client = new Client({ name: 'Canopy CLI checks', version: '2.2.0' })
const target = process.argv[2] || resolve('dist')
const cli = (args, input = '') =>
  JSON.parse(
    execFileSync(process.execPath, [join(target, 'canopy-cli.cjs'), ...args], {
      env: { ...process.env, ...env },
      encoding: 'utf8',
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
    }),
  )
try {
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [join(target, 'canopy-mcp.cjs')], env }),
  )
  const { tools } = await client.listTools()
  assert.equal(tools.length, 52)
  assert.deepEqual(
    cli(['tools']),
    tools.map(({ name, description }) => ({ name, description })),
  )
  for (const tool of tools) assert.deepEqual(toolSpec(tool.name), tool)
  assert.deepEqual(
    cli(['tools', 'list_children']),
    tools.find((t) => t.name === 'list_children'),
  )
  const call = async (name, args = {}) => (await client.callTool({ name, arguments: args })).structuredContent
  assert.deepEqual(cli(['scans']), await call('list_scans'))
  assert.deepEqual(cli(['plans']), await call('list_cleanup_plans'))
  const overview = cli(['resources'])
  assert.ok(overview.memory.total > 0 && overview.coverage.measured > 0)
  const current = cli(['processes', String(process.pid)]).processes.find((p) => p.pid === process.pid)
  assert.ok(current?.identity && current.mine)
  assert.equal(cli(['process', String(process.pid)]).process.identity, current.identity)
  const isolated = cli(['monitor'])
  assert.equal(isolated.opened, false)
  assert.equal(isolated.url, 'canopy://resources')
  assert.equal(isolated.executed, false)
  assert.throws(() => cli(['process', '0']))
  const args = { name: 'Large archives', filters: { minBytes: 35000000 }, expected_revision: 0 }
  const saved = cli(['call', 'save_search'], JSON.stringify(args))
  assert.equal(saved.rev, 1)
  assert.deepEqual(cli(['call', 'list_searches']), await call('list_searches'))
  for (const input of [
    ['unknown', '{}'],
    ['list_scans', '{"limit":4000}'],
    ['list_scans', '{"test":true}'],
    ['save_search', JSON.stringify({ ...args, id: saved.id })],
    ['confirmPlan', '{}'],
  ]) {
    assert.throws(() => cli(['call', input[0]], input[1]))
  }
  console.log(
    'CLI · 52 tool definitions, input validation, live commands, local queries, writes and stale revisions match MCP.',
  )
} finally {
  await client.close()
  rmSync(temp, { recursive: true, force: true })
}

import { Catalog } from './catalog'
import { api } from './api'
import { invoke, toolSpec } from './contract'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
process.umask(0o077)
const help = `Canopy · macOS storage and resource monitor
  canopy                        Open the desktop app
  canopy resources              Report physical RAM, swap, CPU and top groups
  canopy monitor                Open the live Resource Monitor
  canopy processes [SEARCH]     List processes by footprint or find a PID
  canopy process PID            Inspect a specific process
  canopy volumes                List mounted drives
  canopy scans                  Show active scans and recent results
  canopy scan FOLDER            Start a folder scan
  canopy refresh ID             Apply changes since a Canopy 2 scan
  canopy growth ID              Explain the latest changes
  canopy plans                  List recovery plans and receipts
  canopy status ID              Show scan progress and coverage
  canopy tree ID [NODE]         List the next level
  canopy top ID [NODE]          Return the largest files
  canopy open ID [NODE]         Open a saved result in Canopy
  canopy tools [TOOL]           List tools or show one input schema
  canopy call TOOL              Read one JSON object from stdin`
async function main() {
  const [cmd = 'open', first, second] = process.argv.slice(2)
  if (['--help', '-h', 'help'].includes(cmd)) {
    console.log(help)
    return
  }
  if (cmd === 'open' && !first) {
    execFileSync('/usr/bin/open', [join(homedir(), 'Applications/Canopy 2.2.app')])
    return
  }
  const print = (v: unknown) => console.log(JSON.stringify(v, null, 2))
  if (cmd === 'tools') {
    if (first) return print(toolSpec(first))
    return print(Object.entries(api).map(([name, t]) => ({ name, description: t.description })))
  }
  const methods: Record<string, string> = {
    resources: 'resource_overview',
    monitor: 'open_resource_monitor',
    processes: 'list_processes',
    process: 'get_process',
    volumes: 'list_volumes',
    scans: 'list_scans',
    scan: 'start_scan',
    refresh: 'refresh_scan',
    growth: 'explain_growth',
    plans: 'list_cleanup_plans',
    status: 'scan_status',
    tree: 'list_children',
    top: 'search_items',
    open: 'open_in_canopy',
  }
  const name = cmd === 'call' ? first : Object.hasOwn(methods, cmd) ? methods[cmd] : ''
  if (!name) throw Error(help)
  let args: Record<string, unknown> = {}
  if (cmd === 'call') args = JSON.parse(readFileSync(0, 'utf8').trim() || '{}')
  else if (cmd === 'processes') args = { view: 'processes', search: first }
  else if (cmd === 'process') args = { pid: Number(first) }
  else if (cmd === 'scan' && first) args = { path: resolve(first) }
  else if (['status', 'growth', 'refresh'].includes(cmd)) args = { scan: first }
  else if (['tree', 'top', 'open'].includes(cmd))
    args = { scan: first, node: Number(second || 1), ...(cmd === 'top' ? { kind: 'files' } : {}) }
  else if (!['scans', 'volumes', 'plans', 'resources', 'monitor'].includes(cmd)) throw Error(help)
  const catalog = new Catalog()
  try {
    print(await invoke(catalog, name, args))
  } finally {
    catalog.close()
  }
}
main().catch((err) => {
  console.error(err.message)
  process.exitCode = 1
})

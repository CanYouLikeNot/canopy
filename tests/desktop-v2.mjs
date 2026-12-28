// All interactive tests share a newly created private catalogue, never the
// user's one. Only cancel is simulated in the desktop approval dialog.
import { strict as assert } from 'node:assert'
import { foreground } from './desktop-focus.mjs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, existsSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron as electron } from 'playwright'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'canopy-studio-')))
const home = join(dir, 'workspace'),
  root = join(dir, 'Studio'),
  dest = join(dir, 'Filed')
const env = { ...process.env, CANOPY_HOME: home }
const cp = process.argv[2]
  ? { executablePath: resolve(process.argv[2]), args: [], env }
  : { args: ['.'], env }
const mcp = process.argv[3] || resolve('dist/canopy-mcp.cjs')
const client = new Client({ name: 'Canopy 2 checks', version: '2.0.0' })
const faults = []
function put(name, size = 1250000, value = 1) {
  const file = join(root, name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, Buffer.alloc(size, value))
}
async function tool(name, args = {}) {
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 120000 })
  assert.ok(!r.isError, name + ' ' + r.content[0].text.slice(0, 180))
  return JSON.parse(r.content[0].text)
}
async function scan() {
  const s = await tool('start_scan', { path: root, excludes: ['Omitted'] })
  for (let i = 0; i < 500; i++) {
    const next = await tool('scan_status', { scan: s.id })
    if (next.status === 'complete') return next
    if (next.status === 'failed') throw Error(next.message)
    await delay(80)
  }
  throw Error('No scan')
}
let app, page
const regular = async (name) => {
  await page.waitForTimeout(220)
  await page.screenshot({ path: resolve('test-results', 'v2-' + name + '.png'), scale: 'css' })
  const over = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.body,main,.insight-scroll,.recovery-layout,.toolbar'))
      .filter((n) => n.scrollWidth > n.clientWidth + 3)
      .map((n) => n.className),
  )
  assert.deepEqual(over, [], name + ' horizontal overflow on ' + over.join(','))
}
const btn = (name) => page.getByRole('button', { name, exact: true }).first()
const tab = (name) => page.getByRole('tab', { name, exact: true }).click()
const nav = (label) => page.locator('.sidebar nav button').filter({ hasText: label }).first().click()
const open = async (url) =>
  app.evaluate(({ app }, value) => app.emit('open-url', { preventDefault() {} }, value), url)
try {
  mkdirSync(dest)
  for (const [name, size] of [
    ['Footage/Trailer.mov', 7300000],
    ['Footage/Other.mov', 7300000],
    ['Design/logotype.png', 2400000],
    ['Art.rbxl', 7550000],
    ['Game/default.project.json', 12],
    ['Game/node_modules/tool/archive', 10500000],
    ['Game/build/output.bin', 17000000],
    ['Apps/DerivedData/module', 6200000],
    ['Omitted/example', 10],
    ['Applications/Atlas.app/Contents/Resources/catalogue', 4800000],
    ['Users/Demo/Library/Containers/com.example.atlas/storage', 8850000],
    ['Users/Demo/Library/Caches/Atlas/tiled', 4580000],
    ['private/var/folders/temp.txt', 4110000],
    ['notes.txt', 4096],
  ])
    put(name, size)
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [mcp],
      env: { CANOPY_HOME: home, TMPDIR: tmpdir() },
    }),
  )
  const base = await scan()
  await tool('update_scan', { scan: base.id, kept: true, expected_revision: base.rev })
  put('Footage/Director cut.mov', 18300000)
  put('Design/brief.pdf', 4111000)
  const latest = await scan()
  mkdirSync(resolve('test-results'), { recursive: true })
  app = await electron.launch(cp)
  page = await app.firstWindow({ timeout: 45000 })
  page.setDefaultTimeout(45000)
  page.on('pageerror', (e) => faults.push(e.message))
  page.on('console', (e) => {
    if (e.type() === 'error') faults.push(e.text())
  })
  await page.locator('h1').first().waitFor()
  await open('canopy://scan/' + latest.id + '/1')
  await btn('Close info').click()
  await page.locator('.scan-meta').waitFor()
  await nav('Storage insights')
  await page.getByText('Director cut.mov', { exact: true }).first().waitFor()
  await regular('timeline')
  await btn('Month').click()
  await page
    .getByText(/earliest available scan/)
    .first()
    .waitFor()
  await tab('Developer')
  await page.getByText('Dependencies', { exact: true }).first().waitFor()
  await regular('developer')
  await page.getByLabel('Developer category').selectOption('caches')
  await page.getByText('Application caches', { exact: true }).first().waitFor()
  await tab('Applications')
  await page.locator('.expand-space').filter({ hasText: 'Atlas' }).click()
  await page.getByText('Containers', { exact: true }).first().waitFor()
  await regular('apps')
  await tab('System')
  await page.getByText('Charges by volume').waitFor()
  await regular('system')
  await tab('Coverage')
  await page.locator('summary').filter({ hasText: 'excluded' }).click()
  await page
    .getByText(/Omitted/)
    .first()
    .waitFor()
  await regular('coverage')
  await tab('Copies')
  await page.getByLabel('Minimum file size').selectOption('1')
  await page.locator('.expand-space').filter({ hasText: '7.3 MB' }).click()
  await btn('Verify 2 files').click()
  await page.getByText(/All contents match/).waitFor()
  await regular('duplicates')
  await page.locator('.copy-list .item-link').first().click()
  await btn('Find copies').click()
  await btn('Verify 2 files').waitFor()
  await btn('Verify 2 files').click()
  await page.getByText(/All contents match/).waitFor()
  await regular('locate')
  await open('canopy://scan/' + latest.id + '/1')
  await btn('Close info').click()
  await btn('Select').click()
  for (const n of ['Footage', 'Design']) await page.getByLabel('Select ' + n, { exact: true }).check()
  await page.getByText('2 selected', { exact: true }).waitFor()
  await regular('selection')
  await btn('Review selection').click()
  await page.getByText('Estimated private', { exact: true }).waitFor()
  await page.getByLabel('Plan name').fill('Media review')
  await page.getByLabel('Action', { exact: true }).selectOption('move')
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    dialog.showMessageBox = async (win, options) => {
      globalThis.canopyDialog = {
        cancel: options.cancelId,
        initial: options.defaultId,
        detail: options.detail,
      }
      return { response: 0 }
    }
  }, dest)
  await btn('Choose destination').click()
  await regular('recovery')
  await btn('Save draft').click()
  await btn('Preview plan').click()
  await btn('Review & confirm…').waitFor()
  await regular('review')
  await foreground(app, page)
  await btn('Review & confirm…').click()
  await page.getByText(/No action was approved/).waitFor()
  const dialog = await app.evaluate(() => globalThis.canopyDialog)
  assert.equal(dialog.cancel, 0)
  assert.equal(dialog.initial, 0)
  assert.ok(dialog.detail.includes(join(root, 'Footage')) && dialog.detail.includes(join(dest, 'Design')))
  assert.ok(existsSync(join(root, 'Footage')) && !existsSync(join(dest, 'Footage')))
  const draft = (await tool('list_cleanup_plans')).plans[0]
  const submitted = await tool('execute_cleanup_plan', { id: draft.id, expected_revision: draft.rev })
  assert.equal(submitted.executed, false)
  await nav('All drives')
  await open(submitted.url)
  await page.locator('.plan-state').filter({ hasText: 'Needs your review' }).waitFor()
  await btn('Edit plan').click()
  await page.getByLabel('Note', { exact: true }).fill('Check with the team')
  await btn('Save changes').click()
  await btn('Cancel plan').click()
  await page.locator('.plan-state').filter({ hasText: 'Cancelled' }).waitFor()
  assert.ok(existsSync(join(root, 'Design')))
  await open('canopy://scan/' + latest.id + '/1')
  await btn('Close info').click()
  await btn('Refresh options').click()
  await btn('Live while open').click()
  await page.locator('.update-btn.watching').waitFor()
  put('Added-live.txt', 8192)
  await page.locator('.grid-row').filter({ hasText: 'Added-live.txt' }).waitFor({ timeout: 90000 })
  await regular('live')
  await btn('Refresh options').click()
  await btn('Live while open').click()
  await page.locator('.update-btn.watching').waitFor({ state: 'detached' })
  const updated = (await tool('list_scans')).scans[0]
  assert.equal(updated.method, 'live')
  assert.equal(updated.status, 'complete')
  await page.locator('.grid-row').filter({ hasText: 'Footage' }).first().dblclick()
  await page.locator('h1').filter({ hasText: 'Footage' }).waitFor()
  put('Footage/Inside.txt', 8192)
  await btn('Refresh options').click()
  await btn('Refresh this folder').click()
  await page.locator('.grid-row').filter({ hasText: 'Inside.txt' }).waitFor()
  await page.locator('h1').filter({ hasText: 'Footage' }).waitFor()
  await btn('Settings').click()
  await page.getByLabel('Appearance').selectOption('dark')
  await btn('Done').click()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(890, 655))
  await nav('Storage insights')
  await page.locator('.insight-stats').first().waitFor()
  await regular('compact-dark')
  await nav('Recovery')
  await page.locator('.plan-list button').filter({ hasText: 'Media review' }).click()
  await page.getByText('Check with the team').waitFor()
  await regular('compact-review')
  assert.deepEqual(faults, [])
  console.log(
    'Canopy 2 desktop · timeline, projects, apps, system, coverage, duplicates, matching copies, multiple selection, drafts, native cancel, MCP request, edit, cancellation, live and branch refresh, compact dark layout passed.',
  )
} catch (error) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: resolve('test-results', 'v2-failed.png'), scale: 'css' })
    console.error((await page.locator('body').innerText()).slice(-1200), faults)
  }
  throw error
} finally {
  if (app) await app.close().catch(() => {})
  await client.close().catch(() => {})
  rmSync(dir, { force: true, recursive: true })
}

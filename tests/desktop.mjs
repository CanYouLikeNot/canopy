import assert from 'node:assert/strict'
import { foreground } from './desktop-focus.mjs'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  readdirSync,
} from 'node:fs'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { _electron as electron } from 'playwright'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const base = mkdtempSync(join(tmpdir(), 'canopy-desktop-'))
const home = join(base, 'db')
const env = { ...process.env, CANOPY_HOME: home }
const root = join(base, 'Studio')
mkdirSync(join(root, 'Footage', 'Exports'), { recursive: true })
mkdirSync(join(root, 'Archive'))
mkdirSync(join(root, 'Ignored'))
for (const path of ['Footage', 'Archive'])
  writeFileSync(join(root, path, 'clip.mov'), Buffer.alloc(11 * 1000 * 1000, 17))
writeFileSync(join(root, 'Footage', 'Exports', 'hero.png'), 'A photo')
writeFileSync(join(root, '=SUM(A1:A2).csv'), 'cells')
writeFileSync(join(root, 'notes.md'), 'Read only')
writeFileSync(join(root, 'Ignored', 'skip.txt'), 'excluded')
writeFileSync(join(root, 'Sparse.raw'), 'x')
truncateSync(join(root, 'Sparse.raw'), 1024 * 1024 * 1024)
symlinkSync(root, join(root, 'again'))
const cp = process.argv[2]
  ? { executablePath: resolve(process.argv[2]), args: [], env }
  : { args: ['.'], env }
const client = new Client({ name: 'Canopy app integration', version: '1' })
const mcp = process.argv[3] || resolve('dist/canopy-mcp.cjs')
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [mcp],
  env: { CANOPY_HOME: home },
})
async function call(name, args = {}) {
  const r = await client.callTool({ name, arguments: args })
  if (r.isError) throw Error(r.content[0].text)
  return JSON.parse(r.content[0].text)
}
const faults = []
let app, page
const dir = resolve('test-results')
mkdirSync(dir, { recursive: true, mode: 0o700 })
async function launch() {
  app = await electron.launch(cp)
  page = await app.firstWindow({ timeout: 45000 })
  page.setDefaultTimeout(45000)
  page.on('pageerror', (e) => {
    faults.push(e.message)
    console.error(e.message)
  })
  page.on('console', (e) => {
    if (e.type() === 'error') {
      faults.push(e.text())
      console.error(e.text().slice(0, 220))
    }
  })
  await page.locator('h1').first().waitFor()
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined')
}
const btn = (label) => page.getByRole('button', { name: label, exact: true }).first()
const nav = (label) => page.locator('nav button').filter({ hasText: label }).first().click()
const tab = (label) => page.getByRole('tab', { name: label }).click()
const textRow = (name) => page.locator('.grid-row').filter({ hasText: name }).first()
const snap = async (name) => {
  await page.waitForTimeout(200)
  await page.screenshot({ path: join(dir, name + '.png'), scale: 'css' })
}
try {
  await client.connect(transport)
  await launch()
  // Check actual computed styles in both views, including the override
  // for reduced motion. The development harness never sends signals.
  const motion = async (selector) => {
    const target = page.locator(selector).first()
    await target.waitFor()
    return target.evaluate((el) => {
      const s = getComputedStyle(el)
      return {
        animation: s.animationName,
        transition: s.transitionDuration.split(',').some((v) => parseFloat(v) > 0),
      }
    })
  }
  for (const [name, selector, bar] of [
    ['All drives', '.capacity[aria-busy=false]', '.capacity[aria-busy=false] .usage-bar span'],
    ['Resource monitor', '.resource-card', '.physical-bar i'],
  ]) {
    await nav(name)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    assert.equal((await motion(selector)).animation, 'canopy-enter')
    assert.ok((await motion(bar)).transition)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    assert.deepEqual(await motion(selector), { animation: 'none', transition: false })
    assert.deepEqual(await motion(bar), { animation: 'none', transition: false })
  }
  await page.locator('.process-row').first().waitFor()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await nav('All drives')
  await btn('Scan drives').click()
  const choices = page.locator('.drive-choice input')
  assert.ok((await choices.count()) >= 1)
  assert.equal(await choices.first().isChecked(), true)
  await btn('Clear').click()
  assert.equal(await choices.first().isChecked(), false)
  assert.ok(await page.locator('dialog .primary').isDisabled())
  await btn('Physical drives').click()
  await btn('Show other volumes').click()
  assert.equal(await choices.first().isChecked(), true)
  await btn('Cancel').click()
  await page.locator('.capacity .iconBtn').first().click()
  await page.locator('.disk-facts button').first().waitFor()
  await btn('Done').click()
  const report = join(base, 'report.csv')
  await app.evaluate(
    ({ dialog }, opts) => {
      dialog.showOpenDialog = async () => ({ filePaths: [opts.root], canceled: false })
      dialog.showSaveDialog = async () => ({ filePath: opts.report, canceled: false })
    },
    { root, report },
  )
  await page.locator('.scanFolder').click()
  await page.getByLabel('Folders to skip').fill('Ignored')
  await btn('Start scan').click()
  await textRow('Footage').waitFor()
  await page.locator('.scan-meta').waitFor()
  const s = (await call('list_scans')).scans[0]
  assert.equal(s.status, 'complete')
  assert.equal(s.files, 6)
  assert.equal(s.skips, 1)
  assert.ok(s.logical > s.allocated)
  await btn('Toggle folder navigator').click()
  await page.locator('.branch-name').filter({ hasText: 'Footage' }).click()
  await page.locator('h1').filter({ hasText: 'Footage' }).waitFor()
  await btn('Open branch Footage').click()
  await page.locator('.branch-name').filter({ hasText: 'Exports' }).waitFor()
  await page.locator('.branch-name').filter({ hasText: 'Studio' }).click()
  await btn('Hide folder navigator').click()
  await btn('Expand Footage').click()
  await btn('Expand Exports').click()
  await textRow('hero.png').waitFor()
  await btn('Logical').click()
  await textRow('hero.png').waitFor()
  await btn('On disk').click()
  await tab('Treemap')
  await page.locator('.map-tile').first().waitFor()
  await tab('Folder tree')
  await textRow('hero.png').waitFor()
  await snap('example-tree')
  await textRow('hero.png').click()
  await page.keyboard.press('Space')
  await page.locator('.inspector').waitFor()
  await btn('Check live disk usage').click()
  await page.getByText('Private bytes', { exact: true }).first().waitFor()
  await page.locator('.inspector select').selectOption('review')
  await page.getByLabel('Notes', { exact: true }).fill('Confirm the backup')
  await btn('Add to favourites').click()
  await btn('Save review').click()
  await btn('Saved in Canopy').waitFor()
  let review = (await call('list_reviews')).reviews[0]
  assert.equal(review.label, 'review')
  assert.equal(review.note, 'Confirm the backup')
  assert.equal(review.favourite, true)
  const leaf = (await call('get_item', { scan: s.id, relative: 'Footage/Exports/hero.png' })).item
  await call('write_review', {
    scan: s.id,
    node: leaf.id,
    note: 'Checked with Canopy',
    label: 'keep',
    expected_revision: review.rev,
  })
  await page.waitForFunction(
    () => document.querySelector('.inspector textarea')?.value === 'Checked with Canopy',
  )
  await snap('example-review')
  await btn('Close info').click()
  await btn('Collapse Footage').click()
  assert.equal(await textRow('hero.png').count(), 0)
  await textRow('Footage').dblclick()
  await page.locator('h1').filter({ hasText: 'Footage' }).waitFor()
  await btn('Up one level').click()
  await page.locator('h1').filter({ hasText: 'Studio' }).waitFor()
  await page.getByRole('columnheader').filter({ hasText: 'Size' }).getByRole('button').click()
  await page.waitForFunction(
    () => document.querySelector('[aria-level="2"] .item-name')?.textContent === 'Sparse.raw',
  )
  await btn('View options').click()
  await btn('Compact rows').click()
  await btn('View options').click()
  assert.equal(
    await page
      .locator('.grid-row')
      .first()
      .evaluate((el) => el.offsetHeight),
    28,
  )
  await tab('Treemap')
  await page.locator('.map-tile').first().waitFor()
  await snap('example-map')
  await btn('Bars').click()
  await page.locator('.graph-list .meter').first().waitFor()
  await btn('Pie').click()
  await page.locator('.donut').waitFor()
  await btn('Files').click()
  await tab('Largest files')
  await textRow('clip.mov').waitFor()
  assert.equal(await btn('On disk').getAttribute('aria-pressed'), 'true')
  await btn('Logical').click()
  await page.waitForFunction(
    () => document.querySelector('.grid-row .item-name span')?.textContent === 'Sparse.raw',
  )
  await btn('On disk').click()
  await page.waitForFunction(
    () => document.querySelector('.grid-row .item-name span')?.textContent === 'clip.mov',
  )
  await tab('Breakdown')
  await page.locator('button.group-grid').filter({ hasText: '.mov' }).click()
  await textRow('clip.mov').waitFor()
  assert.equal(await page.locator('.grid-row').count(), 2)
  await btn('Back').click()
  await btn('File age').click()
  await page.locator('button.group-grid').first().waitFor()
  await btn('Owners').click()
  await page.locator('button.group-grid').first().waitFor()
  await tab('Duplicates')
  await page.locator('button.matches-grid').first().click()
  await textRow('clip.mov').waitFor()
  assert.equal(await page.locator('.grid-row').count(), 2)
  await tab('Skipped')
  await textRow('Ignored').waitFor()
  await tab('Folder tree')
  await page.locator('.find-btn').click()
  await page.locator('dialog input[placeholder*="wildcard"]').fill('*.png')
  await page.getByLabel('Match whole name', { exact: false }).check()
  await page.locator('dialog .primary').click()
  await textRow('hero.png').waitFor()
  await btn('Save search').click()
  await page.getByLabel('Search name').fill('Pictures')
  await page.locator('dialog .primary').click()
  await page.locator('dialog').waitFor({ state: 'detached' })
  assert.equal((await call('list_searches')).searches[0].name, 'Pictures')
  await nav('Review list')
  await page.locator('.review-row').filter({ hasText: 'Checked with Canopy' }).click()
  await page.locator('.inspector textarea').waitFor()
  await btn('Close info').click()
  await nav('Scan history')
  await btn('Keep this index').click()
  await btn('Unpin scan').waitFor()
  assert.equal((await call('scan_status', { scan: s.id })).kept, 1)
  await page.locator('.history-target').first().click()
  await btn('Export report').click()
  await page.locator('dialog select').nth(1).selectOption('all')
  await btn('Save as…').click()
  await page
    .getByText(/items saved/)
    .first()
    .waitFor()
  const csv = readFileSync(report, 'utf8')
  assert.ok(csv.includes('Footage/Exports/hero.png'))
  assert.ok(csv.includes("'=SUM(A1:A2).csv"))
  assert.ok(!csv.includes('skip.txt'))
  writeFileSync(join(root, 'New.mov'), Buffer.alloc(3010000, 39))
  await btn('Rescan').click()
  await textRow('New.mov').waitFor()
  await page.locator('.scan-meta').waitFor()
  await tab('Changes')
  await page.locator('button.diff-grid').filter({ hasText: 'New.mov' }).waitFor()
  await snap('example-diff')
  await btn('Settings').click()
  await page.getByLabel('Appearance').selectOption('dark')
  await btn('Done').click()
  await tab('Folder tree')
  await textRow('Footage').waitFor()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(975, 680))
  await page.waitForFunction(
    () => getComputedStyle(document.documentElement).backgroundColor === 'rgb(29, 33, 38)',
  )
  await snap('narrow-dark')
  await nav('All drives')
  await snap('narrow-overview')
  await nav('Scan history')
  const latest = (await call('list_scans')).scans[0]
  assert.notEqual(latest.id, s.id)
  await btn('Actions for Studio').click()
  await btn('Rename').click()
  await page.getByLabel('Scan name', { exact: true }).fill('Studio revision')
  await btn('Rename scan').click()
  await btn('Actions for Studio revision').waitFor()
  assert.equal((await call('scan_status', { scan: latest.id })).label, 'Studio revision')
  // Only the isolated fixture catalogue is opened by this Electron test.
  // Wait for the foreground requirement and the actual prompt in both paths.
  async function releaseFixture(response) {
    await app.evaluate(({ dialog }, choice) => {
      globalThis.indexPrompt = null
      dialog.showMessageBox = async (_window, options) => {
        globalThis.indexPrompt = {
          cancel: options.cancelId,
          initial: options.defaultId,
          action: options.buttons[1],
        }
        return { response: choice }
      }
    }, response)
    let prompt
    for (let attempt = 0; attempt < 3 && !prompt; attempt++) {
      await btn('Actions for Studio revision').click()
      await btn('Remove index…').waitFor()
      await foreground(app, page)
      await btn('Remove index…').click()
      const refused = page.getByText('Return to Canopy to confirm the exact paths.', { exact: true })
      for (let i = 0; i < 70 && !prompt; i++) {
        prompt = await app.evaluate(() => globalThis.indexPrompt)
        if (!prompt && (await refused.isVisible())) break
        if (!prompt) await page.waitForTimeout(100)
      }
      if (prompt || !(await refused.isVisible())) break
      // A different app took focus before the test dialogue could open.
      // Retry only an explicitly refused request on our untouched fixture.
      assert.equal((await call('scan_status', { scan: latest.id })).status, 'complete')
      await refused.waitFor({ state: 'hidden' })
    }
    assert.deepEqual(prompt, { cancel: 0, initial: 0, action: 'Remove Index' })
  }
  await releaseFixture(0)
  assert.equal((await call('scan_status', { scan: latest.id })).status, 'complete')
  await releaseFixture(1)
  await page.getByText('Totals only', { exact: true }).first().waitFor()
  assert.equal((await call('scan_status', { scan: latest.id })).status, 'history')
  assert.equal((await call('scan_status', { scan: s.id })).status, 'complete')
  assert.equal((await call('list_reviews')).reviews[0].note, 'Checked with Canopy')
  assert.equal(readFileSync(join(root, 'New.mov')).length, 3010000)
  await nav('All drives')
  await app.close()
  await launch()
  await nav('Review list')
  await page.getByText('Checked with Canopy', { exact: true }).first().waitFor()
  await app.evaluate(
    ({ app }, url) => app.emit('open-url', { preventDefault() {} }, url),
    'canopy://scan/' + s.id + '/' + leaf.id,
  )
  await page.locator('.inspector h2').filter({ hasText: 'hero.png' }).waitFor()
  assert.equal(readFileSync(join(root, 'notes.md'), 'utf8'), 'Read only')
  assert.equal(readdirSync(root).length, 8)
  assert.equal(faults.length, 0)
  console.log(
    'Desktop · storage and monitor motion, reduced motion, folder picker, scan, expansion, sort, keyboard, chart modes, filters, notes ⇄ MCP, reviews, export, changes, rename, local index confirmation, dark mode, restart and link passed.',
  )
} catch (e) {
  if (page && !page.isClosed()) {
    await snap('failed')
    console.error((await page.locator('body').innerText()).slice(-900))
  }
  throw e
} finally {
  await client.close()
  if (app) await app.close().catch(() => {})
  rmSync(base, { force: true, recursive: true })
}

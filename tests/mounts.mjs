// Mount only a new throwaway image, detach by its private mount path, then
// verify cached browsing and a fresh mount in an independent Canopy workspace.
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { Catalog } from '../core/catalog.ts'
import { volumes } from '../core/volumes.ts'
import { read } from '../core/snapshot.ts'
import { allocation } from '../core/allocation.ts'
import { macWindow } from './mac-harness.mjs'

process.umask(0o077)
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'canopy-mounts-')))
process.env.CANOPY_HOME = join(dir, 'data')
writeFileSync(join(dir, 'test-only'), 'private fixture\n')
if (process.argv.includes('--installed'))
  process.env.CANOPY_NATIVE = join(
    process.env.HOME,
    'Applications/Canopy 2.2.app/Contents/Resources/canopy-scan',
  )
const catalog = new Catalog()
const fat32 = process.argv[2] === 'FAT32'
const disk = join(dir, fat32 ? 'test.sparsebundle' : 'test.dmg')
const mount = join(dir, 'Fixture')
const target = join(mount, 'Footage')
const base = join(target, 'video.mov')
const fs = process.argv[2] || 'ExFAT'
let attached = false,
  app,
  page
const native = process.argv.includes('--native') || process.argv.includes('--installed')
const button = (label) =>
  app.until(
    '(()=>{const b=[...document.querySelectorAll("button")].find(n=>!n.disabled && (n.getAttribute("aria-label")=== ' +
      JSON.stringify(label) +
      ' || n.innerText.trim()===' +
      JSON.stringify(label) +
      ')); if(!b)return false;b.click();return true})()',
  )
const select = (selector) =>
  app.until(
    '(()=>{const b=document.querySelector(' +
      JSON.stringify(selector) +
      ');if(!b)return false;b.click();return true})()',
  )
const desktop = process.argv.includes('--desktop')
const go = (label) => page.getByRole('button', { name: label, exact: true }).first().click()
function attach() {
  execFileSync('/usr/sbin/diskutil', ['image', 'attach', '--nobrowse', '--mountPoint', mount, disk], {
    timeout: 60000,
  })
  attached = true
}
function detach() {
  execFileSync('/usr/sbin/diskutil', ['eject', mount], { timeout: 60000 })
  attached = false
}
try {
  if (!['APFS', 'ExFAT', 'HFS+J', 'MS-DOS', 'FAT32'].includes(fs))
    throw Error('Choose only a test filesystem.')
  const before = await volumes()
  assert.ok(!before.some((v) => v.mount === mount))
  // diskutil image create blank only accepts APFS, ExFAT, MS-DOS or None.
  // The legacy image creator is still required for this HFS+ fixture.
  if (fs === 'HFS+J') {
    execFileSync(
      '/usr/bin/hdiutil',
      ['create', '-size', '128m', '-fs', fs, '-volname', 'Canopy Test', '-type', 'UDIF', disk],
      { timeout: 90000 },
    )
  } else
    execFileSync(
      '/usr/sbin/diskutil',
      [
        'image',
        'create',
        'blank',
        '--size',
        fat32 ? '8589934592' : '134217728',
        '--fs',
        fat32 ? 'MS-DOS' : fs,
        '--volumeName',
        'Canopy Test',
        disk,
      ],
      { timeout: 60000 },
    )
  if (native) {
    app = macWindow({ root: dir, home: process.env.CANOPY_HOME })
    await app.ready
    await app.until('!!document.querySelector(".capacity")')
    await app.js(
      '(()=>{window.mountEvents=0;window.canopy.receive(e=>{if(e==="mounts")window.mountEvents++});return true})()',
    )
  }
  attach()
  mkdirSync(target)
  writeFileSync(base, Buffer.alloc(1250000, 43))
  const device = (await volumes()).find((v) => v.mount === mount)
  assert.ok(device)
  assert.equal(device.kind, 'image')
  console.log('New volume', device.kind, device.fs, device.total, device.free)
  if (fat32) assert.match(device.fs, /FAT32/i)
  let scan
  if (native) {
    await app.until('window.mountEvents>0', 15000)
    await app.until(
      '!!document.querySelector(' + JSON.stringify('button.drive-btn[title$="' + mount + '"]') + ')',
      45000,
    )
    await button('Scan drives')
    await button('Clear')
    await button('Show other volumes')
    await select('label.drive-choice[title="' + mount + '"] input')
    assert.equal(await app.js('document.querySelectorAll(".drive-choice input:checked").length'), 1)
    await button('Scan 1 volume')
    await app.until('!!document.querySelector(".scan-row .state.complete")', 70000)
    assert.equal(catalog.scans().length, 1)
    scan = catalog.scans()[0]
    assert.equal(scan.volume.id, device.id)
    await select('button.drive-btn[title$="' + mount + '"]')
    await button('Expand Footage')
    await app.until('document.body.innerText.includes("video.mov")')
  } else if (desktop) {
    const { _electron } = await import('playwright')
    app = await _electron.launch({ args: ['.'] })
    page = await app.firstWindow()
    page.setDefaultTimeout(45000)
    await page.locator('.grid-row').first().waitFor()
    await go('Scan drives')
    await go('Clear')
    await go('Show other volumes')
    const choice = page.locator('label.drive-choice[title="' + mount + '"] input')
    await choice.check()
    assert.equal(await page.locator('.drive-choice input:checked').count(), 1)
    assert.equal(await choice.isChecked(), true)
    await go('Scan 1 volume')
    await page.locator('.scan-row .state.complete').first().waitFor()
    assert.equal(catalog.scans().length, 1)
    scan = catalog.scans()[0]
    assert.equal(scan.volume.id, device.id)
    await page.locator('button.drive-btn[title$="' + mount + '"]').click()
    await go('Expand Footage')
    await page.locator('.grid-row .item-name').getByText('video.mov', { exact: true }).waitFor()
  } else scan = await catalog.start({ volume: device.id })
  for (let i = 0; i < 600 && ['queued', 'running'].includes(catalog.scan(scan.id).status); i++)
    await delay(50)
  const done = catalog.scan(scan.id)
  assert.equal(done.status, 'complete', done.message)
  const item = read(catalog, scan.id, (s) => {
    const id = s.resolve('Footage/video.mov')
    assert.ok(id)
    return s.detail(id).item
  })
  assert.equal(item.logical, 1250000)
  assert.ok(item.allocated >= 1250000)
  assert.equal(item.kind, 1)
  const fresh = await allocation(catalog, scan.id, item.id)
  assert.equal(fresh.logical, 1250000)
  assert.equal(fresh.changed, false)
  const mounted = (await volumes(true)).find((v) => v.mount === mount)
  assert.ok(mounted.free < mounted.total)
  detach()
  if (native) {
    await app.until('document.querySelector(".title-line")?.innerText.includes("Offline")||false', 45000)
    assert.equal(await app.js('document.querySelector("button.refresh").disabled'), true)
    assert.ok(await app.js('document.body.innerText.includes("video.mov")'))
  }
  assert.ok(!(await volumes()).some((v) => v.mount === mount))
  assert.equal(
    read(catalog, scan.id, (s) => s.detail(item.id).item.logical),
    1250000,
  )
  await assert.rejects(allocation(catalog, scan.id, item.id))
  await assert.rejects(catalog.start({ volume: device.id }))
  if (page) {
    await page.locator('.title-line').getByText('Offline', { exact: true }).waitFor()
    assert.equal(
      await page.locator('.grid-row .item-name').getByText('video.mov', { exact: true }).count(),
      1,
    )
    assert.equal(await page.locator('button.refresh').isDisabled(), true)
    console.log('Desktop batch picked only the test volume. The open folder survived disconnection.')
  }
  attach()
  const again = (await volumes()).find((v) => v.mount === mount)
  assert.ok(again)
  assert.equal(again.id, device.id)
  assert.equal(readFileSync(base).length, 1250000)
  if (native) {
    await app.until('document.querySelector("button.refresh")?.disabled===false', 45000)
    assert.ok(await app.js('document.body.innerText.includes("video.mov")'))
    assert.ok((await app.js('window.mountEvents')) >= 3)
    console.log(
      'Mac · connected, disconnected and reconnected without polling. Cached tree remained visible.',
    )
    await app.close()
    app = undefined
  }
  if (page) {
    await page.locator('button.refresh').filter({ hasText: 'Rescan' }).waitFor()
    assert.equal(await page.locator('button.refresh').isDisabled(), false)
    assert.equal(
      await page.locator('.grid-row .item-name').getByText('video.mov', { exact: true }).count(),
      1,
    )
    await app.close()
    app = undefined
  }
  detach()
  console.log(fs, 'hot plug, file scan, offline history, live inspection refusal and reconnect passed.')
} catch (error) {
  if (app && native) {
    console.error('Mount events', await app.js('window.mountEvents').catch(() => -1))
    await app.snapshot('mount-failure').catch(() => {})
  }
  throw error
} finally {
  if (app) await app.close().catch(() => {})
  catalog.close()
  if (attached || existsSync(target)) detach()
  if (!attached && !existsSync(target)) rmSync(dir, { force: true, recursive: true })
}

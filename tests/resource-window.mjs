// Exercise the real WebKit host and both native cancel paths. This test
// never approves a sheet. Actual signals are tested only in tests/stop.cpp.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { macWindow } from './mac-harness.mjs'
import { processes } from './perf-fixture.mjs'
process.umask(0o077)
const root = realpathSync(mkdtempSync(join(tmpdir(), 'canopy-resource-window-')))
const home = join(root, 'data')
mkdirSync(home)
writeFileSync(join(root, 'test-only'), 'private fixture\n')
const fixture = spawn('/bin/sleep', ['360'], { stdio: 'ignore' })
const done = once(fixture, 'exit')
let app
try {
  await once(fixture, 'spawn')
  const pid = fixture.pid
  assert.ok(pid > 1)
  app = macWindow({ root, home })
  const { js, send, until } = app
  const exists = (sel) => '!!document.querySelector(' + JSON.stringify(sel) + ')'
  const wait = (sel) => until(exists(sel), 50000)
  const click = async (sel) => {
    await wait(sel)
    return js('document.querySelector(' + JSON.stringify(sel) + ').click()||true')
  }
  const press = async (text) => {
    await until(
      '(()=>{const b=[...document.querySelectorAll("button")].find(b=>b.innerText.trim()===' +
        JSON.stringify(text) +
        '&&!b.disabled);if(!b)return false;b.click();return true})()',
    )
  }
  const frame = 'Number(document.querySelector(".resources")?.dataset.reading||0)'
  const fresh = async () => {
    const value = await js(frame)
    await until(frame + '>' + value, 16000)
  }
  const search = (term) =>
    js(
      '(()=>{const el=document.getElementById("process-search");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,' +
        JSON.stringify(term) +
        ');el.dispatchEvent(new Event("input",{bubbles:true}));return true})()',
    )
  const alive = () => assert.ok(fixture.exitCode === null && fixture.signalCode === null)
  async function review(mode) {
    await app.foreground()
    await click(
      mode === 'kill' ? '.process-actions .destructive' : '.process-actions button:not(.destructive)',
    )
    let audit = false
    for (let i = 0; i < 75; i++) {
      audit = await send({ sheet: 'audit' })
      if (audit) break
      if (await js(exists('.stop-result.warning')))
        throw Error(await js('document.querySelector(".stop-result").innerText'))
      await delay(110)
    }
    assert.ok(audit, 'Missing confirmation sheet')
    await send({ sheet: 'cancel' })
    assert.equal(audit.default, 'Cancel')
    assert.ok(audit.buttons.includes(mode === 'kill' ? 'Force Kill' : 'Terminate'))
    for (const value of [String(pid), '/bin/sleep', 'Unsaved work', mode === 'kill' ? 'SIGKILL' : 'SIGTERM'])
      assert.ok(audit.detail.includes(value), 'Sheet omitted ' + value)
    await until('document.querySelector(".process-actions button")?.disabled===false')
    assert.equal(await send({ sheet: 'visible' }), false)
    alive()
  }
  await app.ready
  await wait('.nav-item[title*="Resource Monitor"]')
  await send({ active: true })
  await send({ menu: 'Resource Monitor' })
  await wait('.process-row[aria-expanded=false]')
  await fresh()
  const readCount = () => send({ resourceReads: true })
  const capacityReads = () => send({ capacityReads: true })
  const expectCapacityCheck = async (prior) => {
    for (let i = 0; i < 100 && (await capacityReads()) === prior; i++) await delay(140)
    assert.ok((await capacityReads()) > prior, 'The volume list did not update')
  }
  await expectCapacityCheck(0)
  const initialCapacity = await capacityReads()
  await send({ event: 'mounts' })
  await expectCapacityCheck(initialCapacity)
  const interval = 'document.querySelector(\'[aria-label="Sampling interval"]\')'
  assert.equal(await js(interval + '.value'), '0')
  assert.match(await js(interval + '.selectedOptions[0].textContent'), /^Auto · [25]s$/)
  // Check that choosing a fixed interval takes precedence over Auto.
  await js(
    `(()=>{const m=${interval};m.value="1";m.dispatchEvent(new Event("change",{bubbles:true}));return true})()`,
  )
  await until(interval + '.value==="1"')
  const firstRead = await readCount()
  await until(frame + '>' + (await js(frame)))
  await delay(2700)
  assert.ok((await readCount()) - firstRead >= 2)
  await app.hide()
  await delay(1000)
  const hidden = await readCount()
  await delay(4400)
  assert.equal(await readCount(), hidden, 'Hidden window continued to sample')
  await send({ active: true })
  await fresh()
  assert.ok((await readCount()) > hidden, 'Showing the window did not restart the sampler')
  await js(
    `(()=>{const m=${interval};m.value="0";m.dispatchEvent(new Event("change",{bubbles:true}));return true})()`,
  )
  await until(interval + '.value==="0"')
  const summary = await js(
    '({rows:document.querySelectorAll(".process-row").length,total:Number(document.querySelector(".process-table").getAttribute("aria-rowcount")),stats:document.querySelectorAll(".resource-stat").length})',
  )
  assert.equal(summary.stats, 4)
  assert.ok(summary.rows > 4 && summary.rows < 52 && summary.total > summary.rows)
  await click('.process-row[aria-expanded=false]')
  await wait('.process-row.member')
  await click('[aria-label="Pause readings"]')
  await wait('[data-paused=true]')
  const paused = await js(frame)
  // Walk the virtual list at a stable instant. Rendered rows must meet the
  // sticky header at the top and expose the actual last row at the bottom.
  for (const fraction of [0.43, 1, 0]) {
    await js(`(()=>{
      const grid=document.querySelector('.process-table')
      grid.scrollTop=(grid.scrollHeight-grid.clientHeight)*${fraction}
      return true
    })()`)
    await until(`(()=>{
      const grid=document.querySelector('.process-table')
      const heading=grid.querySelector('.process-head').getBoundingClientRect()
      const box=grid.getBoundingClientRect()
      const rows=grid.querySelectorAll('.process-row')
      const first=rows[0],last=rows[rows.length-1]
      return !!last && rows.length<52 && Math.abs(heading.top-box.top)<2 &&
        first.getBoundingClientRect().top<=heading.bottom+1 &&
        last.getBoundingClientRect().bottom>=box.top+grid.clientHeight-1 &&
        (${fraction}!==0||first.getAttribute('aria-rowindex')==='2') &&
        (${fraction}!==1||last.getAttribute('aria-rowindex')===grid.getAttribute('aria-rowcount'))
    })()`)
  }
  await delay(2450)
  assert.equal(await js(frame), paused)
  await click('[aria-label="Refresh readings"]')
  await until(frame + '>' + paused)
  await click('[aria-label="Resume readings"]')
  await wait('[data-paused=false]')
  await fresh()
  await click('.reset-baseline')
  await click('.growing')
  await wait('.growing[aria-pressed=true]')
  await click('.growing')
  await click('.cpu-card')
  await wait('[data-order=cpu][aria-sort=descending]')
  await click('[data-order=memory]')
  await wait('[data-order=memory][aria-sort=descending]')
  await send({ event: 'find' })
  await until('document.activeElement?.id==="process-search"')
  await search('canopy-absent-' + Date.now())
  await wait('.process-empty')
  await search(String(pid))
  const target = '.process-row[data-pid="' + pid + '"]'
  await click(target)
  await wait('.process-actions .destructive')
  await until('document.querySelector(".process-path code")?.textContent==="/bin/sleep"')
  await until('document.querySelector(".process-facts")?.innerText.includes("Compressed")')
  await press('Process tree')
  await wait('.branch-list .current')
  assert.ok(
    await js(
      'document.querySelector(".branch-list .current").innerText.includes(' +
        JSON.stringify(String(pid)) +
        ')',
    ),
  )
  await press('Details')
  await wait('.process-facts')
  const identity = await js('window.canopy.run("get_process",{pid:' + pid + '}).then(s=>s.process.identity)')
  assert.ok(identity.startsWith(String(pid) + '-'))
  await send({ event: 'open', value: 'canopy://resources/' + identity + '/terminate' })
  await wait('.stop-suggestion')
  assert.equal(await send({ sheet: 'visible' }), false)
  alive()
  await review('terminate')
  await review('kill')
  console.log(
    'Mac · both process reviews identified the disposable PID, path and signal. Default Cancel kept it alive.',
  )
  await click('[aria-label="Pause readings"]')
  await until('!!document.querySelector(".process-actions .destructive:disabled")')
  await click('[aria-label="Resume readings"]')
  await click('[aria-label="Close process details"]')
  await search('1')
  await click('.process-row[data-pid="1"]')
  await wait('.process-actions p')
  assert.equal(await js(exists('.process-actions button')), false)
  await click('[aria-label="Close process details"]')
  await search('')
  await click('[aria-label="About resource readings"]')
  await wait('dialog[open]')
  await press('Done')

  const examineLayout = async (size, inspector) => {
    await send({ size })
    await until('window.innerWidth === ' + size[0] + ' && window.innerHeight === ' + size[1])
    const report = await js(`(() => {
      const fields = (sel) => [...document.querySelector(sel).children]
        .filter(el=>el.offsetWidth>0)
        .map(el=>[el.dataset.field, Math.round(el.getBoundingClientRect().x), el.offsetWidth])
      const clips = Array.from(document.querySelectorAll(".resource-cards, .resource-card, .process-tools, .resource-stat, .process-head, .toolbar, .process-footer, .process-actions"))
        .filter(el=>el.clientWidth>0&&el.scrollWidth>el.clientWidth+2)
        .map(el=>[el.className,el.clientWidth,el.scrollWidth])
      return { clips, header: fields('.process-head'), row:fields('.process-row'), inspector:!!document.querySelector('.process-detail') }
    })()`)
    assert.equal(report.inspector, inspector)
    assert.deepEqual(report.clips, [], JSON.stringify({ size, inspector, clips: report.clips }))
    assert.deepEqual(report.row, report.header, 'Headers and process cells diverged at ' + size)
    assert.ok(report.row[0][2] >= 126, 'Process name too narrow at ' + size)
    for (const field of ['name', 'memory', 'cpu']) assert.ok(report.header.some(([key]) => key === field))
  }
  const sizes = [
    [870, 585],
    [1012, 715],
    [1180, 780],
    [1360, 900],
    [1490, 951],
  ]
  for (const size of sizes) await examineLayout(size, false)
  await search(String(pid))
  await click(target)
  await wait('.process-detail')
  for (const size of [...sizes].reverse()) await examineLayout(size, true)
  await examineLayout(sizes.at(-1), true)
  await click('[aria-label="Close process details"]')
  await search('')
  await send({ event: 'open', value: 'canopy://resources/' + identity + '/kill' })
  await wait('.stop-suggestion')
  assert.equal(await send({ sheet: 'visible' }), false)
  alive()
  fixture.kill('SIGTERM')
  await done
  await send({ event: 'refresh' })
  await until('document.querySelector(".process-detail")?.innerText.includes("no longer visible")')
  assert.equal(await js(exists('.process-actions button')), false)
  // Advance only the test page's clock beyond both capacity timeouts. A
  // foreground event must leave the live readings undisturbed. Returning
  // to storage should fetch fresh values even if the event was deferred.
  const beforeReturn = await capacityReads()
  await js('(()=>{window.realDateNow=Date.now;Date.now=()=>window.realDateNow()+301000;return true})()')
  await send({ event: 'activate' })
  await delay(1700)
  assert.equal(await capacityReads(), beforeReturn, 'Activation refreshed drives during monitoring')
  await send({ menu: 'All Drives' })
  await wait('.summary.overview')
  await expectCapacityCheck(beforeReturn)
  await js('(()=>{Date.now=window.realDateNow;delete window.realDateNow;return true})()')
  console.log('Mac · mount changes reached the monitor. Routine capacity refresh waited for storage.')
  assert.equal(await js(exists('.resources')), false)
  const onStorage = await readCount()
  await delay(2500)
  assert.equal(await readCount(), onStorage, 'Monitor sampled on storage page')
  console.log(
    'Mac · grouped, virtualised and sorted readings, CPU, pause, hide, resume, refresh, growth, search, details, branch, protection, expiry, responsive layouts and return to storage passed.',
  )
  for (let i = 0; i < 120 && processes().some((p) => p.ppid === app.pid); i++) await delay(150)
  assert.ok(!processes().some((p) => p.ppid === app.pid), 'Data service did not settle')
} finally {
  if (fixture.exitCode === null && fixture.signalCode === null) fixture.kill('SIGTERM')
  await done
  await app?.close()
  rmSync(root, { recursive: true, force: true })
}

// Time the release resources in an independent verification window with no
// scans, no file access and no logging of process names. Do not run in
// parallel with other GUI checks. These numbers include WebKit's helpers.
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { macWindow } from './mac-harness.mjs'
import { processes, identifyWebKit, profileResources } from './perf-fixture.mjs'
process.umask(0o077)
const root = realpathSync(mkdtempSync(join(tmpdir(), 'canopy-monitor-profile-')))
const home = join(root, 'data')
mkdirSync(home)
writeFileSync(join(root, 'test-only'), 'private fixture\n')
const initial = new Set(processes().map((p) => p.pid))
let app
try {
  app = macWindow({ root, home })
  await app.ready
  const { js, send, until } = app
  await until('!!document.querySelector(".capacity[aria-busy=false]")', 60000)
  const helpers = identifyWebKit(initial)
  await send({ active: true })
  await send({ menu: 'Resource Monitor' })
  const page = 'document.querySelector(".resources")'
  await until('!!document.querySelector(".process-row")')
  const readCount = () => send({ resourceReads: true })
  const serviceAwake = () => processes().some((p) => p.ppid === app.pid)
  async function rest() {
    for (let i = 0; i < 90 && serviceAwake(); i++) await delay(240)
    assert.ok(!serviceAwake(), 'Storage service remained awake')
  }
  await rest()
  async function reading(phase, ms) {
    const first = await readCount()
    const f = await profileResources(app.pid, helpers, ms)
    const reads = (await readCount()) - first
    const rows = await js('document.querySelectorAll(".process-row").length')
    assert.equal(f.start.processes, 4)
    console.log(
      JSON.stringify({
        phase,
        reads,
        rows,
        elapsed: f.elapsed,
        cpuMs: f.cpuMs,
        percentOfOneCore: Math.round((10000 * f.cpuMs) / f.elapsed) / 100,
        samples: f.footprint.samples,
        minMB: f.footprint.minBytes / 1e6,
        meanMB: f.footprint.meanBytes / 1e6,
        maxMB: f.footprint.maxBytes / 1e6,
        wakeups: f.wakeups,
        hostMs: Math.round(f.end.rows[0].cpuMs - f.start.rows[0].cpuMs),
      }),
    )
    return reads
  }
  const automatic = await reading('monitor on Auto', 60000)
  assert.ok(automatic >= 8 && automatic <= 34, 'Check adaptive sampling.')
  await js(`(()=>{
    const menu=document.querySelector('[aria-label="Sampling interval"]')
    menu.value='2'
    menu.dispatchEvent(new Event('change',{bubbles:true}))
    return true
  })()`)
  await until(`document.querySelector('[aria-label="Sampling interval"]').value==='2'`)
  await delay(2500)
  const live = await reading('monitor at 2s', 60000)
  assert.ok(live >= 20 && live <= 34, 'Check foreground visibility and sampling cadence.')
  await js('document.querySelector("[aria-label=\\"Pause readings\\"]").click()||true')
  await until(page + '.dataset.paused==="true"')
  await delay(1800)
  assert.equal(await reading('paused', 20000), 0)
  await js('document.querySelector("[aria-label=\\"Resume readings\\"]").click()||true')
  const count = await readCount()
  await until(page + '.dataset.paused==="false"')
  await delay(3000)
  assert.ok((await readCount()) > count)
  await app.hide()
  await delay(1800)
  assert.equal(await reading('hidden', 10000), 0)
  await send({ active: true })
  await delay(2000)
  await send({ menu: 'All Drives' })
  await until('!!document.querySelector(".summary.overview")')
  await delay(3000)
  await rest()
  assert.equal(await reading('storage', 20000), 0)
} finally {
  await app?.close()
  rmSync(root, { recursive: true, force: true })
}

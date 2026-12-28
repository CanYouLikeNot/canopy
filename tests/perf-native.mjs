import { setTimeout as delay } from 'node:timers/promises'
import { readFileSync } from 'node:fs'
import { macWindow } from './mac-harness.mjs'
import { clonedCatalogue, processes, sample, profile, identifyWebKit } from './perf-fixture.mjs'
const setup = clonedCatalogue()
const initial = new Set(processes().map((p) => p.pid))
let app
try {
  app = macWindow(setup)
  await app.ready
  const ready = Date.now() - app.start
  if (process.env.PERF_DIAG) {
    await delay(1100)
    console.error(
      await app.js(
        '({bridge:!!window.canopy,title:document.title,rows:document.querySelectorAll(".grid-row").length,errors:document.querySelector(".toast,.error")?.textContent||"",state:document.readyState})',
      ),
    )
    await app.snapshot('native-diag')
  }
  const times = await app.js(readFileSync('tests/perf-journey.js', 'utf8'))
  const result = { ...times, ready, launch: times.overviewAt - app.start }
  // Reading the process table must not delay the launch timer.
  const helpers = process.env.PERF_FAST ? undefined : identifyWebKit(initial)
  console.log(JSON.stringify({ result, open: helpers ? sample(app.pid, helpers) : undefined }))
  await app.until('document.querySelectorAll(".capacity[aria-busy=false]").length', 65000)
  console.log(JSON.stringify({ capacityBy: Date.now() - app.start }))
  if (process.env.PERF_SHOT) await app.snapshot('native-overview')
  if (!process.env.PERF_FAST) {
    await delay(16000)
    console.log(JSON.stringify({ idle: await profile(app.pid, helpers, delay) }))
    await app.js('window.canopy.run("sync").then(r=>r.scans.length)')
    console.log(JSON.stringify({ resumed: true }))
  }
} finally {
  await app?.close()
  setup.cleanup()
}

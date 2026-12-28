import { _electron as electron } from 'playwright'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { clonedCatalogue, sample, profile } from './perf-fixture.mjs'
const setup = clonedCatalogue()
const executablePath = join(homedir(), 'Applications/Canopy 2.app/Contents/MacOS/Canopy 2')
let app
try {
  const start = Date.now()
  app = await electron.launch({ executablePath, args: [], env: { ...process.env, CANOPY_HOME: setup.home } })
  const page = await app.firstWindow()
  const ready = Date.now() - start
  const pid = app.process().pid
  const times = await page.evaluate(readFileSync('tests/perf-journey.js', 'utf8'))
  const result = { ...times, ready, launch: times.overviewAt - start }
  console.log(JSON.stringify({ result, open: process.env.PERF_FAST ? undefined : sample(pid) }))
  if (!process.env.PERF_FAST) {
    await delay(16000)
    console.log(JSON.stringify({ idle: await profile(pid, undefined, delay) }))
  }
} finally {
  await app?.close()
  setup.cleanup()
}

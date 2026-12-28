import { spawn } from 'node:child_process'
import { resolve, join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { mkdirSync, copyFileSync, existsSync } from 'node:fs'
import assert from 'node:assert/strict'
export function macWindow(fixture) {
  assert.ok(existsSync(join(fixture.root, 'test-only')))
  const exe = resolve('build/verification-v22/Canopy Test.app/Contents/MacOS/Canopy Test')
  const pending = new Map()
  let serial = 0
  const given = (id, ms = 120000) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        pending.delete(id)
        reject(Error('Test window timed out at request ' + id))
      }, ms)
      pending.set(id, (err, val) => {
        clearTimeout(t)
        pending.delete(id)
        if (err) reject(Error(err))
        else resolve(val)
      })
    })
  const ready = given(0, 60000)
  const start = Date.now()
  const proc = spawn(exe, [], {
    env: { ...process.env, CANOPY_HOME: fixture.home },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const done = new Promise((resolve) =>
    proc.on('close', (code, signal) => {
      for (const f of pending.values()) f('Window closed unexpectedly (' + (signal ?? code) + ')')
      resolve(code)
    }),
  )
  proc.stdin.on('error', () => {})
  const output = createInterface({ input: proc.stdout })
  output.on('line', (line) => {
    const { id = 0, error, value } = JSON.parse(line)
    pending.get(id)?.(error, value)
  })
  const send = async (data, ms) => {
    await ready
    if (proc.exitCode !== null) throw Error('Window shut down')
    const id = ++serial
    const result = given(id, ms)
    proc.stdin.write(JSON.stringify({ id, ...data }) + '\n')
    return result
  }
  const js = (expr, timeout) => send({ js: expr }, timeout)
  const until = async (expr, timeout = 35000) => {
    const end = Date.now() + timeout
    do {
      const value = await js(expr)
      if (value) return value
      await delay(70)
    } while (Date.now() < end)
    throw Error('Window did not match ' + expr.slice(0, 150))
  }
  return {
    pid: proc.pid,
    ready,
    start,
    send,
    js,
    until,
    foreground: async () => {
      for (let i = 0; i < 60; i++) {
        if (await send({ foreground: true })) return
        if (i % 10 === 0) await send({ active: true })
        await delay(150)
      }
      throw Error('The test window did not acquire native focus.')
    },
    hide: async () => {
      // AppKit can hide this test app even when another app is active.
      // Verify both isHidden and occlusion before measuring idle behaviour.
      await send({ hideWindow: true })
      for (let i = 0; i < 70; i++) {
        if (await send({ hidden: true })) return
        await delay(100)
      }
      throw Error('Test window did not become hidden')
    },
    snapshot: async (name) => {
      mkdirSync('test-results', { recursive: true, mode: 0o700 })
      const file = name + '.png'
      await send({ snapshot: file })
      copyFileSync(join(fixture.root, file), join('test-results', file))
    },
    close: async () => {
      proc.stdin.end()
      const t = setTimeout(() => proc.kill('SIGTERM'), 6000)
      const code = await done
      clearTimeout(t)
      assert.equal(code, 0, 'Verification app did not exit normally')
    },
  }
}

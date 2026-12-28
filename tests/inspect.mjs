// Exercise the full saved tree in a separate, private catalogue. No changes
// to the owner's preferences, watches, plans or indexes are necessary.
import { clonedCatalogue } from './perf-fixture.mjs'
import { macWindow } from './mac-harness.mjs'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
const fixture = clonedCatalogue()
let app
try {
  app = macWindow(fixture)
  await app.ready
  const { js, until } = app
  const waitFor = (sel) => until('!!document.querySelector(' + JSON.stringify(sel) + ')', 90000)
  const click = (sel) =>
    until(
      '(()=>{const b=document.querySelector(' +
        JSON.stringify(sel) +
        ');if(!b||b.disabled)return false;b.click();return true})()',
    )
  const press = (label, scope = 'button') =>
    until(
      '(()=>{const b=[...document.querySelectorAll(' +
        JSON.stringify(scope) +
        ')].find(el=>!el.disabled&&(el.innerText.trim()===' +
        JSON.stringify(label) +
        '||el.getAttribute("aria-label")===' +
        JSON.stringify(label) +
        '));if(!b)return false;b.click();return true})()',
    )
  const snap = async (name) => {
    await delay(220)
    await app.snapshot('mac-' + name)
  }
  const change = (label, value) =>
    until(
      '(()=>{const b=document.querySelector(' +
        JSON.stringify('[aria-label="' + label + '"]') +
        ');if(!b)return false;b.value=' +
        JSON.stringify(value) +
        ';b.dispatchEvent(new Event("change",{bubbles:true}));return true})()',
    )
  await js(
    '(()=>{window.failures=[];window.addEventListener("error",e=>failures.push(e.message));window.addEventListener("unhandledrejection",e=>failures.push(String(e.reason)));return true})()',
  )
  await waitFor('.capacity[aria-busy=false]')
  await waitFor('.grid-row[aria-level="2"]')
  const live = await js('document.querySelectorAll(".capacity").length')
  const roots = await js('Array.from(document.querySelectorAll(".root-row"),r=>r.dataset.scan||"")')
  assert.ok(live >= 1 && roots.length >= live)
  await snap('overview')
  const allocations = await js(
    'Array.from(document.querySelectorAll(".root-row .allocated"),r=>r.textContent)',
  )
  assert.ok(allocations.length === roots.length && allocations.every(Boolean))
  for (let i = 1; i < roots.length; i++) {
    const id = roots[i]
    if (!id) continue
    assert.match(id, /^[0-9a-f-]{36}$/)
    const select = '.root-row[data-scan="' + id + '"] button.disclose'
    if (!(await js('!!document.querySelector(' + JSON.stringify(select) + ')'))) continue
    await click(select)
    await waitFor('.grid-row[data-scan="' + id + '"][aria-level="2"]')
    await click(select)
  }
  console.log(
    'WebKit · ' +
      live +
      ' live capacity groups and ' +
      roots.length +
      ' primary volumes. Saved trees expand correctly.',
  )
  await click('.capacity[aria-busy=false] .iconBtn')
  await waitFor('.disk-facts button')
  await snap('capacity')
  await press('Done')
  await press('Scan drives')
  await waitFor('.drive-choice')
  await snap('batch')
  await press('Cancel')
  await app.send({ menu: 'Folder Tree' })
  await waitFor('.tabs')
  await press('Expand Users')
  await waitFor('.grid-row[aria-level="3"]')
  await snap('expanded')
  await press('Toggle folder navigator')
  await press('Open branch Users')
  await waitFor('.nav-branch[aria-level="3"]')
  await snap('navigator')
  await press('Hide folder navigator')
  await app.send({ menu: 'Treemap' })
  await waitFor('.map-tile')
  await snap('map')
  await app.send({ menu: 'Largest Files' })
  await waitFor('.grid-row')
  await snap('largest')
  await js(
    'document.querySelector(".grid-row").dispatchEvent(new MouseEvent("dblclick",{bubbles:true,detail:2}))||true',
  )
  await waitFor('.inspector')
  await press('Check live disk usage')
  await until('document.body.innerText.includes("Private bytes")')
  await press('Close info')
  await app.send({ menu: 'All Drives' })
  await waitFor('.root-row')
  await press('Storage insights')
  await waitFor('.bar-history .now')
  assert.ok(await js('document.querySelectorAll(".bar-history button").length>=2'))
  await waitFor('.insight-entry')
  await press('Developer', '.insight-tabs button')
  await waitFor('.insight-entry .space-category')
  await press('Applications', '.insight-tabs button')
  await click('.app-group .expand-space')
  await waitFor('.app-nested')
  await press('System', '.insight-tabs button')
  await waitFor('.member-list')
  await press('Copies', '.insight-tabs button')
  await change('Minimum file size', '100')
  await change('Drives to compare', 'cross')
  await until('document.body.innerText.includes("Candidate groups")', 90000)
  await press('Coverage', '.insight-tabs button')
  await waitFor('.coverage-row')
  await snap('coverage')
  await press('Review list')
  await until('document.body.innerText.includes("Files over 1 GB")')
  await until(
    '(()=>{const b=[...document.querySelectorAll("button")].find(x=>x.innerText.includes("Files over 1 GB"));if(!b)return false;b.click();return true})()',
  )
  await waitFor('.grid-row')
  await app.send({ menu: 'All Drives' })
  await waitFor('.root-row')
  await app.send({ size: [880, 600] })
  await delay(330)
  assert.ok(await js('document.body.scrollWidth<=innerWidth+1'))
  await snap('compact')
  assert.deepEqual(await js('window.failures'), [])
  console.log(
    'WebKit · navigator, treemap, largest files, allocation, saved search, insights, cross-drive candidates and narrow layout passed.',
  )
} catch (e) {
  if (app) {
    await app.snapshot('mac-inspection-error').catch(() => {})
    console.error(
      await app
        .js('({errors:window.failures||[],hasDialog:!!document.querySelector("dialog[open]")})')
        .catch(() => {}),
    )
  }
  throw e
} finally {
  try {
    await app?.close()
  } finally {
    fixture.cleanup()
  }
}

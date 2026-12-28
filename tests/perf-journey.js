(async function () {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const timings = {}
  const until = async (fn, title = 'view') => {
    const due = performance.now() + 90000
    for (;;) {
      const result = fn()
      if (result) return result
      if (performance.now() > due) throw Error('Timed out waiting for ' + title)
      await wait(12)
    }
  }
  const get = (selector) => until(() => document.querySelector(selector), selector)
  const click = async (selector, text) => {
    const b = await until(
      () => [...document.querySelectorAll(selector)].find((el) => el.textContent.includes(text)),
      text,
    )
    b.click()
  }
  const go = async (key, act, target) => {
    const t = performance.now()
    await act()
    await get(target)
    timings[key] = Math.round(performance.now() - t)
  }
  await get('.root-row')
  await get('.grid-row[aria-level="2"]')
  timings.overviewAt = Date.now()
  timings.inPage = Math.round(performance.now())
  await go('drive', () => click('.drive-btn', 'Macintosh HD'), '.tabs')
  await get('[aria-label="Expand Users"]')
  await go(
    'expand',
    () => document.querySelector('[aria-label="Expand Users"]').click(),
    '.grid-row[aria-level="3"]',
  )
  await go(
    'largest',
    () => click('[role="tab"]', 'Largest files'),
    '.analysis-panel .grid-row, .body .grid-row:not(.root-row)',
  )
  await go('growth', () => click('nav button', 'Storage insights'), '.bar-history .now')
  await get('.insight-entry')
  await go('developer', () => click('.insight-tabs button', 'Developer'), '.insight-entry .space-category')
  await go('apps', () => click('.insight-tabs button', 'Applications'), '.app-group')
  await go('copies', () => click('.insight-tabs button', 'Copies'), '.insight-stats')
  await go('overview', () => click('nav button', 'All drives'), '.root-row')
  await get('.grid-row[aria-level="2"]')
  return timings
})()

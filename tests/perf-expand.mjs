// Stress repeated disclosure, virtual scrolling and sorting with a known shape.
// Only synthetic folders are scanned. No existing workspace is involved.
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { strict as assert } from 'node:assert'
import { macWindow } from './mac-harness.mjs'
import { Catalog } from '../core/catalog.ts'
import { read } from '../core/snapshot.ts'
import { isLive } from '../core/types.ts'
process.umask(0o077)
const root = realpathSync(mkdtempSync(join(tmpdir(), 'canopy-deep-tree-')))
const home = (process.env.CANOPY_HOME = join(root, 'data'))
const files = join(root, 'Samples')
const folders = 72,
  perFolder = 128
const expectedRows = 1 + folders * (1 + perFolder)
const catalog = new Catalog()
let app
try {
  writeFileSync(join(root, 'test-only'), 'private fixture\n')
  for (let d = 0; d < folders; d++) {
    const dest = join(files, 'Folder-' + String(d).padStart(3, '0'))
    mkdirSync(dest, { recursive: true })
    for (let f = 0; f < perFolder; f++)
      writeFileSync(join(dest, 'Entry-' + String(f).padStart(3, '0') + '.log'), '')
  }
  const job = await catalog.start({ path: files })
  for (let k = 0; k < 600 && isLive(catalog.scan(job.id)); k++) await delay(50)
  assert.equal(catalog.scan(job.id).status, 'complete')
  assert.equal(catalog.scan(job.id).files, folders * perFolder)
  const finalByName = read(catalog, job.id, (s) => s.resolve('Folder-071/Entry-127.log'))
  const finalNode = read(catalog, job.id, (s) => {
    const folder = s.children({ scan: job.id, node: 1, hidden: false, limit: 250 }).items.at(-1)
    return s.children({ scan: job.id, node: folder.id, hidden: false, limit: 250 }).items.at(-1).id
  })
  app = macWindow({ home, root })
  await app.ready
  await app.until('!!document.querySelector(".capacity[aria-busy=false]")', 60000)
  await app.send({ event: 'open', value: 'canopy://scan/' + job.id + '/1' })
  await app.until('!!document.querySelector(\'[aria-label="Expand Folder-000"]\')')
  await app.js('(()=>{document.querySelector(\'[aria-label="Close info"]\')?.click();return true})()')
  const collapse = async () => {
    await app.js('(()=>{document.querySelector(\'[aria-label="Collapse all"]\').click();return true})()')
    await app.until('document.querySelectorAll(".grid-row").length===1')
  }
  const expandRoot = async () => {
    await app.js('(()=>{document.querySelector(\'[aria-label="Expand one level"]\').click();return true})()')
    await app.until('!!document.querySelector(\'[aria-label="Expand Folder-000"]\')')
  }
  const check = async (op, node = finalNode) => {
    const result = await app.js(
      `(async()=>{
     const box=document.querySelector('.scroller'),rows=document.querySelector('.grid-body')
     const rowHeight=document.querySelector('.grid-row').getBoundingClientRect().height
     const count=()=>Math.round(parseInt(rows.style.height,10)/rowHeight)
     const t=performance.now()
     document.querySelector(${JSON.stringify(op)}).click()
     let peak=0,frames=0,now=t
     do {
       await new Promise(requestAnimationFrame)
       peak=Math.max(peak,performance.now()-now)
       now=performance.now()
       if(now-t>30000)throw Error('Incorrect line count '+ count() + ' with '+rowHeight)
       frames++
     } while(count()!==${expectedRows} || document.querySelector('.grid-more') || document.querySelector('.grid-head .sorted')===null)
     const expanded=now-t
     for(let n=1;n<=28;n++){box.scrollTop=box.scrollHeight*n/28;await new Promise(requestAnimationFrame)}
     for(let n=0;n<40 && !document.querySelector('.grid-row[data-node="${node}"]');n++)await new Promise(requestAnimationFrame)
     const bottom=!!document.querySelector('.grid-row[data-node="${node}"]')
     const displayed=document.querySelectorAll('.grid-row').length
     box.scrollTop=0
     await new Promise(requestAnimationFrame)
     return {logicalRows:count(),elapsedMs:Math.round(expanded),maxFrameMs:Math.round(peak),frames,bottom,displayed}
   })()`,
      60000,
    )
    console.log(JSON.stringify(result))
    assert.equal(result.logicalRows, expectedRows)
    assert.ok(result.displayed > 0 && result.displayed < 60 && result.bottom)
  }
  // Exclude the initial window and inspector animations from the measurement.
  await delay(500)
  await check('[aria-label="Expand one level"]')
  await app.until('!!document.querySelector(".grid-row.root-row")')
  await collapse()
  await expandRoot()
  // Interrupt a large expansion and immediately change the order. Old replies
  // cannot reopen the tree or leave rows sorted by the previous column.
  await app.js(`(async()=>{
    document.querySelector('[aria-label="Expand one level"]').click()
    await new Promise(r=>setTimeout(r,8))
    document.querySelector('[aria-label="Collapse all"]').click()
    document.querySelector('.grid-head .name button').click()
    await new Promise(r=>setTimeout(r,220))
    return true
  })()`)
  assert.equal(await app.js("document.querySelectorAll('.grid-row').length"), 1)
  await expandRoot()
  await app.until("!!document.querySelector('.grid-head .name.sorted')")
  await check('[aria-label="Expand one level"]', finalByName)
  await app.until("!!document.querySelector('.grid-row.root-row')")
  await app.js("(()=>{document.querySelector('.grid-head .name button').click();return true})()")
  await app.until(
    `document.querySelector('.grid-row[aria-level="2"] .item-name')?.innerText.trim()==="Folder-071" && document.querySelector('.grid-row[aria-level="3"] .item-name')?.innerText.trim()==="Entry-127.log"`,
  )
  await collapse()
  console.log('A collapsed tree stayed closed and the latest folder and file order won.')
} finally {
  await app?.close()
  catalog.close()
  rmSync(root, { recursive: true, force: true })
}

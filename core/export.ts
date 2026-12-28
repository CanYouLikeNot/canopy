import { openSync, writeSync, closeSync, fsyncSync, unlinkSync } from 'node:fs'
import { z } from 'zod'
import type { Catalog } from './catalog'
import { read } from './snapshot'
import { kinds } from './types'

const schema = z.strictObject({
  scan: z.string().uuid(),
  node: z.number().int().positive(),
  format: z.enum(['csv', 'json', 'html']),
  depth: z.enum(['children', 'all', 'folders']),
})
function csv(value: unknown) {
  const string = String(value ?? '')
  return (
    '"' +
    (typeof value === 'string' && /^\s*[=+@\-\r\t]/.test(string) ? "'" : '') +
    string.replace(/"/g, '""') +
    '"'
  )
}
const html = (v: unknown) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
const bytes = (v: number) => new Intl.NumberFormat('en-GB').format(v)
export function exportBranch(c: Catalog, data: unknown, path: string, progress?: (count: number) => void) {
  const { scan, node, depth, format } = schema.parse(data)
  return read(c, scan, (s) => {
    if (s.scan.status !== 'complete') throw Error('Wait for this scan to finish before exporting.')
    const parent = s.folder(node)
    const title = s.item(parent).path
    const range = s.scope(parent)
    const query =
      depth === 'children'
        ? 'SELECT * FROM node WHERE parent=? ORDER BY allocated DESC,name COLLATE NOCASE'
        : 'SELECT * FROM node WHERE ' +
          range.sql +
          (depth === 'folders' ? ' AND kind=0' : '') +
          ' ORDER BY id'
    const stmt = s.db.prepare(query)
    const fields = [
      'Path',
      'Kind',
      'Allocated bytes',
      'Logical bytes',
      'Files',
      'Folders',
      'Modified UTC',
      'Owner UID',
      'Skipped',
      'Potentially shared bytes',
    ]
    const fd = openSync(path, 'wx', 0o600)
    let count = 0,
      buffer = '',
      complete = false
    function flush() {
      const buf = Buffer.from(buffer)
      for (let offset = 0; offset < buf.length;) offset += writeSync(fd, buf, offset)
      buffer = ''
    }
    try {
      if (format === 'csv') buffer = '\uFEFF' + fields.map(csv).join(',') + '\r\n'
      if (format === 'json')
        buffer = '{"folder":' + JSON.stringify(title) + ',"scanned":' + s.scan.finished + ',"items":['
      if (format === 'html')
        buffer =
          '<!doctype html><html lang="en-GB"><meta charset="utf-8"><title>Canopy · ' +
          html(title) +
          '</title>' +
          '<style>body{font:14px system-ui;margin:4%;color:#1d3340}h1{color:#087c6e;overflow-wrap:anywhere}table{width:100%;border-collapse:collapse;font-size:12px;font-variant-numeric:tabular-nums}td,th{text-align:right;padding:7px;border-bottom:1px solid #ddd}td:first-child,th:first-child{text-align:left;overflow-wrap:anywhere}th{background:#e6f5f1}tr{break-inside:avoid}@media print{@page{size:landscape}}</style>' +
          '<h1>Canopy · ' +
          html(title) +
          '</h1><p>' +
          html(new Date(s.scan.finished).toLocaleString('en-GB')) +
          ' · ' +
          bytes(parent.allocated) +
          ' bytes allocated · ' +
          parent.skips +
          ' skipped</p>' +
          '<p>Folder totals include descendants. Clones may share space. Allocated bytes do not predict savings.</p><table><thead><tr>' +
          fields.map((k) => '<th>' + k + '</th>').join('') +
          '</tr></thead><tbody>'
      for (const row of stmt.iterate(...(depth === 'children' ? [node] : range.args))) {
        const file = row.kind === 1 || row.kind === 4
        const values = [
          s.relative(row),
          kinds[Number(row.kind)],
          row.allocated,
          row.logical,
          row.files ?? Number(file),
          row.folders ?? 0,
          row.modified ? new Date(Number(row.modified) * 1000).toISOString() : '',
          row.uid,
          row.skips ?? Number(Number(row.kind) >= 5),
          row.shared ?? (Number(row.flags) & 4 ? row.allocated : 0),
        ]
        if (format === 'csv') buffer += values.map(csv).join(',') + '\r\n'
        if (format === 'json')
          buffer +=
            (count ? ',\n' : '') + JSON.stringify(Object.fromEntries(fields.map((f, i) => [f, values[i]])))
        if (format === 'html')
          buffer +=
            '<tr>' +
            values.map((v) => '<td>' + html(typeof v === 'number' ? bytes(v) : v) + '</td>').join('') +
            '</tr>\n'
        if (buffer.length > 256000) flush()
        if (++count % 50000 === 0) progress?.(count)
      }
      if (format === 'json') buffer += ']}'
      if (format === 'html') buffer += '</tbody></table></html>'
      flush()
      fsyncSync(fd)
      complete = true
      return { count, path }
    } finally {
      closeSync(fd)
      if (!complete) unlinkSync(path)
    }
  })
}

import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, copyFileSync, statSync, readdirSync } from 'node:fs'
mkdirSync('dist', { recursive: true })
mkdirSync('build', { recursive: true })
if (
  !existsSync('build/canopy-scan') ||
  !existsSync('build/canopy-system.node') ||
  !existsSync('build/canopy-transfer') ||
  !existsSync('build/monitor.o') ||
  !existsSync('build/stop.o') ||
  readdirSync('native').some(
    (path) => statSync('native/' + path).mtimeMs > statSync('build/canopy-scan').mtimeMs,
  )
)
  execFileSync('/bin/sh', ['scripts/native.sh'], { stdio: 'inherit' })
const options = {
  bundle: true,
  logLevel: 'warning',
  minify: !process.env.CANOPY_DEBUG,
  legalComments: 'linked',
}
const node = {
  ...options,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
}
const entryPoints = {
  'canopy-verify': 'core/check-worker.ts',
  'canopy-mcp': 'core/mcp.ts',
  'canopy-cli': 'core/cli.ts',
}
if (!process.argv.includes('--core')) {
  Object.assign(entryPoints, {
    main: 'desktop/main.ts',
    desktop: 'desktop/native-entry.ts',
    preload: 'desktop/preload.ts',
    queries: 'desktop/queries.ts',
  })
  copyFileSync('ui/index.html', 'dist/index.html')
  await build({
    ...options,
    entryPoints: ['ui/App.tsx'],
    jsx: 'automatic',
    format: 'iife',
    platform: 'browser',
    target: ['safari16.4', 'chrome132'],
    outfile: 'dist/app.js',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  await import('./icon.mjs')
}
await build({ ...node, entryPoints })
console.log('Built Canopy', Object.keys(entryPoints).join(', '))

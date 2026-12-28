import { Resvg } from '@resvg/resvg-js'
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
const body = readFileSync('assets/Canopy.svg')
const dir = 'build/Canopy.iconset/'
mkdirSync(dir, { recursive: true })
for (const size of [16, 32, 128, 256, 512])
  for (const factor of [1, 2]) {
    const icon = new Resvg(body, { fitTo: { mode: 'width', value: size * factor } }).render().asPng()
    writeFileSync(dir + 'icon_' + size + 'x' + size + (factor === 1 ? '' : '@2x') + '.png', icon)
  }
copyFileSync('assets/Canopy.svg', 'dist/Canopy.svg')
execFileSync('/usr/bin/iconutil', ['-c', 'icns', dir, '-o', 'build/Canopy.icns'])

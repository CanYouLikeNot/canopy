import { readFileSync, writeFileSync, copyFileSync, mkdirSync, readdirSync, lstatSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve, join } from 'node:path'

const test = process.argv.includes('--test')
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const name = test ? 'Canopy Test' : 'Canopy 2.2'
const app = resolve(test ? 'build/verification-v22' : 'out-v22', name + '.app')
const root = join(app, 'Contents')
const resources = join(root, 'Resources')
const ui = join(resources, 'UI')
const exe = join(root, 'MacOS', name)
const cmd = (program, args) => execFileSync(program, args, { stdio: 'inherit' })
process.umask(0o077)
for (const dir of [app, root, resources, ui, join(root, 'MacOS')]) {
  if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error('Unexpected build link')
  mkdirSync(dir, { recursive: true })
}
const swift = readdirSync('mac')
  .filter((f) => f.endsWith('.swift'))
  .sort()
  .map((f) => 'mac/' + f)
cmd('/usr/bin/swiftc', [
  '-O',
  '-whole-module-optimization',
  '-target',
  'arm64-apple-macosx14.0',
  '-import-objc-header',
  'native/stop.h',
  'build/monitor.o',
  'build/stop.o',
  '-lc++',
  ...swift,
  ...(test ? ['-D', 'CANOPY_TEST', 'tests/TestHost.swift'] : []),
  '-framework',
  'AppKit',
  '-framework',
  'WebKit',
  '-lsqlite3',
  '-o',
  exe,
])
const plist = {
  CFBundleExecutable: name,
  CFBundleName: test ? name : 'Canopy',
  CFBundleDisplayName: name,
  CFBundleIdentifier: test ? 'uk.canopy.verification' : 'uk.canopy.diskspace.v22',
  CFBundleVersion: pkg.version,
  CFBundleShortVersionString: pkg.version,
  CFBundlePackageType: 'APPL',
  CFBundleIconFile: 'Canopy.icns',
  CFBundleDevelopmentRegion: 'en_GB',
  NSPrincipalClass: 'NSApplication',
  LSApplicationCategoryType: 'public.app-category.utilities',
  LSMinimumSystemVersion: '14.0',
  LSMultipleInstancesProhibited: !test,
  NSAutomaticGraphicsSwitching: true,
  NSRequiresAquaSystemAppearance: false,

  ...(!test && {
    CFBundleURLTypes: [
      { CFBundleURLName: 'Canopy scan', CFBundleURLSchemes: ['canopy'], CFBundleTypeRole: 'Viewer' },
    ],
  }),
  NSHighResolutionCapable: true,
  NSHumanReadableCopyright: 'Canopy · Personal storage and resource monitor',
  NSDocumentsFolderUsageDescription: 'Read file names, folder structure and sizes for a storage scan.',
  NSDownloadsFolderUsageDescription: 'Include Downloads in the selected storage scan.',
  NSDesktopFolderUsageDescription: 'Include Desktop items in the selected storage scan.',
  NSRemovableVolumesUsageDescription: 'Show how space is used on your chosen external drive.',
  NSNetworkVolumesUsageDescription: 'Show how space is used on your chosen mounted network drive.',
}
cmd('/bin/sh', ['scripts/runtime.sh', root])
if (!test) {
  const updater = join(root, 'Helpers/ApplyUpdate')
  cmd('/usr/bin/swiftc', [
    '-O',
    '-whole-module-optimization',
    '-target',
    'arm64-apple-macosx14.0',
    'mac/UpdateProduct.swift',
    'mac/UpdateRelease.swift',
    'mac/UpdateStorage.swift',
    'Updates/InstallCore.swift',
    'Updates/Installer.swift',
    '-o',
    updater,
  ])
  cmd('/usr/bin/codesign', ['--force', '--sign', '-', '--options', 'runtime', '--timestamp=none', updater])
}
const info = join(root, 'Info.plist')
writeFileSync(info, JSON.stringify(plist))
cmd('/usr/bin/plutil', ['-convert', 'binary1', info])
copyFileSync('build/Canopy.icns', join(resources, 'Canopy.icns'))
for (const name of ['canopy-scan', 'canopy-transfer', 'canopy-system.node'])
  copyFileSync(join('build', name), join(resources, name))
for (const f of readdirSync('dist')) {
  if (/^(?:desktop|canopy-verify)\.cjs(?:\.LEGAL\.txt)?$/.test(f))
    copyFileSync(join('dist', f), join(resources, f))
  if (/^(?:app\.(?:js|css)(?:\.LEGAL\.txt)?|Canopy\.svg|index\.html)$/.test(f))
    copyFileSync(join('dist', f), join(ui, f))
}
const licences = ['lucide-react', 'react', 'react-dom', 'zod', '@modelcontextprotocol/sdk'].map(
  (p) => p + '\n' + readFileSync('node_modules/' + p + '/LICENSE', 'utf8'),
)
writeFileSync(join(resources, 'Licences.txt'), licences.join('\n\n'))

cmd('/usr/bin/codesign', ['--force', '--sign', '-', '--options', 'runtime', '--timestamp=none', app])
cmd('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
console.log('Verified ' + app)

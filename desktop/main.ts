import { monitorLink } from '../core/resources'
import {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  clipboard,
  Menu,
  nativeTheme,
  session,
  type MenuItemConstructorOptions,
} from 'electron'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { createService } from './service'

process.umask(0o077)
app.name = 'Canopy 2'
app.setPath('userData', join(app.getPath('appData'), 'Canopy 2'))
if (process.env.CANOPY_HOME) {
  const profile = process.env.CANOPY_HOME + '-desktop'
  mkdirSync(profile, { recursive: true, mode: 0o700 })
  app.setPath('userData', profile)
}
const start = pathToFileURL(join(__dirname, 'index.html')).href
let window: BrowserWindow | undefined, service: ReturnType<typeof createService>
let pending: string | undefined,
  ready = false
function send(event: string, value?: string) {
  if (window && !window.isDestroyed()) window.webContents.send('canopy:event', event, value)
}
function navigate(input?: string) {
  if (
    input &&
    (monitorLink.test(input) || /^canopy:\/\/(?:scan|plan)\/[a-f0-9-]{36}\/[1-9]\d{0,12}$/.test(input))
  )
    pending = input
  if (app.isReady() && !window) createWindow()
  if (window?.isMinimized()) window.restore()
  window?.show()
  if (ready && pending) {
    send('open', pending)
    pending = undefined
  }
}
function createWindow() {
  const win = (window = new BrowserWindow({
    title: 'Canopy 2',
    width: 1490,
    height: 951,
    minWidth: 870,
    minHeight: 585,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 20 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#191d21' : '#ffffff',
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: !app.isPackaged,
      spellcheck: false,
    },
  }))
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.on('will-attach-webview', (e) => e.preventDefault())
  win.once('ready-to-show', () => win.show())
  win.on('close', (event) => {
    if (service?.busy()) {
      event.preventDefault()
      send('busy', 'Finish the current operation before closing Canopy.')
    }
  })
  win.on('closed', () => {
    window = undefined
    ready = false
  })
  win.loadURL(start)
}
function menus() {
  const command = (label: string, event: string, accelerator?: string): MenuItemConstructorOptions => ({
    label,
    accelerator,
    click: () => send(event),
  })
  const menu: MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        command('Settings…', 'settings', 'CmdOrCtrl+,'),
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        command('Scan Folder…', 'scanFolder', 'CmdOrCtrl+O'),
        command('Scan Drives…', 'scanDrives', 'CmdOrCtrl+Shift+O'),
        command('Rescan', 'rescan', 'CmdOrCtrl+R'),
        command('Refresh Drives', 'refresh', 'CmdOrCtrl+Shift+R'),
        { type: 'separator' },
        command('Export Report…', 'export', 'CmdOrCtrl+E'),
        command('Show in Finder', 'reveal', 'CmdOrCtrl+Shift+F'),
        command('Copy Path', 'copy', 'CmdOrCtrl+Alt+C'),
        { type: 'separator' },
        { role: 'close' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        command('Find Files and Folders…', 'find', 'CmdOrCtrl+F'),
      ],
    },
    {
      label: 'View',
      submenu: [
        command('All Drives', 'overview', 'CmdOrCtrl+1'),
        command('Folder Tree', 'tree', 'CmdOrCtrl+2'),
        command('Treemap', 'map', 'CmdOrCtrl+3'),
        command('Largest Files', 'largest', 'CmdOrCtrl+4'),
        command('Saved Scans', 'history', 'CmdOrCtrl+5'),
        command('Storage Insights', 'insights', 'CmdOrCtrl+6'),
        command('Recovery Plans', 'recovery', 'CmdOrCtrl+7'),
        command('Resource Monitor', 'resources', 'CmdOrCtrl+8'),
        { type: 'separator' },
        command('Toggle Sidebar', 'sidebar', 'CmdOrCtrl+Shift+S'),
        command('Show Info', 'info', 'CmdOrCtrl+I'),
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Go',
      submenu: [
        command('Back', 'back', 'CmdOrCtrl+['),
        command('Forward', 'forward', 'CmdOrCtrl+]'),
        command('Enclosing Folder', 'up', 'CmdOrCtrl+Up'),
      ],
    },
    { role: 'windowMenu' },
    { label: 'Help', submenu: [command('Using Canopy', 'help', 'CmdOrCtrl+Shift+/')] },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(menu))
}
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('open-url', (e, url) => {
    e.preventDefault()
    navigate(url)
  })
  app.on('second-instance', (_, argv) => navigate(argv.find((s) => s.startsWith('canopy:'))))
  app.on('activate', () => {
    if (app.isReady() && !window) createWindow()
  })
  app.on('window-all-closed', () => app.quit())
  app.on('will-quit', () => {
    service?.close()
  })
  app
    .whenReady()
    .then(() => {
      service = createService(send, async (kind, args) => {
        const win = window
        if (!win || win.isDestroyed()) throw Error('Canopy window unavailable.')
        switch (kind) {
          case 'folder':
            return dialog.showOpenDialog(win, args)
          case 'save':
            return dialog.showSaveDialog(win, args)
          case 'confirm': {
            if (!win.isVisible() || !win.isFocused())
              throw Error('Return to Canopy to confirm the exact paths.')
            const answer = await dialog.showMessageBox(win, args as Electron.MessageBoxOptions)
            return !win.isDestroyed() && win === window ? answer : { response: 0 }
          }
          case 'copy':
            return clipboard.writeText(args.text)
          case 'reveal':
            return shell.showItemInFolder(args.path)
          case 'theme':
            nativeTheme.themeSource = args.value
            return true
          case 'privacy':
            return shell.openExternal(
              'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
            )
        }
      })
      ipcMain.handle('canopy:run', async (e, op, data) => {
        if (
          !window ||
          e.sender !== window.webContents ||
          e.senderFrame !== window.webContents.mainFrame ||
          e.senderFrame.url !== start
        )
          throw Error('Unauthorised sender')
        try {
          if (op === 'ready') {
            ready = true
            const url = pending
            pending = undefined
            return { url, version: app.getVersion(), notifications: false }
          }
          return await service.run(op, data)
        } catch (error) {
          throw Error(error instanceof Error ? error.message : 'The operation failed.')
        }
      })
      session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false))
      session.defaultSession.setPermissionCheckHandler(() => false)
      menus()
      if (!window) createWindow()
    })
    .catch((err) => {
      dialog.showErrorBox('Canopy could not start', err.message)
      app.quit()
    })
}

import { contextBridge, ipcRenderer } from 'electron'
contextBridge.exposeInMainWorld('canopy', {
  run: (action: string, data: unknown = {}) => ipcRenderer.invoke('canopy:run', action, data),
  receive: (callback: (event: string, value?: string) => void) => {
    const listen = (_: unknown, event: string, value?: string) => callback(event, value)
    ipcRenderer.on('canopy:event', listen)
    return () => ipcRenderer.removeListener('canopy:event', listen)
  },
})

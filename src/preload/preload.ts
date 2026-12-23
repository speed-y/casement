import { contextBridge, ipcRenderer, webUtils } from 'electron'

contextBridge.exposeInMainWorld('casement', {
  invoke: (cmd: string, args?: unknown) => ipcRenderer.invoke('invoke', cmd, args),
  on: (channel: 'state' | 'switcher' | 'launcher', cb: (data: unknown) => void) => {
    ipcRenderer.on(channel, (_e, data) => cb(data))
  },
  startDrag: (path: string) => ipcRenderer.send('stash-drag', path),
  pathForFile: (file: File) => webUtils.getPathForFile(file),
})

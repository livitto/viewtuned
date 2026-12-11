import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC, type ViewState, type ViewTunedApi } from '../shared/ipc'

// The only bridge between the toolbar UI and the main process. Device screens get no preload.
const api: ViewTunedApi = {
  syncScreens: (requests) => ipcRenderer.invoke(IPC.syncScreens, requests),
  registerScreen: (deviceId, webContentsId) => ipcRenderer.invoke(IPC.registerScreen, deviceId, webContentsId),
  navigate: (url) => ipcRenderer.invoke(IPC.navigate, url),
  back: () => ipcRenderer.send(IPC.back),
  forward: () => ipcRenderer.send(IPC.forward),
  reload: () => ipcRenderer.send(IPC.reload),
  clearLogins: () => ipcRenderer.invoke(IPC.clearLogins),
  sampleBackground: () => ipcRenderer.invoke(IPC.sampleBackground),
  onViewState: (listener) => {
    const handler = (_e: IpcRendererEvent, state: ViewState): void => listener(state)
    ipcRenderer.on(IPC.viewState, handler)
    return () => ipcRenderer.removeListener(IPC.viewState, handler)
  },
  setSync: (options) => ipcRenderer.send(IPC.setSync, options),
  onUrlFollowed: (listener) => {
    const handler = (_e: IpcRendererEvent, url: string): void => listener(url)
    ipcRenderer.on(IPC.urlFollowed, handler)
    return () => ipcRenderer.removeListener(IPC.urlFollowed, handler)
  },
  screenRects: (rects) => ipcRenderer.send(IPC.screenRects, rects),
  platform: process.platform
}

contextBridge.exposeInMainWorld('viewtuned', api)

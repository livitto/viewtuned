import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC, type ViewState, type ViewTunedApi } from '../shared/ipc'

// The only bridge between the toolbar UI and the main process. Device screens get no preload.
const api: ViewTunedApi = {
  syncViews: (requests, zoom) => ipcRenderer.invoke(IPC.syncViews, requests, zoom),
  layout: (update) => ipcRenderer.send(IPC.layout, update),
  setOverlayHidden: (hidden) => ipcRenderer.send(IPC.setOverlayHidden, hidden),
  navigate: (url) => ipcRenderer.invoke(IPC.navigate, url),
  back: () => ipcRenderer.send(IPC.back),
  forward: () => ipcRenderer.send(IPC.forward),
  reload: () => ipcRenderer.send(IPC.reload),
  setSharedLogin: (shared) => ipcRenderer.invoke(IPC.setSharedLogin, shared),
  clearLogins: () => ipcRenderer.invoke(IPC.clearLogins),
  sampleBackground: () => ipcRenderer.invoke(IPC.sampleBackground),
  onViewState: (listener) => {
    const handler = (_e: IpcRendererEvent, state: ViewState): void => listener(state)
    ipcRenderer.on(IPC.viewState, handler)
    return () => ipcRenderer.removeListener(IPC.viewState, handler)
  },
  platform: process.platform
}

contextBridge.exposeInMainWorld('viewtuned', api)

import { app, BrowserWindow, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { IPC, type LayoutUpdate, type ViewRequest } from '../shared/ipc'
import { DEVICE_BY_ID } from '../shared/devices'
import { ViewManager } from './views'
import { installNavigationGuards, isAllowedPageUrl } from './security'

app.enableSandbox()

// Automated checks run against a throwaway profile instead of the user's real logins.
// Never in a packaged app.
const testMode = !app.isPackaged && process.env.VIEWTUNED_TEST === '1'
if (testMode && process.env.VIEWTUNED_USER_DATA) app.setPath('userData', process.env.VIEWTUNED_USER_DATA)

const devServerUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined
const rendererFile = join(__dirname, '../renderer/index.html')

let mainWindow: BrowserWindow | null = null
let views: ViewManager | null = null

function isAppUrl(url: string): boolean {
  if (devServerUrl && url.startsWith(devServerUrl)) return true
  return url.startsWith(pathToFileURL(rendererFile).href)
}

const isAppContents = (wc: WebContents): boolean => !!mainWindow && !mainWindow.isDestroyed() && wc === mainWindow.webContents

installNavigationGuards(isAppContents, isAppUrl)

// ---- IPC: only the toolbar UI may call these, and every payload is validated.

function fromApp(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return isAppContents(event.sender) && !!event.senderFrame && isAppUrl(event.senderFrame.url)
}

const finite = (n: unknown, min: number, max: number): n is number => typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max

function parseRequests(raw: unknown): ViewRequest[] {
  if (!Array.isArray(raw)) return []
  const out: ViewRequest[] = []
  for (const r of raw.slice(0, 60)) {
    if (!r || typeof r !== 'object') continue
    const { deviceId, options } = r as ViewRequest
    if (typeof deviceId !== 'string' || !DEVICE_BY_ID.has(deviceId) || !options) continue
    out.push({
      deviceId,
      options: {
        orientation: options.orientation === 'landscape' ? 'landscape' : 'portrait',
        open: options.open === true,
        segments: options.segments === true,
        scale: finite(options.scale, 0.5, 4) ? options.scale : 1
      }
    })
  }
  return out
}

function parseLayout(raw: unknown): LayoutUpdate | null {
  if (!raw || typeof raw !== 'object') return null
  const u = raw as LayoutUpdate
  const okRect = (r: unknown): boolean => {
    const x = r as LayoutUpdate['canvas']
    return !!x && finite(x.x, -1e5, 1e5) && finite(x.y, -1e5, 1e5) && finite(x.width, 0, 1e5) && finite(x.height, 0, 1e5)
  }
  if (!okRect(u.canvas) || !Array.isArray(u.views) || !finite(u.zoom, 0.05, 2)) return null
  return {
    canvas: u.canvas,
    zoom: u.zoom,
    views: u.views.filter((v) => v && typeof v.deviceId === 'string' && okRect(v.rect) && finite(v.radius, 0, 200)).slice(0, 60)
  }
}

function registerIpc(): void {
  ipcMain.handle(IPC.syncViews, async (e, requests: unknown, zoom: unknown) => {
    if (!fromApp(e) || !views) return
    await views.sync(parseRequests(requests), finite(zoom, 0.05, 2) ? zoom : 0.4)
  })
  ipcMain.on(IPC.layout, (e, update: unknown) => {
    if (!fromApp(e) || !views) return
    const parsed = parseLayout(update)
    if (parsed) views.layout(parsed)
  })
  ipcMain.on(IPC.setOverlayHidden, (e, hidden: unknown) => {
    if (fromApp(e)) views?.setOverlayHidden(hidden === true)
  })
  ipcMain.handle(IPC.navigate, async (e, url: unknown) => {
    if (!fromApp(e) || !views) return
    if (typeof url !== 'string' || url.length > 8192 || !isAllowedPageUrl(url)) throw new Error('Only http and https addresses can be opened')
    await views.navigate(url)
  })
  ipcMain.on(IPC.back, (e) => fromApp(e) && views?.back())
  ipcMain.on(IPC.forward, (e) => fromApp(e) && views?.forward())
  ipcMain.on(IPC.reload, (e) => fromApp(e) && views?.reload())
  ipcMain.handle(IPC.setSharedLogin, async (e, shared: unknown) => {
    if (fromApp(e)) await views?.setSharedLogin(shared !== false)
  })
  ipcMain.handle(IPC.clearLogins, async (e) => {
    if (fromApp(e)) await views?.clearLogins()
  })
  ipcMain.handle(IPC.sampleBackground, async (e) => (fromApp(e) && views ? views.sampleBackground() : null))
}

function createWindow(): void {
  const isMac = process.platform === 'darwin'
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 960,
    minHeight: 640,
    title: 'ViewTuned',
    backgroundColor: '#0B0C0F',
    show: false,
    ...(isMac ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 13 } } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false
    }
  })

  views = new ViewManager(mainWindow, (state) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC.viewState, state)
  })
  if (testMode) (globalThis as Record<string, unknown>).__viewtuned = { views, window: mainWindow }

  mainWindow.once('ready-to-show', () => mainWindow?.show())
  mainWindow.on('closed', () => {
    views?.destroyAll()
    views = null
    mainWindow = null
  })

  if (devServerUrl) void mainWindow.loadURL(devServerUrl)
  else void mainWindow.loadFile(rendererFile)
}

app.whenReady().then(() => {
  registerIpc()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

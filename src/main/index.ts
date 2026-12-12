import { app, BrowserWindow, ipcMain, Menu, nativeTheme, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { IPC, type ScreenRect, type ScreenRequest } from '../shared/ipc'
import { DEVICE_BY_ID } from '../shared/devices'
import { IOS_BROWSERS, POSES } from '../shared/screen'
import { ScreenManager } from './screens'
import { installNavigationGuards, isAllowedPageUrl } from './security'

app.enableSandbox()

// Automated checks run against a throwaway profile instead of the user's real logins.
// Never in a packaged app.
const testMode = !app.isPackaged && process.env.VIEWTUNED_TEST === '1'
if (testMode && process.env.VIEWTUNED_USER_DATA) app.setPath('userData', process.env.VIEWTUNED_USER_DATA)

const devServerUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined
const rendererFile = join(__dirname, '../renderer/index.html')

let mainWindow: BrowserWindow | null = null
let views: ScreenManager | null = null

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

function parseRequests(raw: unknown): ScreenRequest[] {
  if (!Array.isArray(raw)) return []
  const out: ScreenRequest[] = []
  for (const r of raw.slice(0, 60)) {
    if (!r || typeof r !== 'object') continue
    const { deviceId, options, zoom } = r as ScreenRequest
    if (typeof deviceId !== 'string' || !DEVICE_BY_ID.has(deviceId) || !options) continue
    out.push({
      deviceId,
      zoom: finite(zoom, 0.02, 2) ? zoom : 0.4,
      options: {
        orientation: options.orientation === 'landscape' ? 'landscape' : 'portrait',
        open: options.open === true,
        segments: options.segments === true,
        scale: finite(options.scale, 0.5, 4) ? options.scale : 1,
        pose: POSES.some((p) => p.id === options.pose) ? options.pose : undefined,
        browser: IOS_BROWSERS.some((b) => b.id === options.browser) ? options.browser : undefined,
        strip: options.strip !== false,
        markers: options.markers !== false
      }
    })
  }
  return out
}

function registerIpc(): void {
  ipcMain.handle(IPC.syncScreens, (e, requests: unknown) => {
    if (fromApp(e)) views?.sync(parseRequests(requests))
  })
  ipcMain.handle(IPC.registerScreen, async (e, deviceId: unknown, webContentsId: unknown) => {
    if (!fromApp(e) || !views || typeof deviceId !== 'string' || !Number.isInteger(webContentsId)) return
    await views.register(deviceId, webContentsId as number)
  })
  ipcMain.handle(IPC.navigate, async (e, url: unknown) => {
    if (!fromApp(e) || !views) return
    if (typeof url !== 'string' || url.length > 8192 || !isAllowedPageUrl(url)) throw new Error('Only http and https addresses can be opened')
    await views.navigate(url)
  })
  ipcMain.on(IPC.setSync, (e, raw: unknown) => {
    if (!fromApp(e) || !raw || typeof raw !== 'object') return
    const o = raw as { scroll?: unknown; follow?: unknown }
    views?.setSyncOptions({ scroll: o.scroll === true, follow: o.follow === true })
  })
  ipcMain.on(IPC.back, (e) => fromApp(e) && views?.back())
  ipcMain.on(IPC.forward, (e) => fromApp(e) && views?.forward())
  ipcMain.on(IPC.reload, (e) => fromApp(e) && views?.reload())
  ipcMain.on(IPC.screenRects, (e, raw: unknown) => {
    if (!fromApp(e) || !Array.isArray(raw)) return
    const rects = raw.slice(0, 200).filter((r): r is ScreenRect => !!r && typeof r === 'object' && typeof r.deviceId === 'string' &&
      ['x', 'y', 'w', 'h'].every((k) => Number.isFinite((r as Record<string, unknown>)[k])))
    views?.setScreenRects(rects)
  })
  ipcMain.handle(IPC.clearLogins, async (e) => {
    if (fromApp(e)) await views?.clearLogins()
  })
  ipcMain.handle(IPC.sampleBackground, async (e) => (fromApp(e) && views ? views.sampleBackground() : null))
}

// Windows and Linux: the app draws its own title bar, so the system's minimise, maximise and close
// buttons are overlaid on its right end, in the app's colours (light or dark, following the system).
const TITLE_BAR_HEIGHT = 40
const overlayColours = (): Electron.TitleBarOverlay =>
  nativeTheme.shouldUseDarkColors
    ? { color: '#18191d', symbolColor: '#e8eaf0', height: TITLE_BAR_HEIGHT }
    : { color: '#e9eaec', symbolColor: '#14171d', height: TITLE_BAR_HEIGHT }

function createWindow(): void {
  const isMac = process.platform === 'darwin'
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 960,
    minHeight: 640,
    title: 'ViewTuned',
    backgroundColor: '#18191D',
    show: false,
    ...(isMac
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 13 } }
      : { titleBarStyle: 'hidden' as const, titleBarOverlay: overlayColours() }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      // Device screens are <webview>s; will-attach-webview (security.ts) locks each one down.
      webviewTag: true
    }
  })

  const send = (channel: string, value: unknown): void => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, value)
  }
  views = new ScreenManager(
    mainWindow.webContents,
    (state) => send(IPC.viewState, state),
    (url) => send(IPC.urlFollowed, url)
  )
  if (testMode) (globalThis as Record<string, unknown>).__viewtuned = { views, window: mainWindow }

  if (!isMac) {
    const recolour = (): void => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setTitleBarOverlay(overlayColours()) }
    nativeTheme.on('updated', recolour)
    mainWindow.on('closed', () => nativeTheme.off('updated', recolour))
  }

  mainWindow.once('ready-to-show', () => mainWindow?.show())
  mainWindow.on('closed', () => {
    views = null
    mainWindow = null
  })

  if (devServerUrl) void mainWindow.loadURL(devServerUrl)
  else void mainWindow.loadFile(rendererFile)
}

app.whenReady().then(() => {
  // Windows and Linux: no File / Edit / View menu bar. Copy, paste, undo and select all still work
  // in text fields; on a Mac the default app menu stays, since macOS expects one.
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null)
  registerIpc()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

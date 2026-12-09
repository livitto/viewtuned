import { View, WebContentsView, type BrowserWindow, type WebContents } from 'electron'
import { DEVICE_BY_ID, type Device } from '../shared/devices'
import { resolveScreen, type DeviceOptions, type ResolvedScreen } from '../shared/screen'
import type { LayoutUpdate, ViewRequest, ViewState } from '../shared/ipc'
import { userAgentFor } from './userAgents'
import { deviceSession, isAllowedPageUrl } from './security'

interface Entry {
  device: Device
  view: WebContentsView
  options: DeviceOptions
  screen: ResolvedScreen
  /** Serialises emulation commands so they are applied in order. */
  queue: Promise<void>
  state: ViewState
}

const BLANK = 'about:blank'
const OFFSCREEN = -100_000
/** An emulation command that gets no answer in this time is abandoned so later ones still run. */
const COMMAND_TIMEOUT_MS = 10_000

/**
 * Owns one WebContentsView per device shown on the canvas.
 * Views are created only for devices that are switched on and destroyed when switched off.
 */
export class ViewManager {
  /** Holds every device view; its bounds are the canvas area, so views are clipped to it. */
  readonly container = new View()
  private entries = new Map<string, Entry>()
  private url = BLANK
  private zoom = 0.4
  private sharedLogin = true
  private lastRequests: ViewRequest[] = []
  private canvasBounds = { x: 0, y: 0, width: 0, height: 0 }
  private overlayHidden = false

  constructor(
    win: BrowserWindow,
    private emit: (state: ViewState) => void
  ) {
    win.contentView.addChildView(this.container)
    this.container.setBounds({ x: 0, y: 0, width: 0, height: 0 })
  }

  get currentUrl(): string {
    return this.url
  }

  /** Test hook: where each screen is drawn, in window coordinates. */
  screenRects(): Map<string, { x: number; y: number; width: number; height: number }> {
    const c = this.container.getBounds()
    return new Map([...this.entries].map(([id, e]) => {
      const b = e.view.getBounds()
      return [id, { x: c.x + b.x, y: c.y + b.y, width: b.width, height: b.height }]
    }))
  }

  /** Test hook: the canvas area screens are clipped to, in window coordinates. */
  canvasRect(): { x: number; y: number; width: number; height: number } {
    return this.container.getBounds()
  }

  /** Test hook: the live webContents per device. */
  webContentsByDevice(): Map<string, WebContents> {
    return new Map([...this.entries].map(([id, e]) => [id, e.view.webContents]))
  }

  async sync(requests: ViewRequest[], zoom: number): Promise<void> {
    this.lastRequests = requests
    const zoomChanged = zoom !== this.zoom
    this.zoom = zoom
    const wanted = new Map<string, ViewRequest>()
    for (const r of requests) if (DEVICE_BY_ID.has(r.deviceId)) wanted.set(r.deviceId, r)

    for (const [id, entry] of this.entries) if (!wanted.has(id)) this.destroy(id, entry)

    const work: Promise<void>[] = []
    for (const [id, req] of wanted) {
      const entry = this.entries.get(id)
      if (!entry) work.push(this.create(DEVICE_BY_ID.get(id)!, req.options))
      else {
        const screen = resolveScreen(entry.device, req.options)
        const changed = JSON.stringify(screen) !== JSON.stringify(entry.screen)
        entry.options = req.options
        if (changed || zoomChanged) {
          entry.screen = screen
          work.push(this.enqueue(entry, () => this.applyMetrics(entry)))
        }
      }
    }
    await Promise.all(work)
  }

  layout(update: LayoutUpdate): void {
    const c = update.canvas
    this.canvasBounds = { x: Math.round(c.x), y: Math.round(c.y), width: Math.max(0, Math.round(c.width)), height: Math.max(0, Math.round(c.height)) }
    this.applyContainerBounds()
    const seen = new Set<string>()
    for (const v of update.views) {
      const entry = this.entries.get(v.deviceId)
      if (!entry) continue
      seen.add(v.deviceId)
      entry.view.setBounds({ x: Math.round(v.rect.x), y: Math.round(v.rect.y), width: Math.max(1, Math.round(v.rect.width)), height: Math.max(1, Math.round(v.rect.height)) })
      entry.view.setBorderRadius(Math.max(0, Math.round(v.radius)))
    }
    for (const [id, entry] of this.entries) if (!seen.has(id)) this.park(entry)
  }

  /**
   * Hides the screens while a menu or popover is open (native views always draw above the page).
   * Views are moved out of sight rather than set invisible: Chromium stops producing frames for an
   * invisible view, and emulation commands sent to it then never complete.
   */
  setOverlayHidden(hidden: boolean): void {
    this.overlayHidden = hidden
    this.applyContainerBounds()
  }

  private applyContainerBounds(): void {
    const b = this.canvasBounds
    this.container.setBounds(this.overlayHidden ? { ...b, x: OFFSCREEN } : b)
  }

  /** Keeps a view rendering but out of sight, at its emulated size. */
  private park(entry: Entry): void {
    const s = entry.screen
    entry.view.setBounds({ x: OFFSCREEN, y: 0, width: Math.max(1, Math.round(s.width * this.zoom)), height: Math.max(1, Math.round(s.height * this.zoom)) })
  }

  async navigate(url: string): Promise<void> {
    if (!isAllowedPageUrl(url)) throw new Error('Only http and https addresses can be opened')
    this.url = url
    for (const e of this.entries.values()) void this.load(e, url)
  }

  back(): void {
    for (const e of this.entries.values()) if (e.view.webContents.navigationHistory.canGoBack()) e.view.webContents.navigationHistory.goBack()
  }

  forward(): void {
    for (const e of this.entries.values()) if (e.view.webContents.navigationHistory.canGoForward()) e.view.webContents.navigationHistory.goForward()
  }

  reload(): void {
    for (const e of this.entries.values()) e.view.webContents.reload()
  }

  /** Shared login: every screen uses one session. Off: each device keeps its own logins. */
  async setSharedLogin(shared: boolean): Promise<void> {
    if (shared === this.sharedLogin) return
    this.sharedLogin = shared
    for (const [id, entry] of this.entries) this.destroy(id, entry)
    await this.sync(this.lastRequests, this.zoom)
  }

  /** Signs out everywhere: clears cookies and site storage for every session in use, then reloads. */
  async clearLogins(): Promise<void> {
    const sessions = new Set([...this.entries.values()].map((e) => e.view.webContents.session))
    sessions.add(deviceSession(null))
    await Promise.all([...sessions].map((s) => s.clearStorageData()))
    this.reload()
  }

  async sampleBackground(): Promise<number | null> {
    const entry = [...this.entries.values()].find((e) => !e.state.loading && e.state.url.startsWith('http'))
    if (!entry) return null
    try {
      // Runs in an isolated world so the page cannot interfere with the script.
      const color: unknown = await entry.view.webContents.executeJavaScriptInIsolatedWorld(1001, [
        {
          code: `(() => {
            const clear = (c) => !c || c === 'transparent' || /rgba\\(\\s*0,\\s*0,\\s*0,\\s*0\\s*\\)/.test(c);
            const b = document.body && getComputedStyle(document.body).backgroundColor;
            if (!clear(b)) return b;
            const h = getComputedStyle(document.documentElement).backgroundColor;
            return clear(h) ? 'rgb(255, 255, 255)' : h;
          })()`
        }
      ])
      if (typeof color !== 'string') return null
      const m = color.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/)
      if (!m) return null
      const [r, g, b] = [m[1], m[2], m[3]].map((n) => {
        const c = Math.min(255, Number(n)) / 255
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    } catch {
      return null
    }
  }

  destroyAll(): void {
    for (const [id, entry] of this.entries) this.destroy(id, entry)
  }

  // ---------------------------------------------------------------------------

  private async create(device: Device, options: DeviceOptions): Promise<void> {
    const view = new WebContentsView({
      webPreferences: {
        session: deviceSession(this.sharedLogin ? null : device.id),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
        backgroundThrottling: true
      }
    })
    view.setBackgroundColor('#ffffff')
    this.container.addChildView(view)
    const entry: Entry = {
      device,
      view,
      options,
      screen: resolveScreen(device, options),
      queue: Promise.resolve(),
      state: { deviceId: device.id, loading: false, url: '', title: '', error: null, canGoBack: false, canGoForward: false }
    }
    this.entries.set(device.id, entry)
    this.park(entry) // until the canvas reports where it goes
    this.wireEvents(entry)

    const wc = view.webContents
    const ua = userAgentFor(device)
    wc.setUserAgent(ua.userAgent)
    // A view with no document yet never answers CDP commands, so give it a blank page first.
    await wc.loadURL(BLANK).catch(() => {})
    if (this.entries.get(device.id) !== entry) return
    await this.enqueue(entry, async () => {
      if (!wc.debugger.isAttached()) wc.debugger.attach('1.3')
      await this.send(wc, 'Emulation.setUserAgentOverride', {
        userAgent: ua.userAgent,
        platform: ua.platform,
        ...(ua.metadata ? { userAgentMetadata: ua.metadata } : {})
      })
      await this.send(wc, 'Emulation.setTouchEmulationEnabled', device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false })
      await this.send(wc, 'Emulation.setEmitTouchEventsForMouse', { enabled: device.touch, configuration: device.touch ? 'mobile' : 'desktop' })
      await this.applyMetrics(entry)
    })
    // Don't wait for the page: the view is positioned as soon as emulation is in place.
    if (this.entries.get(device.id) === entry) void this.load(entry, this.url)
  }

  private async applyMetrics(entry: Entry): Promise<void> {
    const wc = entry.view.webContents
    if (wc.isDestroyed() || !wc.debugger.isAttached()) return
    const s = entry.screen
    await this.send(wc, 'Emulation.setDeviceMetricsOverride', {
      width: s.width,
      height: s.height,
      deviceScaleFactor: s.dpr,
      mobile: entry.device.mobile,
      scale: this.zoom,
      screenWidth: s.width,
      screenHeight: s.height,
      screenOrientation: { type: s.landscape ? 'landscapePrimary' : 'portraitPrimary', angle: s.angle },
      // The fold, as CSS viewport segments (window.viewport.segments, horizontal-viewport-segments).
      // Passed here rather than via Emulation.setDisplayFeaturesOverride, which Electron 45 ignores
      // and which can crash the app when pages navigate.
      ...(s.hinge ? { displayFeature: { orientation: s.hinge.orientation, offset: s.hinge.offset, maskLength: 0 } } : {})
    })
    // Foldables: report the fold to CSS viewport segments and the Device Posture API.
    // Both are experimental in Chromium, so a failure here must not break the view.
    if (entry.device.kind === 'foldable') {
      // Device Posture API. Experimental in Chromium, so a failure must not break the view.
      try {
        await this.send(wc, 'Emulation.setDevicePostureOverride', { posture: { type: s.hinge ? 'folded' : 'continuous' } })
      } catch {
        /* not supported in this Chromium */
      }
    }
  }

  private send(wc: WebContents, method: string, params?: object): Promise<unknown> {
    let timer: NodeJS.Timeout | undefined
    return Promise.race([
      wc.debugger.sendCommand(method, params),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${method} timed out`)), COMMAND_TIMEOUT_MS)
      })
    ]).finally(() => clearTimeout(timer))
  }

  private async load(entry: Entry, url: string): Promise<void> {
    const wc = entry.view.webContents
    if (wc.isDestroyed()) return
    try {
      await wc.loadURL(url)
    } catch {
      // Failures are reported through did-fail-load.
    }
  }

  private enqueue(entry: Entry, task: () => Promise<void>): Promise<void> {
    const run = entry.queue.then(task, task).catch((err) => {
      if (!entry.view.webContents.isDestroyed()) console.warn(`[viewtuned] emulation failed for ${entry.device.id}:`, err)
    })
    entry.queue = run
    return run
  }

  private wireEvents(entry: Entry): void {
    const wc = entry.view.webContents
    const push = (patch: Partial<ViewState>): void => {
      if (wc.isDestroyed()) return
      entry.state = {
        ...entry.state,
        ...patch,
        url: wc.getURL(),
        canGoBack: wc.navigationHistory.canGoBack(),
        canGoForward: wc.navigationHistory.canGoForward()
      }
      this.emit(entry.state)
    }
    wc.on('did-start-loading', () => push({ loading: true, error: null }))
    wc.on('did-stop-loading', () => push({ loading: false }))
    wc.on('did-navigate', () => push({}))
    wc.on('did-navigate-in-page', () => push({}))
    wc.on('page-title-updated', (_e, title) => push({ title }))
    wc.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) push({ loading: false, error: desc || `Error ${code}` })
    })
    wc.on('render-process-gone', (_e, details) => push({ loading: false, error: `Page crashed (${details.reason})` }))
    wc.debugger.on('detach', (_e, reason) => {
      if (reason !== 'target closed') console.warn(`[viewtuned] debugger detached from ${entry.device.id}: ${reason}`)
    })
  }

  private destroy(id: string, entry: Entry): void {
    this.entries.delete(id)
    this.container.removeChildView(entry.view)
    const wc = entry.view.webContents
    if (!wc.isDestroyed()) {
      try {
        if (wc.debugger.isAttached()) wc.debugger.detach()
      } catch {
        /* already gone */
      }
      wc.close()
    }
  }
}

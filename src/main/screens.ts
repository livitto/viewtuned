import { webContents as allWebContents, type WebContents } from 'electron'
import { DEVICE_BY_ID, type Device } from '../shared/devices'
import { defaultOptions, resolveScreen, type ResolvedScreen } from '../shared/screen'
import type { ScreenRequest, ViewState } from '../shared/ipc'
import { userAgentFor } from './userAgents'
import { deviceSession, isAllowedPageUrl } from './security'

interface Entry {
  device: Device
  wc: WebContents
  screen: ResolvedScreen
  zoom: number
  /** Serialises emulation commands so they are applied in order. */
  queue: Promise<void>
  /** A metrics update is already waiting in the queue; it will read the latest screen and zoom. */
  metricsQueued: boolean
  state: ViewState
}

const BLANK = 'about:blank'
/** An emulation command that gets no answer in this time is abandoned so later ones still run. */
const COMMAND_TIMEOUT_MS = 10_000

/**
 * Emulates a device in each screen of the canvas.
 *
 * The screens are <webview> elements in the UI, so the UI clips, scrolls and layers them like any
 * other element. Each is still its own top-level page (not an iframe), so sites that refuse to be
 * framed load normally. The UI creates a webview for every device that is switched on and removes
 * it when switched off; it then registers the webview here, and this class drives it over CDP.
 */
export class ScreenManager {
  private entries = new Map<string, Entry>()
  private wanted = new Map<string, ScreenRequest>()
  private url = BLANK

  constructor(
    private host: WebContents,
    private emit: (state: ViewState) => void
  ) {}

  /** Test hook: the live webContents per device. */
  webContentsByDevice(): Map<string, WebContents> {
    return new Map([...this.entries].map(([id, e]) => [id, e.wc]))
  }

  /** Records what each screen should emulate. Changes are applied in the background. */
  sync(requests: ScreenRequest[]): void {
    this.wanted = new Map(requests.filter((r) => DEVICE_BY_ID.has(r.deviceId)).map((r) => [r.deviceId, r]))
    for (const [id, entry] of this.entries) {
      const req = this.wanted.get(id)
      if (!req) {
        this.forget(id, entry)
        continue
      }
      const screen = resolveScreen(entry.device, req.options)
      if (req.zoom !== entry.zoom || JSON.stringify(screen) !== JSON.stringify(entry.screen)) {
        entry.screen = screen
        entry.zoom = req.zoom
        this.queueMetrics(entry)
      }
    }
  }

  async register(deviceId: string, webContentsId: number): Promise<void> {
    const device = DEVICE_BY_ID.get(deviceId)
    const wc = allWebContents.fromId(webContentsId)
    // Only a webview inside the app window can become a screen (and the app only creates webviews
    // in device sessions: see will-attach-webview in security.ts).
    if (!device || !wc || wc.isDestroyed() || wc.getType() !== 'webview' || wc.hostWebContents !== this.host) return
    const previous = this.entries.get(deviceId)
    if (previous?.wc === wc) return
    if (previous) this.forget(deviceId, previous)

    const req = this.wanted.get(deviceId) ?? { deviceId, options: defaultOptions(device), zoom: 0.4 }
    const entry: Entry = {
      device,
      wc,
      screen: resolveScreen(device, req.options),
      zoom: req.zoom,
      queue: Promise.resolve(),
      metricsQueued: false,
      state: { deviceId, loading: false, url: '', title: '', error: null, canGoBack: false, canGoForward: false }
    }
    this.entries.set(deviceId, entry)
    this.wireEvents(entry)
    wc.once('destroyed', () => {
      if (this.entries.get(deviceId) === entry) this.entries.delete(deviceId)
    })

    const ua = userAgentFor(device)
    wc.setUserAgent(ua.userAgent) // so the very first request already carries the device's user agent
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
    if (this.entries.get(deviceId) === entry && this.url !== BLANK) void this.load(entry, this.url)
  }

  async navigate(url: string): Promise<void> {
    if (!isAllowedPageUrl(url)) throw new Error('Only http and https addresses can be opened')
    this.url = url
    for (const e of this.entries.values()) void this.load(e, url)
  }

  back(): void {
    for (const e of this.live()) if (e.wc.navigationHistory.canGoBack()) e.wc.navigationHistory.goBack()
  }

  forward(): void {
    for (const e of this.live()) if (e.wc.navigationHistory.canGoForward()) e.wc.navigationHistory.goForward()
  }

  reload(): void {
    for (const e of this.live()) {
      // A screen still on its blank page has nothing to reload; give it the current address.
      if (e.wc.getURL() === BLANK && this.url !== BLANK) void this.load(e, this.url)
      else e.wc.reload()
    }
  }

  /** Signs out everywhere: clears cookies and site storage of every device session, then reloads. */
  async clearLogins(): Promise<void> {
    const sessions = new Set([...this.live()].map((e) => e.wc.session))
    sessions.add(deviceSession())
    await Promise.all([...sessions].map((s) => s.clearStorageData()))
    this.reload()
  }

  async sampleBackground(): Promise<number | null> {
    const entry = [...this.live()].find((e) => !e.state.loading && e.state.url.startsWith('http'))
    if (!entry) return null
    try {
      // Runs in an isolated world so the page cannot interfere with the script.
      const color: unknown = await entry.wc.executeJavaScriptInIsolatedWorld(1001, [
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

  // ---------------------------------------------------------------------------

  private *live(): Generator<Entry> {
    for (const e of this.entries.values()) if (!e.wc.isDestroyed()) yield e
  }

  /** Coalesces metric changes: rapid zoom or rotate changes produce one CDP call with the latest values. */
  private queueMetrics(entry: Entry): void {
    if (entry.metricsQueued) return
    entry.metricsQueued = true
    void this.enqueue(entry, async () => {
      entry.metricsQueued = false
      await this.applyMetrics(entry)
    })
  }

  private async applyMetrics(entry: Entry): Promise<void> {
    const wc = entry.wc
    if (wc.isDestroyed() || !wc.debugger.isAttached()) return
    const s = entry.screen
    await this.send(wc, 'Emulation.setDeviceMetricsOverride', {
      width: s.width,
      height: s.height,
      deviceScaleFactor: s.dpr,
      mobile: entry.device.mobile,
      // The page is laid out at the device's true size and drawn at this scale.
      scale: entry.zoom,
      screenWidth: s.width,
      screenHeight: s.height,
      screenOrientation: { type: s.landscape ? 'landscapePrimary' : 'portraitPrimary', angle: s.angle },
      // The fold, as CSS viewport segments (window.viewport.segments, horizontal-viewport-segments).
      // Passed here rather than via Emulation.setDisplayFeaturesOverride, which Electron 45 ignores
      // and which can crash the app when pages navigate.
      ...(s.hinge ? { displayFeature: { orientation: s.hinge.orientation, offset: s.hinge.offset, maskLength: 0 } } : {})
    })
    if (entry.device.kind === 'foldable') {
      // Device Posture API. Experimental in Chromium, so a failure must not break the screen.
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
    if (entry.wc.isDestroyed()) return
    try {
      await entry.wc.loadURL(url)
    } catch {
      // Failures are reported through did-fail-load.
    }
  }

  private enqueue(entry: Entry, task: () => Promise<void>): Promise<void> {
    const run = entry.queue.then(task, task).catch((err) => {
      if (!entry.wc.isDestroyed()) console.warn(`[viewtuned] emulation failed for ${entry.device.id}:`, err)
    })
    entry.queue = run
    return run
  }

  private wireEvents(entry: Entry): void {
    const wc = entry.wc
    const push = (patch: Partial<ViewState>): void => {
      if (wc.isDestroyed() || this.entries.get(entry.device.id) !== entry) return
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
  }

  /** Stops driving a screen. The UI removes the webview itself, which destroys its page. */
  private forget(id: string, entry: Entry): void {
    this.entries.delete(id)
    if (!entry.wc.isDestroyed() && entry.wc.debugger.isAttached()) {
      try {
        entry.wc.debugger.detach()
      } catch {
        /* already gone */
      }
    }
  }
}


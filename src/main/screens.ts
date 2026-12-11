import { BrowserWindow, screen as displays, webContents as allWebContents, type WebContents } from 'electron'
import { DEVICE_BY_ID, type Device } from '../shared/devices'
import { defaultOptions, resolveScreen, type IosBrowser, type ResolvedScreen } from '../shared/screen'
import type { ScreenRect, ScreenRequest, ViewState } from '../shared/ipc'
import { userAgentFor } from './userAgents'
import { deviceSession, isAllowedPageUrl } from './security'

interface Entry {
  device: Device
  wc: WebContents
  screen: ResolvedScreen
  zoom: number
  /** iPhones: the emulated browser (user agent). */
  browser: IosBrowser
  /** Serialises emulation commands so they are applied in order. */
  queue: Promise<void>
  /** A metrics update is already waiting in the queue; it will read the latest screen and zoom. */
  metricsQueued: boolean
  /** When the app last moved this screen to a page (Go, Reload, Back, or following another screen). */
  steeredAt: number
  /** A page change the user started in this screen, waiting to commit before the others follow. */
  pendingLead: string | null
  /** Scroll reports from this screen are ignored until then: it is being scrolled to match another. */
  mirroringUntil: number
  state: ViewState
}

const BLANK = 'about:blank'
/** An emulation command that gets no answer in this time is abandoned so later ones still run. */
const COMMAND_TIMEOUT_MS = 10_000
/**
 * Page changes within this time of the app moving a screen are the page's own doing (redirects,
 * script navigation on load), not the user's, so other screens don't follow them. Prevents loops.
 */
const STEER_QUIET_MS = 2500
/** Scroll reports from a screen we just scrolled are echoes of our own change. */
const MIRROR_QUIET_MS = 250
const SCROLL_WORLD = 'viewtuned-scroll'

/**
 * Runs in an isolated world in every page (the page cannot see or change it). Reports the scroll
 * position as a fraction of the scrollable height and width, at most once per frame.
 */
/** How often main checks whether the pointer is over a touch screen. */
const POINTER_POLL_MS = 40

const SCROLL_REPORTER = `(() => {
  if (window.__vtScrollReporter) return;
  window.__vtScrollReporter = true;
  let frame = 0;
  addEventListener('scroll', () => {
    if (frame || typeof __vtScroll !== 'function') return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const el = document.scrollingElement || document.documentElement;
      const maxY = el.scrollHeight - innerHeight, maxX = el.scrollWidth - innerWidth;
      __vtScroll(JSON.stringify({ x: maxX > 0 ? scrollX / maxX : 0, y: maxY > 0 ? scrollY / maxY : 0 }));
    });
  }, { passive: true });

  // Pages wider than the screen: the browser then sizes the layout viewport to the page, so
  // position: fixed headers and tab bars sit outside what the screen shows. Report it, and the
  // outermost element that sticks out, so the site can be fixed.
  let last = '';
  const describe = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2) : [];
    if (cls.length) s += '.' + cls.join('.');
    return s;
  };
  const checkWidth = () => {
    if (typeof __vtLayout !== 'function' || !document.body || !window.visualViewport) return;
    const screenW = Math.round(visualViewport.width * visualViewport.scale);
    const pageW = document.documentElement.scrollWidth;
    let report = { pageWidth: pageW, screenWidth: screenW, culprit: '' };
    if (pageW > screenW + 1) {
      const all = document.body.getElementsByTagName('*');
      let best = null, bestRight = 0;
      for (let i = 0; i < all.length && i < 5000; i++) {
        const el = all[i], r = el.getBoundingClientRect();
        if (r.width === 0 || r.right + scrollX <= screenW + 1) continue;
        const p = el.parentElement, pr = p && p !== document.body ? p.getBoundingClientRect() : null;
        if (pr && pr.right + scrollX > screenW + 1) continue;
        // Fixed elements are stretched by the wider page; they are the victims, not the cause.
        if (getComputedStyle(el).position === 'fixed') continue;
        if (r.right > bestRight) { best = el; bestRight = r.right; }
      }
      if (best) report.culprit = (best.parentElement && best.parentElement !== document.body ? describe(best.parentElement) + ' > ' : '') + describe(best);
    } else report = null;
    const key = JSON.stringify(report);
    if (key !== last) { last = key; __vtLayout(key); }
  };
  addEventListener('load', () => setTimeout(checkWidth, 300));
  setInterval(() => { if (document.visibilityState === 'visible') checkWidth(); }, 2000);
})()`

export interface SyncOptions {
  /** Scrolling one screen scrolls every other screen to the same relative position. */
  scroll: boolean
  /** A page change in one screen (link, form, sign-in) loads that page in every other screen. */
  follow: boolean
}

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
  private syncOptions: SyncOptions = { scroll: false, follow: false }
  private rects: ScreenRect[] = []
  private pointerTimer: ReturnType<typeof setInterval> | undefined
  private touchTarget: Entry | null = null
  private touchChain: Promise<void> = Promise.resolve()

  constructor(
    private host: WebContents,
    private emit: (state: ViewState) => void,
    /** Tells the UI the address changed because the screens followed one of them. */
    private emitUrl: (url: string) => void
  ) {}

  setSyncOptions(options: SyncOptions): void {
    this.syncOptions = options
  }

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
      const browser = req.options.browser ?? 'safari'
      if (browser !== entry.browser) {
        entry.browser = browser
        void this.enqueue(entry, async () => {
          await this.applyUserAgent(entry)
          // The new user agent applies from the next load.
          if (!entry.wc.isDestroyed() && entry.wc.getURL() !== BLANK) {
            entry.steeredAt = Date.now()
            entry.wc.reload()
          }
        })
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
      browser: req.options.browser ?? 'safari',
      queue: Promise.resolve(),
      metricsQueued: false,
      steeredAt: 0,
      pendingLead: null,
      mirroringUntil: 0,
      state: { deviceId, loading: false, url: '', title: '', error: null, overflow: null, canGoBack: false, canGoForward: false }
    }
    this.entries.set(deviceId, entry)
    this.wireEvents(entry)
    wc.once('destroyed', () => {
      if (this.entries.get(deviceId) === entry) this.entries.delete(deviceId)
    })

    wc.setUserAgent(userAgentFor(device, entry.browser).userAgent) // so the very first request already carries the device's user agent
    await this.enqueue(entry, async () => {
      if (!wc.debugger.isAttached()) wc.debugger.attach('1.3')
      await this.applyUserAgent(entry)
      await this.send(wc, 'Emulation.setTouchEmulationEnabled', device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false })
      // The mouse becomes a finger only while the pointer is over this screen (see trackPointer):
      // Chromium has one touch mode for the whole window, so leaving it on would make the app's own
      // buttons get touches and keep the round touch cursor everywhere.
      await this.send(wc, 'Emulation.setEmitTouchEventsForMouse', { enabled: false, configuration: 'desktop' })
      await this.applyMetrics(entry)
      await this.installScrollReporter(entry)
    })
    if (this.entries.get(deviceId) === entry && this.url !== BLANK) void this.load(entry, this.url)
  }

  async navigate(url: string): Promise<void> {
    if (!isAllowedPageUrl(url)) throw new Error('Only http and https addresses can be opened')
    this.url = url
    for (const e of this.entries.values()) void this.load(e, url)
  }

  back(): void {
    for (const e of this.live()) {
      e.steeredAt = Date.now()
      if (e.wc.navigationHistory.canGoBack()) e.wc.navigationHistory.goBack()
    }
  }

  forward(): void {
    for (const e of this.live()) {
      e.steeredAt = Date.now()
      if (e.wc.navigationHistory.canGoForward()) e.wc.navigationHistory.goForward()
    }
  }

  reload(): void {
    for (const e of this.live()) {
      // A screen still on its blank page has nothing to reload; give it the current address.
      if (e.wc.getURL() === BLANK && this.url !== BLANK) void this.load(e, this.url)
      else {
        e.steeredAt = Date.now()
        e.wc.reload()
      }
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

  private async applyUserAgent(entry: Entry): Promise<void> {
    const wc = entry.wc
    if (wc.isDestroyed() || !wc.debugger.isAttached()) return
    const ua = userAgentFor(entry.device, entry.browser)
    wc.setUserAgent(ua.userAgent)
    await this.send(wc, 'Emulation.setUserAgentOverride', {
      userAgent: ua.userAgent,
      platform: ua.platform,
      ...(ua.metadata ? { userAgentMetadata: ua.metadata } : {})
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
      // The whole display; the viewport above is what is left after browser and system controls.
      screenWidth: s.frameWidth,
      screenHeight: s.frameHeight,
      screenOrientation: { type: s.landscape ? 'landscapePrimary' : 'portraitPrimary', angle: s.angle },
      // The fold, as CSS viewport segments (window.viewport.segments, horizontal-viewport-segments).
      // Passed here rather than via Emulation.setDisplayFeaturesOverride, which Electron 45 ignores
      // and which can crash the app when pages navigate.
      ...(s.hinge ? { displayFeature: { orientation: s.hinge.orientation, offset: s.hinge.offset, maskLength: 0 } } : {})
    })
    if (entry.device.kind === 'foldable' && !s.pose) {
      // Device Posture API. Experimental in Chromium, so a failure must not break the screen.
      // Not used for iPhone Duo: WebKit (every iPhone browser) does not support it.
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
    entry.steeredAt = Date.now()
    entry.pendingLead = null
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

  /** Adds the scroll reporter to every page this screen loads, in an isolated world. */
  private async installScrollReporter(entry: Entry): Promise<void> {
    const wc = entry.wc
    try {
      await this.send(wc, 'Page.enable')
      await this.send(wc, 'Runtime.enable')
      await this.send(wc, 'Runtime.addBinding', { name: '__vtScroll', executionContextName: SCROLL_WORLD })
      await this.send(wc, 'Runtime.addBinding', { name: '__vtLayout', executionContextName: SCROLL_WORLD })
      await this.send(wc, 'Page.addScriptToEvaluateOnNewDocument', { source: SCROLL_REPORTER, worldName: SCROLL_WORLD, runImmediately: true })
    } catch (err) {
      console.warn(`[viewtuned] unified scroll unavailable for ${entry.device.id}:`, err)
    }
  }

  private onScrolled(from: Entry, payload: string): void {
    if (!this.syncOptions.scroll || Date.now() < from.mirroringUntil) return
    let pos: { x: number; y: number }
    try {
      pos = JSON.parse(payload)
    } catch {
      return
    }
    const x = clamp01(pos.x)
    const y = clamp01(pos.y)
    // Same relative position: pages have different heights on different screens.
    const code = `(() => { const el = document.scrollingElement || document.documentElement;
      scrollTo({ left: ${x} * Math.max(0, el.scrollWidth - innerWidth), top: ${y} * Math.max(0, el.scrollHeight - innerHeight), behavior: 'instant' }) })()`
    for (const e of this.live()) {
      if (e === from) continue
      e.mirroringUntil = Date.now() + MIRROR_QUIET_MS
      void e.wc.executeJavaScriptInIsolatedWorld(1002, [{ code }]).catch(() => {})
    }
  }

  /** Where the UI draws each screen; see trackPointer. */
  setScreenRects(rects: ScreenRect[]): void {
    this.rects = rects
    this.trackPointer()
  }

  /**
   * Makes the mouse a finger (round touch cursor, touch events) only while the pointer is over a
   * touch screen. Chromium keeps one touch mode for the whole window, and in it plain mouse moves
   * send no events, so the pages cannot tell when the pointer leaves. Main watches the pointer
   * position instead and switches touch mode on and off as it crosses a screen's edge.
   */
  private trackPointer(): void {
    if (this.pointerTimer) return
    this.pointerTimer = setInterval(() => {
      if (this.host.isDestroyed()) {
        clearInterval(this.pointerTimer)
        return
      }
      this.setTouchTarget(this.touchScreenUnderPointer())
    }, POINTER_POLL_MS)
  }

  private touchScreenUnderPointer(): Entry | null {
    const win = BrowserWindow.fromWebContents(this.host)
    if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return null
    const p = displays.getCursorScreenPoint()
    const b = win.getContentBounds()
    const z = this.host.getZoomFactor() || 1
    const x = (p.x - b.x) / z
    const y = (p.y - b.y) / z
    for (const r of this.rects) {
      if (x < r.x || x >= r.x + r.w || y < r.y || y >= r.y + r.h) continue
      const e = this.entries.get(r.deviceId)
      return e?.device.touch ? e : null
    }
    return null
  }

  private setTouchTarget(target: Entry | null): void {
    if (target === this.touchTarget) return
    const previous = this.touchTarget
    this.touchTarget = target
    const emit = (e: Entry, on: boolean): Promise<unknown> =>
      e.wc.isDestroyed() ? Promise.resolve() : this.send(e.wc, 'Emulation.setEmitTouchEventsForMouse', { enabled: on, configuration: on ? 'mobile' : 'desktop' })
    // One chain for every screen: switching off the old screen must land before switching on the new one.
    this.touchChain = this.touchChain
      .then(async () => {
        if (previous) await emit(previous, false)
        if (target) await emit(target, true)
      })
      .catch(() => {})
  }

  /** Another screen moved to a new page because of the user: take every other screen there too. */
  private follow(from: Entry, url: string): void {
    if (!this.syncOptions.follow || !isAllowedPageUrl(url)) return
    this.url = url
    this.emitUrl(url)
    for (const e of this.live()) if (e !== from && e.wc.getURL() !== url) void this.load(e, url)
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
    wc.on('did-navigate', () => push({ overflow: null }))
    wc.on('did-stop-loading', () => push({ loading: false }))
    wc.on('did-navigate', () => {
      push({})
      // Follow once the page has committed, so cookies from a sign-in are already stored.
      // The address the user asked for is used, not where it redirected: a phone may be sent
      // to a mobile-only address the desktop should not get.
      const lead = entry.pendingLead
      entry.pendingLead = null
      if (lead) this.follow(entry, lead)
    })
    let lastPath = ''
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      push({})
      if (!isMainFrame) return
      // Single-page apps change pages without loading; follow path or query changes, not #anchors.
      const path = url.split('#')[0]
      const changed = path !== lastPath
      lastPath = path
      if (changed && Date.now() - entry.steeredAt > STEER_QUIET_MS) this.follow(entry, url)
    })
    wc.on('did-navigate', () => {
      lastPath = wc.getURL().split('#')[0]
    })
    // Fired only for page changes the user or the page starts (links, forms, scripts), never for loadURL.
    wc.on('will-navigate', (e) => {
      if (isAllowedPageUrl(e.url) && Date.now() - entry.steeredAt > STEER_QUIET_MS) entry.pendingLead = e.url
    })
    wc.debugger.on('message', (_e, method, params) => {
      if (method === 'Runtime.bindingCalled' && params?.name === '__vtScroll' && typeof params.payload === 'string') {
        this.onScrolled(entry, params.payload)
      }
      if (method === 'Runtime.bindingCalled' && params?.name === '__vtLayout' && typeof params.payload === 'string') {
        push({ overflow: parseOverflow(params.payload) })
      }
    })
    wc.on('page-title-updated', (_e, title) => push({ title }))
    wc.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
      if (isMainFrame) entry.pendingLead = null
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

function clamp01(n: unknown): number {
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0
}

function parseOverflow(payload: string): ViewState['overflow'] {
  try {
    const o = JSON.parse(payload)
    if (!o || typeof o !== 'object') return null
    const pageWidth = Math.round(Number(o.pageWidth))
    const screenWidth = Math.round(Number(o.screenWidth))
    if (!Number.isFinite(pageWidth) || !Number.isFinite(screenWidth) || pageWidth <= screenWidth) return null
    return { pageWidth, screenWidth, culprit: typeof o.culprit === 'string' ? o.culprit.slice(0, 80) : '' }
  } catch {
    return null
  }
}

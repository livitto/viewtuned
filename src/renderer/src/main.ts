import './style.css'
import { DEVICES, DEVICE_BY_ID, familyOf, GROUPS, screensFor, type Device, type Platform } from '../../shared/devices'
import { canRotate, defaultOptions, effectiveScale, IOS_BROWSERS, physicalSize, poseName, poseOf, posesFor, resolveScreen, type DeviceOptions, type IosBrowser, type Orientation, type Pose, type ResolvedScreen } from '../../shared/screen'
import type { ScreenRequest, ViewState } from '../../shared/ipc'
import { partitionFor } from '../../shared/session'
import { icon } from './icons'

const api = window.viewtuned

/** Electron's <webview> element (only the method we use). */
type WebviewElement = HTMLElement & { getWebContentsId(): number }

// ---------------------------------------------------------------------------
// State

type Background = 'auto' | 'dark' | 'gray' | 'light'
type CompareScale = 'css' | 'real'

interface CompareState {
  on: boolean
  a: string
  b: string
  /** css: same CSS pixel scale for both. real: drawn in proportion to their physical size. */
  scale: CompareScale
}

interface UiState {
  url: string
  zoom: number
  enabled: string[]
  options: Record<string, DeviceOptions>
  background: Background
  sharedLogin: boolean
  compare: CompareState
  /** Unified scroll: scrolling one screen scrolls the others. */
  syncScroll: boolean
  /** Auto refresh all: a page change in one screen loads it in the others. */
  followNav: boolean
  /** Device groups (by kind) unfolded in the sidebar. */
  openGroups: string[]
  /** The device sidebar is shown (hide it for a full canvas). */
  sidebar: boolean
  /** The user's arrangement of screens on the canvas (screen ids); empty means by size. */
  order: string[]
}

const STORE_KEY = 'viewtuned:ui:v1'
const ZOOM_MIN = 0.1
const ZOOM_MAX = 1

function loadState(): UiState {
  const fallback: UiState = {
    url: '',
    zoom: 0.4,
    enabled: DEVICES.filter((d) => d.defaultOn).map((d) => d.id),
    options: {},
    background: 'auto',
    sharedLogin: true,
    compare: { on: false, a: 'iphone-16', b: 'galaxy-s25', scale: 'real' },
    syncScroll: false,
    followNav: false,
    openGroups: ['phone'],
    sidebar: true,
    order: []
  }
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null') as Partial<UiState> | null
    if (!raw) return fallback
    const c = raw.compare
    return {
      url: typeof raw.url === 'string' ? raw.url : '',
      zoom: typeof raw.zoom === 'number' ? clamp(raw.zoom, ZOOM_MIN, ZOOM_MAX) : fallback.zoom,
      enabled: Array.isArray(raw.enabled) ? raw.enabled.filter((id) => DEVICE_BY_ID.has(id)) : fallback.enabled,
      options: raw.options && typeof raw.options === 'object' ? raw.options : {},
      background: ['auto', 'dark', 'gray', 'light'].includes(raw.background as string) ? (raw.background as Background) : 'auto',
      sharedLogin: raw.sharedLogin !== false,
      compare: {
        on: c?.on === true,
        a: c && DEVICE_BY_ID.has(c.a) ? c.a : fallback.compare.a,
        b: c && DEVICE_BY_ID.has(c.b) ? c.b : fallback.compare.b,
        scale: c?.scale === 'css' ? 'css' : 'real'
      },
      syncScroll: raw.syncScroll === true,
      followNav: raw.followNav === true,
      sidebar: raw.sidebar !== false,
      order: Array.isArray(raw.order) ? raw.order.filter((id): id is string => typeof id === 'string').slice(0, 200) : [],
      openGroups: Array.isArray(raw.openGroups) ? raw.openGroups.filter((k) => GROUPS.some((g) => g.kind === k)) : fallback.openGroups
    }
  } catch {
    return fallback
  }
}

const state = loadState()
const viewStates = new Map<string, ViewState>()
/** Device shown enlarged in the focus view, if any. Not saved. */
let focusId: string | null = null
/** Devices whose size details are expanded. */
const infoOpen = new Set<string>()
let filter = ''
let urlError = ''
let autoLuminance: number | null = null

function saveNow(): void {
  clearTimeout(saveTimer)
  saveTimer = 0
  localStorage.setItem(STORE_KEY, JSON.stringify(state))
}

/** Saves settings a moment after the last change, so dragging the zoom slider doesn't write on every step. */
let saveTimer = 0
function save(): void {
  clearTimeout(saveTimer)
  saveTimer = window.setTimeout(saveNow, 300)
}
window.addEventListener('beforeunload', saveNow)

/**
 * Sets an element's markup only when it changed. Re-rendering is then cheap when little changed
 * (zooming changes sizes, not markup), and open menus and focused buttons aren't replaced under the user.
 */
const shownHtml = new WeakMap<Element, string>()
function setHtml(el: Element, html: string): void {
  if (shownHtml.get(el) === html) return
  shownHtml.set(el, html)
  el.innerHTML = html
}

function optionsFor(d: Device): DeviceOptions {
  const o = (state.options[d.id] ??= defaultOptions(d))
  o.scale = effectiveScale(d, o.scale)
  return o
}

function enabledDevices(): Device[] {
  const on = new Set(state.enabled)
  return DEVICES.filter((d) => on.has(d.id)).flatMap(screensFor)
}

/** The devices on the canvas: the enabled ones, or the two being compared. */
function shownDevices(): Device[] {
  if (!state.compare.on) return enabledDevices()
  const ids = [...new Set([state.compare.a, state.compare.b])]
  return ids.map((id) => DEVICE_BY_ID.get(id)!).filter(Boolean)
}

// ---------------------------------------------------------------------------
// Helpers

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n))
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

const OS_LABEL: Record<Platform, string> = { ios: 'iOS', ipados: 'iPadOS', android: 'Android', macos: 'macOS', windows: 'Windows' }

const fmt = (n: number): string => String(Math.round(n * 1000) / 1000)
const fmt1 = (n: number): string => (Math.round(n * 10) / 10).toFixed(1).replace(/\.0$/, '')

/** Adds https:// (or http:// for local addresses) when the scheme is missing. Returns null if not a web address. */
export function normalizeUrl(input: string): string | null {
  const raw = input.trim()
  if (!raw) return null
  let candidate = raw
  if (/^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/|$|\?|#)/i.test(raw)) candidate = `http://${raw}`
  else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^[^:]+:\d+/.test(raw)) return null // mailto:, javascript:, file: …
    candidate = `https://${raw}`
  }
  try {
    const u = new URL(candidate)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    if (!u.hostname) return null
    return u.href
  } catch {
    return null
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

// ---------------------------------------------------------------------------
// Shell

const app = document.getElementById('app')!
const isMac = api.platform === 'darwin'

// Tell main where each screen is drawn, clipped to what is visible, so it can make the mouse a
// finger only while the pointer is over a touch screen (and give the normal pointer back elsewhere).
let lastRects = ''
const reportScreenRects = (): void => {
  // While a screen is dragged, the mouse stays a mouse everywhere.
  if (dragId) {
    if (lastRects !== '[]') api.screenRects([])
    lastRects = '[]'
    return
  }
  const scroller = document.querySelector('.canvas-scroll')?.getBoundingClientRect()
  const focused = document.querySelector<HTMLElement>('.card.focused')
  const cardsToReport = focused ? [focused] : [...document.querySelectorAll<HTMLElement>('.card')]
  const rects = cardsToReport.flatMap((card) => {
    const wv = card.querySelector('webview')
    const id = card.dataset.id
    if (!wv || !id) return []
    const r = wv.getBoundingClientRect()
    // A focused screen floats above the canvas; the others are clipped by its scroll area.
    const clip = focused || !scroller ? null : scroller
    const x1 = Math.max(r.left, clip ? clip.left : -Infinity), y1 = Math.max(r.top, clip ? clip.top : -Infinity)
    const x2 = Math.min(r.right, clip ? clip.right : Infinity), y2 = Math.min(r.bottom, clip ? clip.bottom : Infinity)
    if (x2 - x1 < 2 || y2 - y1 < 2) return []
    return [{ deviceId: id, x: Math.round(x1), y: Math.round(y1), w: Math.round(x2 - x1), h: Math.round(y2 - y1) }]
  })
  const key = JSON.stringify(rects)
  if (key === lastRects) return
  lastRects = key
  api.screenRects(rects)
}
setInterval(reportScreenRects, 150)
addEventListener('resize', reportScreenRects)
document.addEventListener('scroll', reportScreenRects, { capture: true, passive: true })

app.innerHTML = `
  <header class="titlebar ${isMac ? 'mac' : 'overlay'}">
    <div class="left">
      <button class="icon-btn sm side-toggle" id="side-toggle" data-action="toggle-sidebar">${icon('sidebar', 16)}</button>
    </div>
    <div class="title"><svg class="logo" viewBox="6 26 88 66" aria-hidden="true"><rect x="10" y="30" width="80" height="58" rx="8"/><rect class="mid" x="10" y="48" width="46" height="40" rx="7"/><rect class="small" x="10" y="60" width="20" height="28" rx="5"/></svg><b>ViewTuned</b><span class="host" id="host"></span></div>
    <div class="right">
      <button class="pill" id="shared-pill" data-action="shared-pill" aria-expanded="false" aria-haspopup="dialog">
        ${icon('users', 14)}<span id="shared-label"></span>${icon('info', 13)}
      </button>
    </div>
  </header>
  <div class="toolbar">
    <button class="icon-btn" data-action="back" id="btn-back" title="Back (all screens)">${icon('left')}</button>
    <button class="icon-btn" data-action="forward" id="btn-forward" title="Forward (all screens)">${icon('right')}</button>
    <button class="icon-btn" data-action="reload" title="Reload all screens">${icon('reload')}</button>
    <form class="url" id="url-form" autocomplete="off">
      ${icon('lock', 14)}
      <input id="url" type="text" spellcheck="false" placeholder="Paste a website address, e.g. wikipedia.org" aria-label="Website address" />
      <span class="url-error" id="url-error"></span>
      <button class="btn-primary" type="submit">Go</button>
    </form>
    <div class="divider"></div>
    <div class="segmented" role="group" aria-label="Orientation">
      <button data-action="orient" data-value="portrait" id="orient-portrait" title="Portrait">${icon('phone', 14)}<span class="seg-label">Portrait</span></button>
      <button data-action="orient" data-value="landscape" id="orient-landscape" title="Landscape">${icon('rotate', 14)}<span class="seg-label">Landscape</span></button>
    </div>
    <div class="divider"></div>
    <button class="toggle" id="toggle-scroll" data-action="toggle-scroll" role="switch" aria-checked="false"
      data-tip="Scroll together: scroll any screen and every other screen scrolls to the same spot (same % of the page). Turn off to scroll each screen on its own.">
      ${icon('scrollSync', 14)}<span class="toggle-label">Scroll</span><span class="mini-switch"></span>
    </button>
    <button class="toggle" id="toggle-follow" data-action="toggle-follow" role="switch" aria-checked="false"
      data-tip="Pages together: when one screen goes to a new page (you click a link, sign in or submit a form), every other screen loads that page too. No need to press Go or Reload.">
      ${icon('autoRefresh', 14)}<span class="toggle-label">Pages</span><span class="mini-switch"></span>
    </button>
    <button class="toggle" id="toggle-compare" data-action="toggle-compare" role="switch" aria-checked="false"
      data-tip="Compare: two devices side by side, in real size or at the same scale. Sizes are in CSS px.">
      ${icon('compare', 14)}<span class="toggle-label">Compare</span><span class="mini-switch"></span>
    </button>
    <div class="bg-tile" id="swatches" role="group" aria-label="Canvas background"></div>
    <div class="divider"></div>
    <div class="zoom tile" id="zoom-controls">
      <button class="icon-btn sm" data-action="zoom-out" title="Zoom out">${icon('minus', 14)}</button>
      <input type="range" id="zoom" min="${ZOOM_MIN * 100}" max="${ZOOM_MAX * 100}" step="1" aria-label="Canvas zoom" />
      <button class="icon-btn sm" data-action="zoom-in" title="Zoom in">${icon('plus', 14)}</button>
      <span class="pct" id="zoom-pct"></span>
      <button class="btn" data-action="fit" title="Fit the tallest screen in the window">Fit</button>
    </div>
  </div>
  <div class="body">
    <aside class="sidebar">
      <div class="side-search">
        <label class="filter">${icon('search', 14)}<input id="filter" placeholder="Filter devices" aria-label="Filter devices" /></label>
      </div>
      <div class="scroll">
        <div id="groups"></div>
      </div>
      <div class="side-foot">
        <div class="live"><span class="dot"></span><span id="live-count"></span></div>
        <p>Hidden devices are unloaded to save memory. All screens share one login when Shared login is on.</p>
      </div>
    </aside>
    <main class="canvas" id="canvas">
      <div class="canvas-head" id="canvas-head"></div>
      <div class="canvas-scroll" id="canvas-scroll">
        <div class="grid" id="grid"><div class="empty" id="empty">Pick devices on the left to see your site on them.</div></div>
      </div>
    </main>
  </div>
  <div class="focus-backdrop" id="focus-backdrop" hidden>
    <div class="focus-top">
      <span class="focus-title" id="focus-title"></span>
      <button class="btn focus-close" data-action="unfocus">${icon('close', 14)}Close <kbd>Esc</kbd></button>
    </div>
    <div class="overflow-warn focus-warn" id="focus-warn" hidden></div>
  </div>
  <div class="popover" id="shared-popover" role="dialog" aria-label="Shared login" hidden>
    <h3>${icon('users', 16)}<span class="grow">Shared login</span>
      <button class="switch" role="switch" id="shared-switch" data-action="shared-switch" aria-label="Shared login"></button></h3>
    <p>All screens use one login. Sign in on any screen, press Reload all, and every screen is signed in too.</p>
    <p>Turn it off to give each screen its own login, e.g. an admin on desktop and a customer on phone.</p>
    <div class="privacy">${icon('shield', 16)}<div><b>Stays on this computer</b><p>Your logins, passwords, cookies and pages are kept only on your device. Nothing is uploaded to ViewTuned, and we can’t see it.</p></div></div>
    <div class="actions">
      <button class="btn danger-btn" data-action="clear-logins">${icon('logout', 13)}Sign out everywhere</button>
    </div>
  </div>
`

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T
const urlInput = $<HTMLInputElement>('url')
const zoomInput = $<HTMLInputElement>('zoom')
const grid = $<HTMLDivElement>('grid')
const scroller = $<HTMLDivElement>('canvas-scroll')
const popover = $<HTMLDivElement>('shared-popover')
const backdrop = $<HTMLDivElement>('focus-backdrop')

// ---------------------------------------------------------------------------
// Sizes

/** Space a card needs around its screen: head, status line, size bar, stand. */
const CARD_CHROME_H = 120
const GRID_PAD_W = 64

function bezelPad(d: Device): number {
  return d.kind === 'laptop' || d.kind === 'desktop' ? 3 : 4
}

/** Drawing scale per device in compare mode. */
function compareZooms(): Map<string, number> {
  const list = shownDevices()
  const availH = Math.max(120, scroller.clientHeight - CARD_CHROME_H - 40)
  const availW = Math.max(200, scroller.clientWidth - GRID_PAD_W - 48 * list.length)
  const out = new Map<string, number>()
  const screens = list.map((d) => ({ d, s: resolveScreen(d, optionsFor(d)), cssIn: physicalSize(d, optionsFor(d)).inchesPerCssPx }))
  if (state.compare.scale === 'css') {
    const z = Math.min(1, availH / Math.max(...screens.map((x) => x.s.frameHeight)), availW / screens.reduce((a, x) => a + x.s.frameWidth, 0))
    for (const x of screens) out.set(x.d.id, z)
  } else {
    // Same inches → same size on screen: zoom is proportional to each device's inches per CSS pixel.
    let k = Math.min(
      availH / Math.max(...screens.map((x) => x.s.frameHeight * x.cssIn)),
      availW / screens.reduce((a, x) => a + x.s.frameWidth * x.cssIn, 0)
    )
    k = Math.min(k, 1 / Math.max(...screens.map((x) => x.cssIn)))
    for (const x of screens) out.set(x.d.id, k * x.cssIn)
  }
  return out
}

/** Drawing scale of a device on the canvas, outside the focus view. */
function canvasZoom(d: Device): number {
  if (state.compare.on) return compareZooms().get(d.id) ?? state.zoom
  return state.zoom
}

function focusZoom(d: Device): number {
  const s = resolveScreen(d, optionsFor(d))
  return Math.min(1, (window.innerWidth - 160) / s.frameWidth, (window.innerHeight - 170) / s.frameHeight)
}

function zoomFor(d: Device): number {
  return focusId === d.id ? focusZoom(d) : canvasZoom(d)
}

function radiusFor(d: Device, z: number): number {
  return d.kind === 'laptop' || d.kind === 'desktop' ? 3 : Math.max(4, Math.round((d.kind === 'tablet' ? 18 : 38) * z))
}

// ---------------------------------------------------------------------------
// Rendering: sidebar

function renderSidebar(): void {
  const on = new Set(state.enabled)
  const q = filter.toLowerCase()
  const groupIcon = { phone: 'phone', tablet: 'tablet', foldable: 'fold', laptop: 'laptop', desktop: 'monitor' } as const
  setHtml($('groups'), GROUPS.map((g) => {
    const all = DEVICES.filter((d) => d.kind === g.kind)
    const shown = all.filter((d) => !q || `${d.name} ${d.brand} ${d.width} ${d.height}`.toLowerCase().includes(q))
    if (!shown.length) return ''
    const onCount = all.filter((d) => on.has(d.id)).length
    // A search opens every group with a match, so a result is never hidden in a folded group.
    const open = q ? true : state.openGroups.includes(g.kind)
    const rows = shown
      .map((d) => {
        const size = d.poses ? `${posesFor(d).length} poses` : d.inner ? '2 screens' : `${d.width}×${d.height}`
        const tip = [d.note, d.verified === false ? 'Sizes not yet checked on a real device' : ''].filter(Boolean).join(' · ')
        return `<button class="row ${on.has(d.id) ? 'on' : ''}" data-action="toggle-device" data-id="${d.id}" aria-pressed="${on.has(d.id)}" ${tip ? `title="${esc(tip)}"` : ''}>
          <span class="box">${on.has(d.id) ? icon('check', 12) : ''}</span>
          <span class="n">${esc(d.name)}</span>
          ${d.verified === false ? '<span class="unverified" aria-label="Sizes not yet verified"></span>' : ''}
          <span class="s">${size}</span>
        </button>`
      })
      .join('')
    return `<section class="group ${open ? 'open' : ''}">
      <div class="group-head">
        <button class="group-toggle" data-action="group-fold" data-kind="${g.kind}" aria-expanded="${open}" ${q ? 'disabled' : ''}>
          <span class="chev">${icon('right', 13)}</span>${icon(groupIcon[g.kind], 14)}<span class="name">${g.label}</span>
          ${!open && onCount ? `<span class="picked"><i></i>${onCount} selected</span>` : ''}
        </button>
        ${open ? `<span class="count">${onCount}/${all.length}</span>
        <button class="link" data-action="group-all" data-kind="${g.kind}">${onCount === all.length ? 'None' : 'All'}</button>` : ''}
      </div>
      ${open ? `<div class="group-rows">${rows}</div>` : ''}
    </section>`
  }).join(''))
  const n = shownDevices().length
  $('live-count').textContent = `${n} live screen${n === 1 ? '' : 's'}`
}

// ---------------------------------------------------------------------------
// Rendering: canvas header

function deviceOptionsHtml(selected: string): string {
  return GROUPS.map(
    (g) =>
      `<optgroup label="${g.label}">${DEVICES.filter((d) => d.kind === g.kind)
        .map((d) => `<option value="${d.id}" ${d.id === selected ? 'selected' : ''}>${esc(d.name)}</option>`)
        .join('')}</optgroup>`
  ).join('')
}

function renderCanvasHead(): void {
  const list = shownDevices()
  const head = $('canvas-head')
  head.hidden = !state.compare.on && !state.order.length
  if (state.compare.on) {
    const c = state.compare
    setHtml(head, `
      <span class="compare-label">${icon('compare', 14)}Device vs device</span>
      <select class="device-select" data-action="compare-a" aria-label="First device">${deviceOptionsHtml(c.a)}</select>
      <span class="vs">vs</span>
      <select class="device-select" data-action="compare-b" aria-label="Second device">${deviceOptionsHtml(c.b)}</select>
      <div class="segmented small" role="group" aria-label="Compare scale">
        <button data-action="compare-scale" data-value="real" class="${c.scale === 'real' ? 'on' : ''}" title="Drawn in proportion to their real, physical size">Real size</button>
        <button data-action="compare-scale" data-value="css" class="${c.scale === 'css' ? 'on' : ''}" title="Same scale for CSS pixels: what each page has to lay out">Same pixels</button>
      </div>
      <span class="grow"></span>
      <button class="btn" data-action="compare-off" id="compare-off">${icon('close', 13)}Exit compare</button>`)
  } else {
    const orientations = new Set(list.filter(canRotate).map((d) => optionsFor(d).orientation))
    const label = orientations.size === 1 ? ([...orientations][0] === 'portrait' ? 'Portrait' : 'Landscape') : orientations.size ? 'Mixed' : 'Portrait'
    // The canvas controls live in the toolbar; this row only offers to undo a custom arrangement.
    setHtml(head, state.order.length
      ? `<span class="grow"></span><button class="btn" data-action="reset-order" title="Put the screens back in size order">${icon('reload', 13)}Reset order</button>`
      : '')
    $('orient-portrait').classList.toggle('on', label === 'Portrait')
    $('orient-landscape').classList.toggle('on', label === 'Landscape')
  }
  renderSwatches()
}

// ---------------------------------------------------------------------------
// Rendering: device cards
//
// Each card holds a <webview>. Removing or moving a webview in the DOM reloads its page, so cards
// are created once per device and then only updated in place, never re-rendered or reordered.

const cards = new Map<string, HTMLElement>()

function makeWebview(d: Device): WebviewElement {
  const wv = document.createElement('webview') as WebviewElement
  const partition = partitionFor(state.sharedLogin ? null : d.parentId ?? d.id)
  wv.setAttribute('partition', partition)
  wv.setAttribute('src', 'about:blank')
  wv.dataset.partition = partition
  // Main takes over (emulation, then the current address) once the blank page is ready.
  wv.addEventListener('dom-ready', () => void api.registerScreen(d.id, wv.getWebContentsId()), { once: true })
  return wv
}

function createCard(d: Device): HTMLElement {
  const card = document.createElement('div')
  card.className = 'card'
  card.dataset.id = d.id
  card.innerHTML = `
    <div class="card-head"></div>
    <div class="card-sub" hidden></div>
    <div class="status"></div>
    <div class="error" hidden></div>
    <div class="overflow-warn" hidden></div>
    <div class="slot">
      <div class="bezel">
        <div class="screen">
          <div class="duo duo-strip" hidden></div>
          <div class="duo duo-top" hidden></div>
          <div class="duo duo-bottom" hidden></div>
          <div class="duo duo-keyboard" hidden></div>
          <div class="duo duo-aod" hidden></div>
          <div class="fold-line" hidden><span>Fold</span></div>
        </div>
        <span class="crease top" hidden title="Break point: the screen folds here"></span><span class="crease bottom" hidden title="Break point: the screen folds here"></span>
        <span class="hinge-edge" hidden title="Hinge: the device opens from this edge"></span>
      </div>
    </div>
    <div class="stand"></div>
    <button class="size-bar" data-action="size" data-id="${d.id}" aria-expanded="false"></button>
    <div class="size-info" hidden></div>`
  card.querySelector('.screen')!.prepend(makeWebview(d))
  return card
}

const STRIP_GLYPHS: Record<IosBrowser, string[]> = {
  safari: ['‹', 'aA', '⇪', '⧉'],
  edge: ['‹', '⌕', '⧉', '⋯'],
  chrome: ['‹', '+', '⧉', '⋯'],
  firefox: ['‹', '⌂', '⧉', '≡']
}

/**
 * Draws what surrounds the page on a device with poses (iPhone Duo): the side strip with the
 * status bar, vertical Dynamic Island, front camera and browser controls; the horizontal bars in
 * open tall; the keyboard in laptop; the Always-On display in tent. Drawn at device size and
 * scaled, and the webview is placed in the space that is left.
 */
function renderDuoChrome(card: HTMLElement, d: Device, s: ResolvedScreen, browser: IosBrowser | null, z: number): void {
  const wv = card.querySelector<HTMLElement>('webview')
  const c = s.chrome
  if (wv) {
    wv.style.left = '0px'
    wv.style.top = `${Math.round(c.top * z)}px`
    wv.style.width = `${Math.round(s.width * z)}px`
    wv.style.height = `${Math.round(s.height * z)}px`
  }
  const name = IOS_BROWSERS.find((b) => b.id === (browser ?? 'safari'))!.name
  const host = hostOf(viewStates.get(d.id)?.url || state.url) || 'example.com'
  const scaled = (el: HTMLElement, w: number, h: number): void => {
    el.style.width = `${w}px`
    el.style.height = `${h}px`
    el.style.transform = `scale(${z})`
  }
  const strip = card.querySelector<HTMLElement>('.duo-strip')!
  strip.hidden = !c.side
  if (c.side) {
    scaled(strip, c.side, s.frameHeight)
    strip.style.left = `${Math.round(s.width * z)}px`
    setHtml(strip, `
      <div class="island" title="Dynamic Island (vertical) with the front camera"><i class="cam"></i></div>
      <div class="time">9:41</div><div class="battery"></div>
      <div class="browser-controls" title="${esc(name)} controls"><b>${esc(name)}</b>${STRIP_GLYPHS[browser ?? 'safari'].map((g) => `<span>${esc(g)}</span>`).join('')}</div>`)
  }
  const top = card.querySelector<HTMLElement>('.duo-top')!
  top.hidden = !c.top
  if (c.top) {
    scaled(top, s.frameWidth, c.top)
    setHtml(top, `<span class="time">9:41</span><i class="cam" title="Inner front camera"></i>`)
  }
  const bottom = card.querySelector<HTMLElement>('.duo-bottom')!
  bottom.hidden = !c.bottom
  if (c.bottom) {
    scaled(bottom, s.frameWidth, c.bottom)
    bottom.style.top = `${Math.round((s.frameHeight - c.bottom) * z)}px`
    setHtml(bottom, `<div class="address">${esc(host)}</div><div class="row"><b>${esc(name)}</b><span>‹</span><span>›</span><span>+</span><span>⧉</span><span>⋯</span></div>`)
  }
  const kb = card.querySelector<HTMLElement>('.duo-keyboard')!
  kb.hidden = !c.keyboard
  if (c.keyboard) {
    scaled(kb, s.frameWidth, c.keyboard)
    kb.style.top = `${Math.round((s.frameHeight - c.keyboard) * z)}px`
    const rows = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm']
    setHtml(kb, `${rows.map((r) => `<div class="keys">${[...r].map((k) => `<span>${k}</span>`).join('')}</div>`).join('')}<div class="keys"><span class="space">space</span></div><div class="kb-note">Keyboard and controls</div>`)
  }
  const aod = card.querySelector<HTMLElement>('.duo-aod')!
  aod.hidden = !s.noPage
  if (s.noPage) {
    scaled(aod, s.frameWidth, s.frameHeight)
    setHtml(aod, `<div class="clock">9:41</div><div class="date">${new Date().toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}</div><div class="live"></div><div class="aod-note">Always-On display · no apps in this pose</div>`)
  }
}

function updateCard(card: HTMLElement, d: Device): void {
  const o = optionsFor(d)
  const s = resolveScreen(d, o)
  const p = physicalSize(d, o)
  const focused = focusId === d.id
  const pad = bezelPad(d)

  // Size on the canvas, and in the focus view when focused.
  const zc = canvasZoom(d)
  const z = zoomFor(d)
  const w = Math.round(s.frameWidth * z)
  const h = Math.round(s.frameHeight * z)
  const cw = Math.round(s.frameWidth * zc)
  const ch = Math.round(s.frameHeight * zc)
  const radius = radiusFor(d, z)
  card.classList.toggle('focused', focused)

  // Header: a solid chip so it reads on any canvas background.
  const scaleText = d.scaling ? ` · ${Math.round(o.scale * 100)}%` : ''
  const pose = poseOf(d, o)
  const browser = d.platform === 'ios' ? o.browser ?? 'safari' : null
  const browserName = browser ? IOS_BROWSERS.find((b) => b.id === browser)!.name : ''
  const meta = pose
    ? [d.fixedPose ? '' : poseName(d, pose), browserName, s.noPage ? 'no page' : `page ${s.width}×${s.height}`, `@${fmt(s.dpr)}x`, browser ? '' : OS_LABEL[d.platform]].filter(Boolean).join(' · ')
    : `${s.width}×${s.height} · @${fmt(s.dpr)}x · ${OS_LABEL[d.platform]}${browser && browser !== 'safari' ? ` · ${browserName}` : ''}${scaleText}`
  const controls: string[] = [
    `<button class="icon-btn sm ${focused ? 'active' : ''}" data-action="focus" data-id="${d.id}" title="Focus view: show this screen large">${icon('eye', 13)}</button>`
  ]
  if (d.kind === 'foldable' && !pose) {
    controls.push(`<button class="icon-btn sm ${o.open ? 'active' : ''}" data-action="fold" data-id="${d.id}" title="${o.open ? 'Fold (show the outer screen)' : 'Unfold (show the inner screen)'}">${icon('fold', 13)}</button>`)
    if (o.open && d.inner?.segments) {
      controls.push(`<button class="chip ${o.segments ? 'on' : ''}" data-action="segments" data-id="${d.id}" title="Tell the page about the fold (CSS viewport segments)">${icon('split', 11)}2 panes</button>`)
    }
  }
  if (d.scaling) {
    controls.push(`<select data-action="scale" data-id="${d.id}" title="Display scaling set in the computer's settings">${d.scaling
      .map((v) => `<option value="${v}" ${v === o.scale ? 'selected' : ''}>${Math.round(v * 100)}%</option>`)
      .join('')}</select>`)
  }
  if (s.rotatable) {
    controls.push(`<button class="icon-btn sm ${s.landscape ? 'active' : ''}" data-action="rotate" data-id="${d.id}" title="Rotate">${icon('rotate', 13)}</button>`)
  }
  const head = card.querySelector<HTMLElement>('.card-head')!
  setHtml(head, `<button class="grip" data-grip="${d.id}" title="Drag to rearrange (or focus and use the arrow keys)" aria-label="Move ${esc(d.name)}">${icon('grip', 14)}</button><div class="label"><div class="name" title="${esc(d.name)}">${esc(d.name)}</div><div class="meta" title="${esc(meta)}">${esc(meta)}</div></div>${controls.join('')}`)
  head.style.width = `${Math.max(d.parentId ? 250 : 190, cw + pad * 2)}px`

  // Second row: pose, browser and marker controls.
  const sub = card.querySelector<HTMLElement>('.card-sub')!
  const subControls: string[] = []
  if (pose && !d.fixedPose) {
    subControls.push(`<select data-action="pose" data-id="${d.id}" title="Pose: how the device is held or set down">${posesFor(d).map(
      (x) => `<option value="${x.id}" ${x.id === pose ? 'selected' : ''}>${x.name}${x.id === 'tent' ? ' · no page' : ''}</option>`
    ).join('')}</select>`)
  }
  if (browser) {
    subControls.push(`<select data-action="browser" data-id="${d.id}" title="Browser: its user agent${pose ? ' and its controls' : ''}. All iPhone browsers use Apple's WebKit.">${IOS_BROWSERS.map(
      (b) => `<option value="${b.id}" ${b.id === browser ? 'selected' : ''}>${b.name}</option>`
    ).join('')}</select>`)
  }
  if (pose && d.poses?.family === 'duo') {
    subControls.push(`<button class="chip ${o.strip !== false ? 'on' : ''}" data-action="strip" data-id="${d.id}" title="Side strip: draw the browser and system controls (status, Dynamic Island, cameras) and narrow the page to match">Side strip</button>`)
  }
  if (d.kind === 'foldable') {
    subControls.push(`<button class="chip ${o.markers !== false ? 'on' : ''}" data-action="markers" data-id="${d.id}" title="Fold markers: orange break-point dots where the screen folds, a dashed line while flat, an orange band while bent">Fold markers</button>`)
  }
  sub.hidden = !subControls.length
  setHtml(sub, subControls.join(''))

  const vs = viewStates.get(d.id)
  card.querySelector('.status')!.classList.toggle('loading', !!vs?.loading)
  const err = card.querySelector<HTMLElement>('.error')!
  err.hidden = !vs?.error
  err.textContent = vs?.error ?? ''
  renderOverflow(card, vs)

  // The slot keeps the card's place in the grid while the bezel is lifted into the focus view.
  const slot = card.querySelector<HTMLElement>('.slot')!
  slot.style.width = `${cw + pad * 2}px`
  slot.style.height = `${ch + pad * 2}px`
  const bezel = card.querySelector<HTMLElement>('.bezel')!
  bezel.className = `bezel ${d.kind === 'foldable' ? 'phone' : d.kind}`
  bezel.style.padding = `${pad}px`
  bezel.style.borderRadius = `${radius + pad}px`
  const screen = card.querySelector<HTMLElement>('.screen')!
  screen.style.width = `${w}px`
  screen.style.height = `${h}px`
  screen.style.borderRadius = `${radius}px`

  // The fold: break-point dots on the bezel, a dashed line while flat, an orange band while bent.
  const markers = o.markers !== false
  const fold = card.querySelector<HTMLElement>('.fold-line')!
  fold.hidden = !s.creaseAt || !markers
  fold.className = `fold-line ${s.creaseAt?.orientation ?? ''} ${s.hinge ? 'reported' : ''} ${s.bent ? 'bent' : ''}`
  fold.style.setProperty('--fold-band', `${Math.max(6, Math.round(36 * z))}px`)
  fold.querySelector('span')!.textContent = s.bent ? 'Fold zone' : 'Fold'
  fold.title = s.bent
    ? 'Fold zone: the screen bends here. Keep buttons and other tap targets out of it.'
    : s.hinge ? 'Fold, reported to the page as two viewport segments' : 'Where the screen folds (flat now)'
  for (const tick of card.querySelectorAll<HTMLElement>('.crease')) {
    tick.hidden = !s.creaseAt || !markers
    tick.classList.toggle('vertical', s.creaseAt?.orientation === 'vertical')
    tick.classList.toggle('horizontal', s.creaseAt?.orientation === 'horizontal')
  }
  const hingeEl = card.querySelector<HTMLElement>('.hinge-edge')!
  hingeEl.hidden = !s.hingeEdge || !markers
  hingeEl.classList.toggle('bottom', s.hingeEdge === 'bottom')
  renderDuoChrome(card, d, s, browser, z)

  const stand = card.querySelector<HTMLElement>('.stand')!
  stand.className = `stand ${d.kind}`
  stand.style.width = d.kind === 'laptop' ? `${cw + pad * 2 + 40}px` : ''

  // Size bar: physical size and real pixels; click for the details.
  const open = infoOpen.has(d.id)
  const bar = card.querySelector<HTMLElement>('.size-bar')!
  bar.setAttribute('aria-expanded', String(open))
  setHtml(bar, `${icon('ruler', 12)}<span>${fmt1(p.inches)}″ · ${p.pixelWidth}×${p.pixelHeight} px</span>${icon('chevron', 12)}`)
  bar.title = 'Screen size: physical and pixels'
  const info = card.querySelector<HTMLElement>('.size-info')!
  info.hidden = !open
  if (open) {
    const mm = (n: number): number => Math.round(n * 25.4)
    setHtml(info, `
      <div><span>Screen</span><b>${fmt1(p.inches)}″ diagonal</b></div>
      <div><span>Physical</span><b>${fmt1(p.widthIn)} × ${fmt1(p.heightIn)} in · ${mm(p.widthIn)} × ${mm(p.heightIn)} mm</b></div>
      <div><span>Pixels</span><b>${p.pixelWidth} × ${p.pixelHeight} · ${Math.round(p.ppi)} ppi</b></div>
      <div><span>CSS pixels</span><b>${s.frameWidth} × ${s.frameHeight} @${fmt(s.dpr)}x</b></div>
      ${s.frameWidth !== s.width || s.frameHeight !== s.height ? `<div><span>Page viewport</span><b>${s.noPage ? 'none (Always-On display)' : `${s.width} × ${s.height}`}</b></div>` : ''}
      ${d.scaling ? `<div><span>OS scaling</span><b>${Math.round(o.scale * 100)}%</b></div>` : ''}
      ${d.verified === false ? '<p>Sizes not yet checked on a real device.</p>' : ''}
      ${d.brand === 'Generic' ? '<p>Typical screen size for this resolution.</p>' : ''}`)
  }
}

function renderCanvas(): void {
  const list = shownDevices()
  const ids = new Set(list.map((d) => d.id))
  for (const [id, card] of cards) {
    if (!ids.has(id)) {
      card.remove()
      cards.delete(id)
      viewStates.delete(id)
      infoOpen.delete(id)
    }
  }
  if (focusId && !ids.has(focusId)) focusId = null
  let prev: HTMLElement | null = null
  for (const d of list) {
    let card = cards.get(d.id)
    if (!card) {
      card = createCard(d)
      cards.set(d.id, card)
      if (prev) prev.after(card)
      else grid.prepend(card)
    } else {
      // Shared login switched: a screen's session can only be set before its page loads,
      // so give it a fresh webview in the right session.
      const wv = card.querySelector<WebviewElement>('webview')!
      const partition = partitionFor(state.sharedLogin ? null : d.parentId ?? d.id)
      if (wv.dataset.partition !== partition) wv.replaceWith(makeWebview(d))
    }
    updateCard(card, d)
    prev = card
  }
  applyOrder(false)
  $('empty').hidden = list.length > 0
  renderCanvasHead()
  renderFocus()
}

// ---------------------------------------------------------------------------
// Arranging screens. Cards are never moved in the page (a moved webview reloads), so the
// arrangement is the CSS order of each card in the wrapping row.

/** Screen ids in the order they are drawn now. */
function drawnOrder(): string[] {
  return [...cards.entries()].sort((a, b) => Number(a[1].style.order) - Number(b[1].style.order)).map(([id]) => id)
}

/** Draws the cards in the saved arrangement; screens without a place go last, by size. */
function applyOrder(animate: boolean): void {
  const pos = new Map(state.order.map((id, i) => [id, i]))
  const natural = [...cards.keys()]
  const ids = natural
    .map((id, i) => ({ id, k: pos.get(id) ?? state.order.length + i }))
    .sort((a, b) => a.k - b.k)
    .map((x) => x.id)
  drawOrder(ids, animate)
}

/** Sets the drawn order; with animate, the cards that move slide to their new place. */
function drawOrder(ids: string[], animate: boolean, skip?: string): void {
  const before = animate ? new Map([...cards].map(([id, c]) => [id, c.getBoundingClientRect()])) : null
  ids.forEach((id, i) => {
    const c = cards.get(id)
    if (c) c.style.order = String(i)
  })
  if (!before) return
  for (const [id, c] of cards) {
    if (id === skip) continue
    const a = before.get(id)!
    const b = c.getBoundingClientRect()
    const dx = a.left - b.left
    const dy = a.top - b.top
    if (dx || dy) c.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 200, easing: 'cubic-bezier(.2,.8,.2,1)' })
  }
}

/** Saves the drawn order, keeping the places of screens that are hidden for now. */
function saveOrder(): void {
  const drawn = drawnOrder()
  state.order = [...drawn, ...state.order.filter((id) => !drawn.includes(id))]
  save()
  renderCanvasHead()
}

let dragId: string | null = null

grid.addEventListener('pointerdown', (e) => {
  const grip = (e.target as HTMLElement).closest<HTMLElement>('.grip')
  if (!grip || e.button !== 0 || state.compare.on) return
  e.preventDefault()
  const id = grip.dataset.grip!
  const card = cards.get(id)
  if (!card) return
  const start = drawnOrder()
  dragId = id
  card.classList.add('dragging')
  // A sheet over the window keeps the pointer events here, not in the screen pages under it.
  const sheet = document.createElement('div')
  sheet.className = 'drag-sheet'
  const ghost = document.createElement('div')
  ghost.className = 'drag-ghost'
  ghost.textContent = DEVICE_BY_ID.get(id)?.name ?? id
  document.body.append(sheet, ghost)
  sheet.setPointerCapture(e.pointerId)
  const scroller = $('canvas-scroll')
  const place = (x: number, y: number): void => {
    ghost.style.transform = `translate(${x + 14}px, ${y + 10}px)`
    // Before the first card (in reading order) that the pointer is above or to the left of.
    const others = drawnOrder().filter((k) => k !== id)
    let at = others.length
    for (let i = 0; i < others.length; i++) {
      const r = cards.get(others[i])!.getBoundingClientRect()
      if (y < r.top - 16 || (y <= r.bottom && x < r.left + r.width / 2)) {
        at = i
        break
      }
    }
    const next = [...others.slice(0, at), id, ...others.slice(at)]
    if (next.join() !== drawnOrder().join()) drawOrder(next, true, id)
    // Scroll the canvas when the pointer nears its top or bottom edge.
    const b = scroller.getBoundingClientRect()
    if (y < b.top + 48) scroller.scrollTop -= 14
    else if (y > b.bottom - 48) scroller.scrollTop += 14
  }
  place(e.clientX, e.clientY)
  const end = (keep: boolean): void => {
    sheet.remove()
    ghost.remove()
    card.classList.remove('dragging')
    dragId = null
    removeEventListener('keydown', onKey, true)
    if (keep) saveOrder()
    else drawOrder(start, true)
  }
  const onKey = (k: KeyboardEvent): void => {
    if (k.key === 'Escape') {
      k.stopPropagation()
      end(false)
    }
  }
  sheet.addEventListener('pointermove', (m) => place(m.clientX, m.clientY))
  sheet.addEventListener('pointerup', () => end(true), { once: true })
  sheet.addEventListener('pointercancel', () => end(false), { once: true })
  addEventListener('keydown', onKey, true)
})

// Keyboard: a focused grip moves its screen with the arrow keys.
grid.addEventListener('keydown', (e) => {
  const grip = (e.target as HTMLElement).closest<HTMLElement>('.grip')
  if (!grip || state.compare.on) return
  const step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : 0
  if (!step) return
  e.preventDefault()
  const order = drawnOrder()
  const i = order.indexOf(grip.dataset.grip!)
  const j = clamp(i + step, 0, order.length - 1)
  if (i === j) return
  ;[order[i], order[j]] = [order[j], order[i]]
  drawOrder(order, true)
  saveOrder()
})

function renderFocus(): void {
  const d = focusId ? DEVICE_BY_ID.get(focusId) : undefined
  backdrop.hidden = !d
  if (d) {
    const s = resolveScreen(d, optionsFor(d))
    $('focus-title').textContent = `${d.name} · ${s.width}×${s.height} · ${Math.round(focusZoom(d) * 100)}%`
  }
  renderFocusWarn()
}

function renderFocusWarn(): void {
  const src = focusId ? cards.get(focusId)?.querySelector<HTMLElement>('.overflow-warn') : null
  const el = $('focus-warn')
  el.hidden = !src || src.hidden
  if (src && !src.hidden) {
    el.innerHTML = src.innerHTML
    el.title = src.title
  }
}

function renderToolbar(): void {
  zoomInput.value = String(Math.round(state.zoom * 100))
  $('zoom-pct').textContent = `${Math.round(state.zoom * 100)}%`
  $('zoom-controls').classList.toggle('disabled', state.compare.on)
  zoomInput.disabled = state.compare.on
  const states = [...viewStates.values()]
  $<HTMLButtonElement>('btn-back').disabled = !states.some((v) => v.canGoBack)
  $<HTMLButtonElement>('btn-forward').disabled = !states.some((v) => v.canGoForward)
  const shownUrl = states.find((v) => v.url.startsWith('http'))?.url ?? state.url
  $('host').textContent = hostOf(shownUrl) ? `—  ${hostOf(shownUrl)}` : ''
  $('url-error').textContent = urlError
  $('shared-label').textContent = state.sharedLogin ? 'Shared login on' : 'Separate logins'
  $('shared-switch').setAttribute('aria-checked', String(state.sharedLogin))
  $('toggle-scroll').setAttribute('aria-checked', String(state.syncScroll))
  $('toggle-follow').setAttribute('aria-checked', String(state.followNav))
  $('toggle-compare').setAttribute('aria-checked', String(state.compare.on))
}

function sendSync(): void {
  api.setSync({ scroll: state.syncScroll, follow: state.followNav })
}

const BACKGROUNDS: { value: Background; label: string; css: string }[] = [
  { value: 'auto', label: 'Auto: contrast with the page', css: 'linear-gradient(90deg, #2a2c31 50%, #e4e5e7 50%)' },
  { value: 'dark', label: 'Dark', css: '#2a2c31' },
  { value: 'gray', label: 'Gray', css: '#868a92' },
  { value: 'light', label: 'Light', css: '#e4e5e7' }
]

function renderSwatches(): void {
  const el = document.getElementById('swatches')
  if (el) {
    setHtml(el, BACKGROUNDS.map(
      (b) => `<button class="swatch ${state.background === b.value ? 'on' : ''}" data-action="bg" data-value="${b.value}" title="${b.label}" aria-label="Background: ${b.label}"><span style="background:${b.css}"></span></button>`
    ).join(''))
  }
  applyBackground()
}

function applyBackground(): void {
  let color: string | null = null
  let tone: 'dark' | 'light' | null = null
  switch (state.background) {
    case 'dark':
      ;[color, tone] = ['#2a2c31', 'dark']
      break
    case 'gray':
      ;[color, tone] = ['#868a92', 'light']
      break
    case 'light':
      ;[color, tone] = ['#e4e5e7', 'light']
      break
    case 'auto':
      // Dark page → lighter canvas so the screen edges stay visible.
      if (autoLuminance !== null && autoLuminance < 0.3) [color, tone] = ['#8a909c', 'light']
      break
  }
  const canvas = $('canvas')
  canvas.style.setProperty('--canvas-bg', color ?? 'var(--bg-canvas)')
  canvas.dataset.tone = tone ?? ''
}

/** Shows or hides the device sidebar (⌃⌘S on a Mac, Ctrl+Shift+S elsewhere, as in Finder and Mail). */
function applySidebar(): void {
  document.querySelector('.body')!.classList.toggle('side-hidden', !state.sidebar)
  const b = $('side-toggle')
  const keys = isMac ? '⌃⌘S' : 'Ctrl+Shift+S'
  b.title = `${state.sidebar ? 'Hide' : 'Show'} sidebar (${keys})`
  b.setAttribute('aria-label', state.sidebar ? 'Hide sidebar' : 'Show sidebar')
  b.setAttribute('aria-pressed', String(!state.sidebar))
}
function toggleSidebar(): void {
  state.sidebar = !state.sidebar
  save()
  applySidebar()
}

function renderAll(): void {
  applySidebar()
  renderSidebar()
  renderCanvas()
  renderToolbar()
}

// ---------------------------------------------------------------------------
// Main-process sync

function syncScreens(): void {
  const requests: ScreenRequest[] = shownDevices().map((d) => ({ deviceId: d.id, options: { ...optionsFor(d) }, zoom: zoomFor(d) }))
  void api.syncScreens(requests)
}

function commit(opts: { sync?: boolean } = {}): void {
  save()
  renderAll()
  if (opts.sync !== false) syncScreens()
}

// ---------------------------------------------------------------------------
// Actions

/** Zoom changes come in fast while the slider is dragged: render once per frame with the latest value. */
let zoomFrame = 0
function setZoom(z: number): void {
  state.zoom = Math.round(clamp(z, ZOOM_MIN, ZOOM_MAX) * 100) / 100
  if (zoomFrame) return
  zoomFrame = requestAnimationFrame(() => {
    zoomFrame = 0
    // Zoom changes only the canvas and the toolbar, never the device list.
    save()
    renderCanvas()
    renderToolbar()
    syncScreens()
  })
}

function fitZoom(): void {
  const list = enabledDevices()
  if (!list.length) return
  const availH = scroller.clientHeight - CARD_CHROME_H - 20
  const availW = scroller.clientWidth - GRID_PAD_W - 16
  let z = ZOOM_MAX
  for (const d of list) {
    const s = resolveScreen(d, optionsFor(d))
    z = Math.min(z, availH / s.frameHeight, availW / s.frameWidth)
  }
  setZoom(z)
}

async function go(raw: string): Promise<void> {
  const url = normalizeUrl(raw)
  if (!url) {
    urlError = 'Enter a web address (http or https)'
    renderToolbar()
    return
  }
  urlError = ''
  state.url = url
  urlInput.value = url
  save()
  renderToolbar()
  try {
    await api.navigate(url)
  } catch (err) {
    urlError = err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : 'Could not open this address'
    renderToolbar()
  }
}

function setPopover(open: boolean): void {
  const pill = $('shared-pill')
  if (open) {
    const r = pill.getBoundingClientRect()
    popover.style.top = `${r.bottom + 6}px`
    popover.style.left = `${Math.max(8, r.right - 340)}px`
  }
  popover.hidden = !open
  pill.setAttribute('aria-expanded', String(open))
}

function setFocus(id: string | null): void {
  focusId = id
  commit()
}

app.addEventListener('click', (e) => {
  const target = (e.target as HTMLElement).closest<HTMLElement>('[data-action]')
  if (!target) {
    if (!popover.hidden && !(e.target as HTMLElement).closest('#shared-popover')) setPopover(false)
    if (focusId && e.target === backdrop) setFocus(null)
    return
  }
  const id = target.dataset.id ?? ''
  const device = DEVICE_BY_ID.get(id)
  switch (target.dataset.action) {
    case 'back':
      api.back()
      break
    case 'forward':
      api.forward()
      break
    case 'reload':
      api.reload()
      break
    case 'orient': {
      const o = target.dataset.value === 'landscape' ? 'landscape' : 'portrait'
      for (const d of DEVICES) if (canRotate(d)) optionsFor(d).orientation = o as Orientation
      commit()
      break
    }
    case 'zoom-in':
      setZoom(state.zoom + 0.05)
      break
    case 'zoom-out':
      setZoom(state.zoom - 0.05)
      break
    case 'fit':
      fitZoom()
      break
    case 'toggle-device':
      if (!device) break
      state.enabled = state.enabled.includes(id) ? state.enabled.filter((x) => x !== id) : [...state.enabled, id]
      commit()
      break
    case 'group-fold': {
      const kind = target.dataset.kind
      if (!kind) break
      state.openGroups = state.openGroups.includes(kind) ? state.openGroups.filter((k) => k !== kind) : [...state.openGroups, kind]
      save()
      renderSidebar()
      break
    }
    case 'group-all': {
      const kind = target.dataset.kind
      const ids = DEVICES.filter((d) => d.kind === kind).map((d) => d.id)
      const allOn = ids.every((x) => state.enabled.includes(x))
      state.enabled = allOn ? state.enabled.filter((x) => !ids.includes(x)) : [...new Set([...state.enabled, ...ids])]
      commit()
      break
    }
    case 'rotate':
      if (!device) break
      optionsFor(device).orientation = optionsFor(device).orientation === 'portrait' ? 'landscape' : 'portrait'
      commit()
      break
    case 'fold':
      if (!device) break
      optionsFor(device).open = !optionsFor(device).open
      commit()
      break
    case 'strip':
      if (!device) break
      {
        const on = optionsFor(device).strip === false
        for (const x of familyOf(device)) optionsFor(x).strip = on
      }
      commit()
      break
    case 'markers':
      if (!device) break
      {
        const on = optionsFor(device).markers === false
        for (const x of familyOf(device)) optionsFor(x).markers = on
      }
      commit()
      break
    case 'segments':
      if (!device) break
      optionsFor(device).segments = !optionsFor(device).segments
      commit()
      break
    case 'focus':
      setFocus(focusId === id ? null : id)
      break
    case 'unfocus':
      setFocus(null)
      break
    case 'size':
      if (infoOpen.has(id)) infoOpen.delete(id)
      else infoOpen.add(id)
      commit({ sync: false })
      break
    case 'toggle-compare':
      state.compare.on = !state.compare.on
      focusId = null
      commit()
      break
    case 'reset-order':
      state.order = []
      save()
      applyOrder(true)
      renderCanvasHead()
      break
    case 'compare-on':
      state.compare.on = true
      focusId = null
      commit()
      break
    case 'compare-off':
      state.compare.on = false
      focusId = null
      commit()
      break
    case 'compare-scale':
      state.compare.scale = target.dataset.value === 'css' ? 'css' : 'real'
      commit()
      break
    case 'bg':
      state.background = (target.dataset.value as Background) ?? 'auto'
      save()
      renderSwatches()
      if (state.background === 'auto') void refreshAutoBackground()
      break
    case 'toggle-sidebar':
      toggleSidebar()
      break
    case 'toggle-scroll':
      state.syncScroll = !state.syncScroll
      save()
      renderToolbar()
      sendSync()
      break
    case 'toggle-follow':
      state.followNav = !state.followNav
      save()
      renderToolbar()
      sendSync()
      break
    case 'shared-pill':
      setPopover(Boolean(popover.hidden))
      break
    case 'shared-switch':
      state.sharedLogin = !state.sharedLogin
      commit()
      break
    case 'clear-logins':
      if (confirm('Sign out everywhere? This deletes cookies and saved site data for every screen in ViewTuned. Pages will reload.')) {
        void api.clearLogins()
        setPopover(false)
      }
      break
  }
})

app.addEventListener('change', (e) => {
  const el = e.target as HTMLElement
  if (!(el instanceof HTMLSelectElement)) return
  switch (el.dataset.action) {
    case 'scale': {
      const d = DEVICE_BY_ID.get(el.dataset.id ?? '')
      if (d) {
        optionsFor(d).scale = effectiveScale(d, Number(el.value))
        commit()
      }
      break
    }
    case 'pose': {
      const d = DEVICE_BY_ID.get(el.dataset.id ?? '')
      if (d && posesFor(d).some((x) => x.id === el.value)) {
        const o = optionsFor(d)
        o.pose = el.value as Pose
        o.open = o.pose !== 'closed' && o.pose !== 'tent'
        commit()
      }
      break
    }
    case 'browser': {
      const d = DEVICE_BY_ID.get(el.dataset.id ?? '')
      if (d && IOS_BROWSERS.some((b) => b.id === el.value)) {
        for (const x of familyOf(d)) optionsFor(x).browser = el.value as IosBrowser
        commit()
      }
      break
    }
    case 'compare-a':
    case 'compare-b':
      if (DEVICE_BY_ID.has(el.value)) {
        if (el.dataset.action === 'compare-a') state.compare.a = el.value
        else state.compare.b = el.value
        commit()
      }
      break
  }
})

$('url-form').addEventListener('submit', (e) => {
  e.preventDefault()
  void go(urlInput.value)
})
urlInput.addEventListener('input', () => {
  if (urlError) {
    urlError = ''
    renderToolbar()
  }
})
zoomInput.addEventListener('input', () => setZoom(Number(zoomInput.value) / 100))
// A hairline under the filter once the list has scrolled beneath it.
const sideScroll = document.querySelector<HTMLElement>('.sidebar .scroll')!
sideScroll.addEventListener('scroll', () => sideScroll.classList.toggle('scrolled', sideScroll.scrollTop > 2), { passive: true })
$<HTMLInputElement>('filter').addEventListener('input', (e) => {
  filter = (e.target as HTMLInputElement).value
  renderSidebar()
})

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!popover.hidden) setPopover(false)
    else if (focusId) setFocus(null)
  }
  if (e.key.toLowerCase() === 's' && (isMac ? e.metaKey && e.ctrlKey : e.ctrlKey && e.shiftKey) && !e.altKey) {
    e.preventDefault()
    toggleSidebar()
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'l') {
    e.preventDefault()
    urlInput.focus()
    urlInput.select()
  }
})

// Compare and focus sizes follow the window size.
let resizeFrame = 0
window.addEventListener('resize', () => {
  if (resizeFrame || (!state.compare.on && !focusId)) return
  resizeFrame = requestAnimationFrame(() => {
    resizeFrame = 0
    commit()
  })
})

// ---------------------------------------------------------------------------
// Page state from the device screens

let sampleTimer = 0
async function refreshAutoBackground(): Promise<void> {
  autoLuminance = await api.sampleBackground()
  applyBackground()
}

/** Warns that the page is wider than the screen, which pushes fixed bars out of view. */
function renderOverflow(card: HTMLElement, vs: ViewState | undefined): void {
  const el = card.querySelector<HTMLElement>('.overflow-warn')!
  const o = vs?.overflow
  el.hidden = !o
  if (!o) return
  setHtml(el, `${icon('alert', 11)}<span>Page is ${o.pageWidth} px wide on a ${o.screenWidth} px screen${o.culprit ? ` · too wide: <code>${esc(o.culprit)}</code>` : ''}</span>`)
  el.title = `The page is wider than the screen, so the browser lays it out ${o.pageWidth - o.screenWidth} px wider than you can see. ` +
    `Fixed headers and bottom bars attach to that wider (and taller) area, so they get cut off at the top or bottom as you scroll. ` +
    `A real phone does the same. Fix it in the site: ${o.culprit || 'the element that sticks out'} should fit within ${o.screenWidth} px (for example min-width: 0, flex-wrap, or overflow: hidden).`
}

api.onViewState((vs) => {
  if (!cards.has(vs.deviceId)) return
  viewStates.set(vs.deviceId, vs)
  const card = cards.get(vs.deviceId)!
  card.querySelector('.status')?.classList.toggle('loading', vs.loading)
  const err = card.querySelector<HTMLElement>('.error')!
  err.hidden = !vs.error
  err.textContent = vs.error ?? ''
  renderOverflow(card, vs)
  if (vs.deviceId === focusId) renderFocusWarn()
  renderToolbar()
  if (!vs.loading && state.background === 'auto') {
    clearTimeout(sampleTimer)
    sampleTimer = window.setTimeout(() => void refreshAutoBackground(), 600)
  }
})

// Auto refresh all: the screens followed one of them, so show where they went.
api.onUrlFollowed((url) => {
  // Leave the field alone only while the user is typing a different address into it.
  const typing = document.activeElement === urlInput && urlInput.value !== state.url
  state.url = url
  if (!typing) urlInput.value = url
  save()
  renderToolbar()
})

// ---------------------------------------------------------------------------
// Start

urlInput.value = state.url
renderAll()
sendSync()
syncScreens()
void (async () => {
  if (state.url) await go(state.url)
  else urlInput.focus()
})()

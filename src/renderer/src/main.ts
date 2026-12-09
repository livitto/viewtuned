import './style.css'
import { DEVICES, DEVICE_BY_ID, GROUPS, type Device, type Platform } from '../../shared/devices'
import { canRotate, defaultOptions, effectiveScale, resolveScreen, type DeviceOptions, type Orientation } from '../../shared/screen'
import type { ViewRequest, ViewState } from '../../shared/ipc'
import { icon } from './icons'

const api = window.viewtuned

// ---------------------------------------------------------------------------
// State

type Background = 'auto' | 'dark' | 'gray' | 'light'

interface UiState {
  url: string
  zoom: number
  enabled: string[]
  options: Record<string, DeviceOptions>
  background: Background
  sharedLogin: boolean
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
    sharedLogin: true
  }
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null') as Partial<UiState> | null
    if (!raw) return fallback
    return {
      url: typeof raw.url === 'string' ? raw.url : '',
      zoom: typeof raw.zoom === 'number' ? clamp(raw.zoom, ZOOM_MIN, ZOOM_MAX) : fallback.zoom,
      enabled: Array.isArray(raw.enabled) ? raw.enabled.filter((id) => DEVICE_BY_ID.has(id)) : fallback.enabled,
      options: raw.options && typeof raw.options === 'object' ? raw.options : {},
      background: ['auto', 'dark', 'gray', 'light'].includes(raw.background as string) ? (raw.background as Background) : 'auto',
      sharedLogin: raw.sharedLogin !== false
    }
  } catch {
    return fallback
  }
}

const state = loadState()
const viewStates = new Map<string, ViewState>()
let filter = ''
let urlError = ''
let autoLuminance: number | null = null

function save(): void {
  localStorage.setItem(STORE_KEY, JSON.stringify(state))
}

function optionsFor(d: Device): DeviceOptions {
  const o = (state.options[d.id] ??= defaultOptions(d))
  o.scale = effectiveScale(d, o.scale)
  return o
}

function enabledDevices(): Device[] {
  const on = new Set(state.enabled)
  return DEVICES.filter((d) => on.has(d.id))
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

app.innerHTML = `
  <header class="titlebar ${isMac ? 'mac' : ''}">
    <div></div>
    <div class="title"><span class="logo">VT</span><b>ViewTuned</b><span class="host" id="host"></span></div>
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
      <button data-action="orient" data-value="portrait" id="orient-portrait">${icon('phone', 14)}Portrait</button>
      <button data-action="orient" data-value="landscape" id="orient-landscape">${icon('rotate', 14)}Landscape</button>
    </div>
    <div class="divider"></div>
    <div class="zoom">
      <button class="icon-btn sm" data-action="zoom-out" title="Zoom out">${icon('minus', 14)}</button>
      <input type="range" id="zoom" min="${ZOOM_MIN * 100}" max="${ZOOM_MAX * 100}" step="1" aria-label="Canvas zoom" />
      <button class="icon-btn sm" data-action="zoom-in" title="Zoom in">${icon('plus', 14)}</button>
      <span class="pct" id="zoom-pct"></span>
      <button class="btn" data-action="fit" title="Fit the tallest screen in the window">Fit</button>
    </div>
  </div>
  <div class="body">
    <aside class="sidebar">
      <div class="scroll">
        <label class="filter">${icon('search', 14)}<input id="filter" placeholder="Filter devices" aria-label="Filter devices" /></label>
        <div id="groups"></div>
      </div>
      <div class="side-foot">
        <div class="live"><span class="dot"></span><span id="live-count"></span></div>
        <p>Hidden devices are unloaded to save memory. ${'All screens share one login when Shared login is on.'}</p>
      </div>
    </aside>
    <main class="canvas" id="canvas">
      <div class="canvas-head">
        <span class="grow" id="canvas-summary"></span>
        <span>Sizes in CSS px</span>
        <span>Background</span>
        <div class="swatches" id="swatches"></div>
      </div>
      <div class="canvas-scroll" id="canvas-scroll"><div class="grid" id="grid"></div></div>
    </main>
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

// ---------------------------------------------------------------------------
// Rendering

function renderSidebar(): void {
  const on = new Set(state.enabled)
  const q = filter.toLowerCase()
  const groupIcon = { phone: 'phone', tablet: 'tablet', foldable: 'fold', laptop: 'laptop', desktop: 'monitor' } as const
  $('groups').innerHTML = GROUPS.map((g) => {
    const all = DEVICES.filter((d) => d.kind === g.kind)
    const shown = all.filter((d) => !q || `${d.name} ${d.brand} ${d.width} ${d.height}`.toLowerCase().includes(q))
    if (!shown.length) return ''
    const onCount = all.filter((d) => on.has(d.id)).length
    const rows = shown
      .map((d) => {
        const size = d.inner ? '2 screens' : `${d.width}×${d.height}`
        const tip = [d.note, d.verified === false ? 'Sizes not yet checked on a real device' : ''].filter(Boolean).join(' · ')
        return `<button class="row ${on.has(d.id) ? 'on' : ''}" data-action="toggle-device" data-id="${d.id}" aria-pressed="${on.has(d.id)}" ${tip ? `title="${esc(tip)}"` : ''}>
          <span class="box">${on.has(d.id) ? icon('check', 12) : ''}</span>
          <span class="n">${esc(d.name)}</span>
          ${d.verified === false ? '<span class="unverified" aria-label="Sizes not yet verified"></span>' : ''}
          <span class="s">${size}</span>
        </button>`
      })
      .join('')
    return `<div class="group-head">${icon(groupIcon[g.kind], 14)}<span class="name">${g.label}</span>
        <span class="count">${onCount}/${all.length}</span>
        <button class="link" data-action="group-all" data-kind="${g.kind}">${onCount === all.length ? 'None' : 'All'}</button></div>${rows}`
  }).join('')
  $('live-count').textContent = `${state.enabled.length} live screen${state.enabled.length === 1 ? '' : 's'}`
}

function bezelPad(d: Device): number {
  return d.kind === 'laptop' || d.kind === 'desktop' ? 3 : 4
}

function cardHtml(d: Device): string {
  const o = optionsFor(d)
  const s = resolveScreen(d, o)
  const z = state.zoom
  const w = Math.round(s.width * z)
  const h = Math.round(s.height * z)
  const pad = bezelPad(d)
  const vs = viewStates.get(d.id)
  const bezelKind = d.kind === 'foldable' ? 'phone' : d.kind
  const scaleText = d.scaling ? ` · ${Math.round(o.scale * 100)}%` : ''
  const meta = `${s.width}×${s.height} · @${fmt(s.dpr)}x · ${OS_LABEL[d.platform]}${scaleText}`
  const controls: string[] = []
  if (d.kind === 'foldable') {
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
  if (canRotate(d)) {
    controls.push(`<button class="icon-btn sm ${s.landscape ? 'active' : ''}" data-action="rotate" data-id="${d.id}" title="Rotate">${icon('rotate', 13)}</button>`)
  }
  const crease = s.creaseAt
    ? `<span class="crease ${s.creaseAt.orientation} top"></span><span class="crease ${s.creaseAt.orientation} bottom"></span>`
    : ''
  const radius = d.kind === 'laptop' || d.kind === 'desktop' ? 3 : Math.max(4, Math.round((d.kind === 'tablet' ? 18 : 38) * z))
  const stand =
    d.kind === 'desktop'
      ? '<div class="stand-neck"></div><div class="stand-base"></div>'
      : d.kind === 'laptop'
        ? `<div class="laptop-base" style="width:${w + pad * 2 + 40}px"></div>`
        : ''
  return `<div class="card" data-id="${d.id}">
    <div class="card-head" style="width:${Math.max(150, w + pad * 2)}px">
      <div class="label"><div class="name" title="${esc(d.name)}">${esc(d.name)}</div><div class="meta" title="${esc(meta)}">${esc(meta)}</div></div>
      ${controls.join('')}
    </div>
    <div class="status ${vs?.loading ? 'loading' : ''}"></div>
    ${vs?.error ? `<div class="error">${esc(vs.error)}</div>` : ''}
    <div class="bezel ${bezelKind}" style="border-radius:${radius + pad}px">
      <div class="screen" data-screen="${d.id}" style="width:${w}px;height:${h}px;border-radius:${radius}px"></div>
      ${crease}
    </div>
    ${stand}
  </div>`
}

function renderCanvas(): void {
  const list = enabledDevices()
  grid.innerHTML = list.length
    ? list.map(cardHtml).join('')
    : '<div class="empty">Pick devices on the left to see your site on them.</div>'
  const orientations = new Set(list.filter(canRotate).map((d) => optionsFor(d).orientation))
  const label = orientations.size === 1 ? ([...orientations][0] === 'portrait' ? 'Portrait' : 'Landscape') : orientations.size ? 'Mixed' : 'Portrait'
  $('canvas-summary').textContent = `${list.length} screen${list.length === 1 ? '' : 's'} · ${label} · ${Math.round(state.zoom * 100)}%`
  $('orient-portrait').classList.toggle('on', label === 'Portrait')
  $('orient-landscape').classList.toggle('on', label === 'Landscape')
  scheduleLayout()
}

function renderToolbar(): void {
  zoomInput.value = String(Math.round(state.zoom * 100))
  $('zoom-pct').textContent = `${Math.round(state.zoom * 100)}%`
  const states = [...viewStates.values()].filter((v) => state.enabled.includes(v.deviceId))
  $<HTMLButtonElement>('btn-back').disabled = !states.some((v) => v.canGoBack)
  $<HTMLButtonElement>('btn-forward').disabled = !states.some((v) => v.canGoForward)
  const shownUrl = states.find((v) => v.url.startsWith('http'))?.url ?? state.url
  $('host').textContent = hostOf(shownUrl) ? `—  ${hostOf(shownUrl)}` : ''
  $('url-error').textContent = urlError
  $('shared-label').textContent = state.sharedLogin ? 'Shared login on' : 'Separate logins'
  $('shared-switch').setAttribute('aria-checked', String(state.sharedLogin))
  renderSwatches()
}

const BACKGROUNDS: { value: Background; label: string; css: string }[] = [
  { value: 'auto', label: 'Auto: contrast with the page', css: 'linear-gradient(90deg, #0b0c0f 50%, #f4f5f7 50%)' },
  { value: 'dark', label: 'Dark', css: '#0b0c0f' },
  { value: 'gray', label: 'Gray', css: '#7a808b' },
  { value: 'light', label: 'Light', css: '#f4f5f7' }
]

function renderSwatches(): void {
  $('swatches').innerHTML = BACKGROUNDS.map(
    (b) => `<button class="swatch ${state.background === b.value ? 'on' : ''}" data-action="bg" data-value="${b.value}" title="${b.label}" aria-label="Background: ${b.label}"><span style="background:${b.css}"></span></button>`
  ).join('')
  applyBackground()
}

function applyBackground(): void {
  let color: string | null = null
  let tone: 'dark' | 'light' | null = null
  switch (state.background) {
    case 'dark':
      ;[color, tone] = ['#0b0c0f', 'dark']
      break
    case 'gray':
      ;[color, tone] = ['#7a808b', 'light']
      break
    case 'light':
      ;[color, tone] = ['#f4f5f7', 'light']
      break
    case 'auto':
      // Dark page → lighter canvas so the screen edges stay visible.
      if (autoLuminance !== null && autoLuminance < 0.3) [color, tone] = ['#8a909c', 'light']
      break
  }
  const canvas = $('canvas')
  canvas.style.setProperty('--canvas-bg', color ?? 'var(--bg-canvas)')
  if (tone === 'light') {
    canvas.style.setProperty('--text', '#14171d')
    canvas.style.setProperty('--muted', '#3c414b')
  } else if (tone === 'dark') {
    canvas.style.setProperty('--text', '#e8eaf0')
    canvas.style.setProperty('--muted', '#8a909c')
  } else {
    canvas.style.removeProperty('--text')
    canvas.style.removeProperty('--muted')
  }
}

function renderAll(): void {
  renderSidebar()
  renderCanvas()
  renderToolbar()
}

// ---------------------------------------------------------------------------
// Main-process sync and layout

let syncing = false
let syncAgain = false

async function syncViews(): Promise<void> {
  if (syncing) {
    syncAgain = true
    return
  }
  syncing = true
  try {
    const requests: ViewRequest[] = enabledDevices().map((d) => ({ deviceId: d.id, options: { ...optionsFor(d) } }))
    await api.syncViews(requests, state.zoom)
  } finally {
    syncing = false
  }
  scheduleLayout()
  if (syncAgain) {
    syncAgain = false
    void syncViews()
  }
}

let layoutFrame = 0
function scheduleLayout(): void {
  if (layoutFrame) return
  layoutFrame = requestAnimationFrame(() => {
    layoutFrame = 0
    const r = scroller.getBoundingClientRect()
    const canvas = { x: r.left + scroller.clientLeft, y: r.top + scroller.clientTop, width: scroller.clientWidth, height: scroller.clientHeight }
    const views = [...grid.querySelectorAll<HTMLElement>('[data-screen]')].map((el) => {
      const b = el.getBoundingClientRect()
      return {
        deviceId: el.dataset.screen!,
        rect: { x: b.left - canvas.x, y: b.top - canvas.y, width: b.width, height: b.height },
        radius: parseFloat(el.style.borderRadius) || 0
      }
    })
    api.layout({ canvas, views, zoom: state.zoom })
  })
}

function commit(opts: { sync?: boolean } = {}): void {
  save()
  renderAll()
  if (opts.sync !== false) void syncViews()
}

// ---------------------------------------------------------------------------
// Actions

function setZoom(z: number): void {
  state.zoom = Math.round(clamp(z, ZOOM_MIN, ZOOM_MAX) * 100) / 100
  commit()
}

function fitZoom(): void {
  const list = enabledDevices()
  if (!list.length) return
  const availH = scroller.clientHeight - 110
  const availW = scroller.clientWidth - 80
  let z = ZOOM_MAX
  for (const d of list) {
    const s = resolveScreen(d, optionsFor(d))
    z = Math.min(z, availH / s.height, availW / s.width)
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
  // Device screens are native views drawn above the page, so hide them while the popover is open.
  api.setOverlayHidden(open)
}

app.addEventListener('click', (e) => {
  const target = (e.target as HTMLElement).closest<HTMLElement>('[data-action]')
  if (!target) {
    if (!popover.hidden && !(e.target as HTMLElement).closest('#shared-popover')) setPopover(false)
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
    case 'segments':
      if (!device) break
      optionsFor(device).segments = !optionsFor(device).segments
      commit()
      break
    case 'bg':
      state.background = (target.dataset.value as Background) ?? 'auto'
      save()
      renderToolbar()
      if (state.background === 'auto') void refreshAutoBackground()
      break
    case 'shared-pill':
      setPopover(Boolean(popover.hidden))
      break
    case 'shared-switch':
      state.sharedLogin = !state.sharedLogin
      save()
      renderToolbar()
      void api.setSharedLogin(state.sharedLogin).then(scheduleLayout)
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
  if (el instanceof HTMLSelectElement && el.dataset.action === 'scale') {
    const d = DEVICE_BY_ID.get(el.dataset.id ?? '')
    if (d) {
      optionsFor(d).scale = effectiveScale(d, Number(el.value))
      commit()
    }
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
$<HTMLInputElement>('filter').addEventListener('input', (e) => {
  filter = (e.target as HTMLInputElement).value
  renderSidebar()
})

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !popover.hidden) setPopover(false)
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'l') {
    e.preventDefault()
    urlInput.focus()
    urlInput.select()
  }
})

scroller.addEventListener('scroll', scheduleLayout, { passive: true })
window.addEventListener('resize', scheduleLayout)
new ResizeObserver(scheduleLayout).observe(scroller)
new ResizeObserver(scheduleLayout).observe(grid)

// ---------------------------------------------------------------------------
// Page state from the device screens

let sampleTimer = 0
async function refreshAutoBackground(): Promise<void> {
  autoLuminance = await api.sampleBackground()
  applyBackground()
}

api.onViewState((vs) => {
  viewStates.set(vs.deviceId, vs)
  const card = grid.querySelector<HTMLElement>(`.card[data-id="${CSS.escape(vs.deviceId)}"]`)
  if (card) {
    card.querySelector('.status')?.classList.toggle('loading', vs.loading)
    const existing = card.querySelector('.error')
    if (vs.error && !existing) {
      card.querySelector('.status')?.insertAdjacentHTML('afterend', `<div class="error">${esc(vs.error)}</div>`)
      scheduleLayout()
    } else if (!vs.error && existing) {
      existing.remove()
      scheduleLayout()
    } else if (vs.error && existing) existing.textContent = vs.error
  }
  renderToolbar()
  if (!vs.loading && state.background === 'auto') {
    clearTimeout(sampleTimer)
    sampleTimer = window.setTimeout(() => void refreshAutoBackground(), 600)
  }
})

// ---------------------------------------------------------------------------
// Start

urlInput.value = state.url
renderAll()
void (async () => {
  await api.setSharedLogin(state.sharedLogin)
  await syncViews()
  if (state.url) await go(state.url)
  else urlInput.focus()
})()

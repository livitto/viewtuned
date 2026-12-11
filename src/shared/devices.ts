import { posesFor, type Pose, type PoseFamily } from './screen'
/**
 * ViewTuned device catalog.
 *
 * Edit this file to add, remove or change devices. Every size is in CSS pixels
 * (what the browser reports as window.innerWidth/innerHeight in portrait),
 * not the panel's physical pixels. Physical pixels = CSS size × dpr.
 *
 * - `width`/`height`: the screen in its natural orientation.
 * - `inner`: foldables only. The unfolded screen in its natural orientation
 *   (the iPhone Duo opens wider than tall, the Galaxy Z Fold opens taller than wide).
 * - `scaling`: desktops only. `width`/`height` are then the panel's native
 *   resolution, and the page sees width / scale (e.g. 4K at 150% = 2560×1440).
 * - `verified: false` marks values that come from third-party viewport tables
 *   and still need checking on a real device.
 * - `inches`: the screen diagonal, used for physical sizes and "real size" comparison.
 * - `defaultOn: true` devices are shown on first launch.
 */

export type DeviceKind = 'phone' | 'tablet' | 'foldable' | 'laptop' | 'desktop'
export type Platform = 'ios' | 'ipados' | 'android' | 'macos' | 'windows'

/**
 * Foldables with poses; each pose is its own screen on the canvas.
 * - `duo` (iPhone Duo): the browser and system controls move to a strip on the trailing (right)
 *   edge in most poses, so the page gets less than the full screen. Values are estimates from
 *   Apple's iPhone Duo guidance; verify on a real device.
 * - `book` (Galaxy Z Fold): cover screen, open, book, flex.
 * - `flip` (Razr, Galaxy Z Flip): cover screen, open, flex. The fold runs across the inner screen.
 */
export interface PoseChrome {
  family: PoseFamily
  /** Duo: width of the side strip (status bar, vertical Dynamic Island, browser controls), in CSS px. */
  strip?: number
  /** Duo, open tall (the only pose with horizontal bars): status bar and browser toolbar heights. */
  topBar?: number
  bottomBar?: number
}

export interface InnerScreen {
  width: number
  height: number
  dpr: number
  /** Diagonal of the unfolded screen, in inches. */
  inches: number
  /** Direction of the fold line in the natural orientation. */
  hinge: 'vertical' | 'horizontal'
  /** Whether the browser on this device can report the fold to the page (CSS viewport segments). */
  segments: boolean
}

export interface Device {
  id: string
  name: string
  brand: string
  kind: DeviceKind
  year?: number
  platform: Platform
  width: number
  height: number
  dpr: number
  /** Screen diagonal in inches. Generic laptops and monitors use a typical size for their resolution. */
  inches: number
  /** Emulate a mobile browser: honours <meta name="viewport">, mobile scrollbars, etc. */
  mobile: boolean
  touch: boolean
  inner?: InnerScreen
  /** Supports the Pose menu (closed, tent, open wide, book, open tall, laptop). */
  poses?: PoseChrome
  /** A pose screen: the device it is a pose of, and its fixed pose. */
  parentId?: string
  fixedPose?: Pose
  scaling?: number[]
  defaultScale?: number
  defaultOn?: boolean
  verified?: boolean
  note?: string
}

export const GROUPS: { kind: DeviceKind; label: string }[] = [
  { kind: 'phone', label: 'Phones' },
  { kind: 'tablet', label: 'Tablets' },
  { kind: 'foldable', label: 'Foldables' },
  { kind: 'laptop', label: 'Laptops' },
  { kind: 'desktop', label: 'Desktops & monitors' }
]

export const DEVICES: Device[] = [
  // ---- Phones: Apple
  { id: 'iphone-se', name: 'iPhone SE', brand: 'Apple', kind: 'phone', year: 2022, platform: 'ios', width: 375, height: 667, dpr: 2, inches: 4.7, mobile: true, touch: true, defaultOn: true },
  { id: 'iphone-13', name: 'iPhone 13', brand: 'Apple', kind: 'phone', year: 2021, platform: 'ios', width: 390, height: 844, dpr: 3, inches: 6.1, mobile: true, touch: true, note: 'Same size: iPhone 12, 14, 16e, 17e' },
  { id: 'iphone-16', name: 'iPhone 16', brand: 'Apple', kind: 'phone', year: 2024, platform: 'ios', width: 393, height: 852, dpr: 3, inches: 6.1, mobile: true, touch: true, defaultOn: true, note: 'Same size: iPhone 14 Pro, 15, 15 Pro' },
  { id: 'iphone-17', name: 'iPhone 17', brand: 'Apple', kind: 'phone', year: 2025, platform: 'ios', width: 402, height: 874, dpr: 3, inches: 6.3, mobile: true, touch: true },
  { id: 'iphone-air', name: 'iPhone Air', brand: 'Apple', kind: 'phone', year: 2025, platform: 'ios', width: 420, height: 912, dpr: 3, inches: 6.5, mobile: true, touch: true },
  { id: 'iphone-18-pro', name: 'iPhone 18 Pro', brand: 'Apple', kind: 'phone', year: 2026, platform: 'ios', width: 402, height: 874, dpr: 3, inches: 6.3, mobile: true, touch: true },
  { id: 'iphone-18-pro-max', name: 'iPhone 18 Pro Max', brand: 'Apple', kind: 'phone', year: 2026, platform: 'ios', width: 440, height: 956, dpr: 3, inches: 6.9, mobile: true, touch: true, defaultOn: true, note: 'Same size: iPhone 16 Pro Max, 17 Pro Max' },
  // ---- Phones: Android
  { id: 'galaxy-s25', name: 'Galaxy S25', brand: 'Samsung', kind: 'phone', year: 2025, platform: 'android', width: 360, height: 780, dpr: 3, inches: 6.2, mobile: true, touch: true, defaultOn: true },
  { id: 'galaxy-s26-ultra', name: 'Galaxy S26 Ultra', brand: 'Samsung', kind: 'phone', year: 2026, platform: 'android', width: 412, height: 891, dpr: 3.5, inches: 6.9, mobile: true, touch: true, verified: false },
  { id: 'pixel-9', name: 'Pixel 9', brand: 'Google', kind: 'phone', year: 2024, platform: 'android', width: 412, height: 924, dpr: 2.625, inches: 6.3, mobile: true, touch: true },
  { id: 'pixel-10', name: 'Pixel 10', brand: 'Google', kind: 'phone', year: 2025, platform: 'android', width: 412, height: 924, dpr: 2.625, inches: 6.3, mobile: true, touch: true, defaultOn: true, verified: false },

  // ---- Tablets (iPadOS Safari sends a Mac user agent by default)
  { id: 'ipad-mini', name: 'iPad mini', brand: 'Apple', kind: 'tablet', year: 2024, platform: 'ipados', width: 744, height: 1133, dpr: 2, inches: 8.3, mobile: true, touch: true, defaultOn: true },
  { id: 'ipad-11', name: 'iPad 11"', brand: 'Apple', kind: 'tablet', year: 2025, platform: 'ipados', width: 820, height: 1180, dpr: 2, inches: 11, mobile: true, touch: true, note: 'Same size: iPad 10th gen, iPad Air 11"' },
  { id: 'ipad-pro-11', name: 'iPad Pro 11"', brand: 'Apple', kind: 'tablet', year: 2024, platform: 'ipados', width: 834, height: 1210, dpr: 2, inches: 11.1, mobile: true, touch: true, defaultOn: true },
  { id: 'ipad-air-13', name: 'iPad Air 13"', brand: 'Apple', kind: 'tablet', year: 2025, platform: 'ipados', width: 1024, height: 1366, dpr: 2, inches: 12.9, mobile: true, touch: true },
  { id: 'ipad-pro-13', name: 'iPad Pro 13"', brand: 'Apple', kind: 'tablet', year: 2024, platform: 'ipados', width: 1032, height: 1376, dpr: 2, inches: 13, mobile: true, touch: true },
  { id: 'galaxy-tab-s9', name: 'Galaxy Tab S9', brand: 'Samsung', kind: 'tablet', year: 2023, platform: 'android', width: 800, height: 1280, dpr: 2, inches: 11, mobile: true, touch: true },

  // ---- Foldables
  {
    id: 'galaxy-z-fold-5', name: 'Galaxy Z Fold 5', brand: 'Samsung', kind: 'foldable', year: 2023, platform: 'android',
    width: 344, height: 882, dpr: 3, inches: 6.2, mobile: true, touch: true, defaultOn: true,
    inner: { width: 882, height: 1104, dpr: 2.625, inches: 7.6, hinge: 'vertical', segments: true },
    poses: { family: 'book' },
    verified: false, note: 'Chrome DevTools preset sizes'
  },
  {
    id: 'galaxy-z-flip-7', name: 'Galaxy Z Flip 7', brand: 'Samsung', kind: 'foldable', year: 2025, platform: 'android',
    width: 361, height: 399, dpr: 2.625, inches: 4.1, mobile: true, touch: true,
    inner: { width: 412, height: 960, dpr: 2.625, inches: 6.9, hinge: 'horizontal', segments: true },
    poses: { family: 'flip' },
    verified: false, note: 'Panel pixels ÷ 2.625 (cover 948×1048, inner 1080×2520). Check on a real device.'
  },
  {
    id: 'razr-2025', name: 'Motorola Razr (2025)', brand: 'Motorola', kind: 'foldable', year: 2025, platform: 'android',
    width: 406, height: 406, dpr: 2.625, inches: 3.6, mobile: true, touch: true,
    inner: { width: 412, height: 1006, dpr: 2.625, inches: 6.9, hinge: 'horizontal', segments: true },
    poses: { family: 'flip' },
    verified: false, note: 'Panel pixels ÷ 2.625 (cover 1066×1066, inner 1080×2640). Check on a real device.'
  },
  {
    id: 'iphone-duo', name: 'iPhone Duo', brand: 'Apple', kind: 'foldable', year: 2026, platform: 'ios',
    width: 466, height: 678, dpr: 3, inches: 5.4, mobile: true, touch: true,
    inner: { width: 951, height: 669, dpr: 3, inches: 7.6, hinge: 'vertical', segments: false },
    poses: { family: 'duo', strip: 84, topBar: 24, bottomBar: 67 },
    verified: false, note: 'Screen size in points. The browser’s side strip makes pages narrower (about 382 px closed). Strip and bar sizes are estimates.'
  },

  // ---- Laptops
  { id: 'macbook-air-13', name: 'MacBook Air 13"', brand: 'Apple', kind: 'laptop', year: 2024, platform: 'macos', width: 1470, height: 956, dpr: 2, inches: 13.6, mobile: false, touch: false },
  { id: 'macbook-air-15', name: 'MacBook Air 15"', brand: 'Apple', kind: 'laptop', year: 2025, platform: 'macos', width: 1710, height: 1112, dpr: 2, inches: 15.3, mobile: false, touch: false },
  { id: 'macbook-pro-14', name: 'MacBook Pro 14"', brand: 'Apple', kind: 'laptop', year: 2024, platform: 'macos', width: 1512, height: 982, dpr: 2, inches: 14.2, mobile: false, touch: false },
  { id: 'macbook-pro-16', name: 'MacBook Pro 16"', brand: 'Apple', kind: 'laptop', year: 2024, platform: 'macos', width: 1728, height: 1117, dpr: 2, inches: 16.2, mobile: false, touch: false },
  { id: 'laptop-1280', name: 'Laptop 1280', brand: 'Generic', kind: 'laptop', platform: 'windows', width: 1280, height: 800, dpr: 1, inches: 13.3, mobile: false, touch: false },
  { id: 'laptop-hd', name: 'Laptop HD', brand: 'Generic', kind: 'laptop', platform: 'windows', width: 1366, height: 768, dpr: 1, inches: 15.6, mobile: false, touch: false },
  { id: 'laptop-fhd-125', name: 'Windows laptop FHD', brand: 'Generic', kind: 'laptop', platform: 'windows', width: 1920, height: 1080, dpr: 1, inches: 15.6, mobile: false, touch: false, scaling: [1, 1.25, 1.5], defaultScale: 1.25 },

  // ---- Desktops & monitors (width/height = native panel pixels; page sees width / scale)
  // Apple displays at their default scaled size ("looks like"), so width × dpr is the panel.
  { id: 'imac-24', name: 'iMac 24"', brand: 'Apple', kind: 'desktop', year: 2024, platform: 'macos', width: 2240, height: 1260, dpr: 2, inches: 23.5, mobile: false, touch: false },
  { id: 'studio-display', name: 'Studio Display', brand: 'Apple', kind: 'desktop', year: 2022, platform: 'macos', width: 2560, height: 1440, dpr: 2, inches: 27, mobile: false, touch: false },
  { id: 'pro-display-xdr', name: 'Pro Display XDR', brand: 'Apple', kind: 'desktop', year: 2019, platform: 'macos', width: 3008, height: 1692, dpr: 2, inches: 32, mobile: false, touch: false },
  { id: 'desktop-1440', name: 'Desktop 1440', brand: 'Generic', kind: 'desktop', platform: 'macos', width: 1440, height: 900, dpr: 1, inches: 19, mobile: false, touch: false, defaultOn: true },
  { id: 'monitor-fhd', name: 'Full HD', brand: 'Generic', kind: 'desktop', platform: 'windows', width: 1920, height: 1080, dpr: 1, inches: 24, mobile: false, touch: false, scaling: [1, 1.25, 1.5] },
  { id: 'monitor-qhd', name: 'QHD 1440p', brand: 'Generic', kind: 'desktop', platform: 'windows', width: 2560, height: 1440, dpr: 1, inches: 27, mobile: false, touch: false, scaling: [1, 1.25, 1.5] },
  { id: 'monitor-4k', name: '4K UHD', brand: 'Generic', kind: 'desktop', platform: 'windows', width: 3840, height: 2160, dpr: 1, inches: 27, mobile: false, touch: false, scaling: [1, 1.5, 2], defaultScale: 1.5 },
  { id: 'monitor-ultrawide', name: 'Ultrawide 21:9', brand: 'Generic', kind: 'desktop', platform: 'windows', width: 3440, height: 1440, dpr: 1, inches: 34, mobile: false, touch: false, scaling: [1, 1.25] },
  { id: 'monitor-super-ultrawide', name: 'Super ultrawide 32:9', brand: 'Generic', kind: 'desktop', platform: 'windows', width: 5120, height: 1440, dpr: 1, inches: 49, mobile: false, touch: false, scaling: [1, 1.25] }
]

/**
 * A device with poses (iPhone Duo) is shown as one screen per pose: switching it on in the sidebar
 * opens all of them. Each is a copy of the device with its pose fixed, `<device id>--<pose>`.
 */
export const POSE_SCREENS: Device[] = DEVICES.filter((d) => d.poses).flatMap((d) =>
  posesFor(d).map((p) => ({ ...d, id: `${d.id}--${p.id}`, name: `${d.name} · ${p.name}`, parentId: d.id, fixedPose: p.id, defaultOn: false }))
)

/** The screens a sidebar device puts on the canvas: one per pose, or the device itself. */
export function screensFor(d: Device): Device[] {
  return d.poses ? POSE_SCREENS.filter((v) => v.parentId === d.id) : [d]
}

/** The device and its pose screens, which share the browser and marker settings. */
export function familyOf(d: Device): Device[] {
  const parent = DEVICE_BY_ID.get(d.parentId ?? d.id) ?? d
  return parent.poses ? [parent, ...screensFor(parent)] : [d]
}

export const DEVICE_BY_ID = new Map([...DEVICES, ...POSE_SCREENS].map((d) => [d.id, d]))

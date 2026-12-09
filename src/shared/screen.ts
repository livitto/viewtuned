import type { Device } from './devices'

export type Orientation = 'portrait' | 'landscape'

/** What the user picked for one device on the canvas. */
export interface DeviceOptions {
  orientation: Orientation
  /** Foldables: show the inner (unfolded) screen. */
  open: boolean
  /** Foldables: report the fold to the page as two viewport segments. */
  segments: boolean
  /** Desktops with OS scaling: 1, 1.25, 1.5, 2… */
  scale: number
}

export interface ResolvedScreen {
  width: number
  height: number
  dpr: number
  landscape: boolean
  /** Rotation angle reported to the page (screen.orientation.angle). */
  angle: 0 | 90
  /** Fold line on the current screen, if the device is open and segments are on. */
  hinge: { orientation: 'vertical' | 'horizontal'; offset: number } | null
  /** Fold line to draw on the bezel, regardless of segments. */
  creaseAt: { orientation: 'vertical' | 'horizontal' } | null
  rotatable: boolean
}

export function canRotate(d: Device): boolean {
  return d.kind !== 'desktop' && d.kind !== 'laptop'
}

export function effectiveScale(d: Device, requested: number | undefined): number {
  if (!d.scaling) return 1
  if (requested !== undefined && d.scaling.includes(requested)) return requested
  return d.defaultScale ?? d.scaling[0]
}

/** Turns a device plus the user's options into the exact screen the page should see. */
export function resolveScreen(d: Device, o: DeviceOptions): ResolvedScreen {
  const useInner = d.kind === 'foldable' && o.open && !!d.inner
  let width = useInner ? d.inner!.width : d.width
  let height = useInner ? d.inner!.height : d.height
  let dpr = useInner ? d.inner!.dpr : d.dpr
  let hingeDir: 'vertical' | 'horizontal' | null = useInner ? d.inner!.hinge : null

  if (d.scaling) {
    const s = effectiveScale(d, o.scale)
    width = Math.round(width / s)
    height = Math.round(height / s)
    dpr = s
  }

  const rotatable = canRotate(d)
  const naturallyPortrait = height >= width
  let landscape = !naturallyPortrait
  let angle: 0 | 90 = 0
  if (rotatable) {
    const wantLandscape = o.orientation === 'landscape'
    if (wantLandscape !== landscape) {
      ;[width, height] = [height, width]
      if (hingeDir) hingeDir = hingeDir === 'vertical' ? 'horizontal' : 'vertical'
      landscape = wantLandscape
      angle = 90
    }
  }

  const hinge =
    hingeDir && o.segments && d.inner?.segments
      ? { orientation: hingeDir, offset: Math.round((hingeDir === 'vertical' ? width : height) / 2) }
      : null

  return { width, height, dpr, landscape, angle, hinge, creaseAt: hingeDir ? { orientation: hingeDir } : null, rotatable }
}

export function defaultOptions(d: Device, orientation: Orientation = 'portrait'): DeviceOptions {
  return { orientation, open: false, segments: false, scale: effectiveScale(d, undefined) }
}

export interface PhysicalSize {
  /** Diagonal in inches. */
  inches: number
  /** Physical (panel) pixels in the current orientation. */
  pixelWidth: number
  pixelHeight: number
  /** Physical width and height in inches, in the current orientation. */
  widthIn: number
  heightIn: number
  ppi: number
  /** Inches per CSS pixel: how big one CSS pixel is on this screen. */
  inchesPerCssPx: number
}

/** Real-world size of the screen the page currently sees. */
export function physicalSize(d: Device, o: DeviceOptions): PhysicalSize {
  const s = resolveScreen(d, o)
  const useInner = d.kind === 'foldable' && o.open && !!d.inner
  const inches = useInner ? d.inner!.inches : d.inches
  const pixelWidth = Math.round(s.width * s.dpr)
  const pixelHeight = Math.round(s.height * s.dpr)
  const diagPx = Math.hypot(pixelWidth, pixelHeight)
  const ppi = diagPx / inches
  return {
    inches,
    pixelWidth,
    pixelHeight,
    widthIn: pixelWidth / ppi,
    heightIn: pixelHeight / ppi,
    ppi,
    inchesPerCssPx: inches / Math.hypot(s.width, s.height)
  }
}

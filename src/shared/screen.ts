import type { Device } from './devices'

export type Orientation = 'portrait' | 'landscape'

/**
 * Poses of foldables. iPhone Duo (Apple: closed, tent, open wide, partially folded, open tall, laptop);
 * book-style foldables like the Galaxy Z Fold (cover screen, open, book, flex); flip phones like the
 * Razr and Galaxy Z Flip (cover screen, open, flex).
 */
export type Pose = 'closed' | 'tent' | 'wide' | 'book' | 'tall' | 'laptop' | 'open' | 'flex'
export type PoseFamily = 'duo' | 'book' | 'flip'
export interface PoseInfo { id: Pose; name: string; hint: string }
export const POSES: PoseInfo[] = [
  { id: 'closed', name: 'Closed', hint: 'Outer screen' },
  { id: 'tent', name: 'Tent (stand)', hint: 'Always-On display, no apps' },
  { id: 'wide', name: 'Open wide', hint: 'Inner screen, flat' },
  { id: 'book', name: 'Book', hint: 'Half folded, fold kept clear' },
  { id: 'tall', name: 'Open tall', hint: 'Inner, upright, bars top and bottom' },
  { id: 'laptop', name: 'Laptop', hint: 'Top half screen, keyboard below' },
  { id: 'open', name: 'Open', hint: 'Inner screen, flat' },
  { id: 'flex', name: 'Flex (half open)', hint: 'Bent like a laptop; the page spans both halves' }
]

const FAMILY_POSES: Record<PoseFamily, Pose[]> = {
  duo: ['closed', 'tent', 'wide', 'book', 'tall', 'laptop'],
  book: ['closed', 'open', 'book', 'flex'],
  flip: ['closed', 'open', 'flex']
}

/** The poses a device offers, in order, with names for that device. */
export function posesFor(d: Device): PoseInfo[] {
  if (!d.poses) return []
  return FAMILY_POSES[d.poses.family].map((id) => {
    const p = POSES.find((x) => x.id === id)!
    return id === 'closed' && d.poses!.family !== 'duo' ? { ...p, name: 'Cover screen', hint: 'Folded: the outer screen' } : p
  })
}

export function poseName(d: Device, pose: Pose): string {
  return posesFor(d).find((p) => p.id === pose)?.name ?? pose
}

/** Browser on iPhone. All use Apple's WebKit; they differ in user agent and toolbar. */
export type IosBrowser = 'safari' | 'edge' | 'chrome' | 'firefox'
export const IOS_BROWSERS: { id: IosBrowser; name: string }[] = [
  { id: 'safari', name: 'Safari' },
  { id: 'edge', name: 'Edge' },
  { id: 'chrome', name: 'Chrome' },
  { id: 'firefox', name: 'Firefox' }
]

/** What the user picked for one device on the canvas. */
export interface DeviceOptions {
  orientation: Orientation
  /** Foldables: show the inner (unfolded) screen. */
  open: boolean
  /** Foldables: report the fold to the page as two viewport segments. */
  segments: boolean
  /** Desktops with OS scaling: 1, 1.25, 1.5, 2… */
  scale: number
  /** Devices with poses (iPhone Duo). */
  pose?: Pose
  /** iPhones: which browser to emulate. */
  browser?: IosBrowser
  /** Poses: draw the browser and system controls and narrow the page to match. */
  strip?: boolean
  /** Foldables: draw break-point dots, the fold line and the fold zone. */
  markers?: boolean
}

/** Where the browser and system controls take space on the display, in CSS px. */
export interface ScreenChrome {
  side: number
  top: number
  bottom: number
  /** Laptop pose: the bottom half is a keyboard, not page. */
  keyboard: number
}

export interface ResolvedScreen {
  /** The page's viewport (what the page sees as innerWidth × innerHeight). */
  width: number
  height: number
  /** The whole display, including any browser or system controls drawn around the page. */
  frameWidth: number
  frameHeight: number
  /** Space the controls take around the page. All zero for devices without poses. */
  chrome: ScreenChrome
  /** Poses: the current pose. */
  pose: Pose | null
  /** Tent pose: the display shows the Always-On screen, not the page. */
  noPage: boolean
  /** Folded poses (book, laptop): bent, reported to the page as device posture "folded". */
  bent: boolean
  dpr: number
  landscape: boolean
  /** Rotation angle reported to the page (screen.orientation.angle). */
  angle: 0 | 90
  /** Fold line on the current screen, if the device is open and segments are on. */
  hinge: { orientation: 'vertical' | 'horizontal'; offset: number } | null
  /** Fold line to draw on the bezel, regardless of segments, as a fraction of the display (0.5 = middle). */
  creaseAt: { orientation: 'vertical' | 'horizontal'; at: number } | null
  /** Closed: the hinge runs along this edge of the outer screen. */
  hingeEdge: 'left' | 'bottom' | null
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

export function poseOf(d: Device, o: DeviceOptions): Pose | null {
  if (!d.poses) return null
  if (d.fixedPose) return d.fixedPose
  const list = posesFor(d)
  return list.some((p) => p.id === o.pose) ? o.pose! : o.open ? list[1].id : 'closed'
}

const NO_CHROME: ScreenChrome = { side: 0, top: 0, bottom: 0, keyboard: 0 }

/**
 * Galaxy Z Fold and flip phones: the screen for a pose. Android draws no browser chrome here (as on
 * the other Android screens). Bent poses report the fold as two viewport segments, as Chrome does
 * when the device is half open; flat "Open" does not.
 */
function resolveAndroidPose(d: Device, o: DeviceOptions, pose: Pose): ResolvedScreen {
  const inner = d.inner!
  const flip = d.poses!.family === 'flip'
  if (pose === 'closed') {
    const landscape = o.orientation === 'landscape' && d.width !== d.height
    const [w, h] = landscape ? [d.height, d.width] : [d.width, d.height]
    return {
      width: w, height: h, frameWidth: w, frameHeight: h, chrome: NO_CHROME, pose, noPage: false, bent: false,
      dpr: d.dpr, landscape: w > h, angle: landscape ? 90 : 0, hinge: null, creaseAt: null,
      hingeEdge: landscape ? null : flip ? 'bottom' : 'left', rotatable: true
    }
  }
  // Book-style foldables turn sideways for flex, so the fold runs across like a laptop's hinge.
  const turn = pose === 'flex' && !flip
  let w = inner.width, h = inner.height
  let dir = inner.hinge
  if (turn) {
    ;[w, h] = [h, w]
    dir = dir === 'vertical' ? 'horizontal' : 'vertical'
  }
  const bent = pose === 'book' || pose === 'flex'
  return {
    width: w, height: h, frameWidth: w, frameHeight: h, chrome: NO_CHROME, pose, noPage: false, bent,
    dpr: inner.dpr, landscape: w > h, angle: turn ? 90 : 0,
    hinge: bent ? { orientation: dir, offset: Math.round((dir === 'vertical' ? w : h) / 2) } : null,
    creaseAt: { orientation: dir, at: 0.5 }, hingeEdge: null, rotatable: false
  }
}

/** iPhone Duo: the screen for a pose. Open wide and book are the inner display as it opens (landscape). */
function resolvePose(d: Device, o: DeviceOptions, pose: Pose): ResolvedScreen {
  if (d.poses!.family !== 'duo') return resolveAndroidPose(d, o, pose)
  const inner = d.inner!
  const c = { strip: d.poses!.strip ?? 0, topBar: d.poses!.topBar ?? 0, bottomBar: d.poses!.bottomBar ?? 0 }
  const strip = o.strip !== false
  const none: ScreenChrome = { side: 0, top: 0, bottom: 0, keyboard: 0 }
  let frameWidth: number, frameHeight: number, dpr: number
  let chrome = none
  let creaseAt: ResolvedScreen['creaseAt'] = null
  let landscape: boolean
  let angle: 0 | 90 = 0
  if (pose === 'closed' || pose === 'tent') {
    const wantLandscape = pose === 'closed' && o.orientation === 'landscape'
    frameWidth = wantLandscape ? d.height : d.width
    frameHeight = wantLandscape ? d.width : d.height
    dpr = d.dpr
    landscape = wantLandscape
    angle = wantLandscape ? 90 : 0
    if (pose === 'closed' && strip) chrome = { ...none, side: c.strip }
  } else {
    dpr = inner.dpr
    const tall = pose === 'tall' || pose === 'laptop'
    frameWidth = tall ? inner.height : inner.width
    frameHeight = tall ? inner.width : inner.height
    landscape = !tall
    angle = tall ? 90 : 0
    creaseAt = { orientation: tall ? 'horizontal' : 'vertical', at: 0.5 }
    if (pose === 'laptop') chrome = { ...none, keyboard: Math.round(frameHeight / 2) + 5 }
    else if (pose === 'tall') chrome = strip ? { ...none, top: c.topBar, bottom: c.bottomBar } : none
    else if (strip) chrome = { ...none, side: c.strip }
  }
  const width = frameWidth - chrome.side
  const height = frameHeight - chrome.top - chrome.bottom - chrome.keyboard
  // Book: the fold crosses the page; report it as two side-by-side viewport segments.
  const hinge = pose === 'book' ? { orientation: 'vertical' as const, offset: Math.round(frameWidth / 2) } : null
  return {
    width, height, dpr, frameWidth, frameHeight, chrome, pose,
    noPage: pose === 'tent', bent: pose === 'book' || pose === 'laptop',
    landscape, angle, hinge, creaseAt, hingeEdge: pose === 'closed' && !landscape ? 'left' : null, rotatable: pose === 'closed'
  }
}

/** Turns a device plus the user's options into the exact screen the page should see. */
export function resolveScreen(d: Device, o: DeviceOptions): ResolvedScreen {
  const pose = poseOf(d, o)
  if (pose && d.inner) return resolvePose(d, o, pose)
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

  return {
    width, height, dpr, frameWidth: width, frameHeight: height, chrome: { side: 0, top: 0, bottom: 0, keyboard: 0 },
    pose: null, noPage: false, bent: false,
    landscape, angle, hinge, creaseAt: hingeDir ? { orientation: hingeDir, at: 0.5 } : null, hingeEdge: null, rotatable
  }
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
  const pose = poseOf(d, o)
  const useInner = pose ? pose !== 'closed' && pose !== 'tent' : d.kind === 'foldable' && o.open && !!d.inner
  const inches = useInner ? d.inner!.inches : d.inches
  const pixelWidth = Math.round(s.frameWidth * s.dpr)
  const pixelHeight = Math.round(s.frameHeight * s.dpr)
  const diagPx = Math.hypot(pixelWidth, pixelHeight)
  const ppi = diagPx / inches
  return {
    inches,
    pixelWidth,
    pixelHeight,
    widthIn: pixelWidth / ppi,
    heightIn: pixelHeight / ppi,
    ppi,
    inchesPerCssPx: inches / Math.hypot(s.frameWidth, s.frameHeight)
  }
}

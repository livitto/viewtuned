import type { DeviceOptions } from './screen'

/** IPC channel names shared by main, preload and renderer. */
export const IPC = {
  syncViews: 'views:sync',
  layout: 'views:layout',
  setOverlayHidden: 'views:overlay-hidden',
  navigate: 'nav:go',
  back: 'nav:back',
  forward: 'nav:forward',
  reload: 'nav:reload',
  setSharedLogin: 'session:shared',
  clearLogins: 'session:clear',
  sampleBackground: 'views:sample-background',
  viewState: 'view:state'
} as const

/** One device the renderer wants on the canvas. Main looks the device up by id. */
export interface ViewRequest {
  deviceId: string
  options: DeviceOptions
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface LayoutUpdate {
  /** The scrollable canvas area, in window coordinates. Views are clipped to it. */
  canvas: Rect
  /** Each device screen, relative to the canvas area's top-left corner. */
  views: { deviceId: string; rect: Rect; radius: number }[]
  zoom: number
}

export interface ViewState {
  deviceId: string
  loading: boolean
  url: string
  title: string
  error: string | null
  canGoBack: boolean
  canGoForward: boolean
}

/** The API the preload script exposes to the toolbar UI as window.viewtuned. */
export interface ViewTunedApi {
  syncViews(requests: ViewRequest[], zoom: number): Promise<void>
  layout(update: LayoutUpdate): void
  setOverlayHidden(hidden: boolean): void
  navigate(url: string): Promise<void>
  back(): void
  forward(): void
  reload(): void
  setSharedLogin(shared: boolean): Promise<void>
  clearLogins(): Promise<void>
  /** Luminance (0–1) of the page background in the first loaded screen, or null. */
  sampleBackground(): Promise<number | null>
  onViewState(listener: (state: ViewState) => void): () => void
  platform: string
}

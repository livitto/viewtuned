import type { DeviceOptions } from './screen'

/** IPC channel names shared by main, preload and renderer. */
export const IPC = {
  syncScreens: 'screens:sync',
  registerScreen: 'screens:register',
  navigate: 'nav:go',
  back: 'nav:back',
  forward: 'nav:forward',
  reload: 'nav:reload',
  clearLogins: 'session:clear',
  sampleBackground: 'screens:sample-background',
  viewState: 'screen:state',
  setSync: 'screens:sync-options',
  urlFollowed: 'nav:followed',
  screenRects: 'screens:rects'
} as const

/** The visible part of one screen in the app window, in CSS pixels. */
export interface ScreenRect {
  deviceId: string
  x: number
  y: number
  w: number
  h: number
}

/** One device on the canvas: what it should emulate and how big it is drawn. */
export interface ScreenRequest {
  deviceId: string
  options: DeviceOptions
  /** Drawing scale: 1 = one CSS pixel of the page per CSS pixel of the app. */
  zoom: number
}

export interface ViewState {
  deviceId: string
  loading: boolean
  url: string
  title: string
  error: string | null
  /** The page is wider than the screen (horizontal overflow), so fixed bars can be cut off. */
  overflow: { pageWidth: number; screenWidth: number; culprit: string } | null
  canGoBack: boolean
  canGoForward: boolean
}

/** The API the preload script exposes to the toolbar UI as window.viewtuned. */
export interface ViewTunedApi {
  /** The screens that should exist, with their options. Emulation updates run in the background. */
  syncScreens(requests: ScreenRequest[]): Promise<void>
  /** Hands main the <webview> that shows a device, once its blank page is ready. */
  registerScreen(deviceId: string, webContentsId: number): Promise<void>
  navigate(url: string): Promise<void>
  back(): void
  forward(): void
  reload(): void
  /** Deletes cookies and site data of every device session, then reloads the screens. */
  clearLogins(): Promise<void>
  /** Luminance (0–1) of the page background in the first loaded screen, or null. */
  sampleBackground(): Promise<number | null>
  onViewState(listener: (state: ViewState) => void): () => void
  /** Unified scroll and Auto refresh all. */
  setSync(options: { scroll: boolean; follow: boolean }): void
  /** The screens followed one of them to a new address (Auto refresh all). */
  onUrlFollowed(listener: (url: string) => void): () => void
  /** Where each screen is drawn in the window (CSS px, clipped to what is visible). Main uses it to
   *  make the mouse a finger only while the pointer is over a touch screen. */
  screenRects(rects: ScreenRect[]): void
  platform: string
}

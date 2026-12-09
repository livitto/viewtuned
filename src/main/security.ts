import { app, session, shell, type Session, type WebContents } from 'electron'
import { isDevicePartition, partitionFor } from '../shared/session'

const configured = new WeakSet<Session>()

/** http(s) only: no file://, javascript:, data: or custom app protocols in device screens. */
export function isAllowedPageUrl(raw: string): boolean {
  try {
    const u = new URL(raw)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * The session for a device partition, with the preview rules applied once.
 * Everything in these sessions (cookies, storage, cache) stays on this computer.
 */
export function deviceSession(partition: string = partitionFor(null)): Session {
  const ses = session.fromPartition(partition)
  if (!configured.has(ses)) {
    configured.add(ses)
    // Websites in a preview get no camera, microphone, location, notifications, etc.
    const allowed = new Set(['fullscreen', 'clipboard-sanitized-write'])
    ses.setPermissionRequestHandler((_wc, permission, callback) => callback(allowed.has(permission)))
    ses.setPermissionCheckHandler((_wc, permission) => allowed.has(permission))
    // No silent downloads from previewed sites.
    ses.on('will-download', (event) => event.preventDefault())
  }
  return ses
}

/** Applies navigation and embedding rules to every webContents the app creates. */
export function installNavigationGuards(isAppContents: (wc: WebContents) => boolean, isAppUrl: (url: string) => boolean): void {
  app.on('web-contents-created', (_event, contents: WebContents) => {
    // Device screens are <webview>s in the app UI. Only the UI may create them, only blank and in
    // a device partition, and always sandboxed with no preload or Node.js.
    contents.on('will-attach-webview', (e, prefs, params) => {
      if (!isAppContents(contents) || params.src !== 'about:blank' || !isDevicePartition(params.partition)) {
        e.preventDefault()
        return
      }
      delete prefs.preload
      prefs.nodeIntegration = false
      prefs.nodeIntegrationInSubFrames = false
      prefs.contextIsolation = true
      prefs.sandbox = true
      prefs.webSecurity = true
      prefs.allowRunningInsecureContent = false
      delete (params as Record<string, unknown>).allowpopups // pages never open real windows
      deviceSession(params.partition)
    })

    contents.on('will-navigate', (e, url) => {
      if (isAppContents(contents)) {
        // The toolbar UI never navigates away from itself.
        if (!isAppUrl(url)) e.preventDefault()
        return
      }
      if (!isAllowedPageUrl(url)) e.preventDefault()
    })

    contents.setWindowOpenHandler(({ url }) => {
      if (isAppContents(contents)) {
        if (isAllowedPageUrl(url)) void shell.openExternal(url)
        return { action: 'deny' }
      }
      // A link that opens a new tab in a device screen opens in that same screen instead.
      if (isAllowedPageUrl(url)) void contents.loadURL(url)
      return { action: 'deny' }
    })
  })
}

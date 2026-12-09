import type { ViewTunedApi } from '../../shared/ipc'

declare global {
  interface Window {
    viewtuned: ViewTunedApi
  }
}

export {}

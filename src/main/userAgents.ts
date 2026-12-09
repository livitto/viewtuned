import type { Device, Platform } from '../shared/devices'

export interface UserAgentProfile {
  userAgent: string
  /** navigator.platform */
  platform: string
  /** Client hints (navigator.userAgentData, Sec-CH-UA-*). Only Chromium browsers send them. */
  metadata?: {
    brands: { brand: string; version: string }[]
    fullVersionList: { brand: string; version: string }[]
    platform: string
    platformVersion: string
    architecture: string
    model: string
    mobile: boolean
  }
}

// Safari on iOS 26 reports a frozen "iPhone OS 18_6" with "Version/26.0".
const SAFARI_VERSION = '26.0'

function chromeProfile(platform: Platform, mobile: boolean, chromeFull: string): UserAgentProfile {
  const major = chromeFull.split('.')[0]
  const brands = [
    { brand: 'Chromium', version: major },
    { brand: 'Google Chrome', version: major },
    { brand: 'Not_A Brand', version: '99' }
  ]
  const fullVersionList = brands.map((b) => ({ brand: b.brand, version: b.version === '99' ? '99.0.0.0' : chromeFull }))
  if (platform === 'android') {
    return {
      userAgent: `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 ${mobile ? 'Mobile ' : ''}Safari/537.36`,
      platform: 'Linux armv81',
      metadata: { brands, fullVersionList, platform: 'Android', platformVersion: '15.0.0', architecture: '', model: '', mobile }
    }
  }
  if (platform === 'windows') {
    return {
      userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`,
      platform: 'Win32',
      metadata: { brands, fullVersionList, platform: 'Windows', platformVersion: '15.0.0', architecture: 'x86', model: '', mobile: false }
    }
  }
  return {
    userAgent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`,
    platform: 'MacIntel',
    metadata: { brands, fullVersionList, platform: 'macOS', platformVersion: '15.0.0', architecture: 'arm', model: '', mobile: false }
  }
}

export function userAgentFor(device: Device): UserAgentProfile {
  const chromeFull = process.versions.chrome
  switch (device.platform) {
    case 'ios':
      return {
        userAgent: `Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${SAFARI_VERSION} Mobile/15E148 Safari/604.1`,
        platform: 'iPhone'
      }
    case 'ipados':
      // iPad Safari asks for desktop sites by default and sends a Mac user agent.
      return {
        userAgent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${SAFARI_VERSION} Safari/605.1.15`,
        platform: 'MacIntel'
      }
    case 'android':
      return chromeProfile('android', device.kind !== 'tablet', chromeFull)
    default:
      return chromeProfile(device.platform, false, chromeFull)
  }
}

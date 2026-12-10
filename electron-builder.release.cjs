/**
 * Release build for people who download ViewTuned: signed with a Developer ID certificate and
 * notarized by Apple, so macOS opens it without the "could not verify" warning.
 *
 * Needs, on the build machine (never committed):
 * - a "Developer ID Application" certificate in the login keychain (or CSC_LINK + CSC_KEY_PASSWORD);
 * - an App Store Connect API key for notarization: APPLE_API_KEY (path to the .p8 file),
 *   APPLE_API_KEY_ID and APPLE_API_ISSUER.
 *
 * Run: npm run dist:mac:release
 */
const base = require('./package.json').build

module.exports = {
  ...base,
  // Fail instead of quietly producing an unsigned app.
  forceCodeSigning: true,
  mac: {
    ...base.mac,
    identity: undefined, // find the Developer ID certificate in the keychain
    hardenedRuntime: true,
    gatekeeperAssess: false,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
    notarize: true,
    target: [{ target: 'dmg', arch: ['universal'] }, { target: 'zip', arch: ['universal'] }]
  }
}

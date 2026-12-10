# ViewTuned

See any website on many phone, tablet, foldable, laptop and monitor screens at once. A desktop app built with Electron and TypeScript.

Type an address once and every screen you have switched on loads it with that device's size, pixel density, user agent and touch input. Logging in on one screen carries over to the others.

## Run it

```bash
npm install
npm run dev
```

Requires Node 20 or later. Developed on macOS; nothing in the code is Mac-only.

If Electron does not start with "Electron failed to install correctly", npm skipped Electron's download step. npm 11 asks before running install scripts, and this repo pre-approves only `electron` in `package.json` → `allowScripts`. To fix it, run:

```bash
node node_modules/electron/install.js
```

| Command | What it does |
| --- | --- |
| `npm run dev` | Runs the app with live reload of the UI |
| `npm run build` | Builds to `out/` |
| `npm start` | Runs the built app |
| `npm run typecheck` | Type-checks everything |
| `npm run verify` | Builds, then runs an end-to-end check in Electron (see below) |
| `npm run dist:mac` | Builds a Mac installer for Apple Silicon: `dist/ViewTuned-<version>-arm64.dmg` |
| `npm run dist:mac:universal` | The same for Apple Silicon and Intel in one DMG (about twice the size) |

## Mac installer (DMG)

```bash
npm run dist:mac
```

This produces `dist/ViewTuned-0.1.0-arm64.dmg` (about 120 MB). Open it and drag ViewTuned to Applications. Packaging settings are under `build` in `package.json`, and the app icon is `build/icon.png`.

The app is **ad-hoc signed, not signed with an Apple Developer ID and not notarized**:

- On the Mac that built it, it opens normally.
- On another Mac, the first launch is blocked as "unverified developer". Open it with right-click → **Open**, or allow it in **System Settings → Privacy & Security → Open Anyway**.

### Releasing without the "unverified developer" warning

macOS shows that warning for any app downloaded from the internet that isn't signed with an Apple Developer ID and notarized by Apple. Signing and notarizing removes it. The release config is ready:

```bash
npm run dist:mac:release
```

It uses `electron-builder.release.cjs` (hardened runtime, `build/entitlements.mac.plist`, notarization, universal DMG and ZIP) and stops with an error instead of shipping an unsigned app. It needs, on the build machine only (never committed):

1. An Apple Developer Program membership and a **Developer ID Application** certificate in the login keychain (or `CSC_LINK` and `CSC_KEY_PASSWORD`).
2. An App Store Connect API key for notarization: `APPLE_API_KEY` (path to the `.p8` file), `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`.

Until then, ship the ad-hoc DMG and tell people to right-click → **Open** the first time. Releasing through Homebrew (`brew install --cask`) doesn't avoid this: Homebrew now requires signed apps too.

## Using it

- **Address bar**: `wikipedia.org` becomes `https://wikipedia.org/`, and `localhost:3000` becomes `http://localhost:3000/`. Only http and https addresses are opened. ⌘L / Ctrl+L focuses the bar.
- **Back, Forward, Reload all** act on every screen.
- **Page wider than the screen**: a yellow warning on the card (and in the focus view) says how wide the page is and names the element that sticks out, e.g. `div.topbar__end > span`. When a page overflows sideways, the browser lays it out wider and taller than the screen, so `position: fixed` headers and bottom tab bars get cut off as you scroll. Real phones do the same, so fix the site; hover the warning for tips.
- **Unified scroll** (toolbar toggle, off by default): scroll any screen and the others scroll to the same relative spot (the same % of their page). Turn it off to scroll and test each screen on its own.
- **Auto refresh all** (toolbar toggle, off by default): when one screen goes to a new page because of you (a link, a form, signing in, or a page change in a single-page app), every other screen loads that page, and the address bar follows. Screens load the address that was clicked, not where it redirected, so a phone sent to a mobile-only site doesn't drag the desktop there. Redirects and script navigation in the first 2.5 s after the app loads a page are not followed, which prevents loops.
- **Sidebar**: switch devices on and off, one at a time or a whole group with **All**. Only devices that are on have a live page, and switching one off unloads it. A yellow dot means the sizes still need checking against a real device.
- **Per screen**:
  - Rotate.
  - **Focus view** (eye icon): shows the screen large with the rest of the app blurred behind it. Close it with **Esc** or by clicking outside.
  - **Foldables open in every pose at once**, one screen per pose:
    - **Galaxy Z Fold 5**: Cover screen, Open, Book and Flex (half open, turned sideways like a laptop).
    - **Galaxy Z Flip 7** and **Motorola Razr (2025)** (flip phones): Cover screen, Open and Flex (half open). The fold runs across the screen; on the cover screen the hinge is along the bottom.
    - Flat **Open** shows a dashed fold line; bent poses (Book, Flex) show an orange fold zone and tell the page about the fold as 2 viewport segments (side by side in Book, stacked in Flex), as Chrome does when a foldable is half open. Android screens get no drawn browser bars, like the other Android phones.
  - Monitors: pick the OS display scaling.
  - **iPhone Duo poses**: switching the iPhone Duo on opens six screens at once, one per pose: Closed, Tent (stand), Open wide, Book, Open tall and Laptop. Each pose gives the page the space it really gets: the side strip on the right (status, vertical Dynamic Island with the front camera, browser controls) narrows it, open tall adds a status bar and a bottom browser toolbar, laptop puts a keyboard on the lower half so the page is the top half (669×470), and tent shows the Always-On display, because apps don't run in that pose. The browser, **Side strip** and **Fold markers** settings apply to all six at once. **Side strip** turns the strip off to compare. **Fold markers** shows orange break-point dots where the screen folds, a dashed line while it is flat and an orange fold zone while it is bent (book, laptop); closed shows the hinge along the left edge.
  - **Browser** (iPhones): Safari, Edge, Chrome or Firefox. Changes the user agent (`EdgiOS`, `CriOS`, `FxiOS`) and reloads; on the iPhone Duo the strip shows that browser's controls. All iPhone browsers use WebKit, so only the user agent and controls differ.
- **Size bar** under each screen: the diagonal and real pixel count. Click it for the physical width and height (inches and mm), ppi, and CSS pixels.
- **Device vs device** (canvas header): pick two devices to see side by side. **Real size** draws them in proportion to their physical screens; **Same pixels** draws both at the same CSS-pixel scale.
- **Portrait / Landscape** rotates every phone, tablet and foldable.
- **Zoom** scales the whole canvas, and **Fit** fits the tallest screen. Pages are always laid out at the device's true size; zoom only changes how big they are drawn.
- **Scrolling**: the mouse wheel over empty canvas scrolls the canvas; over a screen it scrolls that page. Screens slide under the toolbar.
- **Background**: Auto picks a lighter canvas when the site is dark, so screen edges stay visible. You can also choose Dark, Gray or Light.
- **Shared login** (title bar): on by default, so all screens share one set of cookies. Turn it off to give each device its own login. **Sign out everywhere** clears cookies and site data for every screen, and asks first. Everything stays on this computer: nothing is uploaded anywhere.

## Devices

Every device is in one file: [`src/shared/devices.ts`](src/shared/devices.ts). Each entry has its CSS width and height, device pixel ratio, screen diagonal in inches, platform (which sets the user agent), mobile and touch flags, and optional fields:

- `inner`: for foldables, the unfolded screen and its hinge.
- `scaling`: for monitors, the OS scaling options. `width` and `height` are then panel pixels: a 4K monitor at 150% is 2560×1440 CSS px at @1.5x.
- `verified: false`: sizes not yet confirmed on a real device.
- `defaultOn`: shown on first launch.

To add a device, add an entry; the UI picks it up. The screen the page sees is worked out in [`src/shared/screen.ts`](src/shared/screen.ts), and user agents are built in [`src/main/userAgents.ts`](src/main/userAgents.ts).

## How it works

- Each screen is an Electron `<webview>` in the UI. A webview is its own top-level page with its own webContents, not an iframe, so sites that refuse to be framed (GitHub, banks, most logins) still load. Because it is part of the page, the canvas clips and scrolls it, and popovers and the focus view draw over it.
- The UI creates a webview for each device that is switched on, in that device's session, and removes it when the device is switched off. Once its blank page is ready, the UI hands it to the main process ([`src/main/screens.ts`](src/main/screens.ts)), which applies the emulation and loads the address.
- Emulation uses the Chrome DevTools Protocol through `webContents.debugger`:
  - `Emulation.setDeviceMetricsOverride`: width, height, DPR, `mobile` (so the viewport meta tag is honoured), screen orientation, and the fold as a `displayFeature`. Its `scale` draws the page at canvas zoom.
  - `Emulation.setTouchEmulationEnabled` and `Emulation.setEmitTouchEventsForMouse`.
  - `Emulation.setUserAgentOverride` with client-hint metadata, plus `webContents.setUserAgent` so the very first request already carries the device's user agent.
- The UI (`src/renderer`) is plain TypeScript and DOM. Moving or re-creating a webview reloads its page, so each device card is built once and then only updated in place.
- Screens share the `persist:viewtuned` session. With Shared login off, each device gets `persist:viewtuned-<device>`.

### Security

- Every web page runs sandboxed with `contextIsolation` on and `nodeIntegration` off.
- Only the UI may create webviews, and `will-attach-webview` forces each one to start blank, use a device session, run sandboxed with no preload or Node.js, and never open popups.
- Device screens get no preload. The UI gets a small typed bridge ([`src/preload/index.ts`](src/preload/index.ts)), and the main process checks the sender and every value it receives.
- Device screens may only navigate to http and https. Links that open a new window open in the same screen. Permission requests (camera, location, notifications…) are denied, and downloads are blocked.
- The UI has a strict Content Security Policy, and no remote code runs in the main process.
- No telemetry and no sync: logins, cookies and pages stay in the app's profile folder on this computer.

## Verifying

`npm run verify` builds the app and then runs [`scripts/verify.cjs`](scripts/verify.cjs) inside Electron with a throwaway profile:

- It loads wikipedia.org and github.com through the address bar on the default devices.
- It checks each page's `innerWidth`, `devicePixelRatio`, user agent, touch input, and that phones have no sideways scroll.
- It checks rotation and 4K at 150% scaling.
- It checks wheel scrolling on empty canvas, the size bar, the fold line, the focus view, and device vs device in real-size mode.
- It checks that a page wider than the screen is flagged with the element at fault (not the fixed bar it pushes out), and that the warning clears.
- It checks Unified scroll (off: independent, on: every screen at the same %), and Auto refresh all (a link click and a sign-in in one screen reach every screen, the address bar follows, and nothing loops).
- It checks the Galaxy Z Fold 5 poses (cover 344, open 882 with no segments, book with 2 side-by-side segments, flex 1104×882 with 2 stacked segments), and the Razr and Galaxy Z Flip 7 cover, open and flex screens.
- It switches the iPhone Duo on, checks that six pose screens open (and unload when it is switched off), and checks the page size (closed 382×678 with the strip, 466 without it; open wide 867×669; open tall 669×860; laptop 669×470), the Always-On display in tent, the fold zone and 2 viewport segments in book, that the strip, fold markers and Edge settings reach every pose.
- It checks that hidden devices are unloaded.
- It checks that a login on one screen reaches the others after Reload all, using a small local test site, and that separate logins stay separate.

Screenshots of every screen and of the whole window (`*-app.png`) go to `verify-output/`. The script does not use Playwright: an outside debugger competes with the debugger each screen uses for emulation, and stalls it.

## Known limits

- Every screen runs Chromium. iPhone and iPad screens get the right size, DPR, user agent and touch input, but not Safari's engine, so WebKit-only bugs will not show.
- `screen.orientation.type` does not reliably follow rotation in Electron 45. Sizes and the `(orientation: …)` media query are correct.
- The iPhone Duo reports its fold to pages (2 viewport segments) only in Book, so fold-aware CSS can be tried there. Real iPhone browsers are WebKit and may not report it at all, so a page must work without it. The Device Posture API (`device-posture`) is not emulated for the Duo: WebKit doesn't support it, and in Electron a posture set on one screen leaks into the others.
- Galaxy Z Flip 7 and Razr (2025) sizes are panel pixels ÷ 2.625, not measured on the phones (marked with a yellow dot). Pose screens don't emulate the Device Posture API either, for the same leak reason as the Duo; they report the fold through viewport segments only.
- The side strip, bars and keyboard are drawn from Apple's guidance and the Figma design, not measured on hardware: the page sizes are close, not exact.
- Physical sizes come from each screen's diagonal; they ignore rounded corners and notches. Generic laptops and monitors use a typical diagonal for their resolution.
- Unified scroll matches the window's scroll position by percentage. Pages that scroll an inner element instead of the window are not synced, and because layouts differ in height, the same % may land on slightly different content.
- Electron discourages `<webview>` because its internals change between versions. If a future Electron breaks it, the fallback is native views with their clipping and layering limits.
- Sites follow your computer's light or dark mode; there is no per-screen toggle yet.
- In Electron 45, `Emulation.setDisplayFeaturesOverride` is ignored and can crash the app when pages navigate. The fold is passed through `setDeviceMetricsOverride` instead.

## Not in this milestone

Synced scrolling and clicks, screenshot export, custom devices, dark mode and slow network toggles, Developer ID signing and notarization, Windows and Linux installers, auto-update and licences.

## Website

`site/` is a one-page landing page with a download button: plain HTML with no build step. To publish it, upload the folder to any static host (GitHub Pages, Netlify, Cloudflare Pages) and put the DMG next to `index.html`, or change the `download-btn` link to where the DMG is hosted (for example a GitHub release).

## License

ViewTuned is free and open source under the [MIT License](LICENSE): use it, change it and share it, including commercially, as long as the copyright and license notice stay with it. It comes with no warranty.

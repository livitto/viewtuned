// End-to-end check of the built app. Runs inside Electron (not Playwright: an outside
// debugger competes with the CDP session each device screen uses for emulation).
//
//   npm run verify             builds, then runs this file with Electron
//
// It loads real sites on the default devices through the app's own UI, records what each page
// sees (width, DPR, user agent, touch), saves screenshots of every screen and of the window, and
// checks that a login on one screen reaches the others. Results: verify-output/ (git-ignored).
// Uses a throwaway profile, never your real logins.
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const http = require('node:http')

const root = path.resolve(__dirname, '..')
const outDir = path.join(root, 'verify-output')
fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'viewtuned-verify-'))
process.env.VIEWTUNED_TEST = '1'
process.env.VIEWTUNED_USER_DATA = profile

const { app } = require('electron')
require(path.join(root, 'out/main/index.js'))

const EXPECTED = {
  'iphone-se': { w: 375, dpr: 2, ua: /iPhone OS/ },
  'iphone-16': { w: 393, dpr: 3, ua: /iPhone OS/ },
  'iphone-18-pro-max': { w: 440, dpr: 3, ua: /iPhone OS/ },
  'galaxy-s25': { w: 360, dpr: 3, ua: /Android.*Mobile/ },
  'pixel-10': { w: 412, dpr: 2.625, ua: /Android.*Mobile/ },
  'galaxy-z-fold-5': { w: 344, dpr: 3, ua: /Android.*Mobile/ },
  'ipad-mini': { w: 744, dpr: 2, ua: /Macintosh.*Version\/[\d.]+ Safari/ },
  'ipad-pro-11': { w: 834, dpr: 2, ua: /Macintosh.*Version\/[\d.]+ Safari/ },
  'desktop-1440': { w: 1440, dpr: 1, ua: /Macintosh.*Chrome/ }
}

const results = { sites: {}, checks: [] }
const check = (name, ok, detail = '') => {
  results.checks.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const vt = () => globalThis.__viewtuned
const screens = () => vt().views.webContentsByDevice()
const ui = (code) => vt().window.webContents.executeJavaScript(code)
const click = (selector) => ui(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('missing ' + ${JSON.stringify(selector)}); el.click(); return true })()`)

async function go(url) {
  await ui(`(() => { const i = document.getElementById('url'); i.value = ${JSON.stringify(url)}; document.getElementById('url-form').requestSubmit(); return true })()`)
}

async function settle(urlPrefix = 'http', timeout = 45000) {
  const start = Date.now()
  await sleep(800)
  while (Date.now() - start < timeout) {
    const all = [...screens().values()]
    if (all.length && all.every((wc) => !wc.isLoading() && wc.getURL().startsWith(urlPrefix))) return
    await sleep(400)
  }
  throw new Error(`Timed out waiting for screens to load ${urlPrefix}`)
}

async function measure() {
  const out = {}
  for (const [id, wc] of screens()) {
    out[id] = await Promise.race([
      wc.executeJavaScript(`({
        w: innerWidth, h: innerHeight, dpr: devicePixelRatio, ua: navigator.userAgent,
        coarse: matchMedia('(pointer: coarse)').matches, touchPoints: navigator.maxTouchPoints,
        scrollWidth: document.documentElement.scrollWidth, orientation: matchMedia('(orientation: landscape)').matches ? 'landscape' : 'portrait',
        segments: window.viewport && window.viewport.segments ? window.viewport.segments.length : null,
        text: (document.body && document.body.innerText || '').slice(0, 80), url: location.href
      })`),
      sleep(5000).then(() => ({ error: 'no answer within 5s' }))
    ])
  }
  return out
}

// Device screens are native views, so a window capture shows only the UI. This rebuilds what the
// user sees: the UI capture with every screen's own capture placed at its on-screen position.
async function composite(tag) {
  const { BrowserWindow } = require('electron')
  const win = vt().window
  const ui = (await win.capturePage()).toDataURL()
  const [w, h] = win.getContentSize()
  const clip = vt().views.canvasRect()
  const rects = vt().views.screenRects()
  let layers = ''
  for (const [id, wc] of screens()) {
    const r = rects.get(id)
    if (!r || r.x < -1000) continue
    const shot = await wc.debugger.sendCommand('Page.captureScreenshot', { format: 'jpeg', quality: 85 })
    layers += `<img src="data:image/jpeg;base64,${shot.data}" style="position:absolute;left:${r.x - clip.x}px;top:${r.y - clip.y}px;width:${r.width}px;height:${r.height}px;border-radius:${id.includes('desktop') || id.includes('monitor') || id.includes('laptop') || id.includes('macbook') ? 3 : 10}px">`
  }
  const html = `<body style="margin:0;width:${w}px;height:${h}px;position:relative;overflow:hidden">
    <img src="${ui}" style="position:absolute;inset:0;width:${w}px;height:${h}px">
    <div style="position:absolute;left:${clip.x}px;top:${clip.y}px;width:${clip.width}px;height:${clip.height}px;overflow:hidden">${layers}</div></body>`
  const off = new BrowserWindow({ show: false, width: w, height: h, useContentSize: true, webPreferences: { offscreen: true, javascript: false } })
  const file = path.join(profile, `composite-${tag}.html`)
  fs.writeFileSync(file, html)
  await off.loadFile(file)
  await sleep(500)
  fs.writeFileSync(path.join(outDir, `${tag}-app.png`), (await off.webContents.capturePage()).toPNG())
  off.destroy()
}

async function screenshots(tag) {
  for (const [id, wc] of screens()) {
    try {
      const shot = await wc.debugger.sendCommand('Page.captureScreenshot', { format: 'png' })
      fs.writeFileSync(path.join(outDir, `${tag}-${id}.png`), Buffer.from(shot.data, 'base64'))
    } catch (err) {
      console.log(`  (no screenshot of ${id}: ${err.message})`)
    }
  }
  // The app UI only; device screens are native views and are not part of this image.
  fs.writeFileSync(path.join(outDir, `${tag}-ui.png`), (await vt().window.capturePage()).toPNG())
  await composite(tag)
}

async function loadSite(tag, typed, prefix) {
  await go(typed)
  await settle(prefix)
  await sleep(2500) // late layout, fonts
  const m = await measure()
  results.sites[tag] = m
  for (const [id, exp] of Object.entries(EXPECTED)) {
    const got = m[id]
    if (!got || got.error) {
      check(`${tag}: ${id} answers`, false, got?.error ?? 'no screen')
      continue
    }
    const touch = id !== 'desktop-1440'
    const ok = got.w === exp.w && Math.abs(got.dpr - exp.dpr) < 0.01 && exp.ua.test(got.ua) && got.coarse === touch && got.touchPoints > 0 === touch
    check(`${tag}: ${id} ${exp.w}px @${exp.dpr}x, UA, touch ${touch ? 'on' : 'off'}`, ok, `w=${got.w} dpr=${got.dpr} coarse=${got.coarse} touch=${got.touchPoints}${ok ? '' : ` ua=${got.ua.slice(0, 70)}`}`)
    if (touch) check(`${tag}: ${id} mobile layout, no sideways scroll`, got.scrollWidth <= got.w + 1, `scrollWidth=${got.scrollWidth}`)
  }
  await screenshots(tag)
}

async function run() {
  await sleep(2500)
  await loadSite('wikipedia', 'wikipedia.org', 'https://www.wikipedia.org')
  await loadSite('github', 'github.com', 'https://github.com')

  // Orientation
  await click('#orient-landscape')
  await sleep(1500)
  let m = await measure()
  check('landscape: iPhone 16 becomes 852 wide', m['iphone-16']?.w === 852, `w=${m['iphone-16']?.w}`)
  check('landscape: (orientation: landscape) media query matches', /landscape/.test(m['iphone-16']?.orientation ?? ''), m['iphone-16']?.orientation)
  check('landscape: desktop stays 1440', m['desktop-1440']?.w === 1440)
  await screenshots('landscape')
  await click('#orient-portrait')
  await sleep(1000)

  // Foldable: unfold, then show two panes
  await click('.card[data-id="galaxy-z-fold-5"] [data-action="fold"]')
  await sleep(1500)
  m = await measure()
  check('unfold: Z Fold 5 shows its 882 px inner screen', m['galaxy-z-fold-5']?.w === 882, `w=${m['galaxy-z-fold-5']?.w}`)
  await click('.card[data-id="galaxy-z-fold-5"] [data-action="segments"]')
  await sleep(1500)
  m = await measure()
  check('fold: page sees 2 viewport segments', m['galaxy-z-fold-5']?.segments === 2, `segments=${m['galaxy-z-fold-5']?.segments}`)
  await go('wikipedia.org')
  await settle('https://www.wikipedia.org')
  m = await measure()
  check('fold: app survives navigating with two panes on', !!m['galaxy-z-fold-5'] && !m['galaxy-z-fold-5'].error)
  await screenshots('fold')
  await click('.card[data-id="galaxy-z-fold-5"] [data-action="segments"]')
  await sleep(1000)
  m = await measure()
  check('fold: turning panes off goes back to 1 segment', m['galaxy-z-fold-5']?.segments === 1, `segments=${m['galaxy-z-fold-5']?.segments}`)
  await click('.card[data-id="galaxy-z-fold-5"] [data-action="fold"]')
  await sleep(1000)

  // Monitor with OS scaling
  await click('.row[data-id="monitor-4k"]')
  await settle('https://www.wikipedia.org')
  await sleep(1000)
  m = await measure()
  check('4K monitor at 150% scaling = 2560 CSS px @1.5x', m['monitor-4k']?.w === 2560 && m['monitor-4k']?.dpr === 1.5, `w=${m['monitor-4k']?.w} dpr=${m['monitor-4k']?.dpr}`)
  await click('.row[data-id="monitor-4k"]')
  await sleep(500)
  check('hiding a device destroys its screen', !screens().has('monitor-4k'))

  // Shared login: sign in on one screen, Reload all, every screen is signed in.
  const server = http.createServer((req, res) => {
    if (req.url === '/login') {
      res.writeHead(302, { 'Set-Cookie': 'vt_user=alice; Path=/; HttpOnly; SameSite=Lax', Location: '/' })
      return res.end()
    }
    const user = /(?:^|;\s*)vt_user=([^;]+)/.exec(req.headers.cookie ?? '')?.[1]
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font:20px sans-serif">${user ? `Signed in as ${user}` : 'Signed out'}</body>`)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const local = `http://127.0.0.1:${server.address().port}/`
  try {
    await go(local)
    await settle(local)
    m = await measure()
    check('login: every screen starts signed out', Object.values(m).every((v) => v.text?.includes('Signed out')))
    await screens().get('iphone-16').loadURL(local + 'login')
    await click('[data-action="reload"]')
    await settle(local)
    m = await measure()
    let n = Object.values(m).filter((v) => v.text?.includes('Signed in as alice')).length
    check('login: sign in on iPhone 16 + Reload all = signed in on every screen', n === Object.keys(m).length, `${n}/${Object.keys(m).length}`)
    await screenshots('login')

    await click('#shared-pill')
    await sleep(300)
    await click('#shared-switch')
    await sleep(1500)
    await settle(local)
    m = await measure()
    n = Object.values(m).filter((v) => v.text?.includes('Signed out')).length
    check('separate logins: each screen has its own session', n === Object.keys(m).length, `${n}/${Object.keys(m).length} signed out`)
    await click('#shared-switch')
    await ui(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); 1`)
    await sleep(1500)
  } finally {
    server.close()
  }
  await go('wikipedia.org')
  await settle('https://www.wikipedia.org')
  await sleep(1500)
  await screenshots('final')
}

app.whenReady().then(async () => {
  let failed = 1
  try {
    await run()
  } catch (err) {
    console.error(err)
    check('run completed', false, String(err && err.message))
  } finally {
    fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, 2))
    failed = results.checks.filter((c) => !c.ok).length
    console.log(`\n${results.checks.length - failed}/${results.checks.length} checks passed. Output: ${outDir}`)
    fs.rmSync(profile, { recursive: true, force: true })
    app.exit(failed ? 1 : 0)
  }
})

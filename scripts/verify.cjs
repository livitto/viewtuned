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
    const cards = await ui(`document.querySelectorAll('.card').length`)
    if (all.length && all.length === cards && all.every((wc) => !wc.isLoading() && wc.getURL().startsWith(urlPrefix))) return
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

async function screenshots(tag) {
  for (const [id, wc] of screens()) {
    try {
      const shot = await Promise.race([
        wc.debugger.sendCommand('Page.captureScreenshot', { format: 'png' }),
        sleep(8000).then(() => { throw new Error('timed out') })
      ])
      fs.writeFileSync(path.join(outDir, `${tag}-${id}.png`), Buffer.from(shot.data, 'base64'))
    } catch (err) {
      console.log(`  (no screenshot of ${id}: ${err.message})`)
    }
  }
  // The whole window as the user sees it (screens are webviews, so they are part of it).
  await shootWindow(tag)
}

async function shootWindow(tag) {
  fs.writeFileSync(path.join(outDir, `${tag}-app.png`), (await vt().window.capturePage()).toPNG())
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

  // ---- Canvas: screens scroll with the canvas, clipped under the toolbar; wheel works on empty space.
  const spot = await ui(`(() => {
    const sc = document.getElementById('canvas-scroll'); const r = sc.getBoundingClientRect();
    for (let y = r.bottom - 20; y > r.top + 20; y -= 10) for (let x = r.right - 30; x > r.left + 20; x -= 10) {
      const el = document.elementFromPoint(x, y);
      if (el === sc || el && el.id === 'grid') return { x: Math.round(x), y: Math.round(y), top: sc.scrollTop };
    }
    return null })()`)
  if (spot) {
    vt().window.webContents.sendInputEvent({ type: 'mouseWheel', x: spot.x, y: spot.y, deltaX: 0, deltaY: -240 })
    await sleep(700)
    const top = await ui(`document.getElementById('canvas-scroll').scrollTop`)
    check('scroll: mouse wheel on empty canvas scrolls it', top !== spot.top, `scrollTop ${spot.top} → ${top}`)
  } else check('scroll: found empty canvas space to test', false)
  await shootWindow('scrolled')
  await ui(`document.getElementById('canvas-scroll').scrollTop = 0; 1`)

  // ---- Size bar
  await click('.card[data-id="iphone-16"] .size-bar')
  await sleep(300)
  const info = await ui(`document.querySelector('.card[data-id="iphone-16"] .size-info').innerText`)
  check('size bar: iPhone 16 shows 6.1″ and 1179 × 2556 pixels', info.includes('6.1″') && info.includes('1179 × 2556'), info.replace(/\s+/g, ' ').slice(0, 120))

  // ---- Fold line on the unfolded Fold
  await click('.card[data-id="galaxy-z-fold-5"] [data-action="fold"]')
  await sleep(1200)
  const foldShown = await ui(`!document.querySelector('.card[data-id="galaxy-z-fold-5"] .fold-line').hidden`)
  check('fold line: dashed fold line shown on the unfolded screen', foldShown)
  await shootWindow('foldline')

  // ---- Focus view
  await click('.card[data-id="iphone-16"] [data-action="focus"]')
  await sleep(1500)
  const f = await ui(`(() => { const r = document.querySelector('.card[data-id="iphone-16"] webview').getBoundingClientRect();
    return { backdrop: !document.getElementById('focus-backdrop').hidden, w: Math.round(r.width), h: Math.round(r.height) } })()`)
  m = await measure()
  check('focus: backdrop shown and iPhone 16 enlarged', f.backdrop && f.w > 393 * 0.6, `screen ${f.w}×${f.h}`)
  check('focus: page still 393 wide', m['iphone-16']?.w === 393, `w=${m['iphone-16']?.w}`)
  await shootWindow('focus')
  await ui(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); 1`)
  await sleep(600)
  check('focus: Esc closes it', await ui(`document.getElementById('focus-backdrop').hidden`))
  await click('.card[data-id="galaxy-z-fold-5"] [data-action="fold"]')

  // ---- Light canvas: names stay readable on chips
  await click('[data-action="bg"][data-value="light"]')
  await sleep(500)
  await shootWindow('light')
  await click('[data-action="bg"][data-value="auto"]')

  // ---- Device vs device
  await click('#compare-on')
  await sleep(300)
  await ui(`(() => { const set = (sel, v) => { const e = document.querySelector(sel); e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })) };
    set('[data-action="compare-a"]', 'iphone-16'); set('[data-action="compare-b"]', 'ipad-pro-13'); return 1 })()`)
  await click('[data-action="compare-scale"][data-value="real"]')
  await settle('https://www.wikipedia.org')
  await sleep(1500)
  const cmp = await ui(`[...document.querySelectorAll('.card')].map((c) => ({ id: c.dataset.id, w: c.querySelector('webview').getBoundingClientRect().width }))`)
  m = await measure()
  const ratio = cmp.length === 2 ? cmp[1].w / cmp[0].w : 0
  // Real screen widths: iPhone 16 ≈ 2.55 in, iPad Pro 13" ≈ 7.8 in → about 3.05×.
  check('compare: two screens, iPad drawn ~3× wider in real-size mode', cmp.length === 2 && ratio > 2.85 && ratio < 3.25, `${cmp.map((c) => c.id + ' ' + Math.round(c.w)).join(', ')} ratio ${ratio.toFixed(2)}`)
  check('compare: pages keep their own widths', m['iphone-16']?.w === 393 && m['ipad-pro-13']?.w === 1032, `iphone=${m['iphone-16']?.w} ipad=${m['ipad-pro-13']?.w}`)
  await shootWindow('compare')
  await click('#compare-off')
  await settle('https://www.wikipedia.org')
  check('compare: exiting brings back every enabled screen', screens().size === 9, `${screens().size} screens`)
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

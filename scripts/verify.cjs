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
  'galaxy-z-fold-5--closed': { w: 344, dpr: 3, ua: /Android.*Mobile/ },
  'galaxy-z-fold-5--open': { w: 882, dpr: 2.625, ua: /Android.*Mobile/ },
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

async function app_clear_cookies() {
  const { session } = require('electron')
  await session.fromPartition('persist:viewtuned').clearStorageData({ storages: ['cookies'] })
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

// Device groups fold in the sidebar; unfold them all so every device row can be clicked.
// Each click redraws the sidebar, so the next folded group is looked up again every time.
const openAllGroups = () => ui(`(() => { for (let i = 0, b; i < 20 && (b = document.querySelector('[data-action="group-fold"][aria-expanded="false"]')); i++) b.click(); return true })()`)

async function run() {
  await sleep(2500)
  await openAllGroups()
  check('sidebar: every device group unfolds', await ui(`document.querySelectorAll('[data-action="group-fold"][aria-expanded="false"]').length === 0`))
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

  // Foldables: one screen per pose. Galaxy Z Fold (book style), then flip phones.
  const pg = (id) => screens().get(id).executeJavaScript(`({ w: innerWidth, h: innerHeight, sw: screen.width,
    segs: window.viewport && window.viewport.segments ? window.viewport.segments.length : 1,
    stacked: !!(window.viewport && window.viewport.segments && window.viewport.segments.length === 2 && window.viewport.segments[0].y !== window.viewport.segments[1].y) })`)
  const cardUi = (id) => ui(`(() => { const c = document.querySelector('.card[data-id="${id}"]'); if (!c) return null; const f = c.querySelector('.fold-line'); const h = c.querySelector('.hinge-edge');
    return { fold: !f.hidden, bent: f.classList.contains('bent'), dots: [...c.querySelectorAll('.crease')].filter((e) => !e.hidden).length,
      hinge: h.hidden ? null : h.classList.contains('bottom') ? 'bottom' : 'left', poseMenu: !!c.querySelector('select[data-action="pose"]'), strip: !!c.querySelector('[data-action="strip"]') } })()`)
  const foldIds = await ui(`[...document.querySelectorAll('.card[data-id^="galaxy-z-fold-5"]')].map((c) => c.dataset.id)`)
  check('Z Fold 5: one screen per pose (cover, open, book, flex)', ['closed', 'open', 'book', 'flex'].every((p) => foldIds.includes('galaxy-z-fold-5--' + p)) && foldIds.length === 4, foldIds.join(', '))
  let fp = await pg('galaxy-z-fold-5--open'), fu = await cardUi('galaxy-z-fold-5--open')
  check('Z Fold 5 open: 882 inner screen, flat fold line, no segments', fp.w === 882 && fp.segs === 1 && fu.fold && !fu.bent && fu.dots === 2 && !fu.poseMenu && !fu.strip, `w=${fp.w} segs=${fp.segs}`)
  fp = await pg('galaxy-z-fold-5--book'); fu = await cardUi('galaxy-z-fold-5--book')
  check('Z Fold 5 book: fold zone, 2 side-by-side segments', fp.w === 882 && fp.segs === 2 && !fp.stacked && fu.bent, `segs=${fp.segs} stacked=${fp.stacked}`)
  fp = await pg('galaxy-z-fold-5--flex'); fu = await cardUi('galaxy-z-fold-5--flex')
  check('Z Fold 5 flex: turned sideways (1104×882), 2 stacked segments', fp.w === 1104 && fp.h === 882 && fp.segs === 2 && fp.stacked && fu.bent, `${fp.w}×${fp.h} segs=${fp.segs} stacked=${fp.stacked}`)
  fu = await cardUi('galaxy-z-fold-5--closed')
  check('Z Fold 5 cover screen: hinge marked on the left edge', fu.hinge === 'left')
  await go('wikipedia.org')
  await settle('https://www.wikipedia.org')
  m = await measure()
  check('fold: app survives navigating with segments on', ['book', 'flex'].every((p) => m['galaxy-z-fold-5--' + p] && !m['galaxy-z-fold-5--' + p].error))
  await screenshots('fold')

  for (const [id, cover, inner] of [['razr-2025', [406, 406], [412, 1006]], ['galaxy-z-flip-7', [361, 399], [412, 960]]]) {
    await click(`.row[data-id="${id}"]`)
    await sleep(2500)
    const ids = await ui(`[...document.querySelectorAll('.card[data-id^="${id}--"]')].map((c) => c.dataset.id)`)
    const c = await pg(id + '--closed'), o = await pg(id + '--open'), x = await pg(id + '--flex')
    const cu = await cardUi(id + '--closed'), xu = await cardUi(id + '--flex')
    check(`${id}: cover, open and flex screens`, ids.length === 3, ids.join(', '))
    check(`${id}: cover ${cover.join('×')}, hinge along the bottom`, c.w === cover[0] && c.h === cover[1] && cu.hinge === 'bottom', `${c.w}×${c.h} hinge ${cu.hinge}`)
    check(`${id}: open ${inner.join('×')} flat; flex reports 2 stacked segments`, o.w === inner[0] && o.h === inner[1] && o.segs === 1 && x.w === inner[0] && x.segs === 2 && x.stacked && xu.bent, `open ${o.w}×${o.h} segs ${o.segs}, flex segs ${x.segs}`)
    if (id === 'razr-2025') {
      await ui(`document.querySelector('.card[data-id="razr-2025--closed"]').scrollIntoView({ block: 'start' }); 1`)
      await sleep(600)
      await shootWindow('flip-poses')
    }
    await click(`.row[data-id="${id}"]`)
    await sleep(800)
  }
  await ui(`document.getElementById('canvas-scroll').scrollTop = 0; 1`)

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
    const who = user ? `Signed in as ${user}` : 'Signed out'
    const head = '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font:20px sans-serif;margin:0">'
    if (req.url === '/long') {
      const paras = Array.from({ length: 120 }, (_, i) => `<p>Paragraph ${i + 1}</p>`).join('')
      return res.end(`${head}<h1>Long page</h1><a id="next" href="/page2">Next page</a>${paras}</body>`)
    }
    if (req.url === '/wide') return res.end(`${head}<header style="position:sticky;top:0;background:#eee"><div class="topbar__end" style="display:flex;gap:8px"><span style="flex:none;width:300px">Admin · credits</span><span style="flex:none;width:200px">avatar</span></div></header>${'<p>row</p>'.repeat(80)}<nav style="position:fixed;bottom:0;left:0;right:0;height:50px;background:#333;color:#fff">Tabs</nav></body>`)
    if (req.url === '/page2') return res.end(`${head}<h1>Page two</h1><p>${who}</p><form id="f" method="post" action="/login"><button>Sign in</button></form></body>`)
    res.end(`${head}${who}</body>`)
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

    // ---- iPhone Duo: switching it on opens one screen per pose
    await click('.row[data-id="iphone-duo"]')
    await sleep(1500)
    await go(local + 'long')
    await settle(local + 'long')
    await sleep(1500)
    const POSE_IDS = ['closed', 'tent', 'wide', 'book', 'tall', 'laptop']
    const duoIds = await ui(`[...document.querySelectorAll('.card[data-id^="iphone-duo"]')].map((c) => c.dataset.id)`)
    check('Duo on: one card and live screen per pose, no pose menu', POSE_IDS.every((p) => duoIds.includes('iphone-duo--' + p) && screens().has('iphone-duo--' + p)) && duoIds.length === 6
      && !(await ui(`!!document.querySelector('select[data-action="pose"]')`)), duoIds.join(', '))
    const duoPage = (p) => screens().get('iphone-duo--' + p).executeJavaScript(`({ w: innerWidth, h: innerHeight, ua: navigator.userAgent, sw: screen.width, sh: screen.height,
      segs: window.viewport && window.viewport.segments ? window.viewport.segments.length : null})`)
    const duoUi = (p) => ui(`(() => { const c = document.querySelector('.card[data-id="iphone-duo--${p}"]'); const vis = (sel) => { const e = c.querySelector(sel); return !!e && !e.hidden }; const f = c.querySelector('.fold-line');
      return { strip: vis('.duo-strip'), top: vis('.duo-top'), bottom: vis('.duo-bottom'), keyboard: vis('.duo-keyboard'), aod: vis('.duo-aod'), fold: vis('.fold-line'), bent: f.classList.contains('bent'),
        dots: [...c.querySelectorAll('.crease')].filter((e) => !e.hidden).length, hinge: vis('.hinge-edge'), meta: c.querySelector('.card-head .meta').textContent } })()`)
    const poseCase = async (p) => ({ page: await duoPage(p), ui: await duoUi(p) })
    let r = await poseCase('closed')
    check('Duo closed: side strip narrows the page to 382, screen stays 466×678', r.page.w === 382 && r.page.h === 678 && r.page.sw === 466 && r.ui.strip && r.ui.hinge, `page ${r.page.w}×${r.page.h} screen ${r.page.sw}×${r.page.sh}`)
    r = await poseCase('tent')
    check('Duo tent: Always-On display shown instead of the page', r.ui.aod && /no page/.test(r.ui.meta), r.ui.meta)
    r = await poseCase('wide')
    check('Duo open wide: page 867×669, flat fold line + 2 break-point dots', r.page.w === 867 && r.page.h === 669 && r.ui.fold && !r.ui.bent && r.ui.dots === 2 && r.page.segs !== 2, `page ${r.page.w}×${r.page.h}`)
    r = await poseCase('book')
    check('Duo book: fold zone shown, fold reported as 2 viewport segments', r.ui.bent && r.ui.dots === 2 && r.page.segs === 2, `segments ${r.page.segs}`)
    r = await poseCase('tall')
    check('Duo open tall: bars top and bottom, page 669×860', r.page.w === 669 && r.page.h === 860 && r.ui.top && r.ui.bottom && !r.ui.strip, `page ${r.page.w}×${r.page.h}`)
    r = await poseCase('laptop')
    check('Duo laptop: keyboard below, page is the top half (669×470)', r.page.w === 669 && r.page.h === 470 && r.ui.keyboard && r.ui.bent && r.ui.dots === 2, `page ${r.page.w}×${r.page.h}`)
    await ui(`document.querySelector('.card[data-id="iphone-duo--closed"]').scrollIntoView({ block: 'start' }); 1`)
    await sleep(500)
    await shootWindow('duo-poses')
    await click('[data-action="strip"][data-id="iphone-duo--closed"]'); await sleep(1800)
    const noStrip = await Promise.all(['closed', 'wide'].map(poseCase))
    check('Duo side strip off (one click): full width on every pose (466, 951)', noStrip[0].page.w === 466 && noStrip[1].page.w === 951 && !noStrip[0].ui.strip && !noStrip[1].ui.strip, `closed ${noStrip[0].page.w} wide ${noStrip[1].page.w}`)
    await click('[data-action="strip"][data-id="iphone-duo--closed"]'); await sleep(800)
    await click('[data-action="markers"][data-id="iphone-duo--book"]'); await sleep(400)
    const noMarks = await Promise.all(['closed', 'book'].map(duoUi))
    check('Duo fold markers off (one click): no dots or hinge on any pose', !noMarks[0].hinge && noMarks[1].dots === 0 && !noMarks[1].fold)
    await click('[data-action="markers"][data-id="iphone-duo--book"]'); await sleep(400)
    await ui(`(() => { const el = document.querySelector('select[data-action="browser"][data-id="iphone-duo--wide"]'); el.value = 'edge'; el.dispatchEvent(new Event('change', { bubbles: true })); return 1 })()`)
    await sleep(3000); await settle(local); await sleep(500)
    const edge = await Promise.all(['closed', 'laptop'].map(poseCase))
    check('Duo browser Edge (one menu): every pose sees EdgiOS', edge.every((x) => /EdgiOS\//.test(x.page.ua) && /Edge/.test(x.ui.meta)), edge[1].page.ua.slice(-50))
    await ui(`(() => { const el = document.querySelector('select[data-action="browser"][data-id="iphone-duo--wide"]'); el.value = 'safari'; el.dispatchEvent(new Event('change', { bubbles: true })); return 1 })()`)
    await sleep(1500)
    await click('.row[data-id="iphone-duo"]')
    await sleep(1000)
    check('Duo off: all six pose screens unloaded', POSE_IDS.every((p) => !screens().has('iphone-duo--' + p)))
    await ui(`document.getElementById('canvas-scroll').scrollTop = 0; 1`)
    await sleep(500)

    // ---- A page wider than the screen is flagged, with the element that sticks out
    await go(local + 'wide')
    await settle(local + 'wide')
    await sleep(3000)
    const warn = await ui(`(() => { const el = document.querySelector('.card[data-id="iphone-16"] .overflow-warn'); return el && !el.hidden ? el.textContent : '' })()`)
    check('too-wide page: iPhone 16 card warns and names the element', /Page is \d+ px wide on a 393 px screen/.test(warn) && warn.includes('div.topbar__end'), warn)
    const deskWarn = await ui(`(() => { const el = document.querySelector('.card[data-id="desktop-1440"] .overflow-warn'); return el && !el.hidden })()`)
    check('too-wide page: desktop (fits) shows no warning', deskWarn === false)
    const seWarn = await ui(`document.querySelector('.card[data-id="iphone-se"] .overflow-warn').textContent`)
    check('too-wide page: the fixed tab bar is not blamed', seWarn.includes('div.topbar__end'), seWarn)
    await click('[data-action="focus"][data-id="iphone-16"]')
    await sleep(1500)
    const fwarn = await ui(`(() => { const el = document.getElementById('focus-warn'); return el && !el.hidden ? el.textContent : '' })()`)
    check('too-wide page: focus view shows the warning too', fwarn.includes('div.topbar__end'), fwarn)
    await shootWindow('overflow-focus')
    await ui(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); 1`)
    await sleep(800)
    await shootWindow('overflow')
    await go(local + 'long')
    await settle(local + 'long')
    await sleep(2500)
    const cleared = await ui(`[...document.querySelectorAll('.overflow-warn')].every((el) => el.hidden)`)
    check('too-wide page: warning clears on a page that fits', cleared)

    // ---- Unified scroll
    await go(local + 'long')
    await settle(local + 'long')
    await sleep(800)
    const scrollTops = () => Promise.all([...screens()].map(async ([id, wc]) => [id, await wc.executeJavaScript(
      `(() => { const el = document.scrollingElement; const max = el.scrollHeight - innerHeight; return max > 0 ? scrollY / max : 0 })()`)]))
    await screens().get('iphone-16').executeJavaScript(`(() => { const el = document.scrollingElement; scrollTo(0, (el.scrollHeight - innerHeight) / 2); 1 })()`)
    await sleep(800)
    let tops = await scrollTops()
    check('unified scroll off: other screens stay at the top', tops.filter(([id]) => id !== 'iphone-16').every(([, t]) => t < 0.02))
    await click('#toggle-scroll')
    await screens().get('iphone-16').executeJavaScript(`(() => { const el = document.scrollingElement; scrollTo(0, (el.scrollHeight - innerHeight) * 0.6); 1 })()`)
    await sleep(1000)
    tops = await scrollTops()
    const near = tops.filter(([, t]) => Math.abs(t - 0.6) < 0.03).length
    check('unified scroll on: every screen scrolls to the same spot (60%)', near === tops.length, tops.map(([id, t]) => `${id} ${Math.round(t * 100)}%`).join(', '))
    await screenshots('scrollsync')
    await click('#toggle-scroll')

    // ---- Auto refresh all: a link click and a sign-in in one screen reach every screen
    await click('#toggle-follow')
    await sleep(2800) // past the quiet period after the app last moved the screens
    await screens().get('iphone-16').executeJavaScript(`document.getElementById('next').click(); 1`)
    await sleep(1500)
    await settle(local)
    m = await measure()
    let on2 = Object.values(m).filter((v) => v.url === local + 'page2').length
    check('auto refresh all: a link clicked on iPhone 16 opens on every screen', on2 === Object.keys(m).length, `${on2}/${Object.keys(m).length}`)
    const bar = await ui(`document.getElementById('url').value`)
    check('auto refresh all: address bar follows', bar === local + 'page2', bar)
    await app_clear_cookies()
    await sleep(2800)
    await screens().get('galaxy-s25').executeJavaScript(`document.getElementById('f').submit(); 1`)
    await sleep(2000)
    await settle(local)
    await sleep(500)
    m = await measure()
    const signedIn2 = Object.values(m).filter((v) => v.text?.includes('Signed in as alice')).length
    check('auto refresh all: signing in on Galaxy S25 shows signed in everywhere, no reload', signedIn2 === Object.keys(m).length, `${signedIn2}/${Object.keys(m).length}`)
    const urls1 = JSON.stringify([...screens()].map(([, wc]) => wc.getURL()))
    await sleep(3500)
    const urls2 = JSON.stringify([...screens()].map(([, wc]) => wc.getURL()))
    const loading = [...screens().values()].some((wc) => wc.isLoading())
    check('auto refresh all: screens settle (no follow loop)', urls1 === urls2 && !loading)
    await click('#toggle-follow')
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
  const foldShown = await ui(`!document.querySelector('.card[data-id="galaxy-z-fold-5--open"] .fold-line').hidden`)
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

  // ---- Light canvas: names stay readable on chips
  await click('[data-action="bg"][data-value="light"]')
  await sleep(500)
  await shootWindow('light')
  await click('[data-action="bg"][data-value="auto"]')

  // ---- Device vs device
  await click('#toggle-compare')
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
  check('compare: exiting brings back every enabled screen (Z Fold as 4 poses)', screens().size === 12, `${screens().size} screens`)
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

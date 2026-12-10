// Renders build/logo/icon.html to build/icon.png (1024×1024). Run: npx electron build/logo/render-icon.cjs
const { app, BrowserWindow } = require('electron')
const path = require('node:path'), fs = require('node:fs')
app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1024, height: 1024, show: false, transparent: true, frame: false, useContentSize: true, webPreferences: { offscreen: true } })
  await win.loadFile(path.join(__dirname, 'icon.html'))
  await new Promise((r) => setTimeout(r, 400))
  const img = (await win.webContents.capturePage()).resize({ width: 1024, height: 1024 })
  fs.writeFileSync(path.join(__dirname, '..', 'icon.png'), img.toPNG())
  console.log('wrote build/icon.png', img.getSize())
  app.exit(0)
})

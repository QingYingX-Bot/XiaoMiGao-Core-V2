// Shared by Puppeteer's install hook and the renderer. Never run a candidate to identify it.
const fs = require('node:fs')
const path = require('node:path')
const local = path.resolve(__dirname, '../../renderers/puppeteer/runtime/chrome/chrome-headless-shell')

function isSnapBrowser(file) {
  if (!file) return false
  if (file.includes('/snap/')) return true
  let fd
  try {
    const real = fs.realpathSync(file)
    if (real.includes('/snap/') || path.basename(real) === 'snap') return true
    if (!fs.statSync(real).isFile()) return false
    fd = fs.openSync(real, 'r')
    const header = Buffer.alloc(16384)
    const size = fs.readSync(fd, header)
    if (header[0] !== 35 || header[1] !== 33) return false
    return /\/snap\/bin\/|\bsnap\s+run\b/.test(header.toString('utf8', 0, size))
  } catch {
    return false
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

function usable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK)
    return fs.statSync(file).isFile() && !isSnapBrowser(file)
  } catch { return false }
}

function findBrowser(search = process.env.PATH || '', preferred = local) {
  if (usable(preferred)) return preferred
  const paths = ['linux', 'android'].includes(process.platform)
    ? ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable', 'microsoft-edge']
        .flatMap(name => search.split(path.delimiter).filter(dir => path.isAbsolute(dir)).map(dir => path.join(dir, name)))
    : ['C:/Program Files/Google/Chrome/Application/chrome.exe',
       'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
       '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
       '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
  return paths.find(usable)
}

module.exports = { isSnapBrowser, usable, findBrowser, local }

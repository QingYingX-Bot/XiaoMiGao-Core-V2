const { findBrowser } = require('./src/build/browser-discovery.cjs')
const executablePath = findBrowser()
module.exports = executablePath
  ? { skipDownload: true, executablePath }
  : { skipDownload: ['arm64', 'aarch64'].includes(process.arch) }

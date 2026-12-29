import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import util from '../../../lib/core/util.js'
import { logger, setLog, setLogDir, flushLog, redactLog, channelLogPath, effectiveChannelLevel } from '../../../lib/core/log.js'

function dayString() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

test('log channels separate framework, stats, adapter and SDK files and keep debug off the terminal', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'migao-log-channels-'))
  const lines = []
  t.mock.method(console, 'log', (line) => lines.push(String(line)))
  t.mock.method(console, 'error', (line) => lines.push(String(line)))
  t.after(() => {
    logger.setWriteFile(false)
    setLog('off')
    rmSync(dir, { recursive: true, force: true })
  })
  setLogDir(dir)
  logger.setWriteFile(true)
  setLog('info', {
    framework: { console: 'info', file: 'debug' },
    stats: { console: 'warn', file: 'debug' },
    adapter: { console: 'info', file: 'debug' },
    sdk: { console: 'warn', file: 'trace' },
  })

  util.makeLog('debug', 'framework-debug', 'Plugin')
  util.makeLog('info', 'framework-info', 'Plugin')
  util.makeLog('error', 'framework-error', 'Plugin')
  util.makeLog('debug', 'stats-debug', 'Stats')
  util.makeLog('debug', 'adapter-debug', 'ICQQ', false, 'adapter:ICQQ:3911591474')
  util.makeLog('info', 'adapter-info', 'ICQQ', false, 'adapter:ICQQ:3911591474')
  util.makeLog('debug', 'sdk-debug', 'ICQQ', false, 'sdk:ICQQ:3911591474')
  await new Promise((resolve) => setTimeout(resolve, 30))
  flushLog()

  const terminal = lines.map((line) => line.replace(/\u001b\[[0-9;]*m/g, '')).join('\n')
  assert.match(terminal, /framework-info/)
  assert.match(terminal, /adapter-info/)
  assert.doesNotMatch(terminal, /framework-debug|stats-debug|adapter-debug|sdk-debug/)

  const day = dayString()
  const read = (path) => fs.existsSync(path) ? fs.readFileSync(path, 'utf8') : ''
  const framework = read(join(dir, 'debug', `framework.${day}.log`))
  const stats = read(join(dir, 'debug', `stats.${day}.log`))
  const adapter = read(join(dir, 'adapters', `ICQQ-3911591474.${day}.log`))
  const sdk = read(join(dir, 'sdk', `ICQQ-3911591474.${day}.log`))

  assert.equal(fs.existsSync(join(dir, `migao.${day}.log`)), false)
  assert.equal(fs.existsSync(join(dir, `command.${day}.log`)), false)
  assert.equal(fs.existsSync(join(dir, 'error.log')), false)
  assert.equal(fs.existsSync(join(dir, 'error')), false)
  assert.match(framework, /framework-debug/)
  assert.match(framework, /framework-info/)
  assert.match(framework, /framework-error/)
  assert.match(stats, /stats-debug/)
  assert.match(adapter, /adapter-debug/)
  assert.match(adapter, /adapter-info/)
  assert.match(sdk, /sdk-debug/)
  assert.equal(channelLogPath('sdk:ICQQ:3911591474', day), join(dir, 'sdk', `ICQQ-3911591474.${day}.log`))
})

test('log redaction removes rkey query values', () => {
  assert.equal(redactLog('https://example.test/a?rkey=SECRET123&spec=0'), 'https://example.test/a?rkey=[REDACTED]&spec=0')
})


test('effective channel level follows the most verbose enabled sink', () => {
  logger.setWriteFile(true)
  setLog('info', {
    framework: { console: 'info', file: 'debug' },
    stats: { console: 'warn', file: 'debug' },
    adapter: { console: 'info', file: 'debug' },
    sdk: { console: 'warn', file: 'debug' },
  })
  assert.equal(effectiveChannelLevel('sdk:ICQQ:3911591474'), 'debug')
  logger.setWriteFile(false)
  assert.equal(effectiveChannelLevel('sdk:ICQQ:3911591474'), 'warn')
  logger.setWriteFile(true)
  setLog('off')
  assert.equal(effectiveChannelLevel('sdk:ICQQ:3911591474'), 'off')
  setLog('info')
})

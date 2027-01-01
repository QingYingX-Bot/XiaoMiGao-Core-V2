import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  channelLogPath,
  detectProcessRole,
  getLogProcess,
  logFilesForDay,
  setLogDir,
  setLogProcess,
} from '../../../lib/core/log.js'

test('detectProcessRole maps PM2 host env to log roles', () => {
  assert.equal(detectProcessRole({}), 'core')
  assert.equal(detectProcessRole({ MIGAO_HOST_KIND: 'stats' }), 'stats')
  assert.equal(detectProcessRole({ MIGAO_HOST_KIND: 'adapter', MIGAO_ADAPTER_SOURCE: 'icqq' }), 'icqq')
  assert.equal(detectProcessRole({ MIGAO_HOST_KIND: 'adapter', MIGAO_ADAPTER_SOURCE: 'qqbot' }), 'qqbot')
  assert.equal(detectProcessRole({ MIGAO_ADAPTER_SOURCE: 'qqbot' }), 'qqbot')
})

test('process role routes framework logs to dedicated process files', (t) => {
  const previousRole = getLogProcess()
  t.after(() => setLogProcess(previousRole))
  setLogProcess('core')
  assert.match(channelLogPath(undefined, '2027-01-01'), /debug[/\\]framework\.2027-01-01\.log$/)
  setLogProcess('icqq')
  assert.match(channelLogPath(undefined, '2027-01-01'), /process[/\\]icqq\.2027-01-01\.log$/)
  setLogProcess('qqbot')
  assert.match(channelLogPath(undefined, '2027-01-01'), /process[/\\]qqbot\.2027-01-01\.log$/)
  setLogProcess('stats')
  assert.match(channelLogPath(undefined, '2027-01-01'), /debug[/\\]stats\.2027-01-01\.log$/)
})

test('logFilesForDay includes process logs but keeps stats out of business scope', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'migao-process-log-'))
  const previousRole = getLogProcess()
  t.after(() => {
    setLogProcess(previousRole)
    fs.rmSync(root, { recursive: true, force: true })
  })
  setLogDir(root)
  for (const file of [
    'debug/framework.2027-01-01.log',
    'debug/stats.2027-01-01.log',
    'process/icqq.2027-01-01.log',
    'adapters/ICQQ-3911591474.2027-01-01.log',
  ]) {
    const target = path.join(root, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, '')
  }
  const business = logFilesForDay('2027-01-01').map((file) => path.basename(file))
  assert.deepEqual(business, ['framework.2027-01-01.log', 'ICQQ-3911591474.2027-01-01.log', 'icqq.2027-01-01.log'].sort())
  const all = logFilesForDay('2027-01-01', 'all').map((file) => path.basename(file))
  assert.ok(all.includes('stats.2027-01-01.log'))
})

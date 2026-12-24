import { mkdtempSync, mkdirSync, cpSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
const fixture = mkdtempSync(join(tmpdir(), 'xmg-runtime-'))
cpSync(new URL('../../../defaults', import.meta.url), join(fixture, 'defaults'), { recursive: true })
mkdirSync(join(fixture, 'config'), { recursive: true })
mkdirSync(join(fixture, 'plugins'))
let occupied
if (process.argv[2] === 'occupied') {
  occupied = createServer()
  await new Promise(r => occupied.listen(0, '127.0.0.1', r))
}
writeFileSync(join(fixture, 'config/plugins.yaml'), 'file_watch: true\nlog_level: off\n')
writeFileSync(join(fixture, 'config/server.yaml'), `port: ${occupied?.address().port ?? 0}\nurl: http://127.0.0.1/\n`)
process.chdir(fixture)
process.env.JIULI_REDIS = 'memory'
const { default: Bot } = await import('../../../lib/core/bot.js')
const { injectGlobals } = await import('../../../lib/core/globals.js')
const { setLog } = await import('../../../lib/core/log.js')
const { bindTerminationSignals } = await import('../../../lib/core/process-signals.js')
setLog('off')
const bot = new Bot()
await injectGlobals(bot)
const clean = () => { process.chdir(tmpdir()); rmSync(fixture, { recursive: true, force: true }) }
try {
  await bot.run()
  for (const event of ['message', 'notice', 'request']) {
    if (bot.listenerCount(event) !== 1) throw new Error('Missing or duplicate listener: ' + event)
  }
  const { default: loader } = await import('../../../lib/core/loader.js')
  const seen = []
  const originalDeal = loader.deal
  loader.deal = async event => { seen.push(event.kind) }
  for (const kind of ['message', 'notice', 'request']) bot.emit(kind, { kind })
  await new Promise(resolve => setImmediate(resolve))
  loader.deal = originalDeal
  if (seen.join(',') !== 'message,notice,request') throw new Error('Listener dispatch failed')
  const unbind = bindTerminationSignals(async () => {
    const issues = await bot.shutdown()
    process.send({ type: 'stopped', issues: issues.length, listening: bot.server.listening, redisOpen: globalThis.redis.isOpen })
    unbind(); clean(); process.disconnect()
  }, code => { process.exitCode = code })
  process.send({ type: 'ready', port: bot.server.address().port })
} catch (error) {
  const issues = await bot.shutdown()
  process.send({ type: 'failed', code: error.code, listening: bot.server.listening, redisOpen: globalThis.redis?.isOpen, issues: issues.length, occupiedAlive: occupied?.listening })
  if (occupied) await new Promise(r => occupied.close(r))
  clean(); process.disconnect()
}

import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, cpSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const original = process.cwd()
const fixture = mkdtempSync(join(tmpdir(), 'xmg-framework-'))
cpSync(new URL('../../../defaults', import.meta.url), join(fixture, 'defaults'), { recursive: true })
mkdirSync(join(fixture, 'config'), { recursive: true })
mkdirSync(join(fixture, 'plugins'), { recursive: true })
writeFileSync(join(fixture, 'config/plugins.yaml'), 'file_watch: true\nlog_level: off\nreload_restart_on_error: false\n')
writeFileSync(join(fixture, 'config/server.yaml'), 'port: 0\nurl: http://127.0.0.1/\n')
process.chdir(fixture)
process.env.JIULI_REDIS = 'memory'
const { default: Bot } = await import('../../../lib/core/bot.js')
const { injectGlobals } = await import('../../../lib/core/globals.js')
const { default: cfg } = await import('../../../lib/core/config/index.js')
const { default: Plugin, clearContexts } = await import('../../../lib/core/plugin.js')
const { PluginsLoader, default: loader } = await import('../../../lib/core/loader.js')
const { RendererLoader } = await import('../../../lib/core/render/index.js')
const { default: Renderer } = await import('../../../lib/core/render/Renderer.js')
const { default: Handler } = await import('../../../lib/core/handler.js')
const { default: makeConfig, closePluginConfigs } = await import('../../../lib/core/plugin-config.js')
const { setLog } = await import('../../../lib/core/log.js')
setLog('off')
const bot = new Bot()
await injectGlobals(bot)
after(async () => {
  await bot.shutdown()
  await loader.stop()
  clearContexts()
  await closePluginConfigs()
  await Renderer.dispose()
  for (const w of Object.values(cfg.watcher)) { w.cancelPending?.(); await w.close?.() }
  process.chdir(original)
  rmSync(fixture, { recursive: true, force: true })
})

test('baseline: plugin priority and equal-priority order remain stable', async () => {
  const l = new PluginsLoader()
  for (const [key, priority] of [['first', 10], ['second', 10], ['early', -Infinity]]) {
    class Sample extends Plugin { constructor() { super({ name: key, priority, rule: [] }) } }
    await l.loadPlugin({ name: key, path: key }, Sample)
  }
  l.buildEventIndex()
  assert.deepEqual(l.priority.map(x => x.key), ['early', 'first', 'second'])
  l.priority.reverse(); l.sortPriority()
  assert.deepEqual(l.priority.map(x => x.key), ['early', 'first', 'second'])
  await l.stop()
})
test('baseline: failed reload reconstructs prior class', async () => {
  const l = new PluginsLoader(); let starts = 0, stops = 0
  class Sample extends Plugin {
    constructor() { super({ name: 'sample' }) }
    async init() { starts++ }
    async onUnload() { stops++ }
  }
  await l.loadPlugin({ name: 'sample', path: 'sample' }, Sample)
  l.importPlugin = async () => false
  l.recoverReload = () => {}
  assert.equal(await l.changePlugin('sample'), false)
  assert.equal(starts, 2); assert.equal(stops, 1)
  assert.equal(l.priority.length, 1)
  await l.stop()
  assert.equal(stops, 2)
})
test('baseline: Handler priority and explicit rejection', async () => {
  Handler.add({ ns: 'a', key: 'fixture', priority: 1, fn: (_e, _a, reject) => reject() })
  Handler.add({ ns: 'b', key: 'fixture', priority: 2, fn: () => 'second' })
  assert.equal(await Handler.call('fixture', {}), 'second')
  Handler.del('a'); Handler.del('b')
})
test('baseline: contexts are separated by account, shutdown settles waits', async () => {
  const a = new Plugin({ name: 'fixture' }), b = new Plugin({ name: 'fixture' })
  a.e = { self_id: 'a', user_id: 'u' }; b.e = { self_id: 'b', user_id: 'u' }
  const pending = a.awaitContext(false, 60)
  assert.equal(b.getContext('resolveContext'), undefined)
  clearContexts()
  assert.equal(await pending, false)
})
test('baseline: config arrays replace defaults without stale entries', async () => {
  mkdirSync('config/plugins',{recursive:true})
  writeFileSync('config/plugins/sample.yaml', 'values: [9]\n')
  const result = await makeConfig('sample', { values: [1, 2] }, {}, { watch: false })
  assert.deepEqual(result.config.values, [9])
})
test('template lock serializes same output path but allows unrelated output', async () => {
  const order = []; let release
  const first = Renderer.withTpl('fixture', { saveId: 'same' }, async () => {
    order.push('first'); await new Promise(r => { release = r })
  })
  await new Promise(r => setImmediate(r))
  const second = Renderer.withTpl('fixture', { saveId: 'same' }, async () => order.push('second'))
  await Renderer.withTpl('fixture', { saveId: 'other' }, async () => order.push('other'))
  assert.deepEqual(order, ['first', 'other'])
  release(); await Promise.all([first, second])
  assert.deepEqual(order, ['first', 'other', 'second'])
})
test('all renderer backends stop once, including static engines', async () => {
  const render = new RendererLoader(), closed = []
  render.renderers.set('browser', { id: 'browser', browser: {}, stop: () => closed.push('browser') })
  render.renderers.set('static', { id: 'static', stop: () => closed.push('static') })
  render.renderers.set('broken', { id: 'broken', stop: () => { throw Error('broken') } })
  await assert.rejects(render.stop(), /Renderer cleanup/)
  await assert.rejects(render.stop())
  assert.deepEqual(closed, ['static', 'browser'])
})
test('baseline: accept, false continuation and hooks retain dispatch order', async () => {
  const l = new PluginsLoader(), order = []
  l.pushCount = () => {}; l.checkBlack = () => true; l.checkLimit = () => true
  l.dealEvent = e => { e.only_reply_at = true }; l.reply = () => {}; l.setLimit = () => {}
  for (const [name, result, priority] of [['a', false, 1], ['b', true, 2]]) {
    class Sample extends Plugin {
      constructor() { super({ name, priority, event: 'message', rule: [{ reg: '^fixture$', fnc: 'handle' }] }) }
      beforeMessage() { order.push(name + ':before') }
      accept() { order.push(name + ':accept'); return true }
      handle() { order.push(name + ':rule'); return result }
      afterMessage() { order.push(name + ':after') }
    }
    await l.loadPlugin({ name, path: name }, Sample)
  }
  l.buildEventIndex()
  const event = () => ({ post_type: 'message', message_type: 'private', self_id: 'fixture', user_id: 'user', msg: 'fixture', message: [] })
  await l.deal(event())
  assert.deepEqual(order, ['a:before', 'b:before', 'a:accept', 'b:accept', 'a:rule', 'b:rule', 'a:after', 'b:after'])
  order.length = 0
  l.priority[0].class.prototype.accept = () => { order.push('return'); return 'return' }
  await l.deal(event())
  assert.deepEqual(order, ['a:before', 'b:before', 'return', 'a:after', 'b:after'])
  await l.stop()
  order.length = 0
  await l.deal(event())
  assert.deepEqual(order, [])
})
test('shutdown waits for admitted events and scheduled work before unloading', async () => {
  const l = new PluginsLoader(), order = []; let releaseEvent, releaseTask
  l.dispatchEvent = async () => { await new Promise(r => { releaseEvent = r }); order.push('event') }
  const event = l.deal({})
  const job = l.startTask('fixture', { name: 'fixture', cron: '* * * * *', fnc: async () => {
    await new Promise(r => { releaseTask = r }); order.push('task')
  } })
  class Sample extends Plugin { onUnload() { order.push('unload') } }
  await l.loadPlugin({ name: 'fixture', path: 'fixture' }, Sample)
  const stopped = l.stop()
  releaseEvent(); releaseTask()
  await Promise.all([event, job, stopped])
  assert.deepEqual(order, ['event', 'task', 'unload'])
})
test('cancelled debounce settles callers without running pending work', async () => {
  const { default: util } = await import('../../../lib/core/util.js')
  let calls = 0
  const fn = util.debounce(() => { calls++ })
  const pending = fn.call({ [util.debounceTime]: 1000 })
  fn.cancel()
  assert.equal(await pending, undefined)
  assert.equal(calls, 0)
})
test('renderer stop drains admitted requests before closing backends', async () => {
  const render = new RendererLoader(), order = []; let release
  render.renderRequest = async () => { await new Promise(r => { release = r }); order.push('render') }
  render.renderers.set('test', { id: 'test', stop: () => order.push('stop') })
  const pending = render.render('fixture', {})
  const stopped = render.stop()
  await assert.rejects(render.render('late', {}), /stopping/)
  release(); await Promise.all([pending, stopped])
  assert.deepEqual(order, ['render', 'stop'])
})
test('real Bot startup with memory storage and empty fixture directory closes HTTP and watchers', async () => {
  await bot.run()
  assert.equal(bot.lifecycle.state, 'ready')
  assert.equal(bot.server.listening, true)
  const before = globalThis.redis
  await bot.shutdown()
  assert.equal(bot.lifecycle.state, 'stopped')
  assert.equal(bot.server.listening, false)
  assert.equal(before.isOpen, false)
  assert.equal(bot.listenerCount('message'), 0)
  assert.equal(bot.fileTimers.size, 0)
})

test('required directory failure rejects bootstrap', async () => {
  const { ensureDirs } = await import('../../../lib/core/start.js')
  const sandbox = mkdtempSync(join(tmpdir(), 'xmg-dirs-'))
  const previous = process.cwd()
  try {
    mkdirSync(join(sandbox,'runtime'))
    writeFileSync(join(sandbox, 'runtime/temp'), 'not a directory')
    process.chdir(sandbox)
    await assert.rejects(ensureDirs(), /创建目录 temp 失败/)
  } finally {
    process.chdir(previous)
    rmSync(sandbox, { recursive: true, force: true })
  }
})

test('disabled storage fallback rejects without invoking process shutdown', async () => {
  const { Redis, redisInit } = await import('../../../lib/core/redis.js')
  const connect = Redis.prototype.connect
  const fallback = cfg.redis.redis_fallback
  const mode = process.env.JIULI_REDIS
  const exit = bot.exit
  let exits = 0
  try {
    delete process.env.JIULI_REDIS
    Redis.prototype.connect = async () => false
    cfg.redis.redis_fallback = false
    bot.exit = async () => { exits++ }
    await assert.rejects(redisInit(), /fallback disabled/)
    assert.equal(exits, 0)
  } finally {
    Redis.prototype.connect = connect
    cfg.redis.redis_fallback = fallback
    bot.exit = exit
    if (mode === undefined) delete process.env.JIULI_REDIS
    else process.env.JIULI_REDIS = mode
  }
})
test('template failure releases queue and content change invalidates cache',async()=>{
 const file=join(fixture,'template.html');writeFileSync(file,'one')
 assert.equal(Renderer.readTpl(file),'one')
 writeFileSync(file,'two');Renderer.watcher[file]?.emit('change',file)
 assert.equal(Renderer.readTpl(file),'two')
 await assert.rejects(Renderer.withTpl('fails',{saveId:'same'},async()=>{throw Error('render failed')}),/render failed/)
 assert.equal(await Renderer.withTpl('fails',{saveId:'same'},async()=>7),7)
 assert.equal(Renderer.tplQueue.size,0)
 await Renderer.dispose();assert.equal(Object.keys(Renderer.watcher).length,0)
})

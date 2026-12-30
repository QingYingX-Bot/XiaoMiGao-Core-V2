import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { EventEmitter } from 'node:events'
import sharp from 'sharp'
import { ShotiumBackend } from '../../../renderers/shotium/index.js'
import { RendererLoader } from '../../../lib/render/service.js'
import Renderer from '../../../lib/render/Renderer.js'
import util from '../../../lib/core/util.js'
import { inspectImage, summarizeImages, formatLabel } from '../../../lib/render/image.js'

const PNG = await sharp({ create: { width: 4, height: 3, channels: 3, background: { r: 255, g: 0, b: 0 } } }).png().toBuffer()
const JPEG = await sharp({ create: { width: 5, height: 2, channels: 3, background: { r: 0, g: 255, b: 0 } } }).jpeg().toBuffer()
const WEBP = await sharp({ create: { width: 6, height: 4, channels: 3, background: { r: 0, g: 0, b: 255 } } }).webp().toBuffer()

function setupTemp(t) {
  const previous = process.cwd()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'migao-render-cache-'))
  process.chdir(root)
  fs.mkdirSync('config', { recursive: true })
  fs.writeFileSync('config/plugins.yaml', 'file_watch: false\nlog_level: off\n')
  t.after(async () => {
    await Renderer.dispose().catch(() => {})
    process.chdir(previous)
    fs.rmSync(root, { recursive: true, force: true })
  })
  return root
}

function createTemplate(root, name = 'card.html', body = '{{@ documentHtml }}') {
  const file = path.join(root, name)
  fs.writeFileSync(file, body)
  return file
}

function fakeBackend(id, supportScript, render) {
  const backend = {
    id,
    type: 'image',
    support_script: supportScript,
    calls: 0,
    lastStats: undefined,
    async render(name, data) {
      backend.calls += 1
      return render(name, data, backend)
    },
  }
  return backend
}

function attachStats(buffer, stats) {
  Object.defineProperty(buffer, '__renderStats', { value: stats, configurable: true })
  return buffer
}

function createService(shot, browser, cache = { enabled: true, ttl_ms: 60000, max_entries: 20, disk: { enabled: false } }) {
  const service = new RendererLoader({ cache })
  service.loaded = true
  service.renderers.set('shotium', shot)
  service.renderers.set('puppeteer', browser)
  service.noscript_renderers = [shot, browser]
  service.script_renderers = [browser, shot]
  return service
}

test('image header inspection covers png jpeg webp and multi-page summaries', () => {
  assert.deepEqual(inspectImage(PNG), { format: 'png', width: 4, height: 3 })
  assert.deepEqual(inspectImage(JPEG), { format: 'jpeg', width: 5, height: 2 })
  assert.deepEqual(inspectImage(WEBP), { format: 'webp', width: 6, height: 4 })
  assert.equal(formatLabel('jpeg'), 'JPEG')
  const summary = summarizeImages([PNG, PNG], 'png')
  assert.deepEqual(summary, { format: 'png', width: 4, height: 6, pages: 2, bytes: PNG.length * 2 })
})

test('ShotiumBackend passes scale from config and request and attaches stats to the result', async (t) => {
  const root = setupTemp(t)
  const tplFile = createTemplate(root)
  const backend = new ShotiumBackend({ scale: 2, timeout: 1000 })
  const session = path.join(root, 'session')
  const dirs = {
    session,
    html: path.join(session, 'html'),
    output: path.join(session, 'output'),
    logs: path.join(session, 'logs'),
    tmp: path.join(session, 'tmp'),
  }
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true })
  backend.paths = dirs
  const sent = []
  const child = new EventEmitter()
  Object.assign(child, {
    pid: 12345,
    connected: true,
    exitCode: null,
    signalCode: null,
    stderr: new EventEmitter(),
    send(message, callback) {
      sent.push(message)
      if (message.stop) {
        child.exitCode = 0
        callback?.()
        return
      }
      callback?.()
      queueMicrotask(() => child.emit('message', {
        id: message.id,
        result: { image: PNG, stats: { failed: 0, timing: { render: 1, raster: 1, encode: 1 } } },
      }))
    },
  })
  backend.child = child
  child.on('message', message => {
    const item = backend.pending.get(message.id)
    if (!item) return
    clearTimeout(item.timer)
    backend.pending.delete(message.id)
    if (message.error) item.reject(new Error(message.error))
    else item.resolve(message.result)
  })
  t.after(async () => {
    backend.closed = true
    await backend.dispose().catch(() => {})
  })
  const first = await backend.render('fixture/default-scale', { tplFile, documentHtml: '<div>one</div>', selector: '#container', imgType: 'png', quality: 100 })
  assert.ok(Buffer.isBuffer(first))
  assert.equal(sent.at(-1).options.type, 'png')
  assert.equal(sent.at(-1).options.scale, 2)
  assert.equal(Object.hasOwn(sent.at(-1).options, 'quality'), false, 'PNG must not receive quality')
  assert.equal(first.__renderStats.failed, 0)
  assert.equal(backend.lastStats.failed, 0)

  await backend.render('fixture/default-png', { tplFile, documentHtml: '<div>default</div>', selector: '#container', quality: 100 })
  assert.equal(sent.at(-1).options.type, 'png')
  assert.equal(Object.hasOwn(sent.at(-1).options, 'quality'), false, 'default PNG must not receive quality')

  await backend.render('fixture/override-scale', { tplFile, documentHtml: '<div>two</div>', selector: '#container', imgType: 'png', scale: 1.5 })
  assert.equal(sent.at(-1).options.scale, 1.5)

  await backend.render('fixture/jpeg-quality', { tplFile, documentHtml: '<div>jpeg</div>', selector: '#container', imgType: 'jpeg', quality: 80 })
  assert.equal(sent.at(-1).options.type, 'jpeg')
  assert.equal(sent.at(-1).options.quality, 80)

  await backend.render('fixture/webp-quality', { tplFile, documentHtml: '<div>webp</div>', selector: '#container', imgType: 'webp', quality: 90 })
  assert.equal(sent.at(-1).options.type, 'webp')
  assert.equal(sent.at(-1).options.quality, 90)

  assert.equal(await backend.render('fixture/script', { tplFile, documentHtml: '<script>document.body.textContent="x"</script>', selector: '#container' }), false)
  assert.throws(() => new ShotiumBackend({ scale: 0 }), /Invalid Shotium scale/)
  await assert.rejects(backend.render('fixture/bad-scale', { tplFile, documentHtml: '<div>x</div>', selector: '#container', scale: 9 }), /Invalid Shotium scale/)
})

test('render service caches identical renders, differentiates options and logs MARK format/dimensions', async (t) => {
  const root = setupTemp(t)
  const tplFile = createTemplate(root)
  const events = []
  const logs = []
  const oldBot = globalThis.Bot
  globalThis.Bot = { statistics: { renderEvent: async sample => {
    events.push(sample)
    return { counts: { day: '今日', template: events.length, plugin: 8, total: 15, cache: sample.cacheHit ? 3 : undefined } }
  } } }
  t.after(() => { globalThis.Bot = oldBot })
  t.mock.method(util, 'makeLog', (level, message) => logs.push([level, String(message)]))

  const shot = fakeBackend('shotium', false, () => {
    const buf = Buffer.from(PNG)
    attachStats(buf, { failed: 0, timing: { render: 2, raster: 1, encode: 1 } })
    return buf
  })
  const browser = fakeBackend('puppeteer', true, () => Buffer.from(JPEG))
  const service = createService(shot, browser)
  t.after(() => service.stop())

  const data = { tplFile, documentHtml: '<div>one</div>', selector: '#container', imgType: 'png' }
  const first = await service.render('test/card', data)
  assert.ok(Buffer.isBuffer(first))
  assert.equal(shot.calls, 1)
  assert.equal(browser.calls, 0)
  const mark = logs.find(([level, message]) => level === 'mark' && message.startsWith('渲染完成 · test/card'))
  assert.ok(mark, 'render completion log must use MARK')
  assert.match(mark[1], /shotium/)
  assert.match(mark[1], /该模板今日第 1 次 · 插件\[test\] 8 次 · 全局 15 次/)
  assert.doesNotMatch(mark[1], /光栅|编码|布局/)
  assert.match(mark[1], /4×3 · PNG 95B/)
  const written = Renderer.dealTpl('test/card', { tplFile, documentHtml: '<div>log</div>', saveId: 'log' })
  assert.ok(written)
  const htmlLog = logs.find(([level, message]) => level === 'debug' && message.startsWith('HTML 已生成 · test/card'))
  assert.ok(htmlLog)
  assert.ok(!htmlLog[1].includes(tplFile), 'HTML log must not include the full template path')

  const second = await service.render('test/card', { ...data })
  assert.ok(Buffer.isBuffer(second))
  assert.equal(shot.calls, 1, 'identical render should hit memory cache')
  assert.equal(events.at(-1).cacheHit, true)
  assert.ok(logs.some(([, line]) => /缓存命中.*全局命中 3 次/.test(line)))
  assert.equal(events.at(-1).backend, 'shotium')
  assert.equal(events.at(-1).format, 'png')
  assert.equal(events.at(-1).pages, 1)

  await service.render('test/card', { ...data, documentHtml: '<div>two</div>' })
  assert.equal(shot.calls, 2, 'changed HTML must miss cache')
  await service.render('test/card', { ...data, scale: 2 })
  assert.equal(shot.calls, 3, 'changed scale must miss cache')
  await service.render('test/card', { ...data, imgType: 'webp', quality: 90 })
  assert.equal(shot.calls, 4, 'changed output options must miss cache')
  assert.ok(service.status().cache.hits >= 1)
})

test('disk render cache survives a new loader when enabled', async (t) => {
  const root = setupTemp(t)
  const tplFile = createTemplate(root)
  const cache = { enabled: true, ttl_ms: 60000, max_entries: 10, disk: { enabled: true, max_entries: 10 } }
  const shot = fakeBackend('shotium', false, () => Buffer.from(PNG))
  const browser = fakeBackend('puppeteer', true, () => Buffer.from(JPEG))
  const firstService = createService(shot, browser, cache)
  await firstService.render('disk/card', { tplFile, documentHtml: '<div>disk</div>', selector: '#container', imgType: 'png' })
  assert.equal(shot.calls, 1)
  await firstService.stop()

  const secondShot = fakeBackend('shotium', false, () => Buffer.from(PNG))
  const secondBrowser = fakeBackend('puppeteer', true, () => Buffer.from(JPEG))
  const secondService = createService(secondShot, secondBrowser, cache)
  const cached = await secondService.render('disk/card', { tplFile, documentHtml: '<div>disk</div>', selector: '#container', imgType: 'png' })
  assert.ok(Buffer.isBuffer(cached))
  assert.equal(secondShot.calls, 0)
  assert.equal(secondBrowser.calls, 0)
  assert.equal(secondService.status().cache.hits, 1)
  await secondService.stop()
})

test('script and embedded templates skip Shotium, and failed-resource templates fall back to Puppeteer once remembered', async (t) => {
  const root = setupTemp(t)
  const tplFile = createTemplate(root)
  const events = []
  const logs = []
  const oldBot = globalThis.Bot
  globalThis.Bot = { statistics: { renderEvent: sample => events.push(sample) } }
  t.after(() => { globalThis.Bot = oldBot })
  t.mock.method(util, 'makeLog', (level, message) => logs.push([level, String(message)]))

  const shot = fakeBackend('shotium', false, () => {
    const buf = Buffer.from(PNG)
    attachStats(buf, { failed: 2, timing: { render: 2, raster: 1, encode: 1 } })
    return buf
  })
  const browser = fakeBackend('puppeteer', true, () => Buffer.from(JPEG))
  const service = createService(shot, browser)
  t.after(() => service.stop())

  const fallback = await service.render('compat/card', { tplFile, documentHtml: '<div>fallback</div>', selector: '#container', imgType: 'png' })
  assert.deepEqual(fallback, JPEG, 'Puppeteer result must replace a Shotium render with failed resources')
  assert.equal(shot.calls, 1)
  assert.equal(browser.calls, 1)
  assert.equal(events.at(-1).backend, 'puppeteer')
  assert.equal(service.status().fallbacks.some(item => item.template === 'compat/card'), true)
  assert.ok(logs.some(([level, message]) => level === 'warn' && message.includes('Shotium 兼容性回退')))

  const second = await service.render('compat/card', { tplFile, documentHtml: '<div>fallback changed</div>', selector: '#container', imgType: 'png' })
  assert.deepEqual(second, JPEG)
  assert.equal(shot.calls, 1, 'remembered template must not try Shotium again')
  assert.equal(browser.calls, 2)

  const script = await service.render('compat/script', { tplFile, documentHtml: '<script>document.body.textContent="x"</script><div>script</div>', selector: '#container', imgType: 'png' })
  assert.deepEqual(script, JPEG)
  assert.equal(shot.calls, 1, 'documentHtml scripts must route directly to Puppeteer')

  const embedded = await service.render('compat/iframe', { tplFile, documentHtml: '<iframe src="about:blank"></iframe><div>frame</div>', selector: '#container', imgType: 'png' })
  assert.deepEqual(embedded, JPEG)
  assert.equal(shot.calls, 1, 'embedded documents should prefer Puppeteer')
})

test('transient Shotium worker errors do not permanently mark a template', async (t) => {
  const root = setupTemp(t)
  const tplFile = createTemplate(root)
  const logs = []
  t.mock.method(util, 'makeLog', (level, message) => logs.push([level, String(message)]))
  let fail = true
  const shot = fakeBackend('shotium', false, () => {
    if (fail) throw new Error('Shotium worker stopped')
    return Buffer.from(PNG)
  })
  const browser = fakeBackend('puppeteer', true, () => Buffer.from(JPEG))
  const service = createService(shot, browser)
  t.after(() => service.stop())

  const first = await service.render('compat/transient', { tplFile, documentHtml: '<div>one</div>', selector: '#container', imgType: 'png' })
  assert.deepEqual(first, JPEG)
  assert.equal(service.status().fallbacks.length, 0)
  fail = false
  const second = await service.render('compat/transient', { tplFile, documentHtml: '<div>two</div>', selector: '#container', imgType: 'png' })
  assert.deepEqual(second, PNG)
  assert.equal(shot.calls, 2, 'transient failure must allow Shotium to be tried again')
})

test('failed-resource Shotium output is kept when Puppeteer fallback also fails', async (t) => {
  const root = setupTemp(t)
  const tplFile = createTemplate(root)
  const shot = fakeBackend('shotium', false, () => {
    const buf = Buffer.from(PNG)
    attachStats(buf, { failed: 1, timing: { render: 1, raster: 1, encode: 1 } })
    return buf
  })
  const browser = fakeBackend('puppeteer', true, () => false)
  const service = createService(shot, browser)
  t.after(() => service.stop())
  const result = await service.render('compat/keep-shotium', { tplFile, documentHtml: '<div>keep</div>', selector: '#container', imgType: 'png' })
  assert.deepEqual(result, PNG)
  assert.equal(service.status().fallbacks.length, 0)
})

test('Puppeteer backend validates scale configuration', async () => {
  const { default: Puppeteer } = await import('../../../renderers/puppeteer/lib/puppeteer.js')
  assert.throws(() => new Puppeteer({ scale: 0 }), /Invalid Puppeteer scale/)
  assert.equal(new Puppeteer({ scale: 2 }).config.scale, 2)
})

test('disk cache enforces entry budget during concurrent writes without restart', async t => {
  setupTemp(t)
  const { RenderCache } = await import('../../../lib/render/cache.js')
  const { runtimePaths } = await import('../../../src/bootstrap/paths.js')
  const cache = new RenderCache({ disk: { enabled: true, max_entries: 2 } })
  const files = () => fs.readdirSync(path.join(runtimePaths().cache, 'render')).filter(name => name.endsWith('.json'))
  await Promise.all(['aa','bb','cc','dd'].map(key => cache.set(key, { images: [PNG], backend: 'test', format: 'png' })))
  assert.equal(files().length, 2)
  await cache.clear({ disk: true })
  assert.equal(files().length, 0)
})

test('memory byte budget respects LRU, multi-page images and oversized replacements', async () => {
  const { RenderCache } = await import('../../../lib/render/cache.js')
  const cache = new RenderCache({ max_bytes: 6 })
  const put = (key,...sizes) => cache.set(key, {backend:'test',format:'png',images:sizes.map(n => Buffer.alloc(n))})
  await put('a',1,2)
  await put('b',3)
  await cache.get('a')
  await put('c',2)
  assert.equal(await cache.get('b'),undefined)
  assert.equal(cache.status().bytes,5)
  await put('c',7)
  assert.equal(await cache.get('c'),undefined)
  assert.equal(cache.status().bytes,3)
})

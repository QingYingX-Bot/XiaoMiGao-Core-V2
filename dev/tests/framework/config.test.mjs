import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import chokidar from 'chokidar'
const fixture = fs.mkdtempSync(join(tmpdir(), 'xmg-config-'))
const previous = process.cwd()
process.chdir(fixture)
const watch = fs.watch, chokidarWatch = chokidar.watch
const { default: cfg } = await import('../../../lib/core/config/index.js')
const { after } = await import('node:test')
after(async () => { await cfg.close(); process.chdir(previous); fs.rmSync(fixture, { recursive: true, force: true }) })
test('configuration import and reads are side effect free; initialization preserves user values', async () => {
  assert.deepEqual(fs.readdirSync(fixture), [])
  assert.equal(typeof cfg.bot, 'object')
  assert.deepEqual(fs.readdirSync(fixture), [])
  fs.mkdirSync('config', { recursive: true })
  fs.writeFileSync('config/plugins.yaml', 'file_watch: false\nlog_level: off\n')
  cfg.initCfg(); cfg.initCfg()
  assert.equal(cfg.bot.file_watch, false)
  assert.equal(cfg.bot.proxyAddress, null)
  assert.equal(cfg.bot.msg_type_count, false)
  assert.equal(cfg.bot.slash_to_hash, true)
  assert.equal(cfg.bot['/→#'], undefined)
  assert.equal(cfg.getCompat().runtime, true)
  assert.equal(fs.watch, watch); assert.equal(chokidar.watch, chokidarWatch)
  assert.equal(Object.keys(cfg.watcher).length, 0)
})
test('invalid hot configuration preserves last valid snapshot', () => {
  const file = 'config/server.yaml'
  fs.writeFileSync(file, 'port: 0\n')
  cfg.reload(file, 'server')
  fs.writeFileSync(file, 'port: 70000\n')
  assert.throws(() => cfg.reload(file, 'server'), /Invalid port/)
  assert.equal(cfg.server.port, 0)
  fs.writeFileSync(file, '[')
  assert.throws(() => cfg.reload(file, 'server'))
  assert.equal(cfg.server.port, 0)
})
test('pending configuration save is flushed on close', async () => {
  const { default: makeConfig, closePluginConfigs } = await import('../../../lib/core/plugin-config.js')
  const { default: util } = await import('../../../lib/core/util.js')
  const item = await makeConfig('fixture', { value: 1 }, {}, { watch: false })
  item.config.value = 2
  const saving = item.configSave.call({ [util.debounceTime]: 5000 })
  await closePluginConfigs(); await saving
  assert.match(fs.readFileSync(item.configFile, 'utf8'), /value: 2/)
})
test('Level maps reuse handles and flush before close and reopen', async()=>{
 const {default:util}=await import('../../../lib/core/util.js')
 const first=await util.getMap(join(fixture,'map'))
 assert.equal(first,await util.getMap(join(fixture,'map')))
 const write=first.set('key',{value:7})
 await first.close();await write
 const next=await util.getMap(join(fixture,'map'))
 assert.deepEqual(next.get('key'),{value:7})
 await next.close()
})
test('shared extension configuration closes after its final owner and preserves pending save', async()=>{
 const {default:makeConfig}=await import('../../../lib/core/plugin-config.js')
 const {ResourceScope}=await import('../../../lib/core/resource-scope.js')
 const a=new ResourceScope('a'),b=new ResourceScope('b')
 const first=await makeConfig('owned',{value:1},{},{watch:true,resources:a})
 assert.equal(first,await makeConfig('owned',{}, {},{resources:b}))
 await a.close();assert.equal(first.watcher.closed,false)
 first.config.value=3;const saving=first.configSave()
 assert.deepEqual(await b.close(),[]);await saving
 assert.equal(first.watcher.closed,true);assert.match(fs.readFileSync(first.configFile,'utf8'),/value: 3/)
})
test('Level write errors are visible and do not commit in-memory state',async()=>{
 const {default:util}=await import('../../../lib/core/util.js')
 const map=await util.getMap(join(fixture,'map-error')),put=map.db.put.bind(map.db)
 map.db.put=async()=>{throw Error('write failed')}
 await assert.rejects(map.set('key',1),/write failed/);assert.equal(map.has('key'),false)
 map.db.put=put;await map.set('key',2);await map.close()
})
test('core config false zero empty arrays and deletion retain documented precedence',()=>{
 const file='config/groups.yaml'
 fs.writeFileSync(file,'default:\n  groupCD: 10\n  singleCD: 20\n"a:default":\n  groupCD: 30\ng:\n  groupCD: 40\n"a:g":\n  groupCD: 0\n  enable: []\n')
 cfg.reload(file,'groups');assert.equal(cfg.getGroup('a','g').groupCD,0);assert.deepEqual(cfg.getGroup('a','g').enable,[])
 fs.writeFileSync(file,'default:\n  groupCD: 10\n')
 cfg.reload(file,'groups');assert.equal(cfg.getGroup('a','g').groupCD,10)
})

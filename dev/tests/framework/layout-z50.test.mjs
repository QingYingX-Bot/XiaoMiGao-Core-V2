import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { runtimePaths, pluginData, assertDataLayout, adapterDataPath, adapterRuntimePath } from '../../../src/bootstrap/paths.js'

const script = fileURLToPath(new URL('../../../src/cli/maintenance/migrate-data.mjs', import.meta.url))
function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'migao-data-'))
  t.after(() => fs.rmSync(root, { recursive:true, force:true }))
  const write = (name, content = 'old') => {
    const file = join(root, name)
    fs.mkdirSync(join(file,'..'), {recursive:true})
    fs.writeFileSync(file, content)
  }
  const migrate = (...args) => execFileSync(process.execPath, [script,...args], {cwd:root, env:{},stdio:'pipe'}).toString()
  return {root, write, migrate}
}
test('runtime paths resolve independently and reject plugin traversal', t => {
  const {root} = fixture(t)
  const paths = runtimePaths(root, {MIGAO_DATA_DIR:'d',MIGAO_RUN_DIR:'r',MIGAO_TEMP_DIR:'t',MIGAO_LOG_DIR:'l'})
  assert.equal(adapterDataPath(paths,'demo','one'),join(root,'d/adapters/demo/one'))
  assert.equal(adapterRuntimePath(paths,'demo','one'),join(root,'r/adapters/demo/one'))
  assert.equal(paths.logs,join(root,'l'))
  assert.equal(paths.temp,join(root,'t'))
  assert.equal(pluginData('a/b',paths),join(root,'d/plugins/a/b'))
  for (const n of ['..','a/../b','a//b','/abs','a\\b']) assert.throws(()=>pluginData(n,paths))
})
test('offline move preserves pending, bindings, old uin, metadata and unknown data with backup', t => {
  const {root,write,migrate} = fixture(t)
  const paths = runtimePaths(root,{})
  const entries = {
    'stdin/history':'adapters/stdin/history',
    'framework/count-batches/b.json':'framework/statistics/pending/b.json',
    'messageJson/x':'plugins/keywords/x',
    'plugins/system/mys-ck.json':'plugins/mys-compat/mys-ck.json',
    'db/unknown':'db/unknown'
  }
  for (const source in entries) write('data/'+source,source)
  assert.throws(()=>assertDataLayout(paths))
  migrate()
  assert.deepEqual(fs.readdirSync(root),['data'])
  const backup = migrate('--apply').split('Backup: ')[1].trim()
  assertDataLayout(paths)
  for (const [source,target] of Object.entries(entries)) {
    assert.equal(fs.readFileSync(join(backup,source),'utf8'),source)
    assert.equal(fs.readFileSync(join(paths.data,target),'utf8'),source)
  }
  assert.match(migrate('--apply'),/moves 0/)
})
test('migration refuses existing destinations, active admin, links and unknown databases', t => {
  for (const name of ['data/adapters/stdin/history','data/framework/statistics/pending/x','link']) {
    const {root,write,migrate}=fixture(t)
    write('data/stdin/history')
    if(name==='link') fs.symlinkSync(root,join(root,'data/link'))
    else {
      if (name.includes('framework/statistics')) write('data/framework/count-batches/x')
      write(name)
    }
    assert.throws(()=>migrate('--apply'))
    assert.equal(fs.readFileSync(join(root,'data/stdin/history'),'utf8'),'old')
    assert.ok(!fs.existsSync(join(root,'data.migration-lock')))
  }
})
test('stdin serializes and limits new history and omits credentials',async t=>{
  const {root}=fixture(t)
  const prev=globalThis.Bot
  t.after(()=>{globalThis.Bot=prev})
  globalThis.Bot={adapter:[],host:{paths:runtimePaths(root,{})},mkdir:dir=>fs.mkdirSync(dir,{recursive:true}), makeLog(){}}
  await import('../../../plugins/adapter/stdin.js')
  const adapter=Bot.adapter[0]
  let dispatched=0
  Bot.em=()=>{dispatched++}
  adapter.message('password=private')
  assert.equal(dispatched,0)
  const file=join(adapter.path,'history')
  await adapter.ensureDir()
  fs.writeFileSync(file,'1:item\n'.repeat(500))
  for(const line of ['#设置主人 abc','token xyz','hello','world'])adapter.appendHistory(line)
  await adapter.stop()
  const rows=fs.readFileSync(file,'utf8').trim().split('\n')
  assert.equal(rows.length,500)
  assert.deepEqual(rows.slice(-2).map(r=>r.split(':')[1]),['hello','world'])
  assert.doesNotMatch(rows.join(''),/abc|xyz/)
  assert.equal(fs.statSync(file).mode & 0o777,0o600)
})
test('builtin gates apply to scan and direct reload without filtering independent plugins', async t=>{
  const {root,write}=fixture(t)
  const cwd=process.cwd()
  process.chdir(root)
  t.after(()=>process.chdir(cwd))
  for(const f of ['adapter/stdin','adapter/OneBotv11','system/add','system/mys-ck-compat','other/update','custom/index'])write('plugins/'+f+'.js')
  const {default:cfg}=await import('../../../lib/core/config/index.js')
  const {PluginsLoader}=await import('../../../lib/core/loader.js')
  t.after(()=>cfg.close())
  const loader=new PluginsLoader()
  const scan=async()=> (await loader.getPlugins()).map(f=>f.name).sort()
  assert.deepEqual(await scan(),['adapter/stdin.js','custom'])
  assert.equal(await loader.reloadKey('adapter/OneBotv11.js'),false)
  assert.equal(await loader.changePlugin('system/add.js'),false)
  write('config/plugins.yaml','builtin_adapters: [OneBotv11]\ndisabled_system: []\n')
  cfg.invalidate('plugins')
  assert.deepEqual(await scan(),['adapter/OneBotv11.js','custom','system/add.js','system/mys-ck-compat.js'])
})
test('log paths remain anchored after a fixture restores cwd',async t=>{
  const {root}=fixture(t)
  const {setLogDir,runtimeLogPath}=await import('../../../lib/core/log.js')
  const previous=process.cwd()
  try { process.chdir(root); setLogDir('nested-logs') } finally { process.chdir(previous) }
  assert.equal(runtimeLogPath('date'),join(root,'nested-logs/migao.date.log'))
})
test('CommonJS forwarding resolves compiled segment before global injection',async()=>{
  const {createRequire}=await import('node:module')
  assert.equal(createRequire(import.meta.url)('oicq').segment.text('hello').text,'hello')
})

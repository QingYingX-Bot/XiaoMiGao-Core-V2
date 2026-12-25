import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {mergeConfig, readObject, writeObject, defaultRoot} from '../../../src/bootstrap/config-layout.js'
import {Cfg} from '../../../lib/core/config/index.js'
import {applyTune,revertTune,readTune} from '../../../src/bootstrap/tune.js'
import {ensurePm2Config} from '../../../src/bootstrap/instance-config.js'

const repo=fileURLToPath(new URL('../../../',import.meta.url))
function setup(t) {
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'migao-layout-'))
 const root=path.join(cwd,'custom')
 const f=name=>path.join(root,name+'.yaml')
 const env={...process.env,MIGAO_CONFIG_DIR:root,MIGAO_RUNTIME_DIR:cwd,MIGAO_PLUGINS_DIR:path.join(repo,'plugins')}
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}))
 function run(args,ok=true) {
  const res=spawnSync(process.execPath,[path.join(repo,'migao.mjs'),...args.split(' ')],{cwd,env,encoding:'utf8'})
  assert.equal(res.status===0,ok,res.stderr)
  return res.stdout+res.stderr
 }
 return {cwd,root,f,run}
}
test('migrate preserves nested settings, merges legacy precedence, rejects conflicting targets and is idempotent',t=>{
 const {f,run,root}=setup(t)
 writeObject(f('config/jiuli'),{perf:{metrics:true,load_concurrency:2}})
 writeObject(f('config/migao'),{perf:{load_concurrency:4},redis_fallback:false})
 writeObject(f('config/bot'),{chromium_path:'/custom/browser',file_watch:false,log_level:'warn'})
 writeObject(f('config/redis'),{db:6,password:'hidden-fixture'})
 writeObject(f('config/other'),{master:['100:private-fixture']})
 run('config check',false)
 run('config migrate --dry')
 assert.deepEqual(fs.readdirSync(root),['config'])
 writeObject(f('permissions'),{master:[]})
 run('config migrate',false)
 assert.ok(fs.existsSync(f('config/other')))
 fs.unlinkSync(f('permissions'))
 run('config migrate')
 assert.equal(readObject(f('plugins')).perf.load_concurrency,4)
 assert.equal(readObject(f('core')).perf.metrics,true)
 assert.equal(readObject(f('renderers/puppeteer')).chromiumPath,'/custom/browser')
 assert.deepEqual(readObject(f('redis')),{db:6,password:'hidden-fixture',redis_fallback:false})
 assert.equal(readObject(f('permissions')).master[0],'100:private-fixture')
 for(const action of ['list','check','show','diff'])assert.doesNotMatch(run('config '+action),/private-fixture|hidden-fixture/)
 assert.match(run('config migrate'),/无待迁移/)
})
test('flat legacy directory migrates in place with Redis preserved',t=>{
 const {f,run}=setup(t)
 writeObject(f('other'),{masterQQ:['stdin']})
 writeObject(f('redis'),{db:11})
 run('config migrate')
 assert.equal(readObject(f('redis')).db,11)
 assert.equal(readObject(f('permissions')).masterQQ[0],'stdin')
 run('config check')
})
test('custom root owner, tune and PM2 writes agree and preserve arbitrary fields',t=>{
 const {cwd,root,f}=setup(t)
 const prev=process.env.MIGAO_CONFIG_DIR
 process.env.MIGAO_CONFIG_DIR=root
 t.after(()=>{if(prev===undefined)delete process.env.MIGAO_CONFIG_DIR;else process.env.MIGAO_CONFIG_DIR=prev})
 const cfg=new Cfg()
 writeObject(f('permissions'),{master:[],custom:'untouched'})
 assert.deepEqual({...cfg.master},{})
 cfg.updatePermissions(v=>v.master.push('100:100:abc'))
 assert.deepEqual({...cfg.master},{'100':['100:abc']})
 assert.equal(readObject(f('permissions')).custom,'untouched')
 assert.equal(fs.statSync(f('permissions')).mode&0o777,0o600)
 const pm=ensurePm2Config(repo,cwd,'fixture')
 assert.equal(pm,f('pm2'))
 const original=fs.readFileSync(pm)
 assert.equal(readObject(pm).apps[0].env.MIGAO_CONFIG_DIR,root)
 applyTune(cwd,{name:'fixture',heap:233})
 assert.equal(readObject(f('core')).max_old_space_size,233)
 assert.match(readObject(pm).apps[0].node_args,/233/)
 revertTune(cwd)
 assert.deepEqual(fs.readFileSync(pm),original)
 assert.ok(!fs.existsSync(path.join(cwd,'config')))
})
test('defaults are independent of instance overlays and lists are replaced',()=>{
 const base={x:{list:[1,2],v:1,optional:2}}
 const result=mergeConfig(base,{x:{list:[],optional:null}})
 assert.deepEqual(result,{x:{list:[],v:1,optional:null}})
 assert.equal(base.x.list.length,2)
 assert.throws(()=>mergeConfig(JSON.parse('{"__proto__":{}}')))
 assert.equal(readObject(path.join(defaultRoot,'redis.yaml')).db,9)
})
test('migration rolls back files already written when a later parent is unavailable',t=>{
 const {root,f,run}=setup(t)
 writeObject(f('config/bot'),{log_level:'warn'})
 writeObject(f('config/milky'),{enable:false})
 fs.writeFileSync(path.join(root,'adapters'),'reserved')
 run('config migrate',false)
 assert.equal(readObject(f('config/bot')).log_level,'warn')
 assert.equal(readObject(f('config/milky')).enable,false)
 assert.ok(!fs.existsSync(f('logger')))
})
test('system master writes both fields together and preserves a final master',async t=>{
 const {f,root}=setup(t)
 const prev=process.env.MIGAO_CONFIG_DIR
 process.env.MIGAO_CONFIG_DIR=root
 t.after(()=>{if(prev===undefined)delete process.env.MIGAO_CONFIG_DIR;else process.env.MIGAO_CONFIG_DIR=prev})
 const Master=(await import('../../../plugins/system/master.js')).default
 const master=new Master()
 master.e={self_id:'123'}
 writeObject(f('permissions'),{master:'stdin:stdin',masterQQ:'stdin'})
 await master.edit('abcdef:ghi')
 await master.edit('abcdef:ghi')
 assert.deepEqual(readObject(f('permissions')).master,['stdin:stdin','123:abcdef:ghi'])
 await master.edit('abcdef:ghi',true)
 assert.deepEqual(readObject(f('permissions')).masterQQ,['stdin'])
 master.e.self_id='stdin'
 await assert.rejects(master.edit('stdin',true),/至少/)
 assert.deepEqual(readObject(f('permissions')).master,['stdin:stdin'])
})
test('config check rejects invalid backend and adapter limits before startup',t=>{
 const {f,run}=setup(t)
 for(const [section,data] of Object.entries({
   'renderers/shotium':{log:{retention_days:1.5}},
   'renderers/puppeteer':{args:'bad'},
   'adapters/milky':{port:80000},
   'adapters/satori':{enable:'false'},
   plugins:{perf:{once_instance:'true'}},
   storage:{logging:1}
 })){
  writeObject(f(section),data)
  assert.match(run('config check',false),/Invalid/)
  fs.unlinkSync(f(section))
 }
 run('config check')
})

test('Z19 typed limits reject null and malformed permission lists without replacing cached values',t=>{
 const {root,f}=setup(t)
 const cfg=new Cfg()
 Object.defineProperty(cfg,'userDir',{value:root})
 const initial=cfg.redis
 for(const [section,data] of [
   ['redis',{db:null}],['server',{port:null}],['plugins',{perf:{load_concurrency:null}}],
   ['permissions',{master:[{}]}],['permissions',{masterQQ:['']}],['logger',{log_level:42}],
   ['groups',{default:{enable:[false]}}],['renderer',{concurrency:null}]
 ]){
   writeObject(f(section),data)
   assert.throws(()=>cfg.reload(f(section),section),/Invalid/)
 }
 assert.equal(cfg.redis,initial)
 assert.equal(cfg.redis.db,9)
})
test('Z21 plugin watcher removes stale fields, restores defaults on unlink and accepts recreation',async t=>{
 const {root,f}=setup(t)
 const prev=process.env.MIGAO_CONFIG_DIR
 process.env.MIGAO_CONFIG_DIR=root
 const {default:makeConfig,closePluginConfigs}=await import('../../../lib/core/plugin-config.js')
 t.after(async()=>{await closePluginConfigs();if(prev===undefined)delete process.env.MIGAO_CONFIG_DIR;else process.env.MIGAO_CONFIG_DIR=prev})
 const {once}=await import('node:events')
 const file=f('plugins/sample')
 writeObject(file,{custom:1,nested:{x:2,y:3}})
 const item=await makeConfig('sample',{nested:{x:1}},{fixed:4},{watch:true})
 await once(item.watcher,'ready')
 const identity=item.config
 async function change(event,fn){
   await new Promise(r=>setTimeout(r,150))
   const seen=once(item.watcher,event,{signal:AbortSignal.timeout(5000)})
   fn();await seen.catch(()=>assert.fail('missing watcher event '+event));await item.onChange.flush()
   assert.equal(item.config,identity)
 }
 await change('change',()=>fs.writeFileSync(file,'nested: {x: 5}\nfixed: 0\n'))
 assert.deepEqual(identity,{nested:{x:5},fixed:4})
 await change('change',()=>fs.writeFileSync(file,'['))
 assert.equal(identity.nested.x,5)
 await change('unlink',()=>fs.unlinkSync(file))
 assert.deepEqual(identity,{nested:{x:1},fixed:4})
 await change('add',()=>writeObject(file,{x:0}))
 assert.equal(identity.x,0)
})
test('Z22 tune targets only one PM2 app in JSON and YAML, with and without backups',t=>{
 const {cwd}=setup(t)
 const pm=path.join(cwd,'config/pm2.yaml')
 const sibling={name:'sibling',node_args:'--trace-warnings',max_memory_restart:'123M'}
 const app={name:'worker',node_args:['--trace-gc','--max-old-space-size','222'],max_memory_restart:'999M'}
 writeObject(pm,{apps:[sibling,app]})
 assert.throws(()=>readTune(cwd,{name:'absent'}),/目标进程/)
 assert.throws(()=>applyTune(cwd,{name:'absent'}),/目标进程/)
 assert.ok(!fs.existsSync(path.join(cwd,'config/core.yaml')))
 applyTune(cwd,{name:'worker',heap:321})
 const current=readObject(pm)
 assert.deepEqual(current.apps[0],sibling)
 assert.deepEqual(current.apps[1].node_args,['--trace-gc','--max-old-space-size=321'])
 current.apps[0].extra=true
 writeObject(pm,current)
 revertTune(cwd,{name:'worker'})
 assert.deepEqual(readObject(pm).apps,[{...sibling,extra:true},app])
 fs.writeFileSync(pm,JSON.stringify({apps:[sibling,{...app,node_args:'--trace-gc --max-old-space-size=777'}]}))
 revertTune(cwd,{name:'worker'})
 assert.deepEqual(readObject(pm).apps,[sibling,{...app,node_args:'--trace-gc',max_memory_restart:'512M'}])
})
test('Z24 mixed legacy roots and already identical invalid targets fail before moving any source',t=>{
 const {run,f}=setup(t)
 writeObject(f('other'),{master:[]})
 writeObject(f('config/redis'),{db:null})
 run('config migrate --dry',false)
 fs.unlinkSync(f('other'))
 writeObject(f('redis'),{db:null})
 run('config migrate',false)
 assert.ok(fs.existsSync(f('config/redis')))
 fs.unlinkSync(f('config/redis'));fs.unlinkSync(f('redis'))
 writeObject(f('config/bot'),{puppeteer_timeout:123,chromium_path:'/browser'})
 writeObject(f('renderers/puppeteer'),{puppeteerTimeout:0})
 run('config migrate')
 assert.equal(readObject(f('renderers/puppeteer')).puppeteerTimeout,0)
})
test('Z24 PM2 diagnostics validate the selected runtime paths, interpreter, process and config root',t=>{
 const {run,f,cwd,root}=setup(t)
 const app={name:'MiGao',cwd,script:path.join(repo,'app.js'),interpreter:process.execPath,env:{MIGAO_CONFIG_DIR:root}}
 for(const apps of [[app,app],...[{name:'other'},{script:'missing'},{cwd:repo},{interpreter:'missing-binary-fixture'},{env:{MIGAO_CONFIG_DIR:repo}}].map(p=>[{...app,...p}])]){
  writeObject(f('pm2'),{apps});run('config check',false)
 }
 writeObject(f('pm2'),{});run('config check',false)
 writeObject(f('pm2'),{apps:[app]});run('config check')
})

test('Z30 legacy owner maps migrate only once and cannot shadow active grants',async()=>{
 const {splitLegacy}=await import('../../../src/bootstrap/config-layout.js')
 const {validateConfig}=await import('../../../lib/core/config/validate.js')
 const legacy={masters:{'100':['100:user']},masterQQs:[123]}
 assert.deepEqual(splitLegacy('other',legacy),{permissions:{master:['100:100:user'],masterQQ:[123]}})
 assert.throws(()=>splitLegacy('other',{...legacy,master:['100:another']}),/Conflicting/)
 assert.throws(()=>splitLegacy('other',{masters:{bot:[null]}}))
 for(const value of [{masters:{}},{masterQQs:[]}])assert.throws(()=>validateConfig('permissions',value,'fixture'))
})

test('Z28 debounce honors delay, coalescing, zero override, flush and cancel',async t=>{
 const {default:util}=await import('../../../lib/core/util.js')
 t.mock.timers.enable({apis:['setTimeout']})
 const seen=[]
 const fn=util.debounce(v=>seen.push(v),2000)
 const a=fn('a')
 t.mock.timers.tick(1999)
 const b=fn('b')
 t.mock.timers.tick(1999)
 await Promise.resolve()
 assert.deepEqual(seen,[])
 t.mock.timers.tick(1)
 await Promise.all([a,b])
 const c=fn.call({[util.debounceTime]:0},'c')
 t.mock.timers.tick(0)
 await c
 const d=fn('d')
 await fn.flush()
 await d
 const e=fn('e')
 fn.cancel()
 await e
 assert.deepEqual(seen,['b','c','d'])
})

test('Z31 a lost or damaged receipt-backed file never triggers a blanket reset',t=>{
 const {cwd}=setup(t)
 const pm=path.join(cwd,'config/pm2.yaml')
 const core=path.join(cwd,'config/core.yaml')
 writeObject(pm,{apps:[{name:'MiGao',node_args:'--trace-gc'}]})
 writeObject(core,{max_old_space_size:876})
 applyTune(cwd,{heap:333})
 const bak=pm+'.tune-bak'
 const saved=fs.readFileSync(bak)
 fs.rmSync(bak)
 const partial=revertTune(cwd)
 assert.match(partial.issues.join(),/缺失/)
 assert.equal(readObject(core).max_old_space_size,876)
 assert.match(readObject(pm).apps[0].node_args,/333/)
 fs.writeFileSync(bak,'apps: []')
 assert.match(revertTune(cwd).issues.join(),/损坏/)
 assert.equal(readObject(core).max_old_space_size,876)
 fs.writeFileSync(bak,saved)
 assert.deepEqual(revertTune(cwd).issues,[])
 assert.deepEqual(fs.readFileSync(pm),saved)
 assert.ok(!fs.existsSync(bak+'.sha256'))
})

test('Z32 selected PM2 entry must be the installation app.js run by Node',async t=>{
 const {checkInstance}=await import('../../../src/bootstrap/instance-config.js')
 const {cwd}=setup(t)
 const app={name:'MiGao',script:path.join(repo,'app.js'),interpreter:process.execPath}
 checkInstance({apps:[app]},cwd)
 for(const patch of [{script:path.join(repo,'README.md')},{script:path.join(repo,'src/bootstrap/tune.js')},
   {interpreter:'/bin/sh'},{interpreter:'none'},{env:{XMG_RUNTIME_DIR:repo}},{env:{XMG_PROCESS_NAME:'other'}}])
   assert.throws(()=>checkInstance({apps:[{...app,...patch}]},cwd))
})

test('Z33 a child inherits an absolute instance directory with either runtime variable',async t=>{
 const {runtimeDirectory}=await import('../../../src/bootstrap/instance-config.js')
 const {cwd}=setup(t)
 for(const key of ['MIGAO_RUNTIME_DIR','XMG_RUNTIME_DIR']){
  const env={[key]:path.relative(process.cwd(),cwd)}
  assert.equal(runtimeDirectory(repo,env),cwd)
  assert.equal(env.MIGAO_RUNTIME_DIR,cwd)
  const child=spawnSync(process.execPath,['--input-type=module','-e',
    'import {runtimeDirectory} from '+JSON.stringify(new URL('../../../src/bootstrap/instance-config.js',import.meta.url).href)+'; console.log(runtimeDirectory("."))'],
    {cwd,env,encoding:'utf8'})
  assert.equal(child.stdout.trim(),cwd)
 }
})

test('Z29 skip Snap launchers, symlinks and shell wrappers, accept the next executable',async t=>{
 const {default:discovery}=await import('../../../src/bootstrap/browser-discovery.cjs')
 const {cwd}=setup(t)
 const script=path.join(cwd,'chromium-browser')
 fs.writeFileSync(script,'#!/bin/sh\nexec /snap/bin/chromium "$@"\n',{mode:0o755})
 fs.symlinkSync(script,path.join(cwd,'chromium'))
 assert.equal(discovery.findBrowser(cwd,script),undefined)
 assert.equal(discovery.isSnapBrowser('/snap/bin/chromium'),true)
 const valid=path.join(cwd,'google-chrome')
 fs.writeFileSync(valid,'#!/bin/sh\nexit 0\n',{mode:0o755})
 assert.equal(discovery.findBrowser(cwd,script),valid)
})

test('Z34 raw migration rejects malformed input before splitting, merging or archiving',async t=>{
 const {f,run,root}=setup(t)
 const {splitLegacy}=await import('../../../src/bootstrap/config-layout.js')
 for(const perf of [null,[],42,'ab']) assert.throws(()=>splitLegacy('migao',{perf}),/perf/)
 writeObject(f('config/migao'),{perf:{load_concurrency:4}})
 const source=f('config/jiuli')
 for(const text of ['null','[]','perf: null','perf: ab','perf: []','perf: {load_concurrency: 0}']){
  fs.writeFileSync(source,text)
  for(const action of ['config migrate --dry','config migrate']){
   run(action,false)
   assert.equal(fs.readFileSync(source,'utf8'),text)
   assert.deepEqual(fs.readdirSync(root),['config'])
  }
 }
 fs.unlinkSync(source)
 writeObject(f('config/other'),{masters:{'100':['100:user']},masterQQs:['stdin']})
 run('config migrate --dry')
 run('config migrate')
 assert.deepEqual(readObject(f('permissions')),{master:['100:100:user'],masterQQ:['stdin']})
})

test('Z36/Z37 reject malformed scoped grants and ambiguous interpreter aliases',async()=>{
 const {validateConfig}=await import('../../../lib/core/config/validate.js')
 const {checkInstance}=await import('../../../src/bootstrap/instance-config.js')
 for(const master of [123,'foo',':u','b:','b:  ','a::b',['bot:u',123]])
  assert.throws(()=>validateConfig('permissions',{master},'fixture'),/master/)
 validateConfig('permissions',{master:['stdin:stdin','100:100:open'],masterQQ:123},'fixture')
 const app={name:'MiGao',script:path.join(repo,'app.js'),exec_interpreter:process.execPath}
 checkInstance({apps:[app]})
 for(const patch of [{exec_interpreter:'/bin/sh'},{interpreter:'node'},{exec_interpreter:null}])
  assert.throws(()=>checkInstance({apps:[{...app,...patch}]}),/interpreter/)
})

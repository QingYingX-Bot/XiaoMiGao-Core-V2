import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
const previous=process.cwd(),dir=fs.mkdtempSync(join(tmpdir(),'migao-owner-'));process.chdir(dir)
const {default:Bot}=await import('../../../lib/core/bot.js')
const {default:cfg,Cfg}=await import('../../../lib/core/config/index.js')
const {PluginsLoader}=await import('../../../lib/core/loader.js')
const {default:Plugin}=await import('../../../lib/core/plugin.js')
const {runAsLoading}=await import('../../../lib/core/loading.js')
const bot=new Bot();globalThis.Bot=bot
const {setLog}=await import('../../../lib/core/log.js');setLog('off')
after(async()=>{await bot.shutdown();await cfg.close();process.chdir(previous);fs.rmSync(dir,{recursive:true,force:true})})
test('unload waits for admitted owner task; unrelated scheduled jobs retain identity',async()=>{
 const loader=new PluginsLoader();let release,closed=0
 class A extends Plugin{constructor(){super({name:'a'})}onUnload(){closed++}}
 class B extends Plugin{constructor(){super({name:'b'});this.task={cron:'0 0 * * *',fnc:()=>{}}}}
 await loader.loadPlugin({name:'a',path:'a'},A);await loader.loadPlugin({name:'b',path:'b'},B);loader.createTask()
 const job=loader.task[0].job
 const running=loader.startTask('a',{__owner:'a',fnc:()=>new Promise(r=>release=r)})
 const unloading=loader.unloadPlugin('a');await new Promise(r=>setImmediate(r));assert.equal(closed,0)
 release();await Promise.all([running,unloading]);assert.equal(closed,1)
 loader.createTask();assert.equal(loader.task[0].job,job);await loader.stop()
})
test('retired initialization context cannot register resources into a replacement generation',async()=>{
 let release
 const late=runAsLoading('generation',async()=>{await new Promise(r=>release=r);assert.throws(()=>bot.on('late',()=>{}),/generation retired/)})
 bot.cleanupPluginResources('generation')
 runAsLoading('generation',()=>bot.on('current',()=>{}))
 release();await late;assert.equal(bot.listenerCount('late'),0);assert.equal(bot.listenerCount('current'),1)
 bot.cleanupPluginResources('generation')
})
test('split core and plugin settings retain independent precedence',async()=>{
 const root=join(dir,'config-check');fs.mkdirSync(root,{recursive:true});fs.writeFileSync(join(root,'plugins.yaml'),'file_watch: false\nperf:\n  load_concurrency: 2\n')
 const old=process.env.MIGAO_CONFIG_DIR;process.env.MIGAO_CONFIG_DIR=root
 const config=new Cfg()
 try{
  fs.writeFileSync(join(root,'core.yaml'),'file_watch: false\n');config.initCfg()
  assert.equal(config.getPerf().event_max_pending,256)
  fs.writeFileSync(join(root,'core.yaml'),'perf:\n  event_max_pending: 7\n');config.reload(join(root,'core.yaml'),'core')
  assert.equal(config.getPerf().event_max_pending,7);assert.equal(config.getPerf().load_concurrency,2)
  fs.unlinkSync(join(root,'core.yaml'));config.reload(join(root,'core.yaml'),'core');assert.equal(config.getPerf().event_max_pending,256)
  fs.writeFileSync(join(root,'core.yaml'),'perf:\n  load_concurrency: -1\n');assert.throws(()=>config.reload(join(root,'core.yaml'),'core'),/Invalid/)
  assert.equal(config.getPerf().load_concurrency,2)
 }finally{await config.close();if(old===undefined)delete process.env.MIGAO_CONFIG_DIR;else process.env.MIGAO_CONFIG_DIR=old}
})

test('configuration reacquisition waits for an old owner pending save',async()=>{
 const {default:makeConfig}=await import('../../../lib/core/plugin-config.js')
 const {ResourceScope}=await import('../../../lib/core/resource-scope.js')
 const a=new ResourceScope('old'),b=new ResourceScope('new')
 const old=await makeConfig('race',{value:1},{},{watch:false,resources:a})
 old.config.value=9;const save=old.configSave()
 const closing=a.close(),opening=makeConfig('race',{value:0},{},{watch:false,resources:b})
 await closing;await save;const next=await opening
 assert.notEqual(next,old);assert.equal(next.config.value,9)
 await b.close()
})

test('fresh configuration defaults to Redis DB 9 and preserves an existing DB selection',async()=>{
 const root=join(dir,'db-default');fs.mkdirSync(root,{recursive:true});fs.writeFileSync(join(root,'core.yaml'),'file_watch: false\n')
 const old=process.env.MIGAO_CONFIG_DIR;process.env.MIGAO_CONFIG_DIR=root
 const config=new Cfg()
 try{config.initCfg();assert.equal(config.redis.db,9);fs.writeFileSync(join(root,'redis.yaml'),'db: 3\n');config.reload(join(root,'redis.yaml'),'redis');config.initCfg();assert.equal(config.redis.db,3)}
 finally{await config.close();if(old===undefined)delete process.env.MIGAO_CONFIG_DIR;else process.env.MIGAO_CONFIG_DIR=old}
})

test('tuning writes the instance renderer configuration and accepts CLI generated JSON PM2 files',async()=>{
 const {applyTune,readTune,revertTune}=await import('../../../src/bootstrap/tune.js')
 const root=join(dir,'tune');fs.mkdirSync(join(root,'config'),{recursive:true})
 const original=JSON.stringify({apps:[{name:'MiGao',script:'/installation/app.js'}]})
 fs.writeFileSync(join(root,'config/pm2.yaml'),original)
 applyTune(root,{heap:512,idle:0,restartNum:50})
 assert.deepEqual(readTune(root),{heap:512,idle:0,restartNum:50})
 const YAML=(await import('yaml')).default
 assert.equal(YAML.parse(fs.readFileSync(join(root,'config/pm2.yaml'),'utf8')).apps[0].node_args,'--max-old-space-size=512')
 revertTune(root);assert.equal(fs.readFileSync(join(root,'config/pm2.yaml'),'utf8'),original)
})
test('notice and request subtypes dispatch from leaf to root',async()=>{
 for(const type of ['notice','request']){
  const seen=[],event={post_type:type,[type+'_type']:'group',sub_type:'action',self_id:'fixture'}
  const names=[`${type}.group.action`,`${type}.group`,type]
  for(const name of names)bot.on(name,()=>seen.push(name))
  await bot.dispatch(event);assert.deepEqual(seen,names)
  for(const name of names)bot.removeAllListeners(name)
 }
})

test('closeout: unloading a hung owner cleans resources and keeps it isolated',async()=>{
 const loader=new PluginsLoader();let release,closed=0
 class A extends Plugin{constructor(){super({name:'hung'})}onUnload(){closed++}}
 await loader.loadPlugin({name:'hung',path:'hung'},A)
 const running=loader.startTask('hung',{__owner:'hung',fnc:()=>new Promise(r=>release=r)})
 await new Promise(r=>setImmediate(r))
 await assert.rejects(loader.unloadPlugin('hung'),/remains isolated/)
 assert.equal(closed,1);assert.equal(loader.priority.length,0);assert.equal(loader.extensionStates.get('hung'),'failed')
 await assert.rejects(loader.loadPlugin({name:'hung',path:'hung'},A),/isolated/)
 release();await running;await loader.stop()
})
test('closeout: active extension cannot await its own unload and unrelated owner can unload',async()=>{
 const loader=new PluginsLoader();let release,closed=0;const errors=[]
 class A extends Plugin{constructor(){super({name:'a'})}}
 class B extends Plugin{constructor(){super({name:'b'})}onUnload(){closed++}}
 await loader.loadPlugin({name:'a',path:'a'},A);await loader.loadPlugin({name:'b',path:'b'},B)
 const running=loader.startTask('a',{__owner:'a',fnc:async()=>{
  for(const operation of [()=>loader.unloadPlugin('a'),()=>loader.changePlugin('a')]){try{operation()}catch(error){errors.push(error.message)}}
  await new Promise(r=>release=r)
 }})
 await new Promise(r=>setImmediate(r));await loader.unloadPlugin('b');assert.equal(closed,1)
 release();await running;assert.equal(errors.length,2);assert.ok(errors.every(e=>e.includes('active handler')));await loader.stop()
})

test('closeout: failing onUnload reports failure after removing remaining owner resources',async()=>{
 const loader=new PluginsLoader();let disposed=0
 class A extends Plugin{constructor(){super({name:'fails'})}init(){this.resources.defer('extra',()=>disposed++)}onUnload(){throw Error('fixture unload failure')}}
 await loader.loadPlugin({name:'fails',path:'fails'},A)
 await assert.rejects(loader.unloadPlugin('fails'),/unload failed/)
 assert.equal(disposed,1);assert.equal(loader.priority.length,0);assert.equal(loader.extensionStates.get('fails'),'failed')
 await loader.stop()
})

test('batched plugin discovery preserves directory order and linked plugins',async()=>{
 const loader=new PluginsLoader(),root=join(dir,'scan'),external=join(dir,'linked')
 fs.mkdirSync(root);fs.mkdirSync(external);fs.writeFileSync(join(external,'index.js'),'')
 for(let n=0;n<10;n++){const name=String(n).padStart(2,'0');fs.mkdirSync(join(root,name));fs.writeFileSync(join(root,name,'index.js'),'')}
 fs.symlinkSync(external,join(root,'10-linked'));fs.symlinkSync(join(dir,'missing'),join(root,'11-broken'))
 loader.dir=root
 assert.deepEqual((await loader.getPlugins()).map(f=>f.name),[...Array.from({length:10},(_,n)=>String(n).padStart(2,'0')),'10-linked'])
 await loader.stop()
})

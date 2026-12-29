import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const original = process.cwd(), root = fs.mkdtempSync(join(tmpdir(), 'xmg-ext-'))
process.chdir(root)
const { default: Bot } = await import('../../../lib/core/bot.js')
const { injectGlobals } = await import('../../../lib/core/globals.js')
const { PluginsLoader } = await import('../../../lib/core/loader.js')
const { default: Plugin } = await import('../../../lib/core/plugin.js')
const { ListenerLoader } = await import('../../../lib/core/events.js')
const { runAsLoading } = await import('../../../lib/core/loading.js')
const { default: cfg } = await import('../../../lib/core/config/index.js')
const { setLog } = await import('../../../lib/core/log.js')
setLog('off')
const bot = new Bot(); await injectGlobals(bot)
after(async()=>{await bot.shutdown();await cfg.close();process.chdir(original);fs.rmSync(root,{recursive:true,force:true})})
test('late initialization is disposed once after overlapping unload', async () => {
 const l = new PluginsLoader();let release, closes=0, resources=0
 class Slow extends Plugin { async init(){await new Promise(r=>{release=r});this.resources.defer('resource',()=>resources++)} onUnload(){closes++} }
 const loading=l.loadPlugin({name:'slow',path:'slow'},Slow)
 await new Promise(r=>setImmediate(r))
 const unloading=l.unloadPlugin('slow')
 release();await Promise.all([loading,unloading])
 assert.equal(l.priority.length,0);assert.equal(closes,1);assert.equal(resources,1)
 await l.stop();assert.equal(closes,1)
})
test('skip initialization releases resources without publishing rules', async()=>{
 const l=new PluginsLoader();let closed=0
 class Skip extends Plugin { async init(){this.resources.defer('x',()=>closed++);return 'return'} }
 await l.loadPlugin({name:'skip',path:'skip'},Skip)
 assert.equal(closed,1);assert.equal(l.priority.length,0);assert.equal(l.pluginCount,0)
 await l.stop();assert.equal(closed,1)
})
test('repeated plugin mutations are serialized and preserve another plugin listener',async()=>{
 const l=new PluginsLoader();let a=0,b=0
 class A extends Plugin {init(){bot.on('fixture',()=>a++)} }
 class B extends Plugin {init(){bot.on('fixture',()=>b++)} }
 await runAsLoading('a',()=>l.loadPlugin({name:'a',path:'a'},A))
 await runAsLoading('b',()=>l.loadPlugin({name:'b',path:'b'},B))
 l.importPlugin=async()=>false;l.recoverReload=()=>{}
 for(let i=0;i<30;i++) await l.changePlugin('a')
 bot.emit('fixture');assert.equal(a,1);assert.equal(b,1);assert.equal(bot.listenerCount('fixture'),2)
 await l.unloadPlugin('a');bot.emit('fixture');assert.equal(a,1);assert.equal(b,2)
 await l.stop();assert.equal(bot.listenerCount('fixture'),0)
})
test('adapter synchronous failure can retry and closes exactly once per attempt',async()=>{
 const l=new ListenerLoader();let attempts=0,closed=0
 const adapter={id:'fixture',name:'fixture',load(){if(++attempts===1)throw Error('fail')},stop(){closed++}}
 assert.equal(await l.loadAdapter(adapter),false)
 assert.equal(l.status()[0].state,'failed')
 assert.equal(await l.loadAdapter(adapter),true)
 await Promise.all([l.stop(),l.stop()])
 assert.equal(closed,2);assert.equal(l.status()[0].state,'stopped')
})
test('group messages are not dropped by removed cooldown settings',async()=>{
 const l=new PluginsLoader(), config={groupCD:1000,singleCD:1000}
 const e={self_id:'a',group_id:'same',user_id:'same',message_type:'group',message:[],raw_message:'x',message_id:'1'}
 assert.equal(l.checkLimit(e,config),true)
 assert.equal(l.checkLimit({...e,message_id:'2',raw_message:'y'},config),true)
 assert.equal(l.checkLimit({...e,self_id:'b',message_id:'3',raw_message:'z'},config),true)
 await l.stop()
})
test('scoped resources and contexts are removed only for their owner',async()=>{
 const l=new PluginsLoader();let released=0
 class A extends Plugin {constructor(){super({name:'same'})}init(){this.resources.defer('x',()=>released++)} }
 class B extends Plugin {constructor(){super({name:'same'})} }
 await l.loadPlugin({name:'a',path:'a'},A);await l.loadPlugin({name:'b',path:'b'},B)
 const a=l.priority.find(p=>p.key==='a').plugin,b=l.priority.find(p=>p.key==='b').plugin
 a.e={self_id:'x',user_id:'u'};b.e={self_id:'x',user_id:'u'}
 const waitA=a.awaitContext(false,60),waitB=b.awaitContext(false,60)
 await l.unloadPlugin('a')
 assert.equal(await waitA,false);assert.ok(b.getContext('resolveContext'));assert.equal(released,1)
 await l.stop();assert.equal(await waitB,false)
})
test('method-name scheduled task preserves receiver and skip prevents overlap',async()=>{
 const l=new PluginsLoader();let n=0,release
 const self={value:7,async run(){assert.equal(this.value,7);n++;await new Promise(r=>release=r)}}
 const item={name:'fixture',cron:'* * * * *',fnc:'run',self,skip:true}
 const first=l.startTask('fixture',item)
 await l.startTask('fixture',item);assert.equal(n,1)
 release();await first;await l.stop()
})
test('module graph reload refreshes nested files independently for two extensions',async()=>{
 const {enableModuleReload}=await import('../../../lib/core/reload-hooks.js')
 fs.writeFileSync('package.json','{"type":"module"}')
 for(const key of ['graph-a','graph-b']){
  fs.mkdirSync('plugins/'+key,{recursive:true})
  fs.writeFileSync('plugins/'+key+'/value.js','export default 1')
  fs.writeFileSync('plugins/'+key+'/index.js',`import value from './value.js';export default class extends plugin {init(){this.value=value}}`)
 }
 enableModuleReload('plugins')
 const l=new PluginsLoader();l.recoverReload=()=>{}
 await Promise.all(['graph-a','graph-b'].map(key=>l.reloadKey(key)))
 assert.deepEqual(l.priority.map(p=>p.plugin.value),[1,1])
 for(const key of ['graph-a','graph-b'])fs.writeFileSync('plugins/'+key+'/value.js','export default 2')
 await Promise.all(['graph-a','graph-b'].map(key=>l.changePlugin(key)))
 assert.deepEqual(l.priority.map(p=>p.plugin.value),[2,2])
 fs.rmSync('plugins/graph-a/value.js')
 assert.equal(await l.changePlugin('graph-a'),false)
 assert.equal(l.priority.find(p=>p.key==='graph-a').plugin.value,2)
 assert.equal(l.priority.find(p=>p.key==='graph-b').plugin.value,2)
 await l.stop();assert.equal(await l.reloadKey('graph-a'),false)
})
test('permissions, before interception and rule errors preserve next-event processing',async()=>{
 const l=new PluginsLoader();l.pushCount=()=>{};l.checkBlack=()=>true;l.checkLimit=()=>true;l.dealEvent=e=>{e.only_reply_at=true};l.reply=()=>{}
 cfg.updatePermissions(s=>{s.master=['a:u'];s.masterQQ=['u']})
 try {
  let calls=0
  class P extends Plugin {constructor(){super({name:'permissions',event:'message',rule:[{reg:'^x$',fnc:'run',permission:'master'}]})}run(){calls++;if(calls===1)throw Error('fixture failure');return true}}
  await l.loadPlugin({name:'p',path:'p'},P);l.buildEventIndex()
  const event=()=>({post_type:'message',message_type:'private',self_id:'a',user_id:'u',msg:'x',message:[],reply:()=>false})
  await l.deal(event());assert.equal(calls,0)
  await l.deal({...event(),isMaster:true});await l.deal({...event(),isMaster:true});assert.equal(calls,2)
  P.prototype.beforeMessage=()=>false
  await l.deal({...event(),isMaster:true});assert.equal(calls,2)
  await l.stop()
 } finally {
  cfg.updatePermissions(s=>{s.master=['stdin:stdin'];s.masterQQ=['stdin']})
 }
})
test('reply wrapper does not mutate shared arrays or count failed sends',async()=>{
 const l=new PluginsLoader();let counts=0;const sent=[]
 l.pushCount=()=>counts++
 const e={self_id:'a',group_id:'g',user_id:'u',isGroup:true,message_id:'m',message:[],reply:async msg=>{sent.push(msg);return {error:['failed']}}}
 l.reply(e);const message=[{type:'text',text:'hello'}]
 await e.reply(message,true,{at:true,recallMsg:1});await e.reply(message,true,{at:true,recallMsg:1})
 assert.deepEqual(message,[{type:'text',text:'hello'}]);assert.deepEqual(sent[0],sent[1]);assert.equal(counts,0)
 await l.stop()
})
test('a cancellation failure does not skip other jobs and watchers close only once',async()=>{
 const l=new PluginsLoader();let cancelled=0,closed=0
 l.task=[{job:{cancel(){cancelled++;throw Error('cancel failed')}}},{job:{cancel(){cancelled++}}}]
 l.watcher.test={close(){closed++}}
 await assert.rejects(l.stop(),/Loader cleanup failed/)
 await assert.rejects(l.stop());assert.equal(cancelled,2);assert.equal(closed,1);assert.equal(Object.keys(l.watcher).length,0)
})
test('watcher batches simultaneous saves without losing either extension',{timeout:10000},async t=>{
 const {once}=await import('node:events')
 const l=new PluginsLoader();l.recoverReload=()=>{}
 t.after(()=>l.stop())
 const files=['batch-a','batch-b'].map(key=>({key,file:join(root,'plugins',key,'index.js')}))
 for(const {key,file}of files){fs.mkdirSync(join(root,'plugins',key),{recursive:true});fs.writeFileSync(file,'export default class extends plugin {init(){this.value=1}}');await l.reloadKey(key)}
 l.watchPlugins();const watcher=l.watcher['#root'];await once(watcher,'ready');bot.emit('online')
 for(const {file}of files){fs.writeFileSync(file,'export default class extends plugin {init(){this.value=2}}');watcher.emit('change',file)}
 const deadline=Date.now()+5000
 while(Date.now()<deadline && (l.priority.length !== files.length || l.priority.some(p=>p.plugin.value!==2)))await new Promise(r=>setTimeout(r,30))
 assert.deepEqual(l.priority.map(p=>p.plugin.value),[2,2]);await l.stop();assert.equal(Object.keys(l.watcher).length,0)
})

test('closeout: absolute plugin root handles nested deletion and new entries',{timeout:15000},async t=>{
 const {once}=await import('node:events');const l=new PluginsLoader();l.dir=join(root,'absolute plugins');l.recoverReload=()=>{}
 fs.mkdirSync(join(l.dir,'parent'),{recursive:true});fs.writeFileSync(join(l.dir,'parent/index.js'),'export default class extends plugin {init(){this.value=1}}')
 fs.writeFileSync(join(l.dir,'parent/helper.js'),'export default 1')
 const {enableModuleReload}=await import('../../../lib/core/reload-hooks.js');enableModuleReload(l.dir)
 t.after(()=>l.stop());await l.reloadKey('parent');const old=l.priority[0].plugin
 l.watchPlugins();const watcher=l.watcher['#root'];await once(watcher,'ready');bot.emit('online')
 const child=join(l.dir,'parent/helper.js');fs.unlinkSync(child);watcher.emit('unlink',child)
 let until=Date.now()+6000
 while(Date.now()<until&&l.priority[0]?.plugin===old)await new Promise(r=>setTimeout(r,30))
 assert.equal(l.priority.length,1);assert.notEqual(l.priority[0].plugin,old)
 fs.mkdirSync(join(l.dir,'new'));const entry=join(l.dir,'new/index.js');fs.writeFileSync(entry,'export default class extends plugin {}');watcher.emit('add',entry)
 until=Date.now()+6000;while(Date.now()<until&&!l.priority.some(p=>p.key==='new'))await new Promise(r=>setTimeout(r,30))
 assert.ok(l.priority.some(p=>p.key==='new'));fs.unlinkSync(entry);watcher.emit('unlink',entry)
 until=Date.now()+6000;while(Date.now()<until&&l.priority.some(p=>p.key==='new'))await new Promise(r=>setTimeout(r,30))
 assert.equal(l.priority.some(p=>p.key==='new'),false)
})

test('closeout: an event running in A does not retain B or execute its stale snapshot',async()=>{
 const l=new PluginsLoader();l.pushCount=()=>{};l.checkBlack=()=>true;l.checkLimit=()=>true;l.dealEvent=e=>{e.only_reply_at=true};l.reply=()=>{}
 let release,bCalls=0
 class A extends Plugin{constructor(){super({name:'a',event:'message',priority:1})}async accept(){await new Promise(r=>release=r)}}
 class B extends Plugin{constructor(){super({name:'b',event:'message',priority:2})}accept(){bCalls++}}
 await l.loadPlugin({name:'a',path:'a'},A);await l.loadPlugin({name:'b',path:'b'},B)
 l.buildEventIndex()
 const work=l.deal({post_type:'message',message_type:'private',self_id:'a',user_id:'u',msg:'x',message:[]})
 await new Promise(r=>setImmediate(r));await l.unloadPlugin('b');release();await work
 assert.equal(bCalls,0);assert.equal(l.priority.length,1);await l.stop()
})
test('partial delivery counts confirmed items only, excluding unknown and failed results',async()=>{
 const l=new PluginsLoader();let counts=0
 l.pushCount=()=>counts++
 const e={self_id:'a',user_id:'u',message:[],reply:async()=>({error:['partial'],results:[{status:'sent'},{status:'failed'},{status:'unknown'}]})}
 l.reply(e);await e.reply('fixture');assert.equal(counts,1)
 await l.stop()
})

import test, {after} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {once} from 'node:events'
import WebSocket from 'ws'
const previous=process.cwd(),root=fs.mkdtempSync(join(tmpdir(),'xmg-network-'))
process.chdir(root);process.env.JIULI_REDIS='memory'
fs.mkdirSync('config',{recursive:true});fs.mkdirSync('plugins')
fs.writeFileSync('config/server.yaml','port: 0\nurl: http://127.0.0.1/\nauth:\n  access_token: fixture-secret-value\n')
fs.writeFileSync('config/plugins.yaml','file_watch: false\nlog_level: off\n')
const {default:Bot}=await import('../../../lib/core/bot.js')
const {injectGlobals}=await import('../../../lib/core/globals.js')
const {runAsLoading}=await import('../../../lib/core/loading.js')
const {redactLog}=await import('../../../lib/core/log.js')
const bot=new Bot();await injectGlobals(bot);await bot.run()
const base=`http://127.0.0.1:${bot.server.address().port}`
const fetchAuth=(url)=>fetch(url,{redirect:'manual',signal:AbortSignal.timeout(3000),headers:{access_token:'fixture-secret-value'}})
after(async()=>{await bot.shutdown();process.chdir(previous);fs.rmSync(root,{recursive:true,force:true})})
test('local health omits credentials and errors redact configured secrets',async()=>{
 const response=await fetchAuth(base+'/health'),state=await response.json()
 assert.equal(response.status,200);assert.equal(state.state,'ready');assert.equal(state.storage,'memory')
 assert.equal(JSON.stringify(state).includes('fixture-secret-value'),false)
 assert.equal(redactLog('failure fixture-secret-value password=test-password').includes('fixture-secret-value'),false)
 assert.equal(redactLog('password=test-password').includes('test-password'),false)
 // Exercise policy with remote request metadata, without opening an external interface.
 let allowed=0,denied=0
 const request={ip:'203.0.113.1',socket:{remoteAddress:'203.0.113.1'},headers:{},query:{},path:'/health',originalUrl:'/health',method:'GET',next(){allowed++},res:{sendStatus(){denied++},status(){denied++;return this},send(){},end(){},json(){}}}
 bot.serverAuth(request);assert.equal(allowed,0);assert.ok(denied>0)
})
test('owned HTTP routes survive independent extension unload',async()=>{
 for(const name of ['a','b'])runAsLoading(name,()=>bot.express.get('/fixture-'+name,(_req,res)=>res.send(name)))
 assert.equal(await fetchAuth(base+'/fixture-a').then(r=>r.text()),'a')
 bot.cleanupPluginResources('a')
 assert.notEqual(await fetchAuth(base+'/fixture-a').then(r=>r.text()),'a')
 assert.equal(await fetchAuth(base+'/fixture-b').then(r=>r.text()),'b')
 bot.cleanupPluginResources('b')
})
test('file replacement ignores old expiry and download quota expires the correct buffer',async()=>{
 const file=(text)=>({name:'same',buffer:Buffer.from(text),type:{mime:'text/plain'}})
 await bot.fileToUrl(file('old'),{time:20,times:1})
 await bot.fileToUrl(file('new'),{time:1000,times:1})
 await new Promise(r=>setTimeout(r,30))
 assert.equal(bot.fs.same.buffer.toString(),'new')
 assert.equal(await fetchAuth(base+'/File/same').then(r=>r.text()),'new')
 assert.notEqual(bot.fs.same?.buffer?.toString(),'new')
 await assert.rejects(bot.fileToUrl({name:'large',buffer:Buffer.alloc(33554433)}),/size limit/)
})
test('Z89 missing, expired and exhausted files have distinct HTTP responses',async()=>{
 const get=name=>fetchAuth(base+'/File/'+name)
 const missing=await get('missing')
 assert.equal(missing.status,404)
 assert.equal(await missing.text(),'File not found')
 for(const name of ['timeout','404']){
   await bot.fileToUrl({name,buffer:Buffer.from('last')},{time:false,times:1})
   const first=await get(name)
   assert.equal(first.status,200)
   assert.equal(await first.text(),'last')
   const expired=await get(name)
   assert.equal(expired.status,410)
   assert.equal(await expired.text(),'File expired')
 }
 await bot.fileToUrl({name:'short',buffer:Buffer.from('short')},{time:10,times:false})
 await new Promise(resolve=>setTimeout(resolve,30))
 assert.equal((await get('short')).status,410)
 await bot.fileToUrl({name:'short',buffer:Buffer.from('new')},{time:false,times:false})
 assert.equal(await (await get('short')).text(),'new')
})
test('stop drains HTTP and closes WebSocket, waiters, file buffers and port',async()=>{
 const socket=new WebSocket(base.replace('http:','ws:')+'/fixture-ws?access_token=fixture-secret-value')
 bot.wsf['fixture-ws']=[()=>{}]
 await once(socket,'open',{signal:AbortSignal.timeout(3000)})
 const socketClosed=once(socket,'close')
 let enter;const entered=new Promise(r=>enter=r)
 runAsLoading('slow',()=>bot.express.get('/slow',async(_req,res)=>{enter();await new Promise(r=>setTimeout(r,80));res.send('complete')}))
 const request=fetchAuth(base+'/slow').then(r=>r.text());await entered
 const stopped=bot.shutdown()
 assert.equal(await request,'complete');assert.deepEqual(await stopped,[])
 await socketClosed
 assert.equal(bot.server.listening,false);assert.equal(bot.fileTimers.size,0);assert.equal(Object.keys(bot.fs).length,0)
 await assert.rejects(bot.fileToUrl(Buffer.from('late')),/stopped/)
})

import {fileURLToPath} from 'node:url'
import {removeShotiumTestRuntime, finishFixture} from '../helpers/shotium-runtime.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import net from 'node:net'
import { createClient } from 'redis'
import { CountStore } from '../../../lib/storage/count-store.js'
async function freePort(){const s=net.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p}
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
test('real Redis persists acknowledged-lost batches across server restart without double count', {skip:!process.env.MIGAO_TEST_REDIS,timeout:20000},async t=>{
 const dir=await fs.mkdtemp(join(tmpdir(),'migao-redis-')),port=await freePort();let child,client
 const stop=async()=>{if(client?.isOpen)await client.quit();if(child&&child.exitCode===null){const exit=once(child,'exit');child.kill('SIGTERM');await exit}}
 t.after(async()=>{await stop();await fs.rm(dir,{recursive:true,force:true})})
 const start=async()=>{
  child=spawn(process.env.MIGAO_TEST_REDIS,['--bind','127.0.0.1','--port',String(port),'--dir',dir,'--appendonly','yes','--appendfsync','always'],{stdio:'ignore'})
  for(let i=0;i<100;i++){
   client=createClient({socket:{host:'127.0.0.1',port,reconnectStrategy:false}});client.on('error',()=>{})
   try{await client.connect();client.storageIdentity='fixture-redis';return}catch{await sleep(30)}
  }
  throw Error('Redis failed to start')
 }
 await start()
 const {createStorage}=await import('../../../lib/storage/redis/index.js')
 const storage=createStorage(client)
 const race=fn=>Promise.all(Array.from({length:10},fn))
 assert.equal((await race(()=>storage.cooldown.acquire(['private','1:2'],10))).filter(Boolean).length,1)
 await storage.framework().set('msg',{id:1},{ttl:60})
 assert.equal((await race(()=>storage.framework().take('msg'))).filter(Boolean).length,1)
 assert.ok(await storage.cooldown.ttl(['private','1:2'])>0)
 const journal=new CountStore(join(dir,'journal')),buffer=new Map([['counter',3]])
 const actualEval=client.eval.bind(client);client.eval=async(...args)=>{await actualEval(...args);throw Error('lost reply')}
 await assert.rejects(journal.flush(buffer,client),/lost reply/);assert.equal(await journal.pending(),1)
 await stop();await start();await journal.flush(new Map(),client)
 assert.equal(await client.get('counter'),'3');assert.equal(await journal.pending(),0)
})
test('real browser renders templates and disposing a shared backend keeps external browser alive', {skip:!process.env.MIGAO_TEST_BROWSER,timeout:30000},async t=>{
 const previous=process.cwd(),dir=await fs.mkdtemp(join(tmpdir(),'migao-browser-'));process.chdir(dir)
 const {default:cfg}=await import('../../../lib/core/config/index.js')
 const {default:util}=await import('../../../lib/core/util.js')
 const {logger}=await import('../../../lib/core/log.js')
 globalThis.Bot=util;globalThis.logger=logger
 const {default:Puppeteer}=await import('../../../renderers/puppeteer/lib/puppeteer.js')
 const {default:Renderer}=await import('../../../lib/render/Renderer.js')
 const config={chromiumPath:process.env.MIGAO_TEST_BROWSER,idleTime:0,headless:true,pageGotoParams:{timeout:5000,waitUntil:'load'}}
 const owner=new Puppeteer(config);let remote
 t.after(async()=>{await remote?.dispose();await owner.dispose();await Renderer.dispose();await cfg.close();process.chdir(previous);await fs.rm(dir,{recursive:true,force:true})})
 await fs.writeFile('template.html','<html><body><div id="container" style="width:160px;height:80px;background:green">{{text}}</div></body></html>')
 const result=await owner.screenshot('fixture',{tplFile:'template.html',text:'MiGao',imgType:'png'})
 assert.ok(result?.length>100)
 const browser=owner.browser;remote=new Puppeteer({...config,puppeteerWS:browser.wsEndpoint()})
 await remote.browserInit();await remote.dispose()
 const page=await browser.newPage();await page.setContent('<b>still alive</b>');assert.equal(await page.$eval('b',e=>e.textContent),'still alive');await page.close()
 await owner.dispose();assert.equal(browser.connected,false)
 await assert.rejects(owner.browserInit(),/disposed/)
})
test('real Shotium worker renders static templates and tiles then exits', {skip:process.env.MIGAO_TEST_SHOTIUM!=='1',timeout:20000},async t=>{
 const previous=process.cwd(),dir=await fs.mkdtemp(join(tmpdir(),'migao-shotium-'));process.chdir(dir)
 const {ShotiumBackend}=await import('../../../renderers/shotium/index.js')
 const {default:Renderer}=await import('../../../lib/render/Renderer.js')
 const backend=new ShotiumBackend({timeout:5000})
 t.after(()=>finishFixture(
   ()=>backend.dispose(), ()=>removeShotiumTestRuntime(backend), ()=>Renderer.dispose(),
   ()=>process.chdir(previous), ()=>fs.rm(dir,{recursive:true,force:true})
 ))
 await fs.writeFile('static.html','<html><body><div id="container" style="width:180px;height:180px;background:blue">MiGao</div></body></html>')
 const image=await backend.render('static',{tplFile:'static.html'});assert.ok(Buffer.isBuffer(image));assert.ok(image.length>100)
 const imageWithQuality=await backend.render('static-quality',{tplFile:'static.html',imgType:'png',quality:100});assert.ok(Buffer.isBuffer(imageWithQuality));assert.ok(imageWithQuality.length>100)
 const tiles=await backend.render('tiles',{tplFile:'static.html',multiPage:true,multiPageHeight:100});assert.equal(tiles.length,2);assert.ok(tiles.every(Buffer.isBuffer))
 const child=backend.child;await backend.dispose();assert.ok(child.exitCode!==null||child.signalCode!==null)
 await assert.rejects(backend.render('late',{tplFile:'static.html'}),/disposed/)
})

test('real Shotium captures #container from rendered HTML of wrapper templates', {skip:process.env.MIGAO_TEST_SHOTIUM!=='1',timeout:20000},async t=>{
 const previous=process.cwd(),dir=await fs.mkdtemp(join(tmpdir(),'migao-shotium-wrap-'));process.chdir(dir)
 const {ShotiumBackend}=await import('../../../renderers/shotium/index.js')
 const {default:Renderer}=await import('../../../lib/render/Renderer.js')
 const sharp=(await import('sharp')).default
 const backend=new ShotiumBackend({timeout:5000})
 t.after(()=>finishFixture(
   ()=>backend.dispose(), ()=>removeShotiumTestRuntime(backend), ()=>Renderer.dispose(),
   ()=>process.chdir(previous), ()=>fs.rm(dir,{recursive:true,force:true})
 ))
 // 包装模板本身不含 #container，容器只存在于渲染结果中，且比 body 宽。
 await fs.writeFile('wrapper.html','{{@renderedHtml}}')
 const renderedHtml='<html><body style="margin:0;width:120px"><div id="container" style="width:200px;height:80px;background:blue">MiGao</div></body></html>'
 const wrapped=await backend.render('wrap',{tplFile:join(dir,'wrapper.html'),renderedHtml,imgType:'png'})
 assert.equal((await sharp(wrapped).metadata()).width,200)
 // 普通模板没有 #container 时仍截 body。
 await fs.writeFile('plain.html','<html><body style="margin:0;width:120px;height:80px;background:green">MiGao</body></html>')
 const plain=await backend.render('plain',{tplFile:join(dir,'plain.html'),imgType:'png'})
 assert.equal((await sharp(plain).metadata()).width,120)
})

test('closeout: real browser recovers from render timeout and crash, and initialization stop cannot reopen it',{skip:!process.env.MIGAO_TEST_BROWSER,timeout:45000},async t=>{
 const previous=process.cwd(),dir=await fs.mkdtemp(join(tmpdir(),'migao-browser-fault-'));process.chdir(dir)
 const {default:Puppeteer}=await import('../../../renderers/puppeteer/lib/puppeteer.js')
 const {default:Renderer}=await import('../../../lib/render/Renderer.js')
 const config={chromiumPath:process.env.MIGAO_TEST_BROWSER,idleTime:0,headless:true,pageGotoParams:{timeout:200,waitUntil:'load'}}
 const owner=new Puppeteer(config),late=new Puppeteer(config)
 const {createServer}=await import('node:http');const server=createServer(()=>{})
 await new Promise(r=>server.listen(0,'127.0.0.1',r))
 t.after(async()=>{await owner.dispose();await late.dispose();server.closeAllConnections();await new Promise(r=>server.close(r));await Renderer.dispose();process.chdir(previous);await fs.rm(dir,{recursive:true,force:true})})
 await fs.writeFile('slow.html',`<html><body><img src="http://127.0.0.1:${server.address().port}/pending"></body></html>`)
 assert.equal(await owner.screenshot('slow',{tplFile:'slow.html'}),false)
 await owner.restartPromise
 await fs.writeFile('ok.html','<html><body style="width:100px;height:100px">ok</body></html>')
 assert.ok((await owner.screenshot('ok',{tplFile:'ok.html',imgType:'png',pageGotoParams:{timeout:5000}}))?.length>100)
 const child=owner.browser.process(),exited=once(child,'exit');child.kill('SIGKILL');await exited
 for(let i=0;i<100&&(!owner.browser?.connected||owner.browser.process()?.pid===child.pid);i++)await sleep(50)
 assert.ok((await owner.screenshot('recovered',{tplFile:'ok.html',imgType:'png',pageGotoParams:{timeout:5000}}))?.length>100)
 const actual=late.createBrowser.bind(late);let release,acquired
 late.createBrowser=async()=>{acquired=await actual();await new Promise(r=>release=r);return acquired}
 const starting=late.browserInit();const rejected=assert.rejects(starting,/disposed/)
 for(let i=0;i<100&&!release;i++)await sleep(30)
 assert.ok(release);const closing=late.dispose();release();await closing
 // createBrowser completed before disposal; browserInit itself must recheck its owner state.
 await rejected;assert.equal(acquired.connected,false);await assert.rejects(late.browserInit(),/disposed/)
})

test('closeout: real Shotium worker crash rejects pending work and a fresh worker renders',{skip:process.env.MIGAO_TEST_SHOTIUM!=='1',timeout:20000},async t=>{
 const previous=process.cwd(),dir=await fs.mkdtemp(join(tmpdir(),'migao-shotium-fault-'));process.chdir(dir)
 const {ShotiumBackend}=await import('../../../renderers/shotium/index.js');const {default:Renderer}=await import('../../../lib/render/Renderer.js')
 const backend=new ShotiumBackend({timeout:5000})
 t.after(()=>finishFixture(
   ()=>backend.dispose(), ()=>removeShotiumTestRuntime(backend), ()=>Renderer.dispose(),
   ()=>process.chdir(previous), ()=>fs.rm(dir,{recursive:true,force:true})
 ))
 await fs.writeFile('ok.html','<html><body style="width:100px;height:100px">ok</body></html>')
 assert.ok(Buffer.isBuffer(await backend.render('first',{tplFile:'ok.html'})))
 const child=backend.child;child.kill('SIGSTOP')
 const pending=backend.render('crash',{tplFile:'ok.html'}),rejected=assert.rejects(pending,/stopped|closed|channel/i)
 for(let i=0;i<100&&!backend.pending.size;i++)await sleep(5)
 assert.equal(backend.pending.size,1);const exited=once(child,'exit');child.kill('SIGKILL');await exited;await rejected
 assert.equal(backend.pending.size,0);assert.ok(Buffer.isBuffer(await backend.render('next',{tplFile:'ok.html'})))
 assert.notEqual(backend.child.pid,child.pid)
})

test('UY: real dispatcher selects Shotium, scripts select Puppeteer and backend failure falls back',{skip:!process.env.MIGAO_TEST_BROWSER||process.env.MIGAO_TEST_SHOTIUM!=='1',timeout:45000},async t=>{
 const previous=process.cwd(),dir=await fs.mkdtemp(join(tmpdir(),'migao-uy-'));process.chdir(dir)
 const {ShotiumBackend}=await import('../../../renderers/shotium/index.js')
 const {default:Puppeteer}=await import('../../../renderers/puppeteer/lib/puppeteer.js')
 const {RendererLoader}=await import('../../../lib/render/service.js')
 const {default:Renderer}=await import('../../../lib/render/Renderer.js')
 const {default:util}=await import('../../../lib/core/util.js');globalThis.Bot=util
 const service=new RendererLoader(),shot=new ShotiumBackend(),browser=new Puppeteer({chromiumPath:process.env.MIGAO_TEST_BROWSER,idleTime:0,headless:true})
 service.loaded=true;service.renderers.set('shotium',shot);service.renderers.set('puppeteer',browser);service.noscript_renderers=[shot,browser];service.script_renderers=[browser,shot]
 t.after(()=>finishFixture(
   ()=>service.stop(), ()=>removeShotiumTestRuntime(shot), ()=>Renderer.dispose(),
   ()=>process.chdir(previous), ()=>fs.rm(dir,{recursive:true,force:true})
 ))
 await fs.writeFile('card.html','<html><head></head><body><div id="container" style="width:200px;height:100px;background:transparent;color:red">米糕 中文 123</div></body></html>')
 await fs.mkdir(join(Renderer.dir,'card'),{recursive:true});await fs.writeFile(join(Renderer.dir,'card/asset.svg'),'<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="lime"/></svg>')
 await fs.writeFile('card.html',(await fs.readFile('card.html','utf8')).replace('米糕 中文 123','<img src="./asset.svg">米糕 中文 123'))
 for(const imgType of ['png','jpeg','webp'])assert.ok(Buffer.isBuffer(await service.render('card',{tplFile:'card.html',imgType,omitBackground:imgType==='png'})))
 assert.equal(service.status().backends.find(b=>b.id==='shotium').failures,0);assert.ok(!browser.browser)
 const sharp=(await import('sharp')).default;const png=await service.render('card',{tplFile:'card.html',imgType:'png'});const pixels=await sharp(png).ensureAlpha().raw().toBuffer();let green=0;for(let i=0;i<pixels.length;i+=4)if(pixels[i]<40&&pixels[i+1]>200&&pixels[i+2]<40)green++;assert.ok(green>=100,'relative SVG resource must render green pixels')
 assert.ok(shot.paths.session.includes('/renderers/shotium/runtime/'));assert.equal(await fs.readlink(`/proc/${shot.child.pid}/cwd`),shot.paths.session)
 assert.equal((await fs.readdir(shot.paths.html)).length,0);assert.ok(shot.engine)
 await fs.writeFile('plain.html','<html><body style="width:120px;height:80px">MiGao</body></html>');const batch=await Promise.all(Array.from({length:32},(_,i)=>service.render('load/'+i,{tplFile:'plain.html',imgType:'png'})));assert.ok(batch.every(Buffer.isBuffer));assert.equal(shot.pending.size,0);assert.equal((await fs.readdir(shot.paths.html)).length,0)
 const {default:Water}=await import('../../../plugins/system/message-stats.js')
 const oldBot=globalThis.Bot
 t.after(()=>{globalThis.Bot=oldBot})
 const self={name:'示例',key:'x',msgCount:20,wordCount:42,activeDays:2,share:1}
 const result={earliest:'2026-01-01',summary:{msgCount:20,activeUsers:1},users:[self],series:[],segments:[],targets:[],platforms:[]}
 const waterScope=async()=>({earliest:'2026-01-01',groups:1,users:1})
 const waterOverview=async()=>({summary:{msgCount:20,wordCount:42,activeUsers:1,activeGroups:1},series:[],segments:[],platforms:[],topUsers:[self],topGroups:[]})
 const waterMembers=async(o)=>({items:[self],total:1,summary:{msgCount:20,activeUsers:1},rankFor:o.rankFor?{rank:1,user:self}:undefined,hidden:null})
 const waterMember=async()=>({user:self,summary:{msgCount:20,wordCount:42,activeDays:2,continuousDays:1,firstAt:1,lastAt:2,share:1},hours:Array(24).fill(0),segments:[],groups:[],series:[]})
 const waterGroups=async()=>({items:[],total:0,summary:{groups:0,msgCount:0,wordCount:0,activeUsers:0}})
 const waterGroup=async()=>({group:{},summary:{msgCount:0,wordCount:0,activeUsers:0},series:[],segments:[],topMembers:[],hidden:{count:0,messages:0,rows:[]},history:{count:0,messages:0,rows:[]}})
 const waterVisibility=async()=>({rows:[],stats:{active:0,hiddenMessages:0}})
 globalThis.Bot={makeLog:util.makeLog.bind(util),statistics:{config:{enabled:true,ranking:{format:'image',avatar:false}},waterScope,waterOverview,waterMembers,waterMember,waterGroups,waterGroup,waterVisibility}}
 const water=new Water()
 water.reply=x=>x
 water.render=(_,data)=>data.documentHtml
 for(const [kind,cmd] of Object.entries({rank:'水群总榜',detail:'水群查询',card:'水群统计',help:'水群帮助'})){
   const documentHtml=await water.show({msg:'#'+cmd,self_id:'456',platform:'QQ-group',group_id:'g',user_id:'x'})
   assert.ok(documentHtml.includes('bot.message.'+kind))
   const fixture={tplFile:fileURLToPath(new URL('../../../plugins/system/resources/ranking.html',import.meta.url)),selector:'#container',documentHtml,imgType:'png'}
   for(const renderer of [shot,browser]){
     const image=await renderer.render('water/'+kind,{...fixture})
     assert.ok(Buffer.isBuffer(image))
     const meta=await sharp(image).metadata()
     assert.equal(meta.width,kind==='help'?740:860)
     assert.ok(meta.height>200)
   }
 }
 const second=new ShotiumBackend();second.start();assert.notEqual(second.paths.session,shot.paths.session);await second.dispose()
 await fs.writeFile('script.html','<html><body><div id="container" style="width:200px;height:100px">before</div><script>document.querySelector("#container").textContent="after"</script></body></html>')
 assert.ok(Buffer.isBuffer(await service.render('script',{tplFile:'script.html',imgType:'png'})));assert.ok(browser.browser)
 await shot.dispose();assert.ok(Buffer.isBuffer(await service.render('fallback',{tplFile:'card.html',imgType:'png'})))
 assert.ok(service.status().backends.find(b=>b.id==='shotium').failures>0)
 await service.stop();assert.equal(browser.browser,false)
})

test('UY: real worker timeout settles work and limits repeated restart',{skip:process.env.MIGAO_TEST_SHOTIUM!=='1',timeout:20000},async t=>{
 const previous=process.cwd(),dir=await fs.mkdtemp(join(tmpdir(),'migao-uy-timeout-'));process.chdir(dir)
 const {ShotiumBackend}=await import('../../../renderers/shotium/index.js');const {default:Renderer}=await import('../../../lib/render/Renderer.js')
 const backend=new ShotiumBackend({timeout:100,worker:{max_restarts:1,restart_window:60000}})
 t.after(()=>finishFixture(
   ()=>backend.dispose(), ()=>removeShotiumTestRuntime(backend), ()=>Renderer.dispose(),
   ()=>process.chdir(previous), ()=>fs.rm(dir,{recursive:true,force:true})
 ))
 await fs.writeFile('card.html','<html><body>test</body></html>');await backend.render('warm',{tplFile:'card.html'})
 const child=backend.child,exited=once(child,'exit');child.kill('SIGSTOP')
 await assert.rejects(backend.render('hang',{tplFile:'card.html'}),/deadline/);await exited;assert.equal(backend.pending.size,0)
 assert.ok(Buffer.isBuffer(await backend.render('again',{tplFile:'card.html'})))
 const next=backend.child,end=once(next,'exit');next.kill('SIGKILL');await end
 assert.throws(()=>backend.start(),/restart limit/);await backend.dispose();await assert.rejects(fs.stat(backend.paths.session),/ENOENT/)
})

test('Z29 production auto selection renders without a chromiumPath override', {skip:!process.env.MIGAO_TEST_BROWSER,timeout:30000},async t=>{
 const previous=process.cwd(),dir=await fs.mkdtemp(join(tmpdir(),'migao-auto-browser-'))
 process.chdir(dir)
 const {default:util}=await import('../../../lib/core/util.js')
 const {logger}=await import('../../../lib/core/log.js')
 globalThis.Bot=util;globalThis.logger=logger
 const {default:Puppeteer}=await import('../../../renderers/puppeteer/lib/puppeteer.js')
 const {default:Renderer}=await import('../../../lib/render/Renderer.js')
 const {default:discovery}=await import('../../../src/build/browser-discovery.cjs')
 const backend=new Puppeteer({idleTime:0,pageGotoParams:{timeout:5000,waitUntil:'load'}})
 t.after(()=>finishFixture(
  ()=>backend.dispose(), ()=>Renderer.dispose(), ()=>process.chdir(previous),
  ()=>fs.rm(dir,{recursive:true,force:true})
 ))
 await fs.mkdir('runtime/temp/puppeteer',{recursive:true})
 await fs.writeFile('runtime/temp/puppeteer/sibling','keep')
 const selected=await backend.resolveExecutable()
 assert.ok(selected)
 assert.equal(discovery.isSnapBrowser(selected),false)
 if(discovery.usable(discovery.local))assert.equal(selected,discovery.local)
 await fs.writeFile('auto.html','<div id="container" style="width:180px;height:60px;background:green">MiGao</div>')
 const image=await backend.screenshot('auto',{tplFile:'auto.html',imgType:'png'})
 assert.ok(image?.length>100)
 assert.equal(await fs.readFile('runtime/temp/puppeteer/sibling','utf8'),'keep')
})

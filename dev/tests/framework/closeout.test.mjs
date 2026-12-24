import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {join,resolve,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {tmpdir} from 'node:os'
import {execFileSync} from 'node:child_process'
import {createServer} from 'node:http'
const repo=fileURLToPath(new URL('../../../',import.meta.url)),previous=process.cwd(),root=fs.mkdtempSync(join(tmpdir(),'migao-closeout '))
process.chdir(root);fs.mkdirSync('config',{recursive:true});fs.writeFileSync('config/plugins.yaml','file_watch: false\nlog_level: off\n')
const {default:cfg,Cfg}=await import('../../../lib/core/config/index.js')
const {default:Renderer}=await import('../../../lib/core/render/Renderer.js')
const {RendererLoader}=await import('../../../lib/render/service.js')
const {default:Bot}=await import('../../../lib/core/bot.js')
const {setLog}=await import('../../../lib/core/log.js');setLog('off')
after(async()=>{await Renderer.dispose();await cfg.close();process.chdir(previous);fs.rmSync(root,{recursive:true,force:true})})
test('closeout: direct configuration and CLI share instance PM2 settings and preserve custom files',async()=>{
 const config=new Cfg();process.env.MIGAO_PROCESS_NAME='fixture-direct'
 try{
  config.initCfg();const file=join(root,'config/pm2.yaml'),text=fs.readFileSync(file,'utf8'),data=JSON.parse(text).apps[0]
  assert.equal(data.name,'fixture-direct');assert.equal(data.cwd,root);assert.equal(data.script,join(repo,'app.js'))
  const {ensurePm2Config}=await import('../../../src/bootstrap/instance-config.js')
  ensurePm2Config(repo,root,'other');assert.equal(fs.readFileSync(file,'utf8'),text)
 }finally{await config.close();delete process.env.MIGAO_PROCESS_NAME}
})
test('closeout: independent runtime CLI template links to installation and can import MiGao',async()=>{
 execFileSync(process.execPath,[join(repo,'migao.mjs'),'new','fixture','--dir'],{env:{...process.env,MIGAO_RUNTIME_DIR:root},stdio:'pipe'})
 const dir=join(root,'plugins/fixture'),pkg=JSON.parse(fs.readFileSync(join(dir,'package.json'),'utf8'))
 assert.equal(resolve(dir,pkg.dependencies.migao.slice(5)),resolve(repo))
 assert.equal(fs.realpathSync(join(dir,'node_modules/migao')),resolve(repo))
 const mod=await import(pathToFileURL(join(dir,'index.js')).href);assert.ok(mod)
})
test('closeout: default DSL template in an independent instance has a resolvable framework dependency',async()=>{
 execFileSync(process.execPath,[join(repo,'migao.mjs'),'new','inline','--dsl'],{env:{...process.env,MIGAO_RUNTIME_DIR:root},stdio:'pipe'})
 const dir=join(root,'plugins/example'),pkg=JSON.parse(fs.readFileSync(join(dir,'package.json'),'utf8'))
 assert.equal(resolve(dir,pkg.dependencies.migao.slice(5)),resolve(repo))
 assert.equal(fs.realpathSync(join(dir,'node_modules/migao')),resolve(repo))
 const mod=await import(pathToFileURL(join(dir,'inline.js')).href);assert.ok(mod)
})
test('closeout: template cache stays bounded with file watching disabled and enabled',async()=>{
 for(const enabled of [false,true]){
  fs.writeFileSync('config/plugins.yaml',`file_watch: ${enabled}\nlog_level: off\n`);cfg.reload(join(root,'config/plugins.yaml'),'plugins')
  for(let i=0;i<260;i++){const file=join(root,`template-${i}.html`);fs.writeFileSync(file,'body');assert.equal(Renderer.readTpl(file),'body')}
  assert.ok(Object.keys(Renderer.html).length<=256);assert.ok(Object.keys(Renderer.watcher).length<=256)
  await Renderer.dispose();assert.equal(Object.keys(Renderer.watcher).length,0)
 }
})
test('closeout: concurrent first renders await backend initialization and old facade preserves methods',async()=>{
 const dir=join(root,'backends/slow');fs.mkdirSync(dir,{recursive:true})
 fs.writeFileSync(join(dir,'index.js'),`export default async()=>{await new Promise(r=>setTimeout(r,40));return {id:'slow',type:'image',render:()=>Buffer.from('ok'),identify(){return this.id},dispose(){}}}`)
 const service=new RendererLoader();service.dir=dirname(dir)
 const file=join(root,'simple.html');fs.writeFileSync(file,'<body>ok</body>')
 const results=await Promise.all([service.render('a',{tplFile:file}),service.render('b',{tplFile:file})]);assert.ok(results.every(Buffer.isBuffer))
 const facade=service.getRenderer('slow');assert.equal(facade.id,'slow');assert.equal(facade.identify(),'slow')
 await service.stop();assert.throws(()=>facade.identify(),/stopped/)
})
test('closeout: failing backend factory does not block another backend or shutdown',async()=>{
 const dir=join(root,'bad-backends');fs.mkdirSync(join(dir,'bad'),{recursive:true});fs.mkdirSync(join(dir,'good'))
 fs.writeFileSync(join(dir,'bad/index.js'),"export default()=>{throw Error('fixture acquisition failed')}")
 fs.writeFileSync(join(dir,'good/index.js'),"export default()=>({id:'good',type:'image',render:()=>Buffer.from('ok'),dispose(){}})")
 const service=new RendererLoader();service.dir=dir;await service.load();assert.equal(service.renderers.size,1);await service.stop()
})
test('closeout: HTTP deadline still removes listeners and releases its port',async()=>{
 const bot=new Bot(),server=createServer((_req,_res)=>{});bot.server=server;bot.httpsServer=undefined
 await new Promise(r=>server.listen(0,'127.0.0.1',r));bot.on('fixture',()=>{})
 let enter;const entered=new Promise(r=>enter=r);server.once('request',enter)
 const request=fetch(`http://127.0.0.1:${server.address().port}`).catch(()=>{});await entered
 await assert.rejects(bot.closeServers(),/deadline/);await request
 assert.equal(bot.listenerCount('fixture'),0);assert.equal(server.listening,false);await bot.shutdown()
})

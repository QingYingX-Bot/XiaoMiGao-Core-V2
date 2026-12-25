import {removeShotiumTestRuntime} from '../helpers/shotium-runtime.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'
const repo=fileURLToPath(new URL('../../../',import.meta.url))
function temp(t){const p=fs.mkdtempSync(path.join(os.tmpdir(),'migao-audit5-'));t.after(()=>fs.rmSync(p,{recursive:true,force:true}));return p}
function cli(root,args,env={}){return spawnSync(process.execPath,[path.join(repo,'migao.mjs'),...args],{encoding:'utf8',env:{...process.env,MIGAO_RUNTIME_DIR:root,...env}})}
async function renderFixture(t){
 const root=temp(t),previous=process.cwd(),old=process.env.MIGAO_PLUGINS_DIR;process.chdir(root)
 const ext=path.join(root,'external plugins');process.env.MIGAO_PLUGINS_DIR=ext
 const resources=path.join(ext,'fixture/resources');fs.mkdirSync(resources,{recursive:true})
 fs.writeFileSync(path.join(resources,'image.svg'),'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="red"/></svg>')
 fs.writeFileSync(path.join(resources,'index.html'),'<html><body style="margin:0"><div id="container" style="width:40px;height:40px"><img width="40" height="40" src="{{pluResPath}}image.svg"></div></body></html>')
 const {MiGaoPlugin,Runtime}=await import('../../../lib/index.js'),{default:service}=await import('../../../lib/render/service.js'),{default:cfg}=await import('../../../lib/core/config/index.js'),{default:Renderer}=await import('../../../lib/render/Renderer.js')
 const {default:util}=await import('../../../lib/core/util.js'),{logger}=await import('../../../lib/core/log.js');const oldBot=globalThis.Bot;globalThis.Bot=util;globalThis.logger=logger
 cfg.config['config.plugins']={file_watch:false};cfg.mergedCache.clear()
 const render=service.render,screenshot=service.screenshot,seen=[]
 service.render=async(_n,data)=>{seen.push(data);return false};service.screenshot=service.render
 t.after(async()=>{service.render=render;service.screenshot=screenshot;await Renderer.dispose();await cfg.close();globalThis.Bot=oldBot;process.chdir(previous);if(old===undefined)delete process.env.MIGAO_PLUGINS_DIR;else process.env.MIGAO_PLUGINS_DIR=old})
 const plugin=new MiGaoPlugin({name:'fixture'});plugin.__key='fixture'
 await plugin.render('index');await new Runtime({reply:async()=>{}}).render('fixture','index',{}, {retType:'base64'})
 assert.equal(plugin.resDir,resources+path.sep)
 assert.equal(fs.existsSync(plugin.resDir+'index.html'),true)
 for(const data of seen){assert.equal(data.tplFile,path.join(resources,'index.html'));assert.equal(fileURLToPath(data.pluResPath),resources+path.sep);assert.match(data.pluResPath,/%20/)}
 return seen
}
test('native and event rendering use custom plugin roots and encoded resource URLs',async t=>{await renderFixture(t)})
test('both real renderers load image assets from custom plugin roots with spaces',{skip:!process.env.MIGAO_TEST_BROWSER||process.env.MIGAO_TEST_SHOTIUM!=='1',timeout:20000},async t=>{
 const data=await renderFixture(t)
 const {default:Puppeteer}=await import('../../../renderers/puppeteer/lib/puppeteer.js'),{ShotiumBackend}=await import('../../../renderers/shotium/index.js'),{default:sharp}=await import('sharp')
 const browser=new Puppeteer({chromiumPath:process.env.MIGAO_TEST_BROWSER,idleTime:0,headless:true,pageGotoParams:{waitUntil:'load',timeout:5000}}),shotium=new ShotiumBackend({timeout:5000})
 try{for(const [i,backend] of [browser,shotium].entries()){
  const image=await backend.render('fixture/'+i,{...data[i],imgType:'png'});assert.ok(Buffer.isBuffer(image))
  const pixel=await sharp(image).extract({left:20,top:20,width:1,height:1}).removeAlpha().raw().toBuffer();assert.ok(pixel[0]>200&&pixel[1]<60&&pixel[2]<60,`${backend.id} asset must be red: ${pixel}`)
 }}finally{await browser.dispose();await shotium.dispose();removeShotiumTestRuntime(shotium)}
})
test('external dependency scans preserve declared versions and local paths',t=>{
 const root=temp(t),external=temp(t),dir=path.join(external,'example');fs.mkdirSync(dir)
 fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({dependencies:{'audit-missing':'1.2.3','audit-local':'link:../library'}}));fs.writeFileSync(path.join(dir,'test.js'),"import a from 'audit-missing'; import b from 'audit-local'")
 const r=cli(root,['deps','--dry'],{MIGAO_PLUGINS_DIR:external});assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/audit-missing@1\.2\.3/);assert.ok(r.stdout.includes('audit-local@link:'+path.join(external,'library')));assert.match(r.stdout,/--dir/);assert.match(r.stdout,/--ignore-workspace/)
})
test('CLI install failure returns nonzero and never announces automatic loading',t=>{
 const root=temp(t),bin=path.join(root,'bin');fs.mkdirSync(bin)
 fs.writeFileSync(path.join(bin,'git'),`#!${process.execPath}\nrequire('node:fs').mkdirSync(process.argv.at(-1),{recursive:true})`)
 fs.writeFileSync(path.join(bin,'pnpm'),`#!${process.execPath}\nprocess.exit(23)`)
 for(const n of ['git','pnpm'])fs.chmodSync(path.join(bin,n),0o755)
 const r=cli(root,['add','https://example.invalid/fixture.git'],{MIGAO_PLUGINS_DIR:'extensions',PATH:bin+path.delimiter+process.env.PATH});assert.notEqual(r.status,0);assert.match(r.stderr,/依赖安装失败/);assert.doesNotMatch(r.stdout,/自动加载|安装成功|安装完成/)
})
test('hanging invalid renderer cleanup expires and the next backend still loads',{timeout:7000},async t=>{
 const root=temp(t),previous=process.cwd();process.chdir(root)
 const {RendererLoader}=await import('../../../lib/render/service.js');t.after(()=>process.chdir(previous))
 for(const [name,body] of [['a-bad','{dispose(){return new Promise(()=>{})}}'],['b-good','{id:"good",type:"image",render(){return false}}']]){const dir=path.join(root,'renderers',name);fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'index.js'),'export default ()=>('+body+')')}
 const loader=new RendererLoader();loader.dir=path.join(root,'renderers');const begin=Date.now();await loader.load();assert.ok(loader.renderers.has('good'));assert.ok(Date.now()-begin<5000);await loader.stop()
})

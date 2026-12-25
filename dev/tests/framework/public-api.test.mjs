import test, {after} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL,fileURLToPath} from 'node:url'
import {execFileSync} from 'node:child_process'
const repo=fileURLToPath(new URL('../../../',import.meta.url)),root=fs.mkdtempSync(join(tmpdir(),'xmg-api-')),previous=process.cwd()
process.chdir(root)
const api=await import('jiuli'),core=await import('jiuli/core')
after(async()=>{await core.cfg.close();await core.renderService.stop();process.chdir(previous);fs.rmSync(root,{recursive:true,force:true})})
test('public imports are read only and legacy shims share service identities',async()=>{
 assert.deepEqual(fs.readdirSync(root),[])
 assert.equal(api.cfg,core.cfg);assert.equal(api.renderService,core.renderService)
 assert.equal((await import('../../../plugins/compat/yunzai/config/config.js')).default,core.cfg)
 assert.equal((await import('../../../plugins/compat/yunzai/plugins/plugin.js')).default,core.BasePlugin)
 assert.equal((await import('../../../lib/config/config.js')).default,core.cfg)
 assert.equal((await import('../../../lib/plugins/plugin.js')).default,core.BasePlugin)
 const {createRequire}=await import('node:module')
 assert.ok(createRequire(join(repo,'dev/tests/fixtures/commands.js')).resolve('migao'))
 for(const name of ['md5','node-fetch','oicq'])assert.ok(await import(name))
 assert.deepEqual(api.segment.text('x'),{type:'text',text:'x'})
})
test('renderer backends load through the current source layout',async()=>{
 const {default:Puppeteer}=await import('../../../renderers/puppeteer/lib/puppeteer.js')
 const {ShotiumBackend}=await import('../../../renderers/shotium/index.js')
 assert.equal(typeof Puppeteer,'function')
 assert.equal(typeof ShotiumBackend,'function')
})
test('external TypeScript consumer resolves package and core declarations',()=>{
 fs.mkdirSync(join(root,'node_modules'));fs.symlinkSync(repo,join(root,'node_modules/jiuli'),'dir');fs.symlinkSync(repo,join(root,'node_modules/migao'),'dir')
 fs.writeFileSync(join(root,'package.json'),'{"type":"module"}')
 const file=join(root,'consumer.mts')
 fs.writeFileSync(file,`import {JiuLiPlugin,definePlugin,command,RuntimeContext,type AccountRef} from 'jiuli';
import {BasePlugin,cfg} from 'jiuli/core';
const account:AccountRef={source:'test',instance:'1',id:'001'};
class Native extends JiuLiPlugin {};
const dsl=definePlugin({name:'test',apps:[command(/^test$/,async e=>{await e.reply('ok')})]});
void [account,Native,dsl,BasePlugin,cfg,RuntimeContext];`)
 execFileSync(process.execPath,[join(repo,'node_modules/typescript/bin/tsc'),'--noEmit','--module','NodeNext','--target','ES2022','--skipLibCheck',file],{cwd:root})
})
test('class and DSL templates load, dispatch and unload without ecosystem directories',async()=>{
 const {PluginsLoader}=await import('../../../lib/core/loader.js')
 const bot=new core.JiuLiBot();await core.injectGlobals(bot)
 const loader=new PluginsLoader(),replies=[]
 loader.pushCount=()=>{};loader.checkBlack=()=>true;loader.checkLimit=()=>true;loader.dealEvent=e=>{e.only_reply_at=true};loader.reply=()=>{};loader.setLimit=()=>{}
 for(const form of ['plugin-class','plugin-dsl']){
  const file=join(root,form+'.mjs')
  fs.writeFileSync(file,fs.readFileSync(join(repo,'src','cli','templates',form,'index.js'),'utf8').replaceAll('{{name}}',form).replaceAll('{{ClassName}}','FixtureClass'))
  const {default:Plugin}=await import(pathToFileURL(file).href)
  await loader.loadPlugin({name:form,path:form},Plugin)
 }
 loader.buildEventIndex()
 await loader.deal({post_type:'message',message_type:'private',self_id:'a',user_id:'u',msg:'#示例',message:[],sender:{},reply:async m=>replies.push(m)})
 assert.equal(replies.length,1)
 await loader.unloadPlugin('plugin-class');loader.buildEventIndex()
 await loader.deal({post_type:'message',message_type:'private',self_id:'a',user_id:'u',msg:'#示例',message:[],sender:{},reply:async m=>replies.push(m)})
 assert.equal(replies.length,2)
 await loader.stop();assert.equal(loader.priority.length,0);await bot.shutdown()
})

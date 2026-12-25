import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {spawnSync} from 'node:child_process'
import {pluginRoot, frameworkDependencyHint} from '../../../src/bootstrap/plugin-paths.js'

const repo=fileURLToPath(new URL('../../../',import.meta.url))
function temporary(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'migao-audit7-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  return root
}
function cli(root,args,extra={}) {
  const env={...process.env,MIGAO_RUNTIME_DIR:root,MIGAO_PLUGINS_DIR:'',JIULI_PLUGINS_DIR:'',...extra}
  return spawnSync(process.execPath,[path.join(repo,'migao.mjs'),...args],{env,encoding:'utf8'})
}
test('CLI generated classes and DSL import in a fresh external instance without registry installation',t=>{
  const root=temporary(t)
  for(const [name,options] of [['123test',[]],['1米糕',[]],['²',[]],['hello-world',['--dir']],['函数',['--dsl','--dir']]]) {
    const result=cli(root,['create',name,...options]);assert.equal(result.status,0,result.stderr)
    const file=path.join(root,'plugins',...(options.includes('--dir')?[name,'index.js']:['example',name+'.js']))
    assert.doesNotMatch(fs.readFileSync(file,'utf8'),/\{\{ClassName\}\}/)
    const load=spawnSync(process.execPath,['--input-type=module','-e',`const {default:P}=await import(${JSON.stringify(pathToFileURL(file).href)}); const p=new P(); if(!p.name)throw Error('missing plugin name')`],{encoding:'utf8',cwd:root})
    assert.equal(load.status,0,load.stderr)
    assert.match(result.stdout,/依赖解析通过/)
  }
})
test('CLI create, list, dependency scan and runtime agree on custom plugin roots',async t=>{
  const root=temporary(t),external=path.join(root,'extensions'),env={MIGAO_PLUGINS_DIR:'extensions'}
  assert.equal(pluginRoot(root,env),external)
  assert.equal(pluginRoot(root,{JIULI_PLUGINS_DIR:'legacy'}),path.join(root,'legacy'))
  assert.equal(cli(root,['create','custom'],env).status,0)
  assert.ok(fs.existsSync(path.join(external,'example/custom.js')))
  assert.equal(fs.existsSync(path.join(root,'plugins')),false)
  assert.match(cli(root,['list'],env).stdout,/example/)
  assert.match(cli(root,['deps','--dry'],env).stdout,/依赖齐全/)
  const {PluginsLoader}=await import('../../../lib/core/loader.js')
  const loader=new PluginsLoader();loader.dir=external
  assert.equal((await loader.getPlugins())[0].name,'example/custom.js')
})
test('generator preserves existing dependency links and reports unresolved local framework',t=>{
  const root=temporary(t),link=path.join(root,'plugins/example/node_modules/migao')
  fs.mkdirSync(path.dirname(link),{recursive:true});fs.symlinkSync(path.join(root,'missing'),link,'dir')
  const result=cli(root,['create','preserved'])
  assert.equal(result.status,0);assert.equal(fs.readlinkSync(link),path.join(root,'missing'))
  assert.match(result.stdout,/尚未就绪/);assert.doesNotMatch(result.stdout,/依赖解析通过/)
})
test('CLI installation uses the custom plugin root and installs in the cloned package',t=>{
  const root=temporary(t),bin=path.join(root,'bin'),trace=path.join(root,'trace.json')
  fs.mkdirSync(bin)
  // Stub external tools: this test performs no network request or package installation.
  fs.writeFileSync(path.join(bin,'git'),`#!${process.execPath}\nconst fs=require('node:fs'),path=require('node:path');const target=process.argv.at(-1);fs.mkdirSync(target,{recursive:true});fs.writeFileSync(path.join(target,'package.json'),'{}');`)
  fs.writeFileSync(path.join(bin,'pnpm'),`#!${process.execPath}\nrequire('node:fs').writeFileSync(process.env.MIGAO_TEST_TRACE,JSON.stringify({cwd:process.cwd(),args:process.argv.slice(2)}))`)
  for(const name of ['git','pnpm'])fs.chmodSync(path.join(bin,name),0o755)
  const result=cli(root,['add','https://example.invalid/fixture.git'],{MIGAO_PLUGINS_DIR:'extensions',MIGAO_TEST_TRACE:trace,PATH:bin+path.delimiter+process.env.PATH})
  assert.equal(result.status,0,result.stderr)
  assert.deepEqual(JSON.parse(fs.readFileSync(trace,'utf8')),{cwd:path.join(root,'extensions/fixture'),args:['install','--ignore-workspace']})
  assert.equal(fs.existsSync(path.join(root,'plugins')),false)
})
test('invalid renderer factories dispose resources even when cleanup throws; valid backends survive',async t=>{
  const root=temporary(t),previous=process.cwd();process.chdir(root)
  const {RendererLoader}=await import('../../../lib/render/service.js')
  const {default:cfg}=await import('../../../lib/core/config/index.js')
  t.after(async()=>{await cfg.close();process.chdir(previous)})
  globalThis.audit7Disposed=[]
  for(const [name,body] of [
    ['bad',`{id:'bad',type:'image',dispose(){globalThis.audit7Disposed.push('bad')}}`],
    ['throw',`{dispose(){globalThis.audit7Disposed.push('throw');throw Error('fixture cleanup')}}`],
    ['stop',`{stop(){globalThis.audit7Disposed.push('stop')}}`],
    ['valid',`{id:'valid',type:'image',render(){return false},dispose(){globalThis.audit7Disposed.push('valid')}}`],
  ]) {
    const dir=path.join(root,'renderers',name);fs.mkdirSync(dir,{recursive:true})
    fs.writeFileSync(path.join(dir,'index.js'),`export default ()=>(${body})`)
  }
  const loader=new RendererLoader();await loader.load()
  assert.equal(loader.renderers.size,1);assert.ok(loader.renderers.has('valid'))
  assert.deepEqual(globalThis.audit7Disposed.sort(),['bad','stop','throw'])
  await loader.stop();assert.deepEqual(globalThis.audit7Disposed.sort(),['bad','stop','throw','valid'])
  delete globalThis.audit7Disposed
})
test('framework dependency errors point at the actual plugin directory and local checkout',async()=>{
  const {PluginsLoader}=await import('../../../lib/core/loader.js')
  const loader=new PluginsLoader();loader.dir='/tmp/custom-plugins'
  for(const name of ['migao','jiuli']){
    const result=loader.describeLoadError(Error(`Cannot find package '${name}' imported from /tmp/custom-plugins/example/test.js`),{name:'example/test.js'})
    assert.match(result.text,/custom-plugins\/example\/package.json/)
    assert.match(result.text,/link:/);assert.doesNotMatch(result.text,/pnpm add (migao|jiuli)/)
  }
  assert.match(frameworkDependencyHint('/tmp/custom-plugins/example',repo),/pnpm install/)
})
test('MiGao DSL commands execute their renamed handlers',async()=>{
  const {default:Demo}=await import('../fixtures/commands.js')
  const instance=new Demo(),responses=[]
  for(const text of ['#米糕你好','#MiGao你好','#migao你好','#米糕性能']){
    const rule=instance.rule.find(r=>new RegExp(r.reg).test(text));assert.ok(rule,text)
    await (typeof rule.fnc === 'function' ? rule.fnc : instance[rule.fnc]).call(instance,{reply:async msg=>responses.push(msg)},new RegExp(rule.reg).exec(text))
  }
  assert.equal(responses.length,4)
  assert.match(responses[0],/MiGao/)
  assert.equal(instance.rule.find(r=>new RegExp(r.reg).test('#米糕性能')).permission,'master')
})

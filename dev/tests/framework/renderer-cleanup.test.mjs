import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

function backend(id, failure=false) {
 const browser={id}, calls=[]
 return {id,type:'image',browser,calls,render(){},stop(value){calls.push(value);if(failure)throw Error('fixture cleanup failure')}}
}
async function fixture(t, factories) {
 const previous=process.cwd(),root=fs.mkdtempSync(path.join(os.tmpdir(),'migao-cleanup-'))
 process.chdir(root)
 const key=path.basename(root);globalThis[key]=factories
 for(const name of Object.keys(factories)) {
  const dir=path.join(root,'renderers',name);fs.mkdirSync(dir,{recursive:true})
  fs.writeFileSync(path.join(dir,'index.js'),`export default (...args)=>globalThis[${JSON.stringify(key)}][${JSON.stringify(name)}](...args)`)
 }
 const {RendererLoader}=await import('../../../lib/render/service.js')
 const loader=new RendererLoader({initTimeoutMs:200});loader.dir=path.join(root,'renderers')
 t.after(async()=>{try{await loader.stop()}catch{}delete globalThis[key];process.chdir(previous);fs.rmSync(root,{recursive:true,force:true})})
 return loader
}
async function until(check){for(let i=0;i<100;i++){if(check())return;await new Promise(r=>setTimeout(r,10))}assert.fail('cleanup did not settle')}

test('normal shutdown passes browser once, prefers dispose and supports stop without browser',async t=>{
 const owned=backend('owned'),disposed=backend('disposed'),plain={id:'plain',type:'image',render(){},calls:[],stop(...args){this.calls.push(args)}}
 let disposals=0;disposed.dispose=()=>{disposals++}
 const loader=await fixture(t,{a:()=>owned,b:()=>disposed,c:()=>plain})
 await loader.load();await loader.stop();await loader.stop()
 assert.deepEqual(owned.calls,[owned.browser]);assert.equal(disposals,1);assert.deepEqual(disposed.calls,[]);assert.deepEqual(plain.calls,[[]])
})
test('invalid and duplicate backends pass browser and cannot prevent valid backend cleanup',async t=>{
 const invalid=backend('invalid');delete invalid.render
 const first=backend('same'),duplicate=backend('same',true)
 const loader=await fixture(t,{a:()=>invalid,b:()=>first,c:()=>duplicate})
 await loader.load();assert.equal(loader.renderers.get('same'),first)
 assert.deepEqual(invalid.calls,[invalid.browser]);assert.deepEqual(duplicate.calls,[duplicate.browser]);assert.equal(first.calls.length,0)
 await loader.stop();assert.deepEqual(first.calls,[first.browser]);assert.equal(duplicate.calls.length,1)
})
test('timed out factory passes browser to late stop exactly once',async t=>{
 const late=backend('late'),good=backend('good');let release
 const loader=await fixture(t,{a:()=>new Promise(r=>release=r),b:()=>good})
 await loader.load();assert.equal(loader.renderers.has('good'),true)
 release(late);await until(()=>late.calls.length===1)
 assert.deepEqual(late.calls,[late.browser]);assert.equal(loader.renderers.has('late'),false)
 await loader.stop();assert.equal(late.calls.length,1)
})
test('stop during factory initialization passes browser to late cleanup',async t=>{
 const late=backend('late');let release
 const loader=await fixture(t,{a:()=>new Promise(r=>release=r)})
 loader.options.initTimeoutMs=10000
 const loading=loader.load();await until(()=>release);await loader.stop();await loading
 release(late);await until(()=>late.calls.length===1)
 assert.deepEqual(late.calls,[late.browser]);assert.equal(loader.renderers.size,0)
})
test('shutdown reports stop(browser) failure and still cleans other backends',async t=>{
 const failing=backend('failing',true),good=backend('good')
 const loader=await fixture(t,{a:()=>good,b:()=>failing});await loader.load()
 await assert.rejects(loader.stop(),/Renderer cleanup failed/)
 assert.deepEqual(failing.calls,[failing.browser]);assert.deepEqual(good.calls,[good.browser])
})

test('backend returned after loader stop uses the same browser cleanup contract',async t=>{
 const late=backend('late')
 const loader=await fixture(t,{a:()=>late})
 // Exercise the handoff guard after acquisition has already fulfilled.
 loader.acquire=async()=>{await loader.stop();return late}
 await loader.load();assert.deepEqual(late.calls,[late.browser]);assert.equal(loader.renderers.size,0)
})
test('late stop(browser) failure is logged and never becomes an unhandled rejection',async t=>{
 const late=backend('late',true);let release
 const loader=await fixture(t,{a:()=>new Promise(r=>release=r)})
 const {default:util}=await import('../../../lib/core/util.js')
 const logs=[];t.mock.method(util,'makeLog',(level,message)=>logs.push([level,String(message)]))
 await loader.load();release(late)
 await until(()=>logs.some(([level,message])=>level==='error'&&message.includes('迟到清理失败')))
 assert.deepEqual(late.calls,[late.browser]);await loader.stop();assert.equal(late.calls.length,1)
})

test('singleton returned by duplicate and late factories remains usable until shutdown',async t=>{
 const one=backend('singleton')
 let release
 const loader=await fixture(t,{a:()=>one,b:()=>one,c:()=>new Promise(r=>release=r)})
 await loader.load()
 release(one)
 await new Promise(r=>setImmediate(r))
 assert.equal(loader.renderers.get(one.id),one)
 assert.deepEqual(one.calls,[])
 await loader.stop()
 assert.deepEqual(one.calls,[one.browser])
})
test('null browser calls stop without arguments',async t=>{
 const one=backend('nullable')
 one.browser=null
 one.stop=(...args)=>one.calls.push(args)
 const loader=await fixture(t,{a:()=>one})
 await loader.load();await loader.stop()
 assert.deepEqual(one.calls,[[]])
})
test('Shotium validation and partial mkdir failure leave no test instance behind',async t=>{
 const {paths}=await import('../../../renderers/shotium/lib/paths.js')
 const base=new URL('../../../renderers/shotium/runtime/',import.meta.url)
 const previous=process.env.MIGAO_PROCESS_NAME
 const key='fixture-'+process.pid+'-'+Date.now()
 process.env.MIGAO_PROCESS_NAME=key
 t.after(()=>{if(previous===undefined)delete process.env.MIGAO_PROCESS_NAME;else process.env.MIGAO_PROCESS_NAME=previous})
 const clean=()=>assert.ok(!fs.existsSync(base)||!fs.readdirSync(base).some(p=>p.startsWith(key)))
 assert.throws(()=>paths({log:{retention_days:0}}),/retention_days/)
 clean()
 const mkdir=fs.mkdirSync
 t.mock.method(fs,'mkdirSync',(dir,...args)=>{
   if(path.basename(dir)==='html')throw Error('mkdir fixture')
   return mkdir(dir,...args)
 })
 assert.throws(()=>paths({}),/mkdir fixture/)
 clean()
})

test('Shotium IPC failure cannot skip cleanup, live workers keep their session until exit',async t=>{
 const {EventEmitter}=await import('node:events')
 const {ShotiumBackend}=await import('../../../renderers/shotium/index.js')
 const session=fs.mkdtempSync(path.join(os.tmpdir(),'migao-worker-'))
 t.after(()=>fs.rmSync(session,{recursive:true,force:true}))
 const backend=new ShotiumBackend()
 backend.paths={session}
 const child=backend.child=Object.assign(new EventEmitter(),{
   pid:123,connected:true,exitCode:null,signalCode:null,
   send(){throw Error('IPC failed')},kill(){throw Error('signal failed')}
 })
 await assert.rejects(backend.dispose(),/retained session/)
 assert.equal(fs.existsSync(session),true)
 assert.equal(child.listenerCount('exit'),0)
 child.kill=()=>{child.exitCode=0;child.emit('exit')}
 await assert.rejects(backend.dispose(),/IPC failed/)
 assert.equal(fs.existsSync(session),false)
})
test('Shotium test cleanup continues after a failing step',async()=>{
 const {finishFixture}=await import('../helpers/shotium-runtime.mjs')
 const calls=[]
 await assert.rejects(finishFixture(()=>{throw Error('stop')},()=>calls.push('runtime'),async()=>{throw Error('renderer')},()=>calls.push('cwd')),e=>e.errors.length===2)
 assert.deepEqual(calls,['runtime','cwd'])
})

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

async function fixture(t, body) {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'migao-audit4-')),old=process.cwd()
 process.chdir(root)
 const key='audit4_'+path.basename(root).replaceAll('-','_')
 globalThis[key]={disposed:0}
 for(const [name,code] of [['a-wait',body(key)],['b-good','export default ()=>({id:"good",type:"image",render(){return false}})']]) {
  const dir=path.join(root,'renderers',name);fs.mkdirSync(dir,{recursive:true})
  fs.writeFileSync(path.join(dir,'index.js'),code)
 }
 const {RendererLoader}=await import('../../../lib/render/service.js')
 const loader=new RendererLoader({initTimeoutMs:100});loader.dir=path.join(root,'renderers')
 t.after(async()=>{await loader.stop();delete globalThis[key];process.chdir(old);fs.rmSync(root,{recursive:true,force:true})})
 return {loader,state:globalThis[key]}
}
async function until(check) {
 for(let i=0;i<100;i++){if(check())return;await new Promise(r=>setTimeout(r,10))}
 assert.fail('condition did not settle')
}
test('renderer import timeout skips its factory even when import completes late',async t=>{
 const {loader,state}=await fixture(t,k=>`await new Promise(r=>globalThis.${k}.release=r);export default ()=>{globalThis.${k}.called=true;return {id:'late',type:'image',render(){}}}`)
 await loader.load();assert.ok(loader.renderers.has('good'));assert.equal(state.called,undefined)
 state.release();await new Promise(r=>setTimeout(r,30));assert.equal(state.called,undefined)
})
test('renderer factory timeout loads next backend and disposes late object exactly once',async t=>{
 const {loader,state}=await fixture(t,k=>`export default async(_cfg,{signal})=>{globalThis.${k}.signal=signal;await new Promise(r=>globalThis.${k}.release=r);return {id:'late',type:'image',render(){},dispose(){globalThis.${k}.disposed++}}}`)
 await loader.load();assert.ok(loader.renderers.has('good'));assert.equal(state.signal.aborted,true)
 state.release();await until(()=>state.disposed===1);assert.equal(loader.renderers.has('late'),false)
 await loader.stop();assert.equal(state.disposed,1)
})
test('stop cancels pending renderer acquisition without waiting for its initialization budget',async t=>{
 const {loader,state}=await fixture(t,k=>`export default async(_cfg,{signal})=>{globalThis.${k}.signal=signal;await new Promise(r=>globalThis.${k}.release=r);return {id:'late',type:'image',render(){},dispose(){globalThis.${k}.disposed++}}}`)
 loader.options.initTimeoutMs=10000
 const loading=loader.load();await until(()=>state.release)
 await loader.stop();await loading;assert.equal(state.signal.aborted,true);assert.equal(loader.renderers.size,0)
 state.release();await until(()=>state.disposed===1)
})

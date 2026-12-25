import test from 'node:test'
import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {once} from 'node:events'
for(const stage of ['config','https','renderers','plugins','listeners'])test(`real startup ${stage} failure never becomes ready and rolls back`,{timeout:10000},async t=>{
 const child=fork(new URL('../helpers/failure.mjs',import.meta.url),[stage],{silent:true})
 t.after(()=>{if(child.exitCode===null)child.kill('SIGKILL')})
 let output='';child.stderr.on('data',d=>output+=d)
 const exit=once(child,'exit',{signal:t.signal})
 const [result]=await Promise.race([once(child,'message',{signal:t.signal}),exit.then(r=>{throw Error('early exit '+r+output)})])
 assert.notEqual(result.error,'unexpected ready');assert.equal(result.online,0);assert.equal(result.listening,false);assert.equal(result.storage,false);assert.equal(result.state,'stopped');assert.equal(result.issues,0)
 assert.deepEqual(await exit,[0,null],output)
})

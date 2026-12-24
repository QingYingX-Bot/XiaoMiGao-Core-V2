import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
const startURL = new URL('../../../lib/core/start.js', import.meta.url).href
for (const mode of ['restart','failure','cap']) test(`supervisor propagates ${mode} and leaves no child`,{timeout:15000},async t=>{
 const root=fs.mkdtempSync(join(tmpdir(),'xmg-supervisor-'))
 const script=join(root,'entry.mjs'),counter=join(root,'attempts.json')
 fs.writeFileSync(script,`import fs from 'node:fs';
 if(process.env.MIGAO_CHILD){
 const file=${JSON.stringify(counter)};const pids=fs.existsSync(file)?JSON.parse(fs.readFileSync(file)):[];pids.push(process.pid);fs.writeFileSync(file,JSON.stringify(pids));
 if(${JSON.stringify(mode)}==='failure')process.exit(7);
 if(${JSON.stringify(mode)}==='cap'||pids.length===1)process.exit(255);
 process.on('SIGTERM',()=>process.exit(0));setInterval(()=>{},1000);console.log('CHILD_READY');
 }else{const {supervise}=await import(${JSON.stringify(startURL)});await supervise()}`)
 const child=spawn(process.execPath,[script],{cwd:root,env:{...process.env,MIGAO_CHILD:'',JIULI_CHILD:''},stdio:['ignore','pipe','pipe']})
 const exited=once(child,'exit',{signal:t.signal});let output=''
 t.after(()=>{child.kill('SIGKILL');if(fs.existsSync(counter))for(const pid of JSON.parse(fs.readFileSync(counter))){try{process.kill(pid,'SIGKILL')}catch{}}fs.rmSync(root,{recursive:true,force:true})})
 child.stderr.on('data',d=>output+=d)
 if(mode==='restart'){
  await Promise.race([new Promise(resolve=>child.stdout.on('data',d=>{output+=d;if(output.includes('CHILD_READY'))resolve()})),exited.then(r=>{throw Error('early exit '+r+output)})]);child.kill('SIGTERM')
 }
 assert.deepEqual(await exited,[mode==='failure'?7:mode==='cap'?255:0,null],output)
 const pids=JSON.parse(fs.readFileSync(counter));assert.equal(pids.length,mode==='failure'?1:mode==='cap'?6:2)
 for(const pid of pids)assert.throws(()=>process.kill(pid,0),{code:'ESRCH'})
})

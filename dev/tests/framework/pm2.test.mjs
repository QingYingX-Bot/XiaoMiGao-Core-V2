import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import net from 'node:net'
const exec = promisify(execFile), repo = fileURLToPath(new URL('../../../', import.meta.url))
const sleep = ms => new Promise(r=>setTimeout(r,ms))
async function freePort(){const s=net.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p}
test('isolated PM2 CLI creates configuration, restarts one instance and leaves the other running', {skip:process.env.MIGAO_TEST_PM2!=='1',timeout:90000}, async t=>{
 const root=await fs.mkdtemp(join(tmpdir(),'migao-pm2-')), home=join(root,'pm2'), instances=[]
 const env={...process.env,PM2_HOME:home,MIGAO_REDIS:'memory'}
 const pm2=async args=>(await exec(process.execPath,[join(repo,'node_modules/pm2/bin/pm2'),...args],{env,timeout:15000})).stdout
 t.after(async()=>{try{await pm2(['kill'])}finally{await fs.rm(root,{recursive:true,force:true})}})
 const cli=async(item,command)=>exec(process.execPath,[join(repo,'migao.mjs'),command],{env:{...env,MIGAO_RUNTIME_DIR:item.dir,MIGAO_PROCESS_NAME:item.name},timeout:20000})
 const ready=async port=>{for(let i=0;i<100;i++){try{const r=await fetch(`http://127.0.0.1:${port}/health`);const h=await r.json();if(h.state==='ready')return h}catch{}await sleep(50)}throw Error('Instance did not become ready')}
 for(const name of ['migao-a','migao-b']){
  const dir=join(root,name),port=await freePort(),item={dir,port,name};instances.push(item)
  await fs.mkdir(join(dir,'config'),{recursive:true});await fs.mkdir(join(dir,'plugins'))
  await fs.writeFile(join(dir,'config/server.yaml'),`port: ${port}\nurl: http://127.0.0.1:${port}/\n`)
  await fs.writeFile(join(dir,'config/plugins.yaml'),'file_watch: false\nlog_level: off\n')
  await fs.mkdir(join(dir,'plugins/control'),{recursive:true})
  await fs.writeFile(join(dir,'plugins/control/index.js'),`export class Control {name='fixture-control';init(){Bot.express.post('/fixture-restart',(_req,res)=>{res.status(202).end();setImmediate(()=>{void Bot.restart()})})}}`)
  if(name==='migao-a') {
   const child=spawn(process.execPath,[join(repo,'app.js'),'external'],{env:{...env,MIGAO_RUNTIME_DIR:dir,MIGAO_PROCESS_NAME:name},stdio:'ignore'})
   t.after(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')})
   await ready(port);const stopped=new Promise(r=>child.once('exit',(code)=>r(code)));child.kill('SIGTERM');assert.equal(await stopped,0)
  }
  await cli(item,'start');await ready(port)
  const config=JSON.parse(await fs.readFile(join(dir,'config/pm2.yaml'),'utf8'));assert.equal(config.apps[0].name,name);assert.equal(config.apps[0].cwd,dir)
 }
 const list=()=>pm2(['jlist']).then(JSON.parse), before=await list()
 await cli(instances[0],'rs');await ready(instances[0].port)
 const restarted=await list();assert.notEqual(restarted.find(p=>p.name==='migao-a').pid,before.find(p=>p.name==='migao-a').pid)
 assert.equal(restarted.find(p=>p.name==='migao-b').pid,before.find(p=>p.name==='migao-b').pid)
 const first=instances[0],oldPid=restarted.find(p=>p.name===first.name).pid
 assert.equal((await fetch(`http://127.0.0.1:${first.port}/fixture-restart`,{method:'POST'})).status,202)
 let changed=false
 for(let i=0;i<100;i++){const current=(await list()).find(p=>p.name===first.name);if(current?.pid&&current.pid!==oldPid){changed=true;break}await sleep(100)}
 assert.equal(changed,true);await ready(first.port);await ready(instances[1].port)
 assert.equal((await fetch(`http://127.0.0.1:${first.port}/exit`,{method:'POST',headers:{'x-migao-exit':'1'}})).status,202)
 for(let i=0;i<100;i++){if(!(await list()).some(p=>p.name===first.name))break;await sleep(100)}
 await ready(instances[1].port)
 assert.deepEqual((await list()).map(p=>p.name),['migao-b'])
 await cli(instances[1],'stop');assert.deepEqual(await list(),[])
 assert.match((await cli(instances[0],'stop')).stdout,/无需停止/)
})

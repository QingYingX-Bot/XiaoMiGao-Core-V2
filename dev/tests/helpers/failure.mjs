import fs from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
const root=fs.mkdtempSync(join(tmpdir(),'xmg-failure-'));process.chdir(root)
fs.mkdirSync('config',{recursive:true});fs.mkdirSync('plugins')
fs.writeFileSync('config/plugins.yaml','file_watch: false\nlog_level: off\n')
fs.writeFileSync('config/server.yaml','port: 0\nurl: http://127.0.0.1/\n')
process.env.JIULI_REDIS='memory'
const {default:Bot}=await import('../../../lib/core/bot.js')
const {injectGlobals}=await import('../../../lib/core/globals.js')
const {default:cfg}=await import('../../../lib/core/config/index.js')
const {default:renderer}=await import('../../../lib/core/render/index.js')
const {default:loader}=await import('../../../lib/core/loader.js')
const {listenerLoader}=await import('../../../lib/core/events.js')
const {setLog}=await import('../../../lib/core/log.js');setLog('off')
const stage=process.argv[2], fail=async()=>{throw Error('injected '+stage)}
if(stage==='config')fs.writeFileSync('config/server.yaml','port: 70000\n')
if(stage==='https')fs.writeFileSync('config/server.yaml','port: 0\nhttps:\n  port: 0\n  key: missing-key\n  cert: missing-cert\n')
if(stage==='renderers')renderer.load=fail
if(stage==='plugins')loader.load=fail
if(stage==='listeners')listenerLoader.load=fail
const bot=new Bot();await injectGlobals(bot);let online=0;bot.on('online',()=>online++)
try{await bot.run();throw Error('unexpected ready')}catch(error){
 const issues=await bot.shutdown();await cfg.close()
 process.send({error:error.message,state:bot.lifecycle.state,online,listening:bot.server.listening,storage:globalThis.redis?.isOpen??false,issues:issues.length})
}finally{process.chdir(tmpdir());fs.rmSync(root,{recursive:true,force:true});process.disconnect()}

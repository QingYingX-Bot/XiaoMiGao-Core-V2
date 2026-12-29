import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const previous=process.cwd(),root=fs.mkdtempSync(path.join(os.tmpdir(),'migao-selfuse-'))
process.chdir(root)
const {default:Bot}=await import('../../../lib/core/bot.js')
const {default:cfg}=await import('../../../lib/core/config/index.js')
const {setLog,runtimeLogPath,setLogDir}=await import('../../../lib/core/log.js')
const {redisFailureKind}=await import('../../../lib/core/redis.js')
const bot=new Bot();globalThis.Bot=bot;setLog('off')
after(async()=>{await bot.shutdown();await cfg.close();process.chdir(previous);fs.rmSync(root,{recursive:true,force:true})})
test('native framework identity reports real version and log command uses configured log directory',async()=>{
 const pkg=JSON.parse(fs.readFileSync(new URL('../../../package.json',import.meta.url),'utf8'))
 assert.equal(cfg.frameworkName,'MiGao');assert.equal(cfg.frameworkVersion,pkg.version)
 const {default:SendLog}=await import('../../../plugins/system/sendLog.js')
 setLogDir(path.join(root,'custom-logs'))
 const command=new SendLog();assert.match(command.logFile,/custom-logs\/debug\/framework\./)
 fs.mkdirSync(path.dirname(command.logFile),{recursive:true});fs.writeFileSync(command.logFile,'current MiGao log\n')
 assert.deepEqual(await command.getLog(command.logFile),['current MiGao log'])
 assert.equal(runtimeLogPath('2000-01-01'),path.join(root,'custom-logs/debug/framework.2000-01-01.log'))
})
test('Redis failures expose categories without copying sensitive server error text',()=>{
 assert.match(redisFailureKind(Error('WRONGPASS secret-do-not-log')),/认证/)
 assert.doesNotMatch(redisFailureKind(Error('WRONGPASS secret-do-not-log')),/secret/)
 assert.match(redisFailureKind({code:'ECONNREFUSED'}),/拒绝/)
})
test('Mock requires explicit enable, unregisters account and removes injection on repeated cycles',async()=>{
 const {adapter,default:Extension}=await import('../../../plugins/adapter/mock.js')
 const old=process.env.MIGAO_MOCK
 try{
  delete process.env.MIGAO_MOCK
  const disabled=new Extension();assert.equal(disabled.init(),'return');adapter.load();assert.equal(bot.mock,undefined)
  process.env.MIGAO_MOCK='1'
  for(let i=0;i<3;i++){
   const extension=new Extension();extension.init();await adapter.load(new AbortController().signal)
   assert.ok(bot.mock);const emit=globalThis.__migao_mock_emit
   await extension.onUnload()
   assert.equal(bot.mock,undefined);assert.equal(bot.uin.includes('mock'),false)
   assert.equal(globalThis.__migao_mock_emit,undefined);assert.equal(emit({msg:'late'}),false)
  }
 }finally{adapter.stop();if(old===undefined)delete process.env.MIGAO_MOCK;else process.env.MIGAO_MOCK=old}
})
test('closing stdin removes its local account without exiting the framework',async()=>{
 await import('../../../plugins/adapter/stdin.js')
 const adapter=bot.adapter.find(a=>a.id==='stdin')
 const exit=bot.exit;let exits=0;bot.exit=()=>{exits++}
 try{
  await adapter.load(true);assert.ok(bot.stdin)
  adapter.sdk.close();await new Promise(r=>setImmediate(r))
  assert.equal(bot.stdin,undefined);assert.equal(exits,0)
 }finally{adapter.stop();bot.exit=exit}
})

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {runtimePaths} from '../../../src/bootstrap/paths.js'
import {acquireInstance} from '../../../src/bootstrap/instance-guard.js'
import {saveAttachment} from '../../../lib/core/attachments.js'
import {needsBuild,writeCompatForwards} from '../../../src/build/build.js'
import {createStorage} from '../../../lib/storage/redis/index.js'
import {memoryRedis} from '../../../lib/storage/memory.js'
import {validateConfig} from '../../../lib/core/config/validate.js'
import {ensurePm2Config,checkInstance} from '../../../src/bootstrap/instance-config.js'

const repo=fileURLToPath(new URL('../../../',import.meta.url))
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'migao76-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  return root
}
test('Z56-57 runtime roots are distinct, including symlink aliases and PM2 overrides',t=>{
  const root=fixture(t),paths=runtimePaths(root,{})
  assert.equal(paths.run,path.join(root,'runtime/run'))
  assert.equal(paths.logs,path.join(root,'runtime/logs'))
  fs.mkdirSync(paths.data)
  fs.symlinkSync(paths.data,path.join(root,'alias'))
  for(const value of ['data','alias/tmp','config/tmp','runtime/cache','plugins','runtime'])
    assert.throws(()=>runtimePaths(root,{MIGAO_TEMP_DIR:value}),/Overlapping/)
  const file=ensurePm2Config(repo,root)
  const cfg=JSON.parse(fs.readFileSync(file))
  checkInstance(cfg,root)
  cfg.apps[0].env.MIGAO_RUN_DIR='unrelated'
  assert.throws(()=>checkInstance(cfg,root),/runtime path/)
})
test('Z58 detect missing compiled modules even when the build marker exists',t=>{
  const root=fixture(t)
  for(const file of ['tsconfig.json','src/core/x.ts','lib/core/x.js','lib/core/x.d.ts','lib/index.js']){
    const name=path.join(root,file)
    fs.mkdirSync(path.dirname(name),{recursive:true})
    fs.writeFileSync(name,'{}')
  }
  assert.equal(writeCompatForwards(root),4)
  assert.equal(needsBuild(root),false)
  fs.unlinkSync(path.join(root,'lib/core/x.js'))
  assert.equal(needsBuild(root),true)
})
test('Z59 attachments expire only owned files and never overwrite user data',async t=>{
  const root=fixture(t)
  const first=await saveAttachment(root,'../history',Buffer.from('one'))
  const foreign=path.join(path.dirname(first),'foreign')
  fs.writeFileSync(foreign,'keep')
  const next=await saveAttachment(root,'history',Buffer.from('two'),Date.now()+8*86400000)
  assert.equal(fs.existsSync(first),false)
  assert.equal(fs.statSync(next).mode&0o777,0o600)
  assert.equal(fs.readFileSync(foreign,'utf8'),'keep')
})
test('Z61 live PID, interrupted migration and missing recovery source block apply',t=>{
  const root=fixture(t),paths=runtimePaths(root,{})
  fs.mkdirSync(paths.run,{recursive:true})
  const release=acquireInstance(paths)
  const cmd=(...args)=>execFileSync(process.execPath,[path.join(repo,'migao.mjs'),'data',...args],{env:{MIGAO_RUNTIME_DIR:root},stdio:'pipe'})
  assert.throws(()=>cmd('migrate','--apply'),/active/)
  assert.throws(()=>acquireInstance(paths),/active/)
  release()
  cmd('check')
  cmd('journal')
  const backup=path.join(root,'.migao-data-backup-test')
  fs.mkdirSync(path.join(backup,'stage'),{recursive:true})
  assert.throws(()=>cmd('migrate','--dry'),/interrupted/)
  fs.rmdirSync(paths.data)
  fs.renameSync(path.join(backup,'stage'),path.join(backup,'data'))
  assert.throws(()=>cmd('migrate','--apply'),/interrupted/)
})
test('Z63 namespaces, bounded payloads and TTL always validated before writes',async t=>{
  const redis=memoryRedis()
  t.after(()=>redis.quit())
  for(const bad of [{namespace:{prefix:'foo:bar'}},{cache:{restart_notice_ttl:0}},{legacy_cache_read:'yes'}])
    assert.throws(()=>validateConfig('redis',bad,'test'))
  const a=createStorage(redis), b=createStorage(redis,{namespace:{instance:'second'}})
  await a.adapter('demo','123').set(['audit','a:b'],{success:true},{ttl:50})
  const key='migao:main:v1:adapters:demo:123:audit:a%3Ab'
  assert.equal(await redis.get(key),'{"success":true}')
  assert.equal(await b.adapter('demo','123').get(['audit','a:b']),undefined)
  assert.equal(await a.adapter('demo','123').get(['audit','a','b']),undefined)
  assert.ok(await a.adapter('demo','123').ttl(['audit','a:b'])>0)
  await assert.rejects(a.cache.set('size','a'.repeat(10241),{ttl:2}))
  for(const ttl of [0,-1,NaN,1.5,undefined])await assert.rejects(a.cache.set('empty',1,{ttl}))
  await assert.rejects(redis.set('ttl','bad',{EX:0}))
  assert.equal(await redis.get('ttl'),null)
})
test('Z64-66 NX and GETDEL have one winner, legacy reads expire and stats are untouched',async t=>{
  const redis=memoryRedis()
  t.after(()=>redis.quit())
  const a=createStorage(redis)
  const concurrent=fn=>Promise.all(Array.from({length:12},fn))
  for(const key of ['Yz:count:x','Xmg:count:batch:test']) await redis.set(key,'kept')
  assert.equal((await concurrent(()=>a.loginNotice('123',8))).filter(Boolean).length,1)
  await a.cache.set('notice',{message:'hi'},{ttl:600})
  assert.equal((await concurrent(()=>a.cache.take('notice'))).filter(Boolean).length,1)
  await redis.set('Yz:loginMsg:456','1',{EX:50})
  assert.equal(await a.loginNotice('456',8),false)
  await redis.set('legacy:audit:x','{"success":false}',{EX:50})
  assert.deepEqual(await a.legacyGet(['legacy:audit:x']),{success:false})
  assert.equal(await createStorage(redis,{legacy_cache_read:false}).legacyGet(['legacy:audit:x']),undefined)
  await redis.set('legacy:audit:expired','bad',{EX:1})
  await new Promise(resolve=>setTimeout(resolve,1100))
  assert.equal(await a.legacyGet(['legacy:audit:expired']),undefined)
  for(const key of ['Yz:count:x','Xmg:count:batch:test']) assert.equal(await redis.get(key),'kept')
})
test('Z65 system cooldowns, group context and restart notices have account boundaries',async t=>{
  const redis=memoryRedis(),previous=globalThis.Bot,cwd=process.cwd()
  const root=fixture(t)
  process.chdir(root)
  globalThis.Bot={storage:createStorage(redis),host:{paths:runtimePaths(root,{})}}
  const {cfg}=await import('migao')
  t.after(async()=>{await redis.quit();await cfg.close();globalThis.Bot=previous;process.chdir(cwd)})
  const {default:Add}=await import('../../../plugins/system/add.js')
  const {disPri}=await import('../../../plugins/system/disablePrivate.js')
  const {Restart}=await import('../../../plugins/system/restart.js')
  const ctx=new Add()
  ctx.e={user_id:'u:1',self_id:'bot-A',isGroup:true,group_id:'g:1'}
  assert.equal(await ctx.getGroupId(),'g:1')
  ctx.e.isGroup=false
  assert.equal(await ctx.getGroupId(),'g:1')
  ctx.e.self_id='bot-B'
  assert.equal(await ctx.getGroupId(),undefined)
  const tips=new disPri()
  let sent=0
  tips.e={user_id:'u',self_id:'a',reply:()=>{sent++}}
  await Promise.all([tips.sendTips(),tips.sendTips()])
  tips.e.self_id='b'
  await tips.sendTips()
  assert.equal(sent,2)
  const restart=new Restart({user_id:'u',self_id:'a'})
  restart.reply=async()=>{}
  Bot.getTimeDiff=()=>0
  Bot.sendFriendMsg=async()=>{sent++}
  await restart.set()
  assert.ok(await Bot.storage.framework().ttl(['lifecycle','restart-notice'])>0)
  await Promise.all([restart.restartMsg(),restart.restartMsg()])
  assert.equal(sent,3)
  assert.equal(await redis.get('Yz:restart'),null)
})

test('Z88 PM2 pins plugin root and detects plugin path drift',t=>{
  const root=fixture(t)
  const file=ensurePm2Config(repo,root)
  const cfg=JSON.parse(fs.readFileSync(file))
  assert.equal(cfg.apps[0].env.MIGAO_PLUGINS_DIR,path.join(root,'plugins'))
  cfg.apps[0].env.MIGAO_PLUGINS_DIR='different-plugins'
  assert.throws(()=>checkInstance(cfg,root),/runtime path/)
})

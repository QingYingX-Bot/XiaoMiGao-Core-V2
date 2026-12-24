import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {spawnSync} from 'node:child_process'
import {runtimePaths, assertDataLayout} from '../../../src/bootstrap/paths.js'
import {acquireInstance} from '../../../src/bootstrap/instance-guard.js'
import readline from 'node:readline/promises'
import {PassThrough} from 'node:stream'

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'migao84-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  return root
}

test('Z77 separate processes cannot take a live run or shared data directory',t=>{
  const root = fixture(t)
  const paths = runtimePaths(root,{})
  const release = acquireInstance(paths)
  t.after(release)
  const guard = new URL('../../../src/bootstrap/instance-guard.js',import.meta.url)
  const take = p=>spawnSync(process.execPath,['--input-type=module','-e',
    "import {acquireInstance} from '"+guard+"';acquireInstance("+JSON.stringify(p)+")()"],{encoding:'utf8'})
  const other = runtimePaths(fixture(t),{MIGAO_DATA_DIR:paths.data})
  for (const p of [paths,other]) assert.match(take(p).stderr,/active/)
  const migrate = new URL('../../../src/cli/maintenance/migrate-data.mjs',import.meta.url)
  const attempt = spawnSync(process.execPath,[migrate.pathname,'--apply'],{
    env:{MIGAO_DATA_DIR:paths.data,MIGAO_RUN_DIR:other.run},cwd:root,encoding:'utf8'})
  assert.match(attempt.stderr,/active/)
  release()
  fs.writeFileSync(path.join(paths.run,'instance.pid'),'2147483647')
  assert.equal(take(paths).status,0)
  assert.equal(take(other).status,0)
})

test('Z79 real readline history cannot recall filtered input',async t=>{
  const root=fixture(t), previous=globalThis.Bot
  const input=new PassThrough(), output=new PassThrough()
  const create=readline.createInterface
  const events=[]
  globalThis.Bot={adapter:[],uin:[],host:{paths:runtimePaths(root,{})},mkdir:dir=>fs.mkdirSync(dir,{recursive:true}),
    makeLog(){},em:(name,event)=>{if(event.raw_message)events.push(event.raw_message)}}
  readline.createInterface=()=>create({input,output,terminal:true})
  t.after(()=>{readline.createInterface=create; globalThis.Bot=previous})
  await import('../../../plugins/adapter/stdin.js')
  const adapter=Bot.adapter[0]
  try {
    await adapter.load(true)
    input.write('hello\rtoken=DUMMY\r#设置主人 DUMMY\r')
    assert.deepEqual(adapter.sdk.history,['hello'])
    assert.deepEqual(events,['hello'])
  } finally {await adapter.stop()}
})

test('Z80 writable paths reject protected install, instance and alias targets',t=>{
  const root=fixture(t)
  for(const name of ['src','lib','defaults','dev','docs','resources','renderers','node_modules','.git'])
    assert.throws(()=>runtimePaths(root,{MIGAO_DATA_DIR:name+'/state'}),/Overlapping/)
  fs.symlinkSync(new URL('../../../src',import.meta.url),path.join(root,'alias'))
  assert.throws(()=>runtimePaths(root,{MIGAO_LOG_DIR:'alias/logs'}),/Overlapping/)
})

test('Z81 startup, maintenance and management share interrupted migration checks',t=>{
  const root=fixture(t), paths=runtimePaths(root,{})
  for(const name of ['.migao-data-backup-x/stage','data.migration-lock']){
    const dir=path.join(root,name)
    fs.mkdirSync(dir,{recursive:true})
    for(const migration of [true,false]) assert.throws(()=>assertDataLayout(paths,{migration}))
    fs.rmdirSync(dir)
  }
})

import {buildDigest,needsBuild} from '../../../src/bootstrap/build.js'
test('Z83 release ignores checkout dates and rejects changed, missing or extra content',t=>{
  const root=fixture(t)
  for(const file of ['src/index.ts','lib/index.js','tsconfig.json']) {
    const target=path.join(root,file)
    fs.mkdirSync(path.dirname(target),{recursive:true})
    fs.writeFileSync(target,'{}')
  }
  fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({migaoBuild:buildDigest(root)}))
  fs.utimesSync(path.join(root,'lib/index.js'),1,1)
  assert.equal(needsBuild(root),false)
  for(const file of ['lib/extra.js','src/index.ts','lib/index.js']){
    const target=path.join(root,file)
    fs.writeFileSync(target,'xx')
    assert.throws(()=>needsBuild(root),/预编译/)
    fs.unlinkSync(target)
    if(file!=='lib/extra.js') {
      assert.throws(()=>needsBuild(root),/预编译/)
      fs.writeFileSync(target,'{}')
    }
  }
})

test('Z88 config and plugin destinations cannot overlap each other or protected paths',t=>{
  const root=fixture(t)
  fs.mkdirSync(path.join(root,'defaults'))
  fs.symlinkSync(path.join(root,'defaults'),path.join(root,'alias'))
  for (const key of ['MIGAO_CONFIG_DIR','MIGAO_PLUGINS_DIR','JIULI_CONFIG_DIR','JIULI_PLUGINS_DIR']) {
    for (const value of ['src','defaults','alias/new','runtime/cache/new','data/new'])
      assert.throws(()=>runtimePaths(root,{[key]:value}),/Overlapping/)
  }
  assert.throws(()=>runtimePaths(root,{MIGAO_CONFIG_DIR:'plugins/shared'}),/Overlapping/)
  const cli=new URL('../../../migao.mjs',import.meta.url).pathname
  const result=spawnSync(process.execPath,[cli,'config','migrate'],{env:{MIGAO_RUNTIME_DIR:root,MIGAO_CONFIG_DIR:'src'},encoding:'utf8'})
  assert.notEqual(result.status,0)
  assert.match(result.stderr,/Overlapping/)
  assert.ok(!fs.existsSync(path.join(root,'src')))
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { ResourceScope } from '../../../lib/core/resource-scope.js'
import { Lifecycle } from '../../../lib/core/lifecycle.js'
import { bindTerminationSignals } from '../../../lib/core/process-signals.js'

const tick = () => new Promise(r => setImmediate(r))
test('resource cleanup is reverse order, bounded, continues after failure and runs once', async () => {
  const scope = new ResourceScope('test', 15), seen = []
  scope.defer('first', () => seen.push('first'))
  scope.defer('hung', () => new Promise(() => {}))
  scope.defer('broken', () => { throw Error('broken') })
  scope.defer('last', () => seen.push('last'))
  const a = scope.close()
  assert.equal(a, scope.close())
  const errors = await a
  assert.deepEqual(seen, ['last', 'first'])
  assert.deepEqual(errors.map(x => x.resource), ['broken', 'hung'])
  assert.throws(() => scope.defer('late', () => {}))
})
for (const failAt of [0, 1, 2]) test(`startup failure at stage ${failAt} unwinds partial acquisition`, async () => {
  const app = new Lifecycle(), closed = []
  await assert.rejects(app.start(async () => {
    for (let i = 0; i < 3; i++) await app.step(String(i), async () => {
      if (i === failAt) throw Error('injected')
    }, () => closed.push(i))
  }), /injected/)
  assert.equal(app.state, 'failed')
  assert.deepEqual(closed, Array.from({ length: failAt + 1 }, (_, i) => failAt - i))
  await app.stop()
  assert.equal(app.state, 'stopped')
  assert.equal(closed.length, failAt + 1)
})
test('stop during startup prevents ready and closes a partially started resource once', async () => {
  const app = new Lifecycle(), closed = []
  let release
  const started = app.start(() => app.step('slow', () => new Promise(r => { release = r }), () => closed.push('closed')))
  const rejected = assert.rejects(started)
  await tick()
  const stopping = app.stop()
  release()
  await rejected
  await stopping
  assert.deepEqual(closed, ['closed'])
  assert.equal(app.state, 'stopped')
})
test('concurrent start/stop calls share operations', async () => {
  const app = new Lifecycle(); let starts = 0, stops = 0
  const a = app.start(async () => { starts++; app.resources.defer('x', () => stops++) })
  assert.equal(a, app.start(async () => { starts++ }))
  await a
  assert.equal(app.state, 'ready')
  assert.equal(app.stop(), app.stop())
  await app.stop()
  assert.equal(starts, 1); assert.equal(stops, 1)
})
test('signals coalesce and remove listeners', async () => {
  const target = new EventEmitter(); let n = 0; const codes = []
  const dispose = bindTerminationSignals(async () => { n++ }, code => codes.push(code), target)
  target.emit('SIGTERM'); target.emit('SIGINT'); target.emit('SIGHUP')
  await tick()
  assert.equal(n, 1); assert.deepEqual(codes, [0])
  dispose()
  assert.equal(target.eventNames().length, 0)
})

test('abort listeners can reenter close without duplicating cleanup', async () => {
  const scope = new ResourceScope('reentrant'); let n = 0, reentered
  scope.defer('x', () => n++)
  scope.signal.addEventListener('abort', () => { reentered = scope.close() })
  const closed = scope.close()
  assert.equal(reentered, closed)
  await closed
  assert.equal(n, 1)
})
test('a stage finishing after shutdown deadline reclaims late resources', async () => {
  const app = new Lifecycle(); let release, closes = 0
  const started = app.start(() => app.step('late', () => new Promise(r => { release = r }), () => { closes++ }))
  const rejected = assert.rejects(started)
  await tick()
  const issues = await app.stop()
  assert.equal(issues.some(i => i.resource === 'startup drain'), true)
  assert.equal(closes, 1)
  release()
  await rejected
  assert.equal(closes, 2)
  assert.equal(app.state, 'stopped')
})

test('failed rollback issues are reported once and a stopped runtime cannot restart', async () => {
  const app = new Lifecycle()
  await assert.rejects(app.start(() => app.step('broken', async () => { throw Error('start') }, () => { throw Error('close') })))
  assert.equal(app.issues.length, 1)
  assert.equal((await app.stop()).length, 1)
  await assert.rejects(app.start(async () => {}), /cannot restart/)
})
test('total cleanup budget reaches every resource and reports independent failures', async()=>{
 const scope = new ResourceScope('budget',1000,80), seen=[]
 scope.defer('important',()=>seen.push('important'))
 for(let i=0;i<3;i++)scope.defer('blocked-'+i,()=>new Promise(()=>{}))
 scope.defer('throws',()=>{throw Error('broken')})
 const start=Date.now(),issues=await scope.close()
 assert.deepEqual(seen,['important']);assert.equal(issues.length,4)
 assert.ok(Date.now()-start<500);assert.equal(issues.every(i=>i.owner==='budget'),true)
})

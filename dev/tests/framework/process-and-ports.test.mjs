import test from 'node:test'
import assert from 'node:assert/strict'
import { fork, spawn } from 'node:child_process'
import { once } from 'node:events'
import { stopChild } from '../../../lib/core/process-child.js'
const helper = new URL('../helpers/runtime.mjs', import.meta.url)
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  test(`real runtime drains ${signal} and exits without forced process.exit`, { timeout: 15000 }, async t => {
    const child = fork(helper, [], { silent: true })
    t.after(() => { if (child.exitCode === null) child.kill('SIGKILL') })
    const exited = once(child, 'exit', { signal: t.signal })
    const [ready] = await once(child, 'message', { signal: t.signal })
    assert.equal(ready.type, 'ready')
    const stopped = once(child, 'message', { signal: t.signal })
    child.kill(signal)
    assert.deepEqual((await stopped)[0], { type: 'stopped', issues: 0, listening: false, redisOpen: false })
    assert.deepEqual(await exited, [0, null])
  })
}
test('occupied port rolls back storage and leaves unrelated listener alive', { timeout: 15000 }, async t => {
  const child = fork(helper, ['occupied'], { silent: true })
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL') })
  const exited = once(child, 'exit', { signal: t.signal })
  const [result] = await once(child, 'message', { signal: t.signal })
  assert.deepEqual(result, { type: 'failed', code: 'EADDRINUSE', listening: false, redisOpen: false, issues: 0, occupiedAlive: true })
  assert.deepEqual(await exited, [0, null])
})
test('owned child ignoring TERM is killed after bounded grace period', { timeout: 5000 }, async t => {
  const child = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{}); console.log('ready'); setInterval(()=>{},1000)"], { stdio: ['ignore', 'pipe', 'pipe'] })
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') })
  await once(child.stdout, 'data')
  await stopChild(child, 50)
  assert.equal(child.signalCode, 'SIGKILL')
  assert.equal(child.listenerCount('error'), 0)
  await stopChild(child, 50)
})

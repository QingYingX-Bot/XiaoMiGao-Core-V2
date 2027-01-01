import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { RpcServer, connectRpc } from '../../../lib/adapters/ipc.js'
import { hostPaths } from '../../../lib/adapters/paths.js'
import { runtimePaths } from '../../../src/bootstrap/paths.js'
import { ensurePm2Config } from '../../../src/bootstrap/instance-config.js'
import { AdapterHub } from '../../../lib/adapters/hub.js'

const repo = fileURLToPath(new URL('../../../', import.meta.url))

async function freePort() {
  const server = net.createServer()
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  return port
}

async function waitFor(check, timeout = 15000) {
  const deadline = Date.now() + timeout
  for (;;) {
    const value = await check().catch(() => undefined)
    if (value) return value
    if (Date.now() >= deadline) throw new Error('timed out')
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

test('IPC round-trips buffers, maps, errors and acknowledged events', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'migao-ipc-'))
  t.after(async () => { await fs.rm(root, { recursive: true, force: true }) })
  const env = {
    ...process.env,
    MIGAO_RUN_DIR: path.join(root, 'run'),
    MIGAO_DATA_DIR: path.join(root, 'data'),
    MIGAO_CONFIG_DIR: path.join(root, 'config'),
  }
  const files = hostPaths('stats', runtimePaths(root, env))
  const server = new RpcServer({
    socketPath: files.socket,
    tokenFile: files.token,
    role: 'stats',
    expectedRoles: ['core'],
    onRequest: async (method, params) => {
      if (method === 'echo') return { buffer: params.buffer, map: params.map, error: params.error }
      throw new Error('missing')
    },
    onEvent: async event => { received.push(event) },
  })
  await server.listen()
  const events = []
  const connection = await connectRpc({
    socketPath: files.socket,
    tokenFile: files.token,
    role: 'core',
    onEvent: async event => { events.push(event) },
  })
  const result = await connection.request('echo', {
    buffer: Buffer.from('migao'),
    map: new Map([['a', 1]]),
    error: new Error('fixture'),
  })
  assert.equal(result.buffer.toString(), 'migao')
  assert.equal(result.map.get('a'), 1)
  assert.equal(result.error.message, 'fixture')
  await server.peers[0].sendEvent({ name: 'hello', data: { text: 'ok' } })
  assert.equal(events.length, 1)
  assert.equal(events[0].data.text, 'ok')
  connection.destroy()
  await server.close()
})

test('PM2 config adds isolated stats and adapter hosts only when enabled', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'migao-pm2-iso-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await fs.mkdir(path.join(root, 'config'), { recursive: true })
  await fs.mkdir(path.join(root, 'plugins/ICQQ-Plugin'), { recursive: true })
  await fs.mkdir(path.join(root, 'plugins/QQBot-Plugin'), { recursive: true })
  await fs.writeFile(path.join(root, 'plugins/ICQQ-Plugin/index.js'), '')
  await fs.writeFile(path.join(root, 'plugins/QQBot-Plugin/index.js'), '')
  await fs.writeFile(path.join(root, 'config/core.yaml'), 'process_isolation:\n  stats: true\n  adapters: true\n')
  const file = ensurePm2Config(repo, root, 'MiGao')
  const config = JSON.parse(await fs.readFile(file, 'utf8'))
  assert.deepEqual(config.apps.map(app => app.name), ['MiGao', 'MiGao-Stats', 'MiGao-ICQQ', 'MiGao-QQBot'])
  assert.equal(config.apps[1].env.MIGAO_HOST_KIND, 'stats')
  assert.equal(config.apps[2].env.MIGAO_ADAPTER_SOURCE, 'icqq')
  assert.equal(config.apps[3].env.MIGAO_ADAPTER_SOURCE, 'qqbot')
})

test('isolated Core connects to stats and adapter hosts, then keeps proxies without duplicate loads', { timeout: 30000 }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'migao-isolated-core-'))
  const children = []
  const env = {
    ...process.env,
    MIGAO_RUNTIME_DIR: root,
    MIGAO_CONFIG_DIR: path.join(root, 'config'),
    MIGAO_DATA_DIR: path.join(root, 'data'),
    MIGAO_RUN_DIR: path.join(root, 'run'),
    MIGAO_LOG_DIR: path.join(root, 'logs'),
    MIGAO_TEMP_DIR: path.join(root, 'temp'),
    MIGAO_PLUGINS_DIR: path.join(root, 'plugins'),
    MIGAO_REDIS: 'memory',
  }
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
    await fs.rm(root, { recursive: true, force: true })
  })
  await fs.mkdir(path.join(root, 'config/adapters'), { recursive: true })
  await fs.mkdir(path.join(root, 'plugins/probe'), { recursive: true })
  await fs.symlink(path.join(repo, 'plugins/ICQQ-Plugin'), path.join(root, 'plugins/ICQQ-Plugin'), 'dir')
  await fs.symlink(path.join(repo, 'plugins/QQBot-Plugin'), path.join(root, 'plugins/QQBot-Plugin'), 'dir')
  await fs.writeFile(path.join(root, 'plugins/probe/index.js'), `
    export class Probe {
      name = 'probe'
      init() {
        Bot.express.get('/probe', async (_req, res) => res.json({
          adapters: Bot.adapter.map(a => ({ id: a.id, name: a.name, connected: a.connected, status: a.status?.() })),
          accounts: Bot.accounts(),
          stats: await Bot.statistics.health(),
          metrics: {
            icqq: await Bot.adapters.hostMetrics('icqq'),
            qqbot: await Bot.adapters.hostMetrics('qqbot'),
            stats: await Bot.statistics.hostMetrics(),
          },
        }))
      }
    }
  `)
  const port = await freePort()
  await fs.writeFile(path.join(root, 'config/server.yaml'), `port: ${port}\nurl: http://127.0.0.1:${port}/\n`)
  await fs.writeFile(path.join(root, 'config/plugins.yaml'), 'file_watch: false\nlog_level: info\n')
  await fs.writeFile(path.join(root, 'config/core.yaml'), 'process_isolation:\n  stats: true\n  adapters: true\n')
  await fs.writeFile(path.join(root, 'config/adapters/ICQQ.yaml'), 'permission: master\nmarkdown:\n  mode: false\n  button: false\n  callback: true\nbot: {}\ntoken: []\n')
  await fs.writeFile(path.join(root, 'config/adapters/QQBot.yaml'), 'permission: master\naccounts: []\nreceiver:\n  port: 0\n  path: /webhook\n')
  const outputs = new Map()
  const spawnHost = args => {
    const child = fork(path.join(repo, 'host.js'), args, { env, silent: true, execArgv: [] })
    const capture = { text: '' }
    child.stdout.on('data', chunk => { capture.text += chunk })
    child.stderr.on('data', chunk => { capture.text += chunk })
    outputs.set(child, capture)
    children.push(child)
    return child
  }
  spawnHost(['stats'])
  spawnHost(['adapter', 'icqq'])
  spawnHost(['adapter', 'qqbot'])
  const paths = runtimePaths(root, env)
  const tokens = [
    hostPaths('stats', paths).token,
    hostPaths('icqq', paths).token,
    hostPaths('qqbot', paths).token,
  ]
  try {
    await Promise.all(tokens.map(file => waitFor(async () => { await fs.access(file); return true })))
  } catch (error) {
    console.error([...outputs.values()].map(item => item.text).join('\n'))
    throw error
  }
  const core = fork(path.join(repo, 'app.js'), ['external'], { env, silent: true, execArgv: [] })
  children.push(core)
  const health = await waitFor(async () => {
    const response = await fetch(`http://127.0.0.1:${port}/health`)
    const value = await response.json()
    return value.state === 'ready' ? value : undefined
  })
  assert.equal(health.state, 'ready')
  const probe = await waitFor(async () => {
    const response = await fetch(`http://127.0.0.1:${port}/probe`)
    const value = await response.json()
    return value.adapters?.length === 2 && value.adapters.every(item => item.connected) ? value : undefined
  })
  assert.deepEqual(probe.adapters.map(item => item.name).sort(), ['ICQQ', 'QQBot'])
  assert.equal(probe.stats.offline, undefined)
  assert.ok(Number.isSafeInteger(probe.metrics.icqq.pid))
  assert.ok(Number.isSafeInteger(probe.metrics.qqbot.pid))
  assert.ok(Number.isSafeInteger(probe.metrics.stats.pid))
  assert.ok(probe.metrics.icqq.memory.rss > 0)
  assert.ok(probe.metrics.stats.uptime >= 0)
  core.kill('SIGTERM')
  await once(core, 'exit')
})

test('Core virtual contacts send through the adapter host and inbound events reach Core dispatch', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'migao-hub-send-'))
  t.after(async () => { await fs.rm(root, { recursive: true, force: true }) })
  const env = {
    ...process.env,
    MIGAO_RUN_DIR: path.join(root, 'run'),
    MIGAO_DATA_DIR: path.join(root, 'data'),
    MIGAO_CONFIG_DIR: path.join(root, 'config'),
    MIGAO_PLUGINS_DIR: path.join(root, 'plugins'),
  }
  const paths = runtimePaths(root, env)
  const files = hostPaths('icqq', paths)
  const requests = []
  const server = new RpcServer({
    socketPath: files.socket,
    tokenFile: files.token,
    role: 'adapter',
    source: 'icqq',
    expectedRoles: ['core'],
    onRequest: async (method, params) => {
      if (method === 'snapshot') return {
        adapter: { id: 'QQ', name: 'ICQQ', version: 'v1.0.0', path: '/tmp/icqq/', source: 'icqq' },
        accounts: [{
          id: '100', online: true, nickname: 'bot',
          snapshot: {
            package: { version: '1.12.3' }, apk: { ver: '9.3.60', display: 'Android' },
            device: {}, stat: { start_time: Date.now() / 1000 - 60, msg_cnt_per_min: 2 },
          },
          capabilities: { groupQuit: true, memberMap: true },
          groups: [['200', { group_name: 'fixture' }]],
        }],
        statuses: [{ uin: '100', state: 'connected' }],
      }
      if (method === 'adapter.send') {
        requests.push(params)
        return { message_id: 'm1' }
      }
      if (method === 'contact.memberMap') return new Map([['u1', { nickname: 'Alice', card: 'A' }]])
      if (method === 'adapter.group') return true
      if (method === 'adapter.botCall') return { method: params.method, args: params.args }
      if (method === 'cross.update') return true
      throw new Error('unexpected ' + method)
    },
  })
  await server.listen()
  const events = []
  const bot = {
    adapter: [],
    bots: {},
    uin: [],
    statistics: { process: async () => undefined },
    shouldSkipDuplicateGroupMessage: () => false,
    makeLog: () => {},
    fileToUrl: async () => '',
    em: async (name, data) => { events.push({ name, data }) },
  }
  const hub = new AdapterHub({ bot, paths, isolation: true })
  t.after(async () => { await hub.close(); await server.close() })
  await hub.start()
  const proxy = await waitFor(async () => {
    const item = hub.proxies.get('icqq')
    return item?.connected && item.accounts.size ? item : undefined
  })
  assert.equal(proxy.accounts.get('100').online, true)
  const status = proxy.statusSnapshots(['100'])[0]
  assert.equal(status.online, true)
  assert.equal(status.snapshot.package.version, '1.12.3')
  assert.equal(status.snapshot.isOnline(), true)
  const memberMap = await bot.bots['100'].pickGroup('200').getMemberMap(true)
  assert.equal(memberMap.get('u1').nickname, 'Alice')
  assert.equal((await bot.bots['100'].pickGroup('200').getMemberMap()).get('u1').nickname, 'Alice')
  assert.equal(typeof bot.bots['100'].pickGroup('200').quit, 'function')
  assert.equal(await bot.bots['100'].pickGroup('200').quit(), true)
  assert.deepEqual(await bot.bots['100'].getJoinApprovalStrategyList('cursor', 5), {
    method: 'getJoinApprovalStrategyList', args: ['cursor', 5],
  })
  const sent = await bot.bots['100'].pickGroup('200').sendMsg('hello')
  assert.equal(sent.message_id, 'm1')
  assert.equal(requests.length, 1)
  assert.equal(requests[0].scene, 'group')
  assert.equal(requests[0].target, '200')
  assert.deepEqual(requests[0].message, [{ type: 'text', text: 'hello' }])
  await server.peers[0].sendEvent({
    name: 'message.group.normal',
    selfId: '100',
    data: {
      self_id: '100', post_type: 'message', message_type: 'group', sub_type: 'normal',
      group_id: '200', user_id: 'u1', message_id: 'm2',
      sender: { user_id: 'u1' }, message: [{ type: 'text', text: 'hi' }],
    },
  })
  assert.equal(events.length, 1)
  assert.equal(events[0].name, 'message.group.normal')
  assert.equal(events[0].data.self_id, '100')
  server.peers[0].destroy()
  await waitFor(async () => !proxy.connected)
  assert.equal(proxy.statusSnapshots(['100'])[0].online, false)
  assert.equal(proxy.status()[0].state, 'disconnected')
})

test('system plugin build detection covers TS sources and stale outputs', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'migao-system-build-'))
  t.after(async () => { await fs.rm(root, { recursive: true, force: true }) })
  const { needsSystemBuild } = await import('../../../src/build/build.js')
  await fs.mkdir(path.join(root, 'src/plugins/system'), { recursive: true })
  await fs.mkdir(path.join(root, 'plugins/system'), { recursive: true })
  await fs.writeFile(path.join(root, 'src/plugins/system/demo.mts'), 'export const demo = 1\n')
  assert.equal(needsSystemBuild(root), true)
  const output = path.join(root, 'plugins/system/demo.mjs')
  await fs.writeFile(output, 'export const demo = 1\n')
  const future = new Date(Date.now() + 60000)
  await fs.utimes(output, future, future)
  assert.equal(needsSystemBuild(root), false)
  await fs.writeFile(path.join(root, 'plugins/system/stale.js'), 'stale')
  assert.equal(needsSystemBuild(root), true)
})

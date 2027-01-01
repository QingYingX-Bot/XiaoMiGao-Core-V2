import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { collectFrameworkProcesses } from '../../../plugins/system/status/collect.mjs'

test('collectFrameworkProcesses merges core, adapter RPC metrics and offline fallback', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'migao-status-procs-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const run = path.join(root, 'run')
  for (const source of ['icqq', 'qqbot']) fs.mkdirSync(path.join(run, 'hosts', 'adapters', source), { recursive: true })
  fs.mkdirSync(path.join(run, 'hosts', 'stats'), { recursive: true })
  fs.writeFileSync(path.join(run, 'hosts', 'adapters', 'icqq', 'pid'), '111')
  fs.writeFileSync(path.join(run, 'hosts', 'adapters', 'qqbot', 'pid'), '222')
  fs.writeFileSync(path.join(run, 'hosts', 'stats', 'pid'), '333')
  const paths = { run }
  const bot = {
    adapters: {
      connections: new Map([['icqq', {}], ['qqbot', {}]]),
      hostMetrics: async (source) => source === 'icqq'
        ? { pid: 111, uptime: 120, cpuPercent: 0.5, memory: { rss: 100e6, heapUsed: 30e6, heapTotal: 50e6 }, queue: 0, coreConnected: true }
        : { offline: true },
    },
    statistics: {
      hostMetrics: async () => ({ pid: 333, uptime: 300, cpuPercent: 1.5, memory: { rss: 80e6, heapUsed: 20e6, heapTotal: 40e6 }, queue: 2, recovery: 0 }),
    },
    adapter: [{ source: 'icqq' }, { source: 'qqbot' }],
  }
  const node = { cpuPercent: 2, memory: { rss: 200e6, heapUsed: 70e6, heapTotal: 100e6 }, heap: { heap_size_limit: 512e6 }, eventLoop: { p99: 3 } }
  const proc = { list: [{ pid: 222, cpu: 0.2, memRss: 90000, started: '2027-01-01 17:00:00' }] }
  const result = await collectFrameworkProcesses({ Bot: bot, cfg: { isolation: () => ({ stats: true, adapters: true }) }, runtimePaths: paths }, node, proc)
  assert.equal(result.count, 4)
  assert.deepEqual(result.list.map((p) => p.id), ['core', 'icqq', 'qqbot', 'stats'])
  const icqq = result.list.find((p) => p.id === 'icqq')
  const qqbot = result.list.find((p) => p.id === 'qqbot')
  const stats = result.list.find((p) => p.id === 'stats')
  assert.equal(icqq.state, '运行中')
  assert.equal(icqq.rss, 100e6)
  assert.equal(icqq.label, 'QQ适配器')
  assert.equal(qqbot.state, '未连接')
  assert.equal(qqbot.rss, 90000 * 1024)
  assert.equal(stats.state, '运行中')
  assert.equal(stats.queue, 2)
  assert.equal(result.list[0].label, '主进程')
  assert.ok(result.totalRss > 380e6)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { buildStatusHtml } from '../../../plugins/system/status-data.mjs'

test('status template uses flat report layout with yenai-like sections', () => {
  const html = buildStatusHtml({
    version: '1.0.0',
    node: 'v24.11.1',
    platform: 'linux',
    arch: 'x64',
    hostname: 'ubuntu',
    time: Date.now(),
    os: { distro: 'Ubuntu', release: '24.04.3 LTS', kernel: '6.8.0-124-generic' },
    system: { model: 'ATOPNUC AG50' },
    cpu: { brand: 'Celeron N5095A', cores: 4, physicalCores: 4, load: 13.3, temp: 92 },
    mem: { total: 15.4e9, used: 7.94e9, active: 7.94e9, available: 7.47e9, swapTotal: 4e9, swapUsed: 1.15e9 },
    uptime: { system: 183 * 86400, process: 38, processText: '38秒' },
    disks: [{ mount: '/qy', type: 'xfs', size: 465e9, used: 106e9, available: 358e9, use: 22.9 }],
    network: { iface: 'enp2s0', state: 'up', rx_sec: 0, tx_sec: 0, rx_bytes: 5e11, tx_bytes: 3e11 },
    redis: { connected: true, kind: '真实 Redis', version: '8.10.2', db: '6814 keys', memory: '217.93M', clients: '1', uptime: '77天', commands: '52236520' },
    processes: { all: 292, top: [{ name: 'clamd', pid: 502704, cpu: 0, mem: 969e6 }] },
    runtime: { plugins: 17, rules: 36, tasks: 0, accounts: 2, adapters: ['标准输入(stdin)', 'QQBot(QQBot)'], renderers: ['shotium'] },
    accounts: [{ id: 'stdin', nickname: '标准输入' }, { id: '4015469418', nickname: '小米糕' }],
  }, { renderer: 'Shotium' })
  assert.match(html, /data-xmg-template="bot\.stats\.report"/)
  assert.match(html, /MiGao 状态/)
  assert.match(html, /硬件状态/)
  assert.match(html, /磁盘使用/)
  assert.match(html, /网络与 Redis/)
  assert.match(html, /系统信息/)
  assert.match(html, /进程 Top 1/)
  assert.match(html, /Celeron N5095A/)
})

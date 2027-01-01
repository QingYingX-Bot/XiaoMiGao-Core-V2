import test from 'node:test'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { buildStatusHtml, buildStatusProHtml, buildStatusText, buildStatusProText } from '../../../plugins/system/status-data.mjs'
import { buildAlerts, overallStatus } from '../../../plugins/system/status/health.mjs'
import { accountLabel } from '../../../plugins/system/account-label.mjs'
import { memoryUsed, memoryPercent, displayAdapterName } from '../../../plugins/system/status/format.mjs'
import { pluginResources } from '../../../src/bootstrap/plugin-paths.js'
import { reportFooter } from '../../../plugins/system/stats-layout.mjs'
import { avatarSourceFor, avatarCandidatesFor } from '../../../plugins/system/status/collect.mjs'
import { migaoFooter, migaoVersion } from 'migao'

const fixture = (extra = {}) => ({
  version: '1.0.0', node: 'v24.11.1', v8: '13.6.233.10-node.28', platform: 'linux', arch: 'x64', hostname: 'ubuntu', time: Date.now(),
  os: { distro: 'Ubuntu', release: '24.04.3 LTS', kernel: '6.8.0-124-generic' }, system: { model: 'ATOPNUC AG50' },
  cpu: { brand: 'Celeron N5095A', cores: 4, physicalCores: 4, load: 13.3, temp: 92, tempCrit: 105, loadUser: 10, loadSystem: 2, loadIdle: 88, loadAvg: [0.3, 0.2, 0.1], coresLoad: [{ core: 0, load: 12 }, { core: 1, load: 18 }] },
  mem: { total: 15.4e9, used: 7.94e9, active: 7.94e9, available: 7.47e9, swapTotal: 4e9, swapUsed: 1.15e9 },
  uptime: { system: 183 * 86400, process: 38, processText: '38秒' },
  disks: [{ mount: '/qy', type: 'xfs', size: 465e9, used: 106e9, available: 358e9, use: 22.9 }],
  diskIO: { read: 1200, write: 2400, busy: 12, wait: 4 },
  network: { iface: 'enp2s0', state: 'up', rx_sec: 0, tx_sec: 0, rx_bytes: 5e11, tx_bytes: 3e11, rx_dropped: 0, tx_dropped: 0, rx_errors: 0, tx_errors: 0 },
  redis: { available: true, connected: true, kind: 'Redis · 已连接', version: '8.10.2', db: '6814 keys', memory: '217.93M', clients: '1', uptime: '77天', commands: '52236520' },
  sqlite: { enabled: true, available: true, schema: 6, databaseBytes: 365000, walBytes: 2000, queue: 0, oldestMs: 0, recovery: 0, writeErrors: 0, reports: 0, logCountFailures: 0 },
  render: { preferred: 'shotium', backends: [{ id: 'shotium', type: 'image', failures: 0, runtimeState: '已加载' }], active: 0, waiting: 0, concurrency: 2, cache: { entries: 1, bytes: 1024, maxBytes: 64 * 1024 * 1024 }, today: { count: 4, ok: 4, fail: 0, successRate: 100, avgMs: 120, cacheHits: 1, cacheHitRate: 25 } },
  framework: { plugins: 17, rules: 40, tasks: 0, adapters: ['标准输入', 'QQBot'], auxiliary: ['stdin'], rss: 3e8, heapUsed: 1e8, heapTotal: 2e8, heapLimit: 4e9, cpuPercent: 2, eventLoop: { mean: 2, p99: 8, utilization: 5 } },
  messages: { available: true, today: { received: 12, sent: 3, commands: 2, renders: 4 }, yesterday: { received: 10, sent: 2, commands: 1, renders: 2 }, total: { received: 100, sent: 20, commands: 30, renders: 40 }, trend: [{ at: Date.now() - 3600000, received: 2, sent: 0, commands: 1 }] },
  history: [{ at: Date.now(), cpu: 13, mem: 50, swap: 20, rx: 100, tx: 50, read: 1, write: 2 }],
  performance: [{ name: '图片渲染', count: 2, avg: 120, p50: 100, p95: 150 }],
  processes: { all: 292, running: 3, sleeping: 289, blocked: 0, top: [{ name: 'clamd', label: 'clamd', pid: 502704, cpu: 0, mem: 969e6, current: false, related: false }] },
  accounts: [
    { id: '4015469418', name: '小米糕', label: '小米糕(4015469418)', avatar: '', adapter: 'QQBot', protocol: 'v6.2', state: '在线', online: true, uptime: 3600, contacts: { friends: 158, groups: 71, members: 459 }, currentPeriod: { received: 9, sent: 2, commands: 1, renders: 1 }, totalPeriod: { received: 100, sent: 20, commands: 30, renders: 40 } },
  ],
  ...extra,
})

test('status template uses flat report layout with all monitoring sections', () => {
  const s = fixture()
  const html = buildStatusProHtml(s, { renderer: 'Shotium' })
  assert.match(html, /data-xmg-template="bot\.stats\.report"/)
  assert.match(html, /width:1120px/)
  assert.match(html, /grid-template-columns:repeat\(2,1fr\)/)
  for (const title of ['运行概览', '机器人账号', '框架运行统计', '系统资源', '磁盘与存储', '网络状态', '数据服务', '渲染与框架性能', '进程信息', '系统信息'])
    assert.match(html, new RegExp(title))
  assert.match(html, /小米糕\(4015469418\)/)
  assert.match(html, /Celeron N5095A/)
  assert.match(html, /V8 13\.6\.233\.10-node\.28/)
  assert.match(html, /SQLite 统计库/)
  assert.match(html, /图片渲染/)
})


test('compact status shows summary and omits pro-only monitoring panels', () => {
  const s = fixture()
  const html = buildStatusHtml(s, { renderer: 'Shotium' })
  assert.match(html, /width:1000px/)
  for (const title of ['运行概览', '机器人账号', '框架运行统计', '系统资源', '磁盘与存储', '网络状态', '服务健康'])
    assert.match(html, new RegExp(title))
  assert.match(html, /小米糕\(4015469418\)/)
  assert.match(html, /Celeron N5095A/)
  for (const title of ['数据服务', '渲染与框架性能', '进程信息', '系统信息', '最近 5 分钟处理耗时'])
    assert.doesNotMatch(html, new RegExp(title))
  assert.doesNotMatch(html, /24 小时趋势/)
  assert.match(buildStatusProText(s), /服务：/)
  assert.match(buildStatusProText(s), /系统：/)
})

test('status health surfaces critical temperature, queue and recovery warnings', () => {
  const s = fixture({ cpu: { ...fixture().cpu, temp: 105, tempCrit: 105 }, sqlite: { ...fixture().sqlite, oldestMs: 1800, recovery: 2 } })
  const alerts = buildAlerts(s)
  assert.ok(alerts.some((a) => a.level === 'critical' && /CPU 温度/.test(a.title)))
  assert.ok(alerts.some((a) => /统计写入排队/.test(a.title)))
  assert.ok(alerts.some((a) => /未恢复统计记录/.test(a.title)))
  assert.equal(overallStatus(alerts, s.accounts).level, 'critical')
})

test('adapter display names map ICQQ to QQ and QQBot to QQBot', () => {
  assert.equal(displayAdapterName('ICQQ'), 'QQ')
  assert.equal(displayAdapterName('icqq'), 'QQ')
  assert.equal(displayAdapterName('QQ'), 'QQ')
  assert.equal(displayAdapterName('qqbot'), 'QQBot')
  assert.equal(displayAdapterName('QBot'), 'QQBot')
  assert.equal(displayAdapterName('QQBot'), 'QQBot')
  const base = fixture()
  const account = base.accounts[0]
  const s = fixture({
    framework: { ...base.framework, adapters: ['标准输入', 'ICQQ', 'QQBot'] },
    accounts: [{ ...account, adapter: 'ICQQ', protocol: 'v1.12.3' }],
  })
  const html = buildStatusProHtml(s)
  assert.match(html, /QQ · v1\.12\.3/)
  assert.match(html, /标准输入 \/ QQ \/ QQBot/)
})

test('status text fallback uses account label and warnings', () => {
  const s = fixture({ alerts: [{ level: 'warning', title: '内存使用率过高', detail: '86.0%' }] })
  const text = buildStatusText(s)
  assert.match(text, /小米糕\(4015469418\)/)
  assert.match(text, /内存使用率过高/)
})


test('account label uses nickname only for presentation and keeps the platform id', () => {
  assert.equal(accountLabel('456', '旧昵称', { bots: { '456': { nickname: '小米糕', adapter: { id: 'QQBot' } } } }, 'QQBot'), '小米糕(456)')
  assert.equal(accountLabel('456', '归档昵称'), '归档昵称(456)')
  assert.equal(accountLabel('456', '小米糕(456)'), '小米糕(456)')
  assert.equal(accountLabel('456', undefined), '456')
  assert.equal(accountLabel('456', '123456'), '456')
})


test('memory pressure uses available memory instead of reclaimable cache', () => {
  const mem = { total: 16.54e9, used: 14.59e9, active: 7.18e9, available: 9.36e9, cached: 8.6e9 }
  assert.ok(Math.abs(memoryUsed(mem) - 7.18e9) < 1e6)
  assert.ok(Math.abs(memoryPercent(mem) - 43.4) < 0.1)
  const s = fixture({ mem })
  assert.doesNotMatch(buildStatusHtml(s), /内存使用率过高/)
  assert.equal(buildAlerts(s).some((a) => /内存使用率过高/.test(a.title)), false)
})

test('CPU throttle details are visible even when no alert is currently active', () => {
  const s = fixture({
    cpu: { ...fixture().cpu, temp: 98, tempCrit: 105, throttled: false, throttleCount: 13471901, throttleMs: 57534913 },
    mem: { ...fixture().mem, cached: 8e9 },
  })
  const html = buildStatusHtml(s)
  assert.match(html, /累计热降频 13,471,901 次/)
  assert.match(html, /缓存 <b[^>]*>7\.45 GB/)
})


test('status-pro template exists for the pro render path', () => {
  const resource = pluginResources('system', 'status-pro.html')
  assert.equal(fs.readFileSync(resource.template, 'utf8').trim(), '{{@ documentHtml }}')
})


test('status avatar source ignores QQBot placeholders and low-res fallback', () => {
  const placeholder = 'https://thirdqq.qlogo.cn/bqqthird'
  assert.equal(
    avatarSourceFor('4015469418', { avatar: placeholder, info: { avatar: placeholder } }),
    'https://q1.qlogo.cn/g?b=qq&nk=4015469418&s=140',
  )
  assert.equal(
    avatarSourceFor('4015469418', { avatar: 'https://q.qlogo.cn/qqapp/app/0/0', info: { appid: 'app' } }),
    'https://q1.qlogo.cn/g?b=qq&nk=4015469418&s=140',
  )
  assert.equal(avatarSourceFor('abc', { avatar: 'https://example.org/avatar.png' }), 'https://example.org/avatar.png')
  const candidates = avatarCandidatesFor('4015469418', { avatar: 'https://invalid.example/avatar.png', info: { avatar: 'https://invalid.example/avatar.png' } })
  assert.deepEqual(candidates, ['https://invalid.example/avatar.png', 'https://q1.qlogo.cn/g?b=qq&nk=4015469418&s=140'])
})


test('account card does not repeat online state or equal cumulative totals', () => {
  const account = fixture().accounts[0]
  const s = fixture({ accounts: [{ ...account, totalPeriod: { ...account.currentPeriod } }] })
  const html = buildStatusProHtml(s)
  const card = html.slice(html.indexOf('机器人账号'), html.indexOf('框架运行统计'))
  assert.match(card, /运行 1时0分/)
  assert.match(card, /好友 158 · 群 71 · 群成员 459/)
  assert.doesNotMatch(card, /累计 收/)
  assert.doesNotMatch(card, />累计 9/)
})

test('footer uses unified MiGao branding with package version', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'))
  assert.equal(migaoVersion(), pkg.version)
  assert.equal(migaoFooter(), `Created By MiGao v${pkg.version}`)
  assert.equal(migaoFooter('v2.3.4'), 'Created By MiGao v2.3.4')
  assert.equal(migaoFooter(''), 'Created By MiGao')
  const footer = reportFooter('flat report')
  assert.match(footer, /Created By MiGao v\d+\.\d+\.\d+/)
  assert.doesNotMatch(footer, /Based on JiuLi/)
})

test('status footers omit the extra divider line below the card grid', () => {
  for (const html of [buildStatusHtml(fixture()), buildStatusProHtml(fixture())]) {
    const footer = html.slice(html.lastIndexOf('<footer'))
    assert.match(footer, /^<footer[^>]*padding-top:18px/)
    assert.doesNotMatch(footer.slice(0, footer.indexOf('>')), /border-top/)
  }
  assert.match(reportFooter('flat report'), /border-top:1px solid/)
  assert.doesNotMatch(reportFooter('status report', undefined, { divider: false }), /border-top/)
})

test('disk panel notes when only the largest mounts are shown', () => {
  const disks = Array.from({ length: 4 }, (_, i) => ({ mount: `/m${i}`, type: 'ext4', size: 1e11, used: 1e10, available: 9e10, use: 10 }))
  const html = buildStatusProHtml(fixture({ disks, disksTotal: 7 }))
  assert.match(html, /前 4 \/ 共 7 个挂载点 · IO/)
  assert.match(buildStatusProHtml(fixture({ disks, disksTotal: 4 })), /4 个挂载点 · IO/)
})

test('pro status two-column panels omit bottom borders on both columns last rows', () => {
  const html = buildStatusProHtml(fixture())
  const system = html.slice(html.indexOf('系统信息'))
  const systemRows = new Map([...system.matchAll(/<div style="display:flex;gap:12px;padding:6px 0;([^"]*)">\s*<div[^>]*>([^<]+)<\/div>/g)].map((m) => [m[2], m[1]]))
  assert.doesNotMatch(systemRows.get('适配器') || '', /border-bottom/)
  assert.doesNotMatch(systemRows.get('辅助适配器') || '', /border-bottom/)
  assert.match(systemRows.get('渲染后端') || '', /border-bottom/)

  const services = html.slice(html.indexOf('数据服务'))
  const kvRows = new Map([...services.matchAll(/<div style="display:flex;align-items:baseline;justify-content:space-between;gap:12px;padding:7px 0;([^"]*)">\s*<div style="color:[^"]+;flex:none">([^<]+)<\/div>/g)].map((m) => [m[2], m[1]]))
  for (const label of ['OPS', '命中率', '报表队列', '计数异常'])
    assert.doesNotMatch(kvRows.get(label) || '', /border-bottom/, label)
  assert.match(kvRows.get('命令') || '', /border-bottom/)
  assert.match(kvRows.get('结构版本') || '', /border-bottom/)
})

test('multi-process status shows framework processes in compact, pro and text outputs', () => {
  const base = fixture()
  const processes = {
    ...base.processes,
    framework: {
      count: 4, running: 3, online: 3, totalRss: 418e6,
      list: [
        { id: 'core', label: '主进程', name: 'MiGao', pid: 1001, state: '运行中', online: true, cpuPercent: 2.5, rss: 220e6, heapUsed: 90e6, heapTotal: 120e6, uptime: 3600 },
        { id: 'icqq', label: 'QQ适配器', name: 'MiGao-ICQQ', pid: 1002, state: '运行中', online: true, cpuPercent: 0.4, rss: 100e6, heapUsed: 35e6, heapTotal: 50e6, uptime: 3500, queue: 0 },
        { id: 'qqbot', label: 'QQBot适配器', name: 'MiGao-QQBot', pid: 1003, state: '运行中', online: true, cpuPercent: 0.2, rss: 98e6, heapUsed: 30e6, heapTotal: 48e6, uptime: 3400 },
        { id: 'stats', label: '统计服务', name: 'MiGao-Stats', pid: 1004, state: '未运行', online: false, cpuPercent: null, rss: null, heapUsed: null, heapTotal: null, uptime: null },
      ],
    },
  }
  const s = fixture({ processes })
  const compact = buildStatusHtml(s, { renderer: 'Shotium' })
  assert.match(compact, /进程/)
  assert.match(compact, /align-items:stretch/)
  assert.match(compact, /MiGao-Stats/)
  assert.match(compact, /PID 1004/)
  assert.match(compact, /3 \/ 4 运行中/)
  const pro = buildStatusProHtml(s, { renderer: 'Shotium' })
  assert.match(pro, /框架进程/)
  assert.match(pro, /QQ适配器/)
  assert.match(pro, /MiGao-ICQQ/)
  assert.match(pro, /堆 85\.8 MB \/ 114\.4 MB/)
  assert.match(buildStatusText(s), /进程：主进程 209\.8 MB · QQ适配器 95\.4 MB/)
  assert.match(buildStatusProText(s), /进程详情：主进程 PID 1001/)
  assert.ok(buildAlerts(s).some((a) => a.title === '统计服务未运行'))
})


test('compact status stretches the account/framework row and adds a compact trend when needed', () => {
  const base = fixture()
  const second = { ...base.accounts[0], id: '3911591474', name: '米糕?', label: '米糕?(3911591474)', adapter: 'QQ', protocol: 'v1.12.3' }
  const twoAccounts = fixture({ accounts: [base.accounts[0], second] })
  const html = buildStatusHtml(twoAccounts, { renderer: 'Shotium' })
  assert.match(html, /align-items:stretch/)
  assert.match(html, /最近 24 小时消息/)
  const single = buildStatusHtml(fixture(), { renderer: 'Shotium' })
  assert.doesNotMatch(single, /最近 24 小时消息/)
})

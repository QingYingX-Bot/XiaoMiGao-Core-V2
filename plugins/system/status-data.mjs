import os from 'node:os'
import si from 'systeminformation'
import { C, reportPage, reportHeader, reportSection, ringGauge, reportFooter } from './stats-layout.mjs'

const TTL = 10_000
let cached = null
let pending = null

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c])
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)
const fmtGB = (bytes) => `${(num(bytes) / 1024 ** 3).toFixed(2)} GB`
const fmtBytes = (bytes) => {
  const n = num(bytes)
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${Math.round(n)} B`
}
const fmtPct = (v) => `${Math.max(0, Math.min(100, num(v))).toFixed(1)}%`
const fmtDuration = (seconds) => {
  let s = Math.max(0, Math.floor(num(seconds)))
  const d = Math.floor(s / 86400)
  s -= d * 86400
  const h = Math.floor(s / 3600)
  s -= h * 3600
  const m = Math.floor(s / 60)
  s -= m * 60
  const pad = (v) => String(v).padStart(2, '0')
  return d > 0 ? `${d}天 ${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(h)}:${pad(m)}:${pad(s)}`
}

function withTimeout(promise, ms, fallback) {
  let timer
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms)
      timer.unref?.()
    }),
  ]).finally(() => clearTimeout(timer))
}

function parseRedisInfo(text) {
  const out = {}
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const i = line.indexOf(':')
    if (i > 0) out[line.slice(0, i)] = line.slice(i + 1)
  }
  return out
}

async function collectRedis(redis, MemoryRedis) {
  const fallback = {
    kind: '不可用',
    connected: false,
    version: '—',
    memory: '—',
    clients: '—',
    db: '—',
    keys: '—',
    commands: '—',
    uptime: '—',
  }
  if (!redis) return fallback
  const memory = redis instanceof MemoryRedis || redis?.constructor?.name === 'MemoryRedis'
  const info = await withTimeout(redis.info?.(), 1500, '')
  const map = parseRedisInfo(info)
  const dbMatch = String(map.db0 ?? '').match(/keys=(\d+)/)
  return {
    kind: memory ? '内存降级' : '真实 Redis',
    connected: redis?.isOpen !== false && redis?.isReady !== false,
    version: map.redis_version || '—',
    memory: map.used_memory_human || '—',
    clients: map.connected_clients || '—',
    db: dbMatch ? `${dbMatch[1]} keys` : '—',
    keys: dbMatch?.[1] || '—',
    commands: map.total_commands_processed || '—',
    uptime: map.uptime_in_seconds ? fmtDuration(map.uptime_in_seconds) : '—',
  }
}

async function collect({ Bot, cfg, PluginsLoader, renderService, MemoryRedis }) {
  const [osInfo, sys, time, cpu, load, temp, mem, fs, net, proc] = await Promise.all([
    withTimeout(si.osInfo(), 4000, {}),
    withTimeout(si.system(), 4000, {}),
    withTimeout(si.time(), 4000, {}),
    withTimeout(si.cpu(), 4000, {}),
    withTimeout(si.currentLoad(), 4000, {}),
    withTimeout(si.cpuTemperature(), 4000, {}),
    withTimeout(si.mem(), 4000, {}),
    withTimeout(si.fsSize(), 4000, []),
    withTimeout(si.networkStats(), 4000, []),
    withTimeout(si.processes(), 4000, { all: 0, list: [] }),
  ])

  const rules = (PluginsLoader?.priority ?? []).reduce((n, i) => n + (i.plugin?.rule?.length || 0), 0)
  const redis = await collectRedis(globalThis.redis, MemoryRedis)
  const overview = Bot?.statistics?.config?.enabled && typeof Bot.statistics.overview === 'function'
    ? await withTimeout(Bot.statistics.overview(), 1500, null)
    : null
  const uptimeSeconds = time?.uptime || os.uptime() || 0
  const disks = (Array.isArray(fs) ? fs : [])
    .filter((d) => d && num(d.size) > 1024 * 1024)
    .filter((d) => !['overlay', 'squashfs', 'efivarfs', 'tmpfs'].includes(String(d.type || '').toLowerCase()))
    .filter((d) => !String(d.mount || '').startsWith('/sys/') && !String(d.mount || '').startsWith('/proc/') && !String(d.mount || '').startsWith('/dev/'))
    .filter((d) => !String(d.mount || '').includes('/docker/rootfs/'))
    .sort((a, b) => num(b.size) - num(a.size))
    .slice(0, 4)
    .map((d) => ({
      mount: d.mount || d.fs || '—',
      type: d.type || d.fs || '',
      size: d.size,
      used: d.used,
      available: d.available,
      use: num(d.use),
    }))
  const networks = (Array.isArray(net) ? net : [])
    .filter((n) => n && n.iface)
    .sort((a, b) => (a.operstate === 'up' ? 0 : 1) - (b.operstate === 'up' ? 0 : 1))
    .slice(0, 1)
    .map((n) => ({
      iface: n.iface,
      state: n.operstate || '',
      rx_sec: n.rx_sec,
      tx_sec: n.tx_sec,
      rx_bytes: n.rx_bytes,
      tx_bytes: n.tx_bytes,
    }))
  const processes = (proc?.list || [])
    .slice()
    .sort((a, b) => num(b.memRss) - num(a.memRss))
    .slice(0, 6)
    .map((p) => ({
      pid: p.pid,
      name: p.name || '—',
      cpu: num(p.cpu),
      mem: num(p.memRss) * 1024,
    }))
  const accounts = [...(Bot?.uin ?? [])].map((id) => ({
    id: String(id),
    nickname: Bot?.bots?.[id]?.nickname || Bot?.bots?.[id]?.name || '',
  }))

  return {
    time: Date.now(),
    version: cfg?.package?.version || cfg?.package?.real_version || '0.0.0',
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    hostname: osInfo?.hostname || os.hostname(),
    os: {
      distro: osInfo?.distro || os.type(),
      release: osInfo?.release || '',
      kernel: osInfo?.kernel || os.release(),
      platform: osInfo?.platform || process.platform,
      arch: osInfo?.arch || process.arch,
    },
    system: {
      manufacturer: sys?.manufacturer || '',
      model: sys?.model || '',
    },
    cpu: {
      brand: cpu?.brand || cpu?.manufacturer || 'CPU',
      manufacturer: cpu?.manufacturer || '',
      cores: num(cpu?.cores) || os.cpus().length,
      physicalCores: num(cpu?.physicalCores) || 0,
      speed: num(cpu?.speed),
      load: num(load?.currentLoad),
      temp: num(temp?.main) || 0,
    },
    mem: {
      total: num(mem?.total),
      used: num(mem?.used),
      active: num(mem?.active),
      available: num(mem?.available),
      swapTotal: num(mem?.swapTotal ?? mem?.swaptotal),
      swapUsed: num(mem?.swapUsed ?? mem?.swapused),
      swapFree: num(mem?.swapFree ?? mem?.swapfree),
    },
    uptime: {
      system: num(uptimeSeconds),
      process: process.uptime(),
      processText: Bot?.getTimeDiff?.() || fmtDuration(process.uptime()),
    },
    disks,
    network: networks[0] || null,
    redis,
    processes: {
      all: num(proc?.all),
      top: processes,
    },
    messages: overview
      ? { recv: overview.recv, send: overview.send, recvAll: overview.recvAll, sendAll: overview.sendAll }
      : null,
    runtime: {
      plugins: PluginsLoader?.priority?.length ?? 0,
      rules,
      tasks: PluginsLoader?.task?.length ?? 0,
      accounts: accounts.length,
      adapters: (Bot?.adapter ?? []).map((a) => a?.name || a?.id).filter(Boolean),
      renderers: [...(renderService?.renderers?.keys?.() ?? [])],
      rss: process.memoryUsage().rss,
    },
    accounts,
  }
}

export async function getStatusSnapshot(deps, { ttl = TTL, force = false } = {}) {
  if (!force && cached && Date.now() - cached.at < ttl) return cached.value
  if (pending) return pending
  pending = collect(deps)
    .then((value) => {
      cached = { at: Date.now(), value }
      return value
    })
    .finally(() => {
      pending = null
    })
  return pending
}

export function clearStatusCache() {
  cached = null
  pending = null
}

export function buildStatusHtml(s, { renderer = '' } = {}) {
  const osText = [s.os?.distro, s.os?.release].filter(Boolean).join(' ')
  const cpuDetail = [
    s.cpu?.brand,
    `${s.cpu?.cores || 0} 核${s.cpu?.physicalCores ? ` / ${s.cpu.physicalCores} 物理核` : ''}`,
    s.cpu?.temp ? `${s.cpu.temp}°C` : '',
  ].filter(Boolean).join(' · ')
  const memUsed = s.mem.active || s.mem.used
  const memPct = s.mem.total ? (memUsed / s.mem.total) * 100 : 0
  const swapPct = s.mem.swapTotal ? (s.mem.swapUsed / s.mem.swapTotal) * 100 : 0
  const rendererText = renderer || (s.runtime?.renderers?.[0] ?? '—')
  const pad = (v) => String(v).padStart(2, '0')
  const updatedAt = (() => {
    const d = new Date(Number(s.time) || Date.now())
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  })()

  const accountHtml = s.accounts?.length
    ? `<div style="display:flex;gap:16px;border-top:1px solid ${C.stroke};padding:14px 0">
        ${s.accounts.map((a, i) => `<div style="flex:1;min-width:0;display:flex;align-items:center;gap:12px;${i ? `padding-left:18px;border-left:1px solid ${C.stroke}` : ''}">
          <div style="width:38px;height:38px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:800;color:#fff;background:${i % 2 ? '#7C3AED' : '#F59E0B'};flex:none">${esc((a.nickname || a.id || '?').slice(0, 1).toUpperCase())}</div>
          <div style="min-width:0;flex:1">
            <div style="font-size:15px;font-weight:800;color:${C.ink};overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(a.nickname || '在线账号')}</div>
            <div style="font-size:12px;color:${C.sub};margin-top:3px">${esc(a.id)}</div>
          </div>
          <div style="font-size:12px;font-weight:700;color:#16A34A;flex:none">● 在线</div>
        </div>`).join('')}
      </div>`
    : ''

  const hardwareHtml = `<div style="display:flex;gap:16px">
    ${ringGauge({ label: 'CPU', value: s.cpu?.load, detail: cpuDetail, color: '#4F46E5' })}
    ${ringGauge({ label: '内存 RAM', value: memPct, detail: `已用 ${fmtGB(memUsed)} / ${fmtGB(s.mem.total)} · 可用 ${fmtGB(s.mem.available)}`, color: '#F59E0B' })}
    ${ringGauge({ label: '交换 SWAP', value: swapPct, detail: s.mem.swapTotal ? `已用 ${fmtGB(s.mem.swapUsed)} / ${fmtGB(s.mem.swapTotal)}` : '未启用', color: '#7C3AED' })}
  </div>`

  const diskHtml = s.disks?.length
    ? s.disks.map((d) => `<div style="padding:9px 0">
        <div style="display:flex;justify-content:space-between;gap:12px;font-size:14px;color:${C.ink}">
          <div style="min-width:0;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(d.mount)} <span style="font-weight:500;color:${C.mute};font-size:12px">${esc(d.type)}</span></div>
          <div style="flex:none;font-variant-numeric:tabular-nums;color:#334155">${esc(fmtBytes(d.used))} / ${esc(fmtBytes(d.size))} · <b>${fmtPct(d.use)}</b></div>
        </div>
        <div style="height:7px;border-radius:4px;background:${C.faint};margin-top:7px;overflow:hidden"><div style="height:7px;width:${Math.max(0, Math.min(100, num(d.use)))}%;border-radius:4px;background:#0EA5E9"></div></div>
        <div style="font-size:12px;color:${C.mute};margin-top:5px">可用 ${esc(fmtBytes(d.available))}</div>
      </div>`).join('')
    : `<div style="padding:10px 0;font-size:14px;color:${C.mute}">暂无磁盘数据</div>`

  const net = s.network
  const netHtml = net
    ? `<div style="display:flex;justify-content:space-between;gap:10px;font-size:14px;color:${C.ink}"><div style="font-weight:800">${esc(net.iface)}</div><div style="color:#16A34A;font-size:12px;font-weight:700">${esc(net.state || '—')}</div></div>
      <div style="font-size:13px;color:${C.sub};margin-top:12px;line-height:1.9">实时　↓ ${esc(net.rx_sec == null ? '—' : fmtBytes(net.rx_sec) + '/s')} · ↑ ${esc(net.tx_sec == null ? '—' : fmtBytes(net.tx_sec) + '/s')}<br>累计　↓ ${esc(fmtBytes(net.rx_bytes))} · ↑ ${esc(fmtBytes(net.tx_bytes))}</div>`
    : `<div style="font-size:14px;color:${C.mute}">暂无网络数据</div>`

  const redis = s.redis || {}
  const redisHtml = `<div style="display:flex;justify-content:space-between;gap:10px;font-size:14px"><div style="font-weight:800;color:${C.ink}">Redis</div><div style="font-size:12px;font-weight:700;color:${redis.connected ? '#16A34A' : '#DC2626'}">${esc(redis.kind || '—')}</div></div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:7px 16px;font-size:13px;color:${C.sub};margin-top:12px;line-height:1.7">
      <div>版本 <b style="color:${C.ink}">${esc(redis.version || '—')}</b></div>
      <div>DB <b style="color:${C.ink}">${esc(redis.db || '—')}</b></div>
      <div>内存 <b style="color:${C.ink}">${esc(redis.memory || '—')}</b></div>
      <div>连接 <b style="color:${C.ink}">${esc(redis.clients || '—')}</b></div>
      <div>运行 <b style="color:${C.ink}">${esc(redis.uptime || '—')}</b></div>
      <div>命令 <b style="color:${C.ink}">${esc(redis.commands || '—')}</b></div>
    </div>`

  const systemRows = [
    ['系统', osText || s.os?.platform || '—'],
    ['主机', [s.hostname, s.system?.model || s.system?.manufacturer].filter(Boolean).join(' · ') || '—'],
    ['内核', s.os?.kernel || '—'],
    ['平台', `${s.platform} ${s.arch}`],
    ['运行时间', `${fmtDuration(s.uptime?.system)} · 进程 ${s.uptime?.processText || fmtDuration(s.uptime?.process)}`],
    ['CPU', cpuDetail || '—'],
    ['内存', `${fmtGB(memUsed)} / ${fmtGB(s.mem?.total)} · 可用 ${fmtGB(s.mem?.available)}`],
    ['Swap', s.mem?.swapTotal ? `${fmtGB(s.mem.swapUsed)} / ${fmtGB(s.mem.swapTotal)}` : '未启用'],
    ['消息', s.messages ? `今日 收 ${s.messages.recv ?? '—'} · 发 ${s.messages.send ?? '—'} · 累计 收 ${s.messages.recvAll ?? '—'} · 发 ${s.messages.sendAll ?? '—'}` : '统计未开启'],
    ['插件', `${s.runtime?.plugins ?? 0} 个 · 规则 ${s.runtime?.rules ?? 0} 条 · 任务 ${s.runtime?.tasks ?? 0} 个`],
    ['适配器', s.runtime?.adapters?.length ? s.runtime.adapters.join(' · ') : '—'],
    ['渲染 / 环境', `${rendererText} · Node ${s.node}`],
    ['更新时间', updatedAt],
  ]
  const systemHtml = systemRows.map(([label, value], i) => `<div style="display:flex;gap:16px;padding:7px 0;${i < systemRows.length - 1 ? 'border-bottom:1px solid rgba(15,23,42,.05);' : ''}font-size:14px;line-height:1.5">
    <div style="width:96px;flex:none;color:${C.sub};font-weight:600">${esc(label)}</div>
    <div style="flex:1;min-width:0;color:${C.ink};font-weight:600;word-break:break-word">${esc(value)}</div>
  </div>`).join('')

  const procRows = s.processes?.top?.length
    ? s.processes.top.map((p, i) => `<tr>
        <td style="padding:9px 0;${i < s.processes.top.length - 1 ? 'border-bottom:1px solid rgba(15,23,42,.05);' : ''}font-size:13px;color:${C.ink};font-weight:600">${esc(p.name)} <span style="font-weight:400;color:${C.mute};font-size:11px">PID ${esc(p.pid)}</span></td>
        <td style="padding:9px 0;${i < s.processes.top.length - 1 ? 'border-bottom:1px solid rgba(15,23,42,.05);' : ''}font-size:12px;color:${C.sub};text-align:right;font-variant-numeric:tabular-nums">${num(p.cpu).toFixed(1)}%</td>
        <td style="padding:9px 0;${i < s.processes.top.length - 1 ? 'border-bottom:1px solid rgba(15,23,42,.05);' : ''}font-size:12px;color:${C.ink};text-align:right;font-variant-numeric:tabular-nums;font-weight:700">${esc(fmtBytes(p.mem))}</td>
      </tr>`).join('')
    : `<tr><td colspan="3" style="padding:14px 0;font-size:13px;color:${C.mute}">暂无进程数据</td></tr>`
  const procHtml = `<table style="width:100%;border-collapse:collapse"><thead><tr>
    <th style="text-align:left;font-size:11px;color:${C.mute};font-weight:600;padding-bottom:6px">名称 / PID</th>
    <th style="text-align:right;font-size:11px;color:${C.mute};font-weight:600;padding-bottom:6px">CPU</th>
    <th style="text-align:right;font-size:11px;color:${C.mute};font-weight:600;padding-bottom:6px">内存</th>
  </tr></thead><tbody>${procRows}</tbody></table>`

  return reportPage(`
    ${reportHeader({
      eyebrow: 'MiGao Status',
      title: 'MiGao 状态',
      subtitle: '系统与运行状态 · 每 10 秒刷新',
      badges: [`v${s.version}`, `Node ${s.node}`, `${rendererText} 渲染`],
    })}
    ${accountHtml}
    ${reportSection({ title: '硬件状态', note: '实时占用', body: hardwareHtml, padding: '22px 0' })}
    ${reportSection({ title: '磁盘使用', note: `${s.disks?.length ?? 0} 个挂载点`, body: diskHtml })}
    ${reportSection({
      title: '网络与 Redis',
      note: '运行状态',
      body: `<div style="display:flex;gap:24px">
        <div style="flex:1;min-width:0">${netHtml}</div>
        <div style="flex:1;min-width:0;border-left:1px solid ${C.stroke};padding-left:24px">${redisHtml}</div>
      </div>`,
    })}
    ${reportSection({ title: '系统信息', note: '运行环境与组件', body: systemHtml })}
    ${reportSection({ title: `进程 Top ${s.processes?.top?.length ?? 0}`, note: `共 ${s.processes?.all ?? 0} 个进程`, body: procHtml })}
    ${reportFooter(`数据每 10 秒刷新 · 渲染 ${rendererText} · 失败回落文字版`)}
  `)
}

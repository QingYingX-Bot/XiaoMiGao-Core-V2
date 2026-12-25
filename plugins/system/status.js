import fs from 'node:fs'
import os from 'node:os'
import moment from 'moment'
import { MiGaoPlugin, cfg } from 'migao'
import { PluginsLoader, renderService, MemoryRedis, SYSTEM_DEPS, depPath } from 'migao/core'

/** 框架版本 */
function getRealVersion() {
  return cfg.package?.real_version || cfg.package?.version || '0.0.0'
}

const mb = n => `${(n / 1024 / 1024).toFixed(1)}MB`

/** 耗时：1 秒以内给毫秒，超过给秒（保留两位） */
const ms = n => (n >= 1000 ? `${(n / 1000).toFixed(2)}s` : `${Math.round(n)}ms`)

/**
 * 系统名
 *
 * `os.release()` 在 Windows 上永远返回 `10.0.<build>`，Win11 从 build 22000 起，
 * 直接拼 os.type() 会把 Win11 显示成 "Windows_NT 10.0.26200"。
 */
function osName() {
  const release = os.release()
  if (process.platform === 'win32') {
    const build = Number(release.split('.')[2])
    const name = build >= 22000 ? 'Windows 11' : build >= 10240 ? 'Windows 10' : 'Windows'
    return build ? `${name} (build ${build})` : `${name} ${release}`
  }
  if (process.platform === 'darwin') return `macOS ${release}`
  if (process.platform === 'linux') {
    try {
      const pretty = /^PRETTY_NAME="?([^"]+)"?$/m.exec(fs.readFileSync('/etc/os-release', 'utf8'))?.[1]
      if (pretty) return `${pretty} (${release})`
    } catch {}
  }
  return `${os.type()} ${release}`
}

/**
 * #状态 / #统计
 *
 * 默认给主人一屏概要；带参数时查明细：
 *   #状态 用户 10001 · #状态 群 123456 · #状态 日期 20260914 · #状态 消息 image
 */
export default class Status extends MiGaoPlugin {
  constructor() {
    super({
      name: '状态统计',
      dsc: '#状态 #插件速度',
      event: 'message',
      rule: [
        { reg: '^#(状态|统计(?!范围))', fnc: 'status' },
        { reg: '^#插件(加载|速度|耗时)', fnc: 'pluginSpeed', permission: 'master' },
      ],
    })
  }

  async status() {
    const arg = String(this.e.msg).replace(/^#(状态|统计(?!范围))/, '').trim()
    /** 非主人或带参数：只给消息统计 */
    if (arg || !this.e.isMaster) {
      const cmd = arg ? this.parseArgs(arg) : { 用户: this.e.user_id, 群: this.e.group_id }
      return this.reply(await this.getCount(cmd))
    }
    return this.reply(await this.summary())
  }

  /** 主人视图：运行时间 / 内存 / 系统 / 收发消息 */
  async summary() {
    const {recv,send,recvAll,sendAll,users,groups,groupUsers,privateUsers,identities} = Bot.statistics?.config.enabled ? await Bot.statistics.overview() : {recv:'—',send:'—',recvAll:'—',sendAll:'—',users:'—',groups:'—'}
    const rules = PluginsLoader.priority.reduce((n, i) => n + (i.plugin.rule?.length || 0), 0)

    return [
      `MiGao v${getRealVersion()}`,
      `运行时间：${Bot.getTimeDiff()}`,
      `内存使用：${mb(process.memoryUsage().rss)} / 系统 ${mb(os.totalmem())}`,
      `系统版本：${osName()} · ${process.platform} ${process.arch}`,
      `运行环境：Node ${process.version} · ${Bot.uin.length} 个账号在线`,
      `插件：${PluginsLoader.pluginCount} 个 · 规则 ${rules} 条 · 渲染${renderService.renderers.size ? '就绪' : '不可用'}`,
      `用户量：${users} · 群量：${groups}`,
      `群用户：${groupUsers??'—'} · 私聊用户：${privateUsers??'—'} · 身份记录：${identities??'—'}`,
      `消息 今日：收 ${recv} · 发 ${send}`,
      `消息 总计：收 ${recvAll} · 发 ${sendAll}`,
    ].join('\n')
  }

  /**
   * 各插件从开始加载到就绪的耗时（并行导入，含公共依赖解析，仅作参考）
   *
   * 仍然是合并转发，但整段只放一个节点：以前每行一个节点，在 QQ 里要一条条点开看。
   */
  async pluginSpeed() {
    const entries = Object.entries(PluginsLoader.load_time ?? {}).sort((a, b) => b[1] - a[1])
    if (!entries.length) return this.reply('还没有加载耗时数据，重载后再看', true)
    const total = entries.reduce((n, [, t]) => n + t, 0)
    const lines = [
      `插件文件加载耗时：共 ${entries.length} 个，合计 ${ms(total)}`,
      '按就绪耗时倒序；并行导入，数值含公共依赖解析，只作参考',
      ...entries.map(([file, t], i) => `${String(i + 1).padStart(3)}. ${ms(t).padStart(8)}  ${file}`),
    ]
    return this.reply(
      Bot.makeForwardArray(lines.join('\n'), { user_id: Bot.uin[0] ?? '10000', nickname: '插件加载耗时' }),
    )
  }

  parseArgs(arg) {
    const cmd = {}
    let key = ''
    for (const i of arg.split(' ')) {
      if (key) {
        cmd[key] = i
        key = ''
      } else key = i
    }
    return cmd
  }

  async getCount(cmd) {
    if (!Bot.statistics?.config.enabled) return '消息统计未开启'
    const e=this.e
    const raw=id=>id==null?undefined:String(id).replace(/^\d+:/,'')
    const group=e.isMaster?raw(cmd['群']):e.statisticsIdentity?.group||raw(e.group_id)
    const user=e.isMaster?raw(cmd['用户']):e.statisticsIdentity?.user||raw(e.user_id)
    const date=String(cmd['日期']||'').replace(/\D/g,'')
    const range=date?moment(date,['YYYYMMDD','MMDD','DD'],true).format('YYYY-MM-DD'):'total'
    if(date&&!/^\d{4}-/.test(range))return '日期格式错误'
    const type = cmd['消息']
    const scene = !e.isMaster && !group ? (e.platform === 'guild-private' ? 'guild_direct' : 'private') : undefined
    const r = await Bot.statistics.overview({ account: e.isMaster ? cmd['机器人'] : e.self_id, group, user, range, type, scene })
    return ['消息统计 '+(date||'累计'),'接收 '+r.recvAll+' · 发送 '+r.sendAll,'用户 '+r.users+' · 群 '+r.groups,'群用户 '+r.groupUsers+' · 私聊用户 '+r.privateUsers+' · 身份记录 '+r.identities].join('\n')
  }
}

/**
 * #诊断
 * 一条指令排查"机器人为什么没反应"：适配器/在线账号/插件/渲染/最近收发消息
 */
export class Diagnose extends MiGaoPlugin {
  constructor() {
    super({
      name: '诊断',
      dsc: '#诊断',
      event: 'message',
      priority: -Infinity,
      rule: [{ reg: '^#诊断$', fnc: 'diagnose', permission: 'master' }],
    })
  }

  async diagnose() {
    const redis = globalThis.redis
    const lines = []

    /** 运行环境 */
    const realVersion = cfg.package?.real_version || cfg.package?.version || '?'
    lines.push(
      `【运行】MiGao v${realVersion}`,
      `运行时长 ${Bot.getTimeDiff()} · 内存 ${(process.memoryUsage().rss / 1024 / 1024).toFixed(1)}MB · Node ${process.version} ${process.platform}/${process.arch}`,
    )

    /** 存储 */
    const redisType = redis instanceof MemoryRedis ? '内存降级（redis_fallback）' : '真实 Redis'
    lines.push(`【存储】${redisType}${redis?.isOpen === false ? ' · 已断开' : ''}`)

    /** 适配器与在线账号 */
    const adapters = Bot.adapter.map(a => `${a.name}(${a.id})`).join(' · ') || '无'
    lines.push(`【适配器】${adapters}`)
    const bots = [...Bot.uin].map(id => {
      const bot = Bot.bots[id]
      return bot ? `${bot.nickname || ''}(${id})` : String(id)
    })
    lines.push(`【在线账号】${bots.length ? bots.join(' · ') : '无（协议端未连接）'}`)

    /** 插件 */
    const rules = PluginsLoader.priority.reduce((n, i) => n + (i.plugin.rule?.length || 0), 0)
    lines.push(`【插件】${PluginsLoader.priority.length} 个 · 规则 ${rules} 条 · 定时任务 ${PluginsLoader.task.length} 个`)

    /** 渲染 */
    const puppeteer = renderService.getRenderer('puppeteer')
    const renderState =
      renderService.renderers.size === 0
        ? '无可用后端'
        : [...renderService.renderers.keys()].join(', ') + (puppeteer?.browser ? ' · Chromium 运行中' : ' · Chromium 未启动（首次截图时启动）')
    lines.push(`【渲染】${renderState}`)

    /** 外部命令（插件常依赖，缺了只在插件运行时报 Command failed） */
    const bins = []
    for (const dep of SYSTEM_DEPS) bins.push(`${dep.cmd} ${(await depPath(dep)) ? '✓' : '✗（缺了会影响：' + dep.desc + '）'}`)
    lines.push(`【系统命令】${bins.join(' · ')}`)

    /** 主人 */
    const masters = Object.entries(cfg.master || {})
      .map(([botId, list]) => `${botId}:${(Array.isArray(list) ? list : []).join(',')}`)
      .join(' · ')
    lines.push(`【主人】${masters || '未配置（发送 #设置主人 设置）'}`)

    /** 消息日志开关 */
    lines.push(`【日志】等级 ${logger.getLevel()} · 消息内容记录 ${cfg.bot.log_msg === false ? '关闭' : '开启'}（config/logger.yaml）`)

    /** 最近收发（只留最近 5 条，太多会把聊天顶掉） */
    const RECENT_MAX = 5
    const fmt = i => `${moment(i.time).format('HH:mm:ss')} ${i.scene} · ${i.content}${i.matched ? ` → ${i.matched}` : ''}`
    const recent = PluginsLoader.recent
    const tail = list => list.slice(-RECENT_MAX)
    lines.push(`【最近收到】${recent.receive.length ? `\n${tail(recent.receive).map(fmt).join('\n')}` : '无'}`)
    lines.push(
      `【最近发出】${
        recent.send.length
          ? `\n${tail(recent.send)
              .map(i => `${moment(i.time).format('HH:mm:ss')} ${i.scene} · ${i.content}${i.plugin ? ` · 由 ${i.plugin}` : ''}`)
              .join('\n')}`
          : '无'
      }`,
    )

    /** 慢插件提示 */
    const slow = metrics.list().filter(i => i.total / i.count > 500).slice(0, 3)
    if (slow.length)
      lines.push(`【偏慢插件】${slow.map(i => `${i.name} 均 ${(i.total / i.count).toFixed(0)}ms`).join(' · ')}`)

    /** 十几行直接发会刷屏，走合并转发；每条一行，方便在转发里逐条看 */
    return this.reply(Bot.makeForwardArray([`MiGao 诊断报告 · ${moment().format('YYYY-MM-DD HH:mm:ss')}`, ...lines]))
  }
}

import fs from 'node:fs'
import os from 'node:os'
import moment from 'moment'
import { MiGaoPlugin, cfg } from 'migao'
import { PluginsLoader, renderService } from 'migao/core'

/** 真实框架版本（cfg.package 可能被伪装成 trss-yunzai） */
let realVersion
function getRealVersion() {
  if (realVersion) return realVersion
  try {
    realVersion = JSON.parse(fs.readFileSync('package.json', 'utf8')).version
  } catch {
    realVersion = '0.0.0'
  }
  return realVersion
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
    const name =
      cfg.frameworkName === 'MiGao' ? 'MiGao' : `MiGao（对外标识 ${cfg.frameworkName}）`
    const rules = PluginsLoader.priority.reduce((n, i) => n + (i.plugin.rule?.length || 0), 0)

    return [
      `${name} v${getRealVersion()}`,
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

import { accountLabel } from './account-label.mjs'
import { resolveTarget, currentAccount, currentUser, currentGroup } from './message-stats/targets.mjs'
import { personalSummary, robotSummary } from './message-stats/summary.mjs'
import { showClassic } from './message-stats/views.mjs'
import { wrapHtml } from './message-stats/classic/templates.mjs'
import { avatar, clearAvatars } from './message-stats/avatar.mjs'
import { MiGaoPlugin } from 'migao'
import { randomUUID } from 'node:crypto'
const raw = (x) => (x == null ? undefined : String(x).replace(/^\d+:/, ''))
const clean = (x) =>
  String(x ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .slice(0, 52)
const usableAvatar = (value, event) => {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) return ''
  return typeof event?.normalizeAvatar === 'function' ? event.normalizeAvatar(text) || '' : text
}
export default class MessageStats extends MiGaoPlugin {
  constructor() {
    super({
      name: '水群统计',
      event: 'message',
      priority: 300,
      rule: [
        { reg: /^[#/](机器人统计|全局消息统计|水群机器人\s+全局)(?:\s+(?:日|周|月|年|总|今日|本周|本月|今年|累计|近?\d+天))?$/, fnc: 'robots', permission: 'master' },
        {
          reg: /^[#/](水群可见性|水群刷新昵称|水群清理缓存)(?:\s.*)?$/,
          fnc: 'show',
          permission: 'master',
        },
        {
          reg: /^[#/](水群(日|周|月|年|总)?榜|昨日水群榜|上月水群榜|水群统计|消息统计|我的统计|水群信息|我的水群|水群查询群列表|水群查询|水群总统计|总水群统计|机器人发言|机器人群排行|水群机器人|统计范围|水群帮助)(?:\s.*)?$/,
          fnc: 'show',
        },
        { reg: /^[#/]水群(校验|重算|重解析|备份|健康)$/, permission: 'master', fnc: 'manage' },
      ],
    })
  }
  async robots(e) {
    if (!e.isMaster) return false
    if (!Bot.statistics?.config?.enabled) return this.reply('消息统计未开启')
    if (Bot.statistics.waitingForStart) return this.reply('统计尚未开始 · ' + Bot.statistics.config.start_at)
    const words = e.msg.trim().split(/\s+/)
    return robotSummary(this, words.slice(words[0].slice(1) === '水群机器人' ? 2 : 1))
  }
  async manage(e) {
    if (!e.isMaster) return false
    const service = Bot.statistics
    if (!service?.config.enabled) return this.reply('统计未开启')
    const op = e.msg.slice(3)
    if (['重算', '重解析'].includes(op)) {
      const result = await service.rebuild({ reparse: op === '重解析' })
      return this.reply('统计已切换至版本 ' + result.generation + '，处理 ' + result.processed + ' 条')
    }
    if (op === '备份') {
      await service.call('backup')
      return this.reply('本地备份完成')
    }
    const r = await (op === '校验' ? service.call('verify', { deep: true }) : service.health())
    return this.reply(
      '统计消息 ' +
        r.messages +
        ' 条 · ' +
        (op === '校验'
          ? r.ok
            ? '校验通过'
            : '校验异常'
          : '统计版本 ' +
            r.generation +
            ' · 写入异常 ' +
            r.writeErrors +
            ' · 待恢复 ' +
            r.recovery +
            ' · 排队 ' +
            r.queue +
            ' · 报表 ' + (r.reports ?? 0) + ' · 写入中 ' + (r.writing ?? 0) + ' · 最久等待 ' + Math.max(0, r.oldestMs || 0) + 'ms' +
            ' · 库/WAL ' + [r.databaseBytes, r.walBytes].map(x => ((x || 0) / 1048576).toFixed(1)).join('/') + ' MiB' +
            ' · 剩余 ' + ((r.freeBytes || 0) / 1073741824).toFixed(1) + ' GiB' +
            ' · 附件 ' +
            (r.attachments || []).map((x) => x.status + ' ' + x.n).join(' / ')),
    )
  }
  async show(e) {
    const stats = Bot.statistics
    if (!stats?.config.enabled) return this.reply('消息统计未开启')
    let [cmd, ...args] = e.msg.slice(1).trim().split(/\s+/)
    if (cmd === '水群统计') {
      const actions = new Map([['帮助', '水群帮助'], ['信息', '水群信息'], ['范围', '统计范围']])
      if (args[0] === '榜') {
        const range = args[1] || '月'
        if (!['日','周','月','年','总','昨日','上月'].includes(range)) return this.reply('榜单周期：日、周、月、年、总、昨日、上月')
        cmd = ['昨日','上月'].includes(range) ? range + '水群榜' : '水群' + range + '榜'
      } else if (actions.has(args[0])) cmd = actions.get(args[0])
    } else if (cmd === '水群查询') {
      if (args[0] === '消息') cmd = '我的统计'
      if (args[0] === '群列表') cmd = '水群查询群列表'
    } else if (cmd === '水群机器人') {
      if (args[0] === '全局') return this.robots(e)
      if (args[0] === '收发') {
        cmd = '消息统计'
        args.shift()
      }
    }
    if (stats.waitingForStart && !['水群帮助','水群可见性','水群清理缓存','水群刷新昵称'].includes(cmd))
      return this.reply('统计尚未开始 · ' + stats.config.start_at)
    if (cmd === '机器人群排行') args.unshift('群')
    if (cmd === '机器人发言' && !args.length) args.push('月')
    const id = e.statisticsIdentity || {}
    let account = currentAccount(e)
    let group = currentGroup(e)
    if (!account || (!e.isGroup && !e.isPrivate && !e.group_id && !e.user_id))
      return this.reply('请在群内或私聊查询')
    if ((e.isGroup || e.group_id) && !group) return this.reply('未能识别群')
    const user = currentUser(e)
    if (cmd === '我的统计') return personalSummary(this, account, user)
    let mention =
      id.mention ||
      raw(
        e.message?.find((x) => x.type === 'at' && !x.is_you && x.qq !== 'all' && String(x.qq) !== account)
          ?.qq || e.at,
      )
    let groupName = e.group_name || e.group?.group_name
    let robotReport = false
    let accountName
    if (cmd === '水群统计' || cmd === '水群查询' || (cmd === '水群机器人' &&
        (!args.length || !/^(群|活跃|日|周|月|年|总|今日|今天|本周|本月|今年|累计|近?\d+天)$/.test(args[0])))) {
      const kind = cmd === '水群查询' ? 'user' : cmd === '水群统计' ? 'group' : 'account'
      const target = await resolveTarget(e, kind, args, account)
      if (target.error) return this.reply(target.error)
      if (kind === 'group' && args.length) {
        group = target.id
        groupName = target.name || group
      } else if (kind === 'user') {
        mention = target.id
      } else if (kind === 'account') {
        account = target.id
        accountName = target.name
        robotReport = true
        cmd = '消息统计'
      }
      args = []
    }
    const admin = (o) => {
      if (!e.isMaster) throw Error('仅主人可修改')
      return stats.waterAdmin({ ...o, account })
    }
    if (['水群清理缓存', '水群刷新昵称'].includes(cmd)) {
      if (!e.isMaster) return this.reply('仅主人可执行')
      if (cmd === '水群清理缓存')
        return this.reply('已清理头像缓存 ' + (await clearAvatars(stats.dir)) + ' 项')
      if (!group) return this.reply('请在群内使用（需要群成员列表）')
      const members = await Promise.resolve()
        .then(() => e.group?.getMemberMap?.(true))
        .catch(() => null)
      if (!members?.size) return this.reply('拉取群成员列表失败（适配器未就绪或平台不支持）')
      const profiles = Array.from(members, ([key, m]) => ({
        user: raw(m.member_id || m.user_id || key),
        nickname: clean(m.nickname || m.username),
        card: clean(m.card || m.member_nickname),
      }))
      return this.reply('已刷新 ' + (await admin({ group, profiles })) + ' 位成员')
    }
    const config = stats.config.ranking
    /** 私聊/全局概览走消息库 overview；测试桩没有该方法时返回 null 由视图按空数据渲染 */
    const overview = async (options = {}) => {
      if (typeof stats.overview !== 'function') return null
      return stats.overview({ ...options, account: options.account ?? account })
    }
    const store = {
      admin,
      avatars: new Map(),
      names: new Map(),
      query: (o) => stats.rank({ ...o, account, mode: 'water' }),
      avatar: async (url, id) => {
        if (config.format !== 'image') return ''
        const fallback = id ? e.statisticsAvatar?.(id) : ''
        const target = usableAvatar(url, e) || usableAvatar(fallback, e)
        if (!target) return ''
        try {
          return await avatar(target, stats.dir, { hosts: config.avatar_hosts })
        } catch {
          return ''
        }
      },
    }
    let reply
    await showClassic(
      {
        account, robotReport, accountLabel: accountLabel(account, accountName),
        userId: user,
        scene: group ? 'group' : 'private',
        targetId: group,
        isMaster: e.isMaster,
        isOwner: e.member?.is_owner === true,
        isAdmin: e.member?.is_admin === true,
        args,
        event: {
          group_name: clean(groupName),
          message: { mentions: mention ? [{ userId: mention }] : [] },
        },
        services: {
          store,
          overview,
          accountReport: stats.accountReport && (() => stats.accountReport(account)),
          commands: stats.commands && (options => stats.commands({ ...options, account, limit: 10 })),
          messageStats: {
            startAt: stats.config.start_at,
            hideLeftMembers: stats.config.policy?.hide_left_members,
            display: {
              format: config.format,
              avatar: config.avatar,
              maxRows: config.max_rows || 10,
              trendDays: config.trend_days || 7,
            },
          },
        },
        reply: async (message) => {
          reply = await this.reply(message)
        },
        render: async ({ html, css }) => ({
          ok: true,
          message: await this.render('ranking', {
            selector: '#container',
            documentHtml: wrapHtml(html, css),
            imgType: 'png',
            saveId: randomUUID(),
          }),
        }),
      },
      cmd,
    )
    return reply
  }
}

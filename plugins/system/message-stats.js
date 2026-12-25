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
        {
          reg: /^[#/](水群可见性|水群刷新昵称|水群清理缓存)(?:\s.*)?$/,
          fnc: 'show',
          permission: 'master',
        },
        {
          reg: /^[#/](水群(日|周|月|年|总)?榜|昨日水群榜|上月水群榜|水群统计|水群信息|我的水群|水群查询群列表|水群查询|水群总统计|总水群统计|机器人发言|机器人群排行|水群机器人|统计范围|水群帮助)(?:\s.*)?$/,
          fnc: 'show',
        },
        { reg: /^[#/]水群(校验|重算|重解析|备份|健康)$/, permission: 'master', fnc: 'manage' },
      ],
    })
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
            ' · 附件 ' +
            (r.attachments || []).map((x) => x.status + ' ' + x.n).join(' / ')),
    )
  }
  async show(e) {
    const stats = Bot.statistics
    if (!stats?.config.enabled) return this.reply('消息统计未开启')
    const [cmd, ...args] = e.msg.slice(1).trim().split(/\s+/)
    if (cmd === '机器人群排行') args.unshift('群')
    if (cmd === '机器人发言' && !args.length) args.push('月')
    const id = e.statisticsIdentity || {}
    const account = id.account || raw(e.account?.id || e.self_id)
    const group = e.isGroup || e.group_id ? id.group || raw(e.group_id) : undefined
    if (!account || (!e.isGroup && !e.isPrivate && !e.group_id && !e.user_id))
      return this.reply('请在群内或私聊查询')
    if ((e.isGroup || e.group_id) && !group) return this.reply('未能识别群')
    const user = id.user || raw(e.sender?.raw_user_id || e.user_id)
    const mention =
      id.mention ||
      raw(
        e.message?.find((x) => x.type === 'at' && !x.is_you && x.qq !== 'all' && String(x.qq) !== account)
          ?.qq || e.at,
      )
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
        userId: user,
        scene: group ? 'group' : 'private',
        targetId: group,
        isMaster: e.isMaster,
        isOwner: e.member?.is_owner === true,
        isAdmin: e.member?.is_admin === true,
        args,
        event: {
          group_name: clean(e.group_name || e.group?.group_name),
          message: { mentions: mention ? [{ userId: mention }] : [] },
        },
        services: {
          store,
          overview,
          messageStats: {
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

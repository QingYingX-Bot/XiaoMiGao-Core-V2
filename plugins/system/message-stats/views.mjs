// Adapted from XiaoMiGao message-stats and message/range.
import { messageRankTemplate } from './classic/bot-rank.mjs'
import { botMessageCard } from './classic/bot-card.mjs'
import { botMessageDetail } from './classic/bot-detail.mjs'
import { botMessageHelp } from './classic/bot-help.mjs'
import { themeCss } from './classic/tokens.mjs'
import { parseRange, shiftDays, chinaDayOf } from './range.mjs'
const MESSAGE_STATS_TEMPLATE_IDS = { rank: 'bot.message.rank' }
const chatNameOf = (e) => e.group_name
const isOwnerContext = (ctx) => ctx.isMaster
const reasonLabel = (r) => (['membership.remove', 'member.remove'].includes(r) ? '退群' : r)
const avatarUrlOf = (store, id, kind) => ({
  store,
  id,
  kind,
  url: store.avatars.get((kind ? 'group:' : '') + id),
})
const resolveAvatar = ({ store, id, kind, url }) => store.avatar(url, kind ? undefined : id)
async function resolveAvatars(entries) {
  const results = []
  for (let i = 0; i < entries.length; i += 8)
    results.push(...(await Promise.all(entries.slice(i, i + 8).map(resolveAvatar))))
  return results
}
async function getStatsScope(store) {
  const scope = await store.query({ view: 'scope' })
  return { ...scope, today: chinaDayOf(Date.now()), queryFrom: '' }
}
async function queryMessageStats(store, options) {
  const result = await store.query({ ...options, group: options.targetId, user: options.userId })
  for (const x of [...result.users, result.rankFor?.user]) if (x) store.avatars.set(x.key, x.avatar)
  for (const x of result.targets) {
    store.names.set(x.key, x.name)
    store.avatars.set('group:' + x.key, x.avatar)
  }
  return result
}
export async function showClassic(ctx, cmd) {
  const rank = RANK_SPECS.find((x) => x.name === cmd)
  if (rank) return replyRank(ctx, rank)
  const handler = {
    水群统计: replyGroupStats,
    水群信息: replyGroupInfo,
    水群总统计: replyGlobalStats,
    总水群统计: replyGlobalStats,
    水群查询群列表: replyGroupList,
    水群查询: replyQuery,
    我的水群: replyQuery,
    水群机器人: replyBotMessages,
    机器人群排行: replyBotMessages,
    机器人发言: replyBotMessages,
    水群帮助: replyHelp,
    统计范围: replyScope,
    水群可见性: replyVisibility,
  }[cmd]
  if (handler) return handler(ctx)
}
const RANK_SPECS = [
  { name: '水群总榜', range: '总', scope: 'global', title: '总榜' },
  { name: '昨日水群榜', range: '昨天', scope: 'group', title: '昨日榜' },
  { name: '水群日榜', range: '今天', scope: 'group', title: '日榜' },
  { name: '水群周榜', range: '本周', scope: 'group', title: '周榜' },
  { name: '水群月榜', range: '本月', scope: 'group', title: '月榜' },
  { name: '水群榜', range: '本月', scope: 'group', title: '月榜' },
  { name: '上月水群榜', range: '上月', scope: 'group', title: '上月榜' },
  { name: '水群年榜', range: '今年', scope: 'group', title: '年榜' },
]
const DEFAULT_DISPLAY = {
  format: 'image',
  template: 'rank',
  fallback: 'text',
  maxRows: 10,
  avatar: true,
  avatarSize: 60,
  avatarCacheDays: 7,
  trendDays: 7,
  globalTopN: 10,
}
function displayOf(ctx) {
  const display = ctx.services.messageStats?.display
  return { ...DEFAULT_DISPLAY, ...(display ?? {}) }
}
const EMPTY_OVERVIEW = Object.freeze({
  recvAll: 0,
  sendAll: 0,
  recv: 0,
  send: 0,
  users: 0,
  groups: 0,
  groupUsers: 0,
  privateUsers: 0,
  identities: 0,
})
async function safeOverview(ctx, options) {
  if (typeof ctx.services.overview !== 'function') return null
  try {
    return { ...EMPTY_OVERVIEW, ...(await ctx.services.overview(options)) }
  } catch {
    return { ...EMPTY_OVERVIEW }
  }
}
const totalMessagesOf = (item) => Number(item?.recvAll ?? 0) + Number(item?.sendAll ?? 0)
async function replyRank(ctx, spec) {
  const store = ctx.services.store
  if (!store) return ctx.reply('消息统计存储尚未就绪')
  const display = displayOf(ctx)
  const floor = floorOf(ctx)
  const hideLeft = hideLeftOf(ctx)
  const scopeInfo = await getStatsScope(store, ctx.services.messageStats?.queryFrom ?? '')
  const range = parseRange(spec.range, { earliest: scopeInfo.earliest || chinaDayOf(Date.now()) })
  const targetId = groupTargetId(ctx, spec.scope === 'group')
  const result = await queryMessageStats(store, {
    view: 'rank',
    from: range.from,
    to: range.to,
    granularity: 'total',
    ...(targetId ? { targetId } : {}),
    floor,
    hideLeftMembers: hideLeft,
    topN: display.maxRows,
    ...(ctx.userId ? { rankFor: String(ctx.userId) } : {}),
  })
  const scopeLabel = targetId ? chatNameOf(ctx.event) || '本群' : '全部群'
  const title = `${spec.title} · ${targetId ? scopeLabel : '全部群'}`
  const avatarUrls = await resolveRowAvatars(ctx, result.users, display)
  const myRow = result.rankFor
    ? {
        rank: result.rankFor.rank,
        key: result.rankFor.user.key,
        name: displayName(result.rankFor.user),
        msgCount: result.rankFor.user.msgCount,
        share: result.rankFor.user.share,
        wordCount: result.rankFor.user.wordCount,
        activeDays: result.rankFor.user.activeDays,
        lastAt: result.rankFor.user.lastAt,
      }
    : undefined
  const onList = myRow ? result.users.some((user) => String(user.key) === String(myRow.key)) : false
  const me = myRow && !onList ? myRow : undefined
  if (me && display.avatar !== false) {
    const [url] = await resolveAvatars([avatarUrlOf(ctx.services.store, me.key)], {
      root: process.cwd(),
      cacheDays: display.avatarCacheDays,
    })
    me.avatarUrl = url
  }
  const view = {
    title,
    subtitle: `${range.label} · ${range.from} ~ ${range.to}`,
    dayCount: daySpan(range),
    result,
    floor,
    hideLeftMembers: hideLeft,
    notStarted: isEmptyBecauseNotStarted(floor),
    empty: !result.summary.msgCount,
    display,
    avatarUrls,
    me,
    meKey: ctx.userId ? String(ctx.userId) : undefined,
  }
  if (display.format === 'image' && ctx.render) {
    try {
      const rendered = await ctx.render({
        templateKey: MESSAGE_STATS_TEMPLATE_IDS.rank,
        html: buildRankHtml(view),
        css: themeCss(display.theme),
        output: { type: 'png' },
      })
      if (rendered.ok && rendered.message) return ctx.reply(rendered.message)
    } catch {}
    if (display.fallback === 'none') {
      return ctx.reply(`出图失败，且 messageStats.fallback = 'none' —— 如需回落文字请改为 'text'`)
    }
  }
  await replyRankText(ctx, view)
}
function buildRankHtml(view) {
  const { result, dayCount, empty, notStarted, display, title, subtitle, floor, avatarUrls } = view
  const metrics = empty
    ? []
    : [
        { label: '消息总数', value: fmt(result.summary.msgCount) },
        { label: '发言人数', value: fmt(result.summary.activeUsers) },
        { label: '人均条数', value: avgPerUser(result).toFixed(1) },
        { label: '覆盖天数', value: `${dayCount} 天` },
      ]
  const rangeNote = rangeLine(floor)
  const emptyNote = empty ? (notStarted ? notStartedText(floor) : '这段时间没有可统计的消息') : undefined
  const users = result.users.map((user, index) => ({
    rank: index + 1,
    key: user.key,
    name: displayName(user),
    msgCount: user.msgCount,
    share: user.share,
    wordCount: user.wordCount,
    activeDays: user.activeDays,
    lastAt: user.lastAt,
    avatarUrl: avatarUrls?.[index],
  }))
  const visNote = visibilityLine(result)
  return messageRankTemplate({
    title,
    subtitle,
    metrics,
    rows: users,
    rangeNote: visNote ? `${rangeNote}\n${visNote}` : rangeNote,
    emptyNote,
    showAvatar: display.avatar !== false,
    avatarSize: display.avatarSize,
    formatTime: (ms) => formatTime(ms).slice(5),
    ...(view.me ? { me: view.me } : {}),
    ...(view.meKey ? { meKey: view.meKey } : {}),
  })
}
async function replyRankText(ctx, view) {
  const { title, subtitle, result, floor, empty, notStarted } = view
  if (empty) {
    return ctx.reply(
      [
        `${title} · ${subtitle}`,
        '',
        notStarted ? notStartedText(floor) : '这段时间没有可统计的消息',
        rangeLine(floor),
      ].join('\n'),
    )
  }
  const lines = [
    `${title} · ${subtitle}`,
    '',
    `共 ${fmt(result.summary.msgCount)} 条 · ${fmt(result.summary.activeUsers)} 人发言`,
  ]
  if (!result.users.length) lines.push('（该范围内无个人发言记录）')
  lines.push(
    ...result.users.map((user, index) => `${index + 1}. ${displayName(user)} · ${fmt(user.msgCount)} 条`),
  )
  if (view.me) {
    lines.push('　──', `${view.me.rank}. ${view.me.name}（你） · ${fmt(view.me.msgCount)} 条`)
  }
  const visLine = visibilityLine(view.result)
  lines.push('', ...(visLine ? [visLine] : []), rangeLine(floor))
  await ctx.reply(lines.join('\n'))
}
async function replyGroupStats(ctx) {
  const store = ctx.services.store
  if (!store) return ctx.reply('消息统计存储尚未就绪')
  const display = displayOf(ctx)
  const floor = floorOf(ctx)
  const hideLeft = hideLeftOf(ctx)
  const targetId = groupTargetId(ctx, true)
  const trendDays = Math.max(1, Math.min(365, Number(display.trendDays) || 7))
  const trendRange = parseRange(`近${trendDays}天`)
  const todayRange = parseRange('今天')
  const monthRange = parseRange('本月')
  const scope = { ...(targetId ? { targetId } : {}), floor, hideLeftMembers: hideLeft }
  const privateScope = { scene: 'private', ...(ctx.scene === 'private' && ctx.userId ? { user: ctx.userId } : {}) }
  const [trendResult, todayResult, monthResult, privateToday, privateMonth, privateTotal] = await Promise.all([
    queryMessageStats(store, {
      from: trendRange.from,
      to: trendRange.to,
      granularity: 'day',
      topN: 1,
      ...scope,
    }),
    queryMessageStats(store, {
      from: todayRange.from,
      to: todayRange.to,
      granularity: 'total',
      view: 'active',
      topN: 1,
      ...scope,
    }),
    queryMessageStats(store, {
      from: monthRange.from,
      to: monthRange.to,
      granularity: 'total',
      view: 'active',
      topN: 1,
      ...scope,
    }),
    safeOverview(ctx, { ...privateScope, range: 'today' }),
    safeOverview(ctx, { ...privateScope, range: 'month' }),
    safeOverview(ctx, { ...privateScope, range: 'total' }),
  ])
  const byDay = new Map(trendResult.series.map((point) => [String(point.bucket), point.msgCount]))
  const labels = []
  const counts = []
  for (let i = 0; i < trendDays; i += 1) {
    const day = shiftDays(trendRange.from, i)
    labels.push(day.slice(5))
    counts.push(byDay.get(day) ?? 0)
  }
  const peak = counts.reduce((best, value, index) => (value > best.value ? { value, index } : best), {
    value: -1,
    index: 0,
  })
  const scopeLabel = targetId ? chatNameOf(ctx.event) || '本群' : '群聊'
  const hasPrivate = privateTotal !== null
  const privateAny = hasPrivate && Boolean(totalMessagesOf(privateTotal) || privateTotal.privateUsers)
  const empty = !trendResult.summary.msgCount && !privateAny
  const emptyNote = empty
    ? isEmptyBecauseNotStarted(floor)
      ? notStartedText(floor)
      : '这段时间没有可统计的消息'
    : undefined
  const privateStats = hasPrivate
    ? {
        title: ctx.scene === 'private' ? '当前私聊' : '私聊消息',
        items: [
          { label: '今日 收/发', value: `${fmt(privateToday.recvAll)} / ${fmt(privateToday.sendAll)}` },
          { label: '本月 收/发', value: `${fmt(privateMonth.recvAll)} / ${fmt(privateMonth.sendAll)}` },
          { label: '累计 收/发', value: `${fmt(privateTotal.recvAll)} / ${fmt(privateTotal.sendAll)}` },
          { label: '私聊用户', value: fmt(privateTotal.privateUsers) },
        ],
      }
    : undefined
  const html = botMessageCard({
    title: `${scopeLabel}统计`,
    subtitle: `${trendRange.label} · ${trendRange.from} ~ ${trendRange.to}`,
    metrics: empty
      ? []
      : [
          { label: '消息总数', value: fmt(trendResult.summary.msgCount) },
          { label: '发言人数', value: fmt(trendResult.summary.activeUsers) },
          { label: '今日活跃', value: `${fmt(todayResult.summary.activeUsers)} 人` },
          { label: '本月活跃', value: `${fmt(monthResult.summary.activeUsers)} 人` },
        ],
    segments: trendResult.segments.map((item) => ({
      label: segmentLabel(item.key),
      count: item.msgCount,
      pct: item.share * 100,
    })),
    platforms: trendResult.platforms.map((item) => ({
      label: segmentLabel(item.key),
      count: item.msgCount,
      pct: item.share * 100,
    })),
    privateStats,
    trend: empty || !trendResult.summary.msgCount
      ? undefined
      : {
          title: `近 ${trendDays} 天趋势`,
          labels,
          values: counts,
          note: peak.value > 0 ? `峰值 ${labels[peak.index]} · ${fmt(peak.value)} 条` : undefined,
        },
    rangeNote: rangeLine(floor),
    emptyNote,
  })
  await replyHtmlOrText(ctx, display, 'bot.message.card', html, () =>
    [
      `${scopeLabel}统计 · ${trendRange.from} ~ ${trendRange.to}`,
      '',
      `消息 ${fmt(trendResult.summary.msgCount)} 条 · ${fmt(trendResult.summary.activeUsers)} 人发言`,
      `今日活跃 ${fmt(todayResult.summary.activeUsers)} 人 · 本月活跃 ${fmt(monthResult.summary.activeUsers)} 人`,
      peak.value > 0 ? `近 ${trendDays} 天峰值 ${labels[peak.index]} · ${fmt(peak.value)} 条` : '',
      ...(hasPrivate
        ? [
            '',
            `${ctx.scene === 'private' ? '当前私聊' : '私聊消息'}`,
            `今日 收 ${fmt(privateToday.recvAll)} · 发 ${fmt(privateToday.sendAll)}`,
            `本月 收 ${fmt(privateMonth.recvAll)} · 发 ${fmt(privateMonth.sendAll)}`,
            `累计 收 ${fmt(privateTotal.recvAll)} · 发 ${fmt(privateTotal.sendAll)} · 私聊用户 ${fmt(privateTotal.privateUsers)}`,
          ]
        : []),
      '',
      ...(visibilityLine(trendResult) ? [visibilityLine(trendResult)] : []),
      rangeLine(floor),
    ]
      .filter(Boolean)
      .join('\n'),
  )
}
const BOT_PERIODS = [
  { keys: ['', '日'], range: '今天', title: '今日' },
  { keys: ['周'], range: '本周', title: '本周' },
  { keys: ['月'], range: '本月', title: '本月' },
  { keys: ['年'], range: '今年', title: '今年' },
  { keys: ['总'], range: '总', title: '总计' },
]
function botPeriodOf(keyword) {
  return BOT_PERIODS.find((item) => item.keys.includes(keyword)) ?? BOT_PERIODS[0]
}
async function replyBotMessages(ctx) {
  const store = ctx.services.store
  if (!store) return ctx.reply('消息统计存储尚未就绪')
  const display = displayOf(ctx)
  const floor = floorOf(ctx)
  const hideLeft = hideLeftOf(ctx)
  const scopeInfo = await getStatsScope(store, ctx.services.messageStats?.queryFrom ?? '')
  const earliest = scopeInfo.earliest || chinaDayOf(Date.now())
  const keyword = String(ctx.args?.[0] ?? '').trim()
  if (keyword === '群') return replyBotGroups(ctx, { display, floor, earliest })
  const isHour = keyword === '活跃'
  const spec = botPeriodOf(keyword)
  const range = parseRange(spec.range, { earliest })
  const targetId = groupTargetId(ctx, true)
  const granularity = isHour || range.from === range.to ? 'hour' : 'day'
  const result = await queryMessageStats(store, {
    from: range.from,
    to: range.to,
    granularity,
    senderKind: 'self',
    ...(targetId ? { targetId } : {}),
    floor,
    hideLeftMembers: hideLeft,
    topN: 1,
  })
  const scopeLabel = targetId ? chatNameOf(ctx.event) || '本群' : '全部群'
  const empty = !result.summary.msgCount
  const emptyNote = empty
    ? isEmptyBecauseNotStarted(floor)
      ? notStartedText(floor)
      : '这段时间机器人没有发过言'
    : undefined
  const byBucket = new Map(result.series.map((point) => [String(point.bucket), point.msgCount]))
  const labels = []
  const counts = []
  if (granularity === 'hour') {
    for (let hour = 0; hour < 24; hour += 1) {
      const key = `${range.to} ${String(hour).padStart(2, '0')}:00`
      labels.push(`${String(hour).padStart(2, '0')}:00`)
      counts.push(byBucket.get(key) ?? 0)
    }
  } else {
    for (let i = 0; i < daySpan(range); i += 1) {
      const day = shiftDays(range.from, i)
      labels.push(day.slice(5))
      counts.push(byBucket.get(day) ?? 0)
    }
  }
  const peak = counts.reduce((best, value, index) => (value > best.value ? { value, index } : best), {
    value: -1,
    index: 0,
  })
  const activeDays = new Set(
    result.series.filter((point) => point.msgCount > 0).map((point) => String(point.bucket).slice(0, 10)),
  ).size
  const html = botMessageCard({
    title: `机器人发言 · ${scopeLabel}`,
    subtitle: `${spec.title}${isHour ? ' · 24 小时' : ''} · ${range.from === range.to ? range.from : `${range.from} ~ ${range.to}`}`,
    metrics: empty
      ? []
      : [
          { label: '发言总数', value: fmt(result.summary.msgCount) },
          { label: '总字数', value: fmt(result.summary.wordCount) },
          { label: '活跃天数', value: `${activeDays} 天` },
          { label: '日均条数', value: (result.summary.msgCount / Math.max(1, daySpan(range))).toFixed(1) },
        ],
    segments: result.segments.map((item) => ({
      label: segmentLabel(item.key),
      count: item.msgCount,
      pct: item.share * 100,
    })),
    platforms: result.platforms.map((item) => ({
      label: segmentLabel(item.key),
      count: item.msgCount,
      pct: item.share * 100,
    })),
    trend: empty
      ? undefined
      : {
          title: granularity === 'hour' ? '24 小时分布' : `${spec.title}趋势`,
          labels,
          values: counts,
          note: peak.value > 0 ? `峰值 ${labels[peak.index]} · ${fmt(peak.value)} 条` : undefined,
        },
    rangeNote: rangeLine(floor),
    emptyNote,
  })
  await replyHtmlOrText(ctx, display, 'bot.message.card', html, () => {
    if (empty)
      return [`机器人发言 · ${range.from} ~ ${range.to}`, '', emptyNote, '', rangeLine(floor)].join('\n')
    return [
      `机器人发言 · ${scopeLabel} · ${spec.title}`,
      `${range.from} ~ ${range.to}`,
      '',
      `共 ${fmt(result.summary.msgCount)} 条 · ${fmt(result.summary.wordCount)} 字`,
      `类型：${result.segments.map((item) => `${segmentLabel(item.key)} ${fmt(item.msgCount)}`).join(' · ')}`,
      '',
      rangeLine(floor),
    ].join('\n')
  })
}
async function replyBotGroups(ctx, { display, floor, earliest }) {
  const hideLeft = hideLeftOf(ctx)
  const store = ctx.services.store
  const range = parseRange('总', { earliest: earliest || chinaDayOf(Date.now()) })
  const result = await queryMessageStats(store, {
    from: range.from,
    to: range.to,
    granularity: 'total',
    senderKind: 'self',
    floor,
    hideLeftMembers: hideLeft,
    topN: display.maxRows,
  })
  const names = store.names
  const groupTargets = result.targets.filter((target) => names.has(String(target.key)))
  const rows = groupTargets.map((targetRow, index) => ({
    key: String(targetRow.key),
    rank: index + 1,
    name: names.get(String(targetRow.key)) || shortId(targetRow.key),
    msgCount: targetRow.msgCount,
    share: targetRow.share,
  }))
  const total = groupTargets.reduce((sum, row) => sum + row.msgCount, 0)
  const empty = !total
  const emptyNote = empty
    ? isEmptyBecauseNotStarted(floor)
      ? notStartedText(floor)
      : '机器人没有在任何群里发过言'
    : undefined
  if (display.avatar !== false && !empty) {
    const uris = await resolveAvatars(
      rows.map((row) => avatarUrlOf(ctx.services.store, row.key, 'group')),
      { root: process.cwd(), cacheDays: display.avatarCacheDays },
    )
    rows.forEach((row, index) => {
      row.avatarUrl = uris[index]
    })
  }
  const days = Math.max(1, daySpan(range))
  const html = messageRankTemplate({
    title: '机器人发言 · 群排行',
    subtitle: `${range.from} ~ ${range.to}`,
    metrics: empty
      ? []
      : [
          { label: '发言总数', value: fmt(total) },
          { label: '活跃群数', value: fmt(groupTargets.length) },
          { label: '总字数', value: fmt(result.summary.wordCount) },
          { label: '日均条数', value: (total / days).toFixed(1) },
        ],
    rows,
    rangeNote: rangeLine(floor),
    emptyNote,
    showAvatar: display.avatar !== false,
    avatarSize: display.avatarSize,
    avatarShape: 'square',
    sectionTitle: '群排行',
    showActiveDays: false,
  })
  await replyHtmlOrText(ctx, display, 'bot.message.rank', html, () => {
    if (empty)
      return [`机器人发言 · 群排行 · ${range.from} ~ ${range.to}`, '', emptyNote, '', rangeLine(floor)].join(
        '\n',
      )
    return [
      `机器人发言 · 群排行 · ${range.from} ~ ${range.to}`,
      '',
      `共 ${fmt(total)} 条 · ${fmt(groupTargets.length)} 个群`,
      '',
      ...rows.map((row, index) => `${index + 1}. ${row.name} · ${fmt(row.msgCount)} 条`),
      '',
      rangeLine(floor),
    ].join('\n')
  })
}
async function replyGroupInfo(ctx) {
  const store = ctx.services.store
  if (!store) return ctx.reply('消息统计存储尚未就绪')
  const scope = await getStatsScope(store, ctx.services.messageStats?.queryFrom ?? '')
  await ctx.reply(
    [
      '📊 消息统计信息',
      '',
      `数据最早　：${scope.earliest || '（暂无数据）'}`,
      `记录群组数：${fmt(scope.groups)} 个`,
      `记录用户数：${fmt(scope.users)} 人`,
      `当前日期　：${scope.today}`,
      '',
      rangeLine(floorOf(ctx)),
    ].join('\n'),
  )
}
async function replyGlobalStats(ctx) {
  const store = ctx.services.store
  if (!store) return ctx.reply('消息统计存储尚未就绪')
  const display = displayOf(ctx)
  const floor = floorOf(ctx)
  const hideLeft = hideLeftOf(ctx)
  const scopeInfo = await getStatsScope(store, ctx.services.messageStats?.queryFrom ?? '')
  const range = parseRange('总', { earliest: scopeInfo.earliest || chinaDayOf(Date.now()) })
  const args = (ctx.args ?? []).map(String)
  const all = args.some((arg) => arg.toLowerCase() === 'all')
  const numeric = Number(args.find((arg) => /^\d+$/.test(arg)))
  const requested = Number.isFinite(numeric) && numeric > 0 ? numeric : Number(display.globalTopN) || 10
  const limit = all ? 500 : Math.max(1, Math.min(500, requested))
  const [result, globalOverview] = await Promise.all([
    queryMessageStats(store, {
      from: range.from,
      to: range.to,
      granularity: 'total',
      floor,
      hideLeftMembers: hideLeft,
      topN: 500,
      scene: 'group',
    }),
    safeOverview(ctx, { range: 'total' }),
  ])
  const names = store.names
  const groupTargets = result.targets.filter((target) => names.has(String(target.key)))
  const groupMessages = result.summary.msgCount
  const shown = groupTargets.slice(0, limit)
  const truncated = shown.length < groupTargets.length
  const denominator = groupMessages || 1
  const groups = shown.map((target) => ({
    label: names.get(String(target.key)) || shortId(target.key),
    count: target.msgCount,
    pct: (target.msgCount / denominator) * 100,
  }))
  const overview = globalOverview ?? EMPTY_OVERVIEW
  const hasOverview = Boolean(globalOverview && (overview.recvAll || overview.sendAll || overview.users || overview.groups))
  const empty = !groupMessages && !hasOverview
  const emptyNote = empty
    ? isEmptyBecauseNotStarted(floor)
      ? notStartedText(floor)
      : '这段时间没有可统计的消息'
    : undefined
  const html = botMessageCard({
    title: '机器人全局统计',
    subtitle: `全部群聊 + 私聊 · ${range.from} ~ ${range.to}`,
    metrics: empty
      ? []
      : [
          { label: '总接收', value: fmt(overview.recvAll) },
          { label: '总发送', value: fmt(overview.sendAll) },
          { label: '用户数', value: fmt(overview.users) },
          { label: '群数', value: fmt(overview.groups) },
          { label: '群用户', value: fmt(overview.groupUsers) },
          { label: '私聊用户', value: fmt(overview.privateUsers) },
        ],
    segments: result.segments.map((item) => ({
      label: segmentLabel(item.key),
      count: item.msgCount,
      pct: item.share * 100,
    })),
    platforms: result.platforms.map((item) => ({
      label: segmentLabel(item.key),
      count: item.msgCount,
      pct: item.share * 100,
    })),
    segmentsTitle: '群聊发言类型',
    platformsTitle: '平台分布',
    groups: groups.length ? groups : undefined,
    groupsTitle: `群聊水群排行${truncated ? `（前 ${shown.length} / 共 ${groupTargets.length}）` : `（${groupTargets.length} 个群）`}`,
    rangeNote: rangeLine(floor),
    emptyNote,
  })
  await replyHtmlOrText(ctx, display, 'bot.message.card', html, () =>
    [
      `机器人全局统计 · ${range.from} ~ ${range.to}`,
      '',
      `总接收 ${fmt(overview.recvAll)} 条 · 总发送 ${fmt(overview.sendAll)} 条`,
      `用户 ${fmt(overview.users)} · 群 ${fmt(overview.groups)} · 群用户 ${fmt(overview.groupUsers)} · 私聊用户 ${fmt(overview.privateUsers)}`,
      '',
      `群聊水群消息 ${fmt(groupMessages)} 条 · ${fmt(groupTargets.length)} 个群`,
      ...groups.map((group, index) => `${index + 1}. ${group.label} · ${fmt(group.count)} 条`),
      truncated ? `…（共 ${groupTargets.length} 个群，用 #水群总统计 all 看全部）` : '',
      '',
      ...(visibilityLine(result) ? [visibilityLine(result)] : []),
      rangeLine(floor),
    ]
      .filter(Boolean)
      .join('\n'),
  )
}
const QUERY_PERIODS = [
  { label: '日', range: (earliest) => parseRange('今天') },
  { label: '周', range: () => parseRange('本周') },
  { label: '月', range: () => parseRange('本月') },
  { label: '年', range: () => parseRange('今年') },
  { label: '总', range: (earliest) => parseRange('总', { earliest }) },
]
const TYPE_ORDER = ['text', 'image', 'face', 'voice', 'video', 'file', 'reply', 'at', 'card', 'unknown']
const TYPE_LABELS = {
  text: '文本',
  image: '图片',
  face: '表情',
  voice: '语音',
  video: '视频',
  file: '文件',
  reply: '回复',
  at: '@提及',
  card: '卡片',
  unknown: '未识别',
}
async function replyQuery(ctx) {
  const store = ctx.services.store
  if (!store) return ctx.reply('消息统计存储尚未就绪')
  const target = mentionedId(ctx) ?? ctx.userId
  if (!target) return ctx.reply('未能识别用户，用法：#水群查询 或 #水群查询 @某人')
  const display = displayOf(ctx)
  const floor = floorOf(ctx)
  const hideLeft = hideLeftOf(ctx)
  const scopeInfo = await getStatsScope(store, ctx.services.messageStats?.queryFrom ?? '')
  const earliest = scopeInfo.earliest || chinaDayOf(Date.now())
  const ranges = QUERY_PERIODS.map((period) => ({ label: period.label, ...period.range(earliest) }))
  const results = await store.query({ ranges, user: target })
  store.avatars.set(target, results.at(-1).users[0]?.avatar)
  const self = results[results.length - 1].users[0]
  const empty = !self
  const emptyNote = empty
    ? isEmptyBecauseNotStarted(floor)
      ? notStartedText(floor)
      : '该用户在这段时间没有发言记录'
    : undefined
  const periods = ranges.map((range, index) => {
    const row = results[index].users[0]
    return { label: range.label, msgCount: row?.msgCount ?? 0, wordCount: row?.wordCount ?? 0 }
  })
  const typeRows = TYPE_ORDER.map((key) => ({
    label: TYPE_LABELS[key] ?? key,
    cells: results.map((result) => result.segments.find((item) => item.key === key)?.msgCount ?? 0),
  })).filter((row) => row.cells.some((value) => value > 0))
  const avatarUrl =
    display.avatar === false || empty
      ? undefined
      : await resolveAvatar(avatarUrlOf(ctx.services.store, target), {
          root: process.cwd(),
          cacheDays: display.avatarCacheDays,
        })
  const scopeLabel = '全部群'
  const html = botMessageDetail({
    title: '个人统计',
    subtitle: `${scopeLabel} · 数据自 ${earliest || '—'} 起`,
    displayName: self ? displayName(self) : String(target),
    card: self?.card,
    avatarUrl,
    avatarSize: Math.max(48, Number(display.avatarSize) * 2 || 56),
    metrics: empty
      ? []
      : [
          { label: '总条数', value: fmt(self.msgCount) },
          { label: '总字数', value: fmt(self.wordCount) },
          { label: '活跃天数', value: `${self.activeDays} 天` },
          { label: '最长连续', value: `${self.continuousDays} 天` },
        ],
    periods,
    typeRows,
    rangeNote: rangeLine(floor),
    emptyNote,
    lastAtText: self?.lastAt ? formatTime(self.lastAt) : undefined,
  })
  await replyHtmlOrText(ctx, display, 'bot.message.detail', html, () => {
    if (empty) {
      return [`个人统计 · ${scopeLabel}`, '', emptyNote, '', rangeLine(floor)].join('\n')
    }
    return [
      `个人统计 · ${scopeLabel}`,
      '',
      displayName(self),
      `发言 ${fmt(self.msgCount)} 条 · ${fmt(self.wordCount)} 字`,
      `活跃 ${self.activeDays} 天 · 最长连续 ${self.continuousDays} 天`,
      self.lastAt ? `最后发言 ${formatTime(self.lastAt)}` : '',
      '',
      `周期：${periods.map((period) => `${period.label} ${fmt(period.msgCount)}`).join(' · ')}`,
      '',
      rangeLine(floor),
    ]
      .filter(Boolean)
      .join('\n')
  })
}
async function replyGroupList(ctx) {
  const store = ctx.services.store
  if (!store) return ctx.reply('消息统计存储尚未就绪')
  const target = mentionedId(ctx) ?? ctx.userId
  if (!target) return ctx.reply('未能识别用户，用法：#水群查询群列表 或 #水群查询群列表 @某人')
  const display = displayOf(ctx)
  const floor = floorOf(ctx)
  const hideLeft = hideLeftOf(ctx)
  const scopeInfo = await getStatsScope(store, ctx.services.messageStats?.queryFrom ?? '')
  const range = parseRange('总', { earliest: scopeInfo.earliest || chinaDayOf(Date.now()) })
  const result = await queryMessageStats(store, {
    from: range.from,
    to: range.to,
    granularity: 'total',
    userId: target,
    floor,
    hideLeftMembers: hideLeft,
    topN: display.maxRows,
  })
  const names = store.names
  const groupTargets = result.targets.filter((target) => names.has(String(target.key)))
  const rows = groupTargets.map((targetRow, index) => ({
    key: String(targetRow.key),
    rank: index + 1,
    name: names.get(String(targetRow.key)) || shortId(targetRow.key),
    msgCount: targetRow.msgCount,
    share: targetRow.share,
  }))
  const groupMessages = groupTargets.reduce((sum, targetRow) => sum + targetRow.msgCount, 0)
  const empty = !groupMessages
  const emptyNote = empty
    ? isEmptyBecauseNotStarted(floor)
      ? notStartedText(floor)
      : '该用户在这段时间没有发言记录'
    : undefined
  if (display.avatar !== false && !empty) {
    const uris = await resolveAvatars(
      rows.map((row) => avatarUrlOf(ctx.services.store, row.key, 'group')),
      { root: process.cwd(), cacheDays: display.avatarCacheDays },
    )
    rows.forEach((row, index) => {
      row.avatarUrl = uris[index]
    })
  }
  const html = messageRankTemplate({
    title: '活跃群列表',
    subtitle: `${range.from} ~ ${range.to}`,
    metrics: empty
      ? []
      : [
          { label: '发言总数', value: fmt(groupMessages) },
          { label: '活跃群数', value: fmt(groupTargets.length) },
          { label: '活跃天数', value: `${result.users[0]?.activeDays ?? 0} 天` },
          { label: '总字数', value: fmt(result.summary.wordCount) },
        ],
    rows,
    rangeNote: rangeLine(floor),
    emptyNote,
    showAvatar: display.avatar !== false,
    avatarSize: display.avatarSize,
    avatarShape: 'square',
    sectionTitle: '群排行',
    showActiveDays: false,
  })
  await replyHtmlOrText(ctx, display, 'bot.message.rank', html, () => {
    if (empty)
      return [`活跃群列表 · ${range.from} ~ ${range.to}`, '', emptyNote, '', rangeLine(floor)].join('\n')
    return [
      `活跃群列表 · ${range.from} ~ ${range.to}`,
      '',
      `共 ${fmt(groupMessages)} 条 · ${fmt(groupTargets.length)} 个群`,
      '',
      ...rows.map((row, index) => `${index + 1}. ${row.name} · ${fmt(row.msgCount)} 条`),
      '',
      rangeLine(floor),
    ].join('\n')
  })
}
function helpSections() {
  return [
    {
      title: '榜单',
      rows: [
        { command: '#水群总榜', note: '数据最早日 ~ 今天 · 全部群' },
        { command: '#水群日榜', note: '今天 · 本群' },
        { command: '#水群周榜', note: '本周一 ~ 今天 · 本群' },
        { command: '#水群月榜', note: '本月 1 日 ~ 今天 · 本群', alias: '别名 #水群榜' },
        { command: '#上月水群榜', note: '上月整月 · 本群' },
        { command: '#水群年榜', note: '今年 1/1 ~ 今天 · 本群' },
      ],
    },
    {
      title: '统计与信息',
      rows: [
        { command: '#水群统计', note: '本群概览 + 近 7 天趋势 + 私聊概览' },
        { command: '#水群信息', note: '数据最早日 / 群组数 / 用户数' },
        { command: '#水群总统计', note: '机器人全局（群聊 + 私聊）+ 群排行 · 参数 N', alias: '别名 #总水群统计' },
        { command: '#统计范围', note: '数据起点 / 配置下界' },
        { command: '#水群可见性', note: '查看退群隐藏记录 · 本群 / 历史' },
        { command: '#水群帮助', note: '显示这份清单' },
      ],
    },
    {
      title: '机器人',
      rows: [
        { command: '#水群机器人', args: '周期', note: '机器人自身发言' },
        { command: '#水群机器人 群', note: '机器人在哪些群发过言' },
        { command: '#水群机器人 活跃', note: '今日 24 小时分布' },
      ],
    },
    {
      title: '个人',
      rows: [
        { command: '#水群查询', args: '@人', note: '个人周期表 + 消息类型表' },
        { command: '#水群查询群列表', args: '@人', note: '该用户活跃过的群' },
      ],
    },
    {
      title: '管理',
      owner: true,
      rows: [
        { command: '#水群可见性 恢复', note: '群标识 成员标识' },
        { command: '#水群刷新昵称', note: '从适配器拉取最新昵称 / 群名片' },
        { command: '#水群清理缓存', note: '清空头像缓存' },
      ],
    },
  ]
}
async function replyHelp(ctx) {
  const display = displayOf(ctx)
  const owner = isOwnerContext(ctx)
  const sections = helpSections().filter((section) => !section.owner || owner)
  const total = sections.reduce((sum, section) => sum + section.rows.length, 0)
  const html = botMessageHelp({
    title: '水群命令',
    subtitle: `前缀 # 或 / 均可 · 共 ${total} 条`,
    metrics: [
      { label: '命令总数', value: String(total) },
      ...sections
        .slice(0, 3)
        .map((section) => ({ label: section.title, value: String(section.rows.length) })),
    ],
    sections,
    rangeNote: '出图失败会回落文字版 · 统计范围见 #统计范围',
  })
  await replyHtmlOrText(ctx, display, 'bot.message.help', html, () => {
    const lines = [`水群命令 · 共 ${total} 条（前缀 # 或 / 均可）`]
    for (const section of sections) {
      lines.push('', `【${section.title}】`)
      for (const row of section.rows) {
        const tail = [row.args, row.alias, row.note].filter(Boolean).join(' · ')
        lines.push(`  ${row.command}${tail ? `　${tail}` : ''}`)
      }
    }
    return lines.join('\n')
  })
}
async function replyScope(ctx) {
  const store = ctx.services.store
  if (!store) return ctx.reply('消息统计存储尚未就绪')
  const service = ctx.services.messageStats ?? { queryFrom: '' }
  const scope = await getStatsScope(store, service.queryFrom ?? '')
  const detail = [
    `聚合可查　：永久（日 / 周 / 月 / 总）`,
    `明细可查　：永久（${scope.earliest || '—'} 起，与聚合一致）`,
  ]
  if (!scope.queryFrom.trim()) {
    detail.unshift(`可查询起点：未配置（不限）`)
  } else {
    detail.unshift(
      `配置起点　：${scope.queryFrom}`,
      `实际生效　：${scope.effectiveFloor}${scope.earliest && scope.effectiveFloor === scope.earliest && scope.queryFrom.trim().slice(0, 10) < scope.earliest ? '（起点早于数据最早日，无副作用）' : ''}`,
    )
  }
  await ctx.reply(
    [
      '📐 统计范围',
      `├ 数据最早　：${scope.earliest || '（暂无数据）'}`,
      `├ 当前日期　：${scope.today}`,
      ...detail.map((line) => `├ ${line}`),
      '└ 说明　　　：起点之前的消息不会被任何统计查询返回',
    ].join('\n'),
  )
}
async function replyVisibility(ctx) {
  const store = ctx.services.store
  if (!store) return ctx.reply('消息统计存储尚未就绪')
  const args = (ctx.args ?? []).map(String)
  const sub = args[0] ?? ''
  if (sub === '恢复') {
    if (!isOwnerContext(ctx)) return ctx.reply('恢复可见性是主人命令')
    const targetId = String(args[1] ?? '').trim()
    const userId = String(args[2] ?? '').trim()
    if (!targetId || !userId) {
      return ctx.reply(['用法：#水群可见性 恢复 <群标识> <成员标识>'].join('\n'))
    }
    const changed = await store.admin({ group: targetId, user: userId })
    return ctx.reply(
      changed
        ? [
            `✅ 已恢复可见`,
            '',
            `群号：${targetId}`,
            `成员：${userId}`,
            '该用户在此群的历史消息已重新计入统计。',
          ].join('\n')
        : [
            `未找到生效中的隐藏状态`,
            '',
            `群号：${targetId}`,
            `成员：${userId}`,
            '',
            '（可能已恢复，或该用户不在此群的隐藏名单里）',
          ].join('\n'),
    )
  }
  const includeVoided = sub === '历史'
  const scopeGroup = sub === '本群' ? (ctx.scene === 'group' ? String(ctx.targetId) : undefined) : undefined
  if (sub === '本群' && !scopeGroup) return ctx.reply('请在群内使用，或直接发 #水群可见性')
  const { stats, rows } = await store.query({
    view: includeVoided ? 'history' : 'visibility',
    group: scopeGroup,
  })
  for (const x of rows) store.names.set(x.targetId, x.name)
  if (!rows.length) {
    return ctx.reply(
      [
        includeVoided ? '📋 隐藏历史 · 空' : '📋 退群可见性 · 空',
        '',
        includeVoided
          ? '还没有任何退群记录（本功能启用后才会累积）'
          : '当前没有任何退群成员被隐藏 —— 榜单包含全部历史消息',
        '',
        `开关：${hideLeftOf(ctx) ? '已开启' : '已关闭（messageStats.hideLeftMembers）'}`,
      ].join('\n'),
    )
  }
  const names = store.names
  const shown = rows.length
  const isTruncated = !scopeGroup && stats.active > shown
  const lines = [
    includeVoided ? '📋 隐藏历史（按群）' : '📋 退群可见性（按群）',
    '',
    `生效 ${fmt(stats.active)} 条 · 隐藏 ${fmt(stats.hiddenMessages)} 条消息 · 开关 ${hideLeftOf(ctx) ? '开' : '关'}`,
    ...(isTruncated
      ? [`本页显示前 ${fmt(shown)} 条，还有 ${fmt(stats.active - shown)} 条（用 #水群可见性 本群 缩小范围）`]
      : []),
    '',
  ]
  const byGroup = new Map()
  for (const row of rows) {
    const bucket = byGroup.get(row.targetId)
    if (bucket) bucket.push(row)
    else byGroup.set(row.targetId, [row])
  }
  const groups = [...byGroup.entries()].sort(
    (a, b) =>
      b[1].reduce((sum, row) => sum + row.hiddenCount, 0) -
      a[1].reduce((sum, row) => sum + row.hiddenCount, 0),
  )
  let globalIndex = 0
  for (const [targetId, members] of groups) {
    const groupName = names.get(targetId) ? names.get(targetId) + '(' + targetId + ')' : targetId
    const groupHidden = members.reduce((sum, row) => sum + row.hiddenCount, 0)
    lines.push(`【${groupName}】${members.length} 人 · ${fmt(groupHidden)} 条`)
    for (const row of members) {
      globalIndex += 1
      const who = row.nickname ? `${row.nickname}(${row.userId})` : row.userId
      const when = formatTime(row.sinceMs).slice(5, 16)
      lines.push(
        `  ${globalIndex}. ${who} · ${reasonLabel(row.reason)} · ${when} · ${fmt(row.hiddenCount)} 条`,
      )
    }
    lines.push('')
  }
  lines.push('恢复：#水群可见性 恢复 <群标识> <成员标识>（主人）')
  await ctx.reply(lines.join('\n'))
}
async function replyHtmlOrText(ctx, display, templateKey, html, textBuilder) {
  if (display.format === 'image' && ctx.render) {
    try {
      const rendered = await ctx.render({
        templateKey,
        html,
        css: themeCss(display.theme),
        output: { type: 'png' },
      })
      if (rendered.ok && rendered.message) return ctx.reply(rendered.message)
    } catch {}
    if (display.fallback === 'none') {
      return ctx.reply(`出图失败，且 messageStats.fallback = 'none' —— 如需回落文字请改为 'text'`)
    }
  }
  await ctx.reply(textBuilder())
}
async function resolveRowAvatars(ctx, users, display) {
  if (display.avatar === false || !users.length) return []
  return resolveAvatars(
    users.map((user) => avatarUrlOf(ctx.services.store, user.key)),
    { root: process.cwd(), cacheDays: display.avatarCacheDays },
  )
}
function groupTargetId(ctx, enabled) {
  return enabled && ctx.scene === 'group' ? ctx.targetId : undefined
}
function floorOf(ctx) {
  return ctx.services.messageStats?.floor
}
function hideLeftOf(ctx) {
  return ctx.services.messageStats?.hideLeftMembers === true
}
function visibilityLine(result) {
  const hidden = result?.hidden
  if (!hidden || !hidden.messages) return undefined
  return `可见性　：已隐藏 ${fmt(hidden.members)} 位退群成员的 ${fmt(hidden.messages)} 条消息（#水群可见性 查看）`
}
function mentionedId(ctx) {
  const mention = ctx.event?.message?.mentions?.find((item) => !item.bot)
  return mention?.userId
}
function daySpan(range) {
  const from = Date.parse(`${range.from}T00:00:00Z`)
  const to = Date.parse(`${range.to}T00:00:00Z`)
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return 1
  return Math.round((to - from) / 86_400_000) + 1
}
function isEmptyBecauseNotStarted(floor) {
  return Boolean(floor) && chinaDayOf(Date.now()) < floor.day
}
function notStartedText(floor) {
  return `统计范围自 ${floor.day} 起，尚未开始 —— 这不是「没有数据」，而是配置的起点还没到`
}
function rangeLine(floor) {
  if (!floor) return '统计范围：不限'
  const time = floor.offsetMs ? ` ${offsetText(floor.offsetMs)}` : ' 00:00:00'
  return `统计范围：自 ${floor.day}${time} 起`
}
function offsetText(offsetMs) {
  const seconds = Math.floor(offsetMs / 1000)
  const pad = (value) => String(value).padStart(2, '0')
  return `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`
}
function displayName(row) {
  const name = row.card || row.name
  if (name) return name
  return shortId(row.key)
}
function shortId(key) {
  const value = String(key ?? '')
  return value.length > 8 ? `${value.slice(0, 4)}…${value.slice(-4)}` : value || '未知'
}
function segmentLabel(key) {
  return TYPE_LABELS[key] ?? String(key ?? '未知')
}
function formatTime(ms) {
  const date = new Date(Number(ms) + 28800000)
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`
}
function fmt(value) {
  return Number(value ?? 0).toLocaleString('zh-CN')
}
function avgPerUser(result) {
  const users = result.summary.activeUsers
  return users ? result.summary.msgCount / users : 0
}

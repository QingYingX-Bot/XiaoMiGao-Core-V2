// Do not coerce platform identities to numbers or match by display name.
export const rawId = value => value == null ? undefined : String(value).replace(/^\d+:/, '')
export const currentUser = e => e.statisticsIdentity?.user || rawId(e.sender?.raw_user_id || e.user_id)
export const currentGroup = e => e.isPrivate ? undefined : e.statisticsIdentity?.group || rawId(e.group_id)
export const currentAccount = e => e.statisticsIdentity?.account || rawId(e.account?.id || e.self_id)

export async function resolveTarget(e, kind, args, account) {
  const mentions = e.message?.filter?.(x => x.type === 'at' && !x.is_you && rawId(x.qq) !== account) || []
  const candidate = e.statisticsIdentity?.mention || rawId(mentions[0]?.user_id ?? mentions[0]?.qq ?? e.at)
  const mention = candidate && String(candidate) !== String(account) ? candidate : undefined
  if (args.length > 1 || mentions.length > 1 || (mention && (kind !== 'user' || args.length)) ||
      mentions.some(x => x.qq === 'all') || mention === 'all') return { error: '请只指定一个查询对象' }
  const input = args[0]
  if (!input && !mention) {
    const id = kind === 'user' ? currentUser(e) : kind === 'group' ? currentGroup(e) : account
    return { id }
  }
  if (input && !(kind === 'account' ? /^\d{1,32}$/ : /^[\w-]{1,128}$/).test(input))
    return { error: kind === 'account' ? '请使用机器人 QQ 号' : '请使用有效的号码或完整 OpenID' }
  const id = String(mention || (kind !== 'account' && e.resolveStatisticsId?.(input, kind)) || input)
  const stats = Bot.statistics
  if (typeof stats.lookupTarget === 'function') {
    const found = await stats.lookupTarget({ kind, account, id })
    if (!found) return { error: '未找到该对象的统计记录，请核对账号或完整 OpenID' }
    if (found.ambiguous) return { error: '该账号对应多个机器人，无法确定统计范围' }
    return { id, name: found.name }
  }
  return { id }
}

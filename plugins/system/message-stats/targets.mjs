// Do not coerce platform identities to numbers or match by display name.
export const rawId = value => value == null ? undefined : String(value).replace(/^\d+:/, '');
export const currentUser = e => e.statisticsIdentity?.user || rawId(e.sender?.raw_user_id || e.user_id);
export const currentGroup = e => e.isPrivate ? undefined : e.statisticsIdentity?.group || rawId(e.group_id);
export const currentAccount = e => e.statisticsIdentity?.account || rawId(e.account?.id || e.self_id);
/** 当前实例已登记的机器人账号，按 QQ 号、平台 ID 和内部账号 ID 建索引。 */
export function knownRobotAccounts() {
    const Bot = globalThis.Bot;
    const map = new Map();
    const add = (key, bot) => {
        if (key == null || key === '')
            return;
        const id = String(bot?.uin ?? bot?.info?.id ?? key);
        const name = String(bot?.nickname || bot?.info?.username || '');
        map.set(String(key), { id, name, bot });
    };
    for (const [id, bot] of Object.entries(Bot?.bots || {})) {
        add(id, bot);
        add(bot?.uin, bot);
        add(bot?.info?.id, bot);
        add(bot?.info?.platform_id, bot);
        add(bot?.sdk?.uin, bot);
    }
    for (const id of Bot?.uin || [])
        add(id, Bot?.[id]);
    return map;
}
function mentionCandidates(e) {
    const values = [];
    for (const item of e.message || []) {
        if (item?.type !== 'at' || item.is_you)
            continue;
        values.push(item.qq, item.user_id, item.id, item.data?.qq, item.data?.user_id);
    }
    values.push(e.statisticsIdentity?.mention, e.at);
    return values.map(rawId).filter(Boolean);
}
/**
 * 解析 #水群机器人 / #机器人统计 后接的机器人 QQ 号或 @机器人。
 * 不匹配时返回 error，调用方应直接提示用户。
 */
export function resolveRobotTarget(e, args = [], options = {}) {
    const accounts = knownRobotAccounts();
    const mentions = mentionCandidates(e);
    for (const candidate of mentions) {
        const hit = accounts.get(candidate);
        if (hit)
            return { id: hit.id, name: hit.name, args: [...args] };
        if (/^\d{5,12}$/.test(candidate))
            return { id: candidate, name: '', args: [...args] };
        return { error: '未找到该机器人账号' };
    }
    const rest = [...args];
    for (let i = 0; i < rest.length; i++) {
        const token = rawId(String(rest[i] ?? '').replace(/^@/, ''));
        const hit = accounts.get(token);
        if (hit) {
            rest.splice(i, 1);
            return { id: hit.id, name: hit.name, args: rest };
        }
        if (/^\d{5,12}$/.test(token)) {
            rest.splice(i, 1);
            return { id: token, name: '', args: rest };
        }
    }
    if (options.rejectUnknownNumeric) {
        const unknown = rest.find((value) => /^\d+$/.test(String(value)));
        if (unknown)
            return { error: '未找到该机器人账号' };
    }
    return { args: rest };
}
export async function resolveTarget(e, kind, args, account) {
    const mentions = e.message?.filter?.(x => x.type === 'at' && !x.is_you && rawId(x.qq) !== String(account ?? '')) || [];
    const candidate = e.statisticsIdentity?.mention || rawId(mentions[0]?.user_id ?? mentions[0]?.qq ?? e.at);
    const mention = candidate && String(candidate) !== String(account) ? candidate : undefined;
    if (args.length > 1 || mentions.length > 1 || (mention && (kind !== 'user' || args.length)) ||
        mentions.some(x => x.qq === 'all') || mention === 'all')
        return { error: '请只指定一个查询对象' };
    const input = args[0];
    if (!input && !mention) {
        const id = kind === 'user' ? currentUser(e) : kind === 'group' ? currentGroup(e) : account;
        return { id };
    }
    if (input && !(kind === 'account' ? /^\d{1,32}$/ : /^[\w-]{1,128}$/).test(input))
        return { error: kind === 'account' ? '请使用机器人 QQ 号' : '请使用有效的号码或完整 OpenID' };
    const id = String(mention || (kind !== 'account' && e.resolveStatisticsId?.(input, kind)) || input);
    const stats = Bot.statistics;
    if (typeof stats.lookupTarget === 'function') {
        const found = await stats.lookupTarget({ kind, account, id });
        if (!found)
            return { error: '未找到该对象的统计记录，请核对账号或完整 OpenID' };
        if (found.ambiguous)
            return { error: '该账号对应多个机器人，无法确定统计范围' };
        return { id, name: found.name };
    }
    return { id };
}

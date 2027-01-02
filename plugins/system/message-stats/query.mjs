/**
 * 聊天命令到新水群统计接口的适配层。
 *
 * `views.mts` 沿用了旧版水群模板的几个查询形态（rank / active / ranges /
 * visibility）。这些模板依赖旧字段名，这里统一映射到新的 `stats.water*`
 * 方法，聊天侧不再调用旧的 `rank({ mode: 'water' })`。
 */
const rangeOf = (options, account) => {
    const query = {};
    if (options.from && options.to) {
        query.from = options.from;
        query.to = options.to;
    }
    else if (options.range) {
        query.range = options.range;
    }
    if (account)
        query.account = account;
    if (options.group)
        query.group = options.group;
    if (options.user)
        query.user = options.user;
    if (options.senderKind)
        query.senderKind = options.senderKind;
    return query;
};
const mapUser = (user) => user ? { ...user, rank: user.position ?? user.rank } : null;
const mapMemberDetail = (res) => {
    const summary = res?.summary ?? {};
    const user = mapUser(res?.user ? {
        ...res.user,
        msgCount: summary.msgCount ?? 0,
        wordCount: summary.wordCount ?? 0,
        activeDays: summary.activeDays ?? 0,
        continuousDays: summary.continuousDays ?? 0,
        firstAt: summary.firstAt ?? 0,
        lastAt: summary.lastAt ?? 0,
        share: summary.share ?? 0,
        hours: res.hours ?? [],
    } : null);
    return {
        users: user ? [user] : [],
        targets: (res?.groups ?? []).map((group) => ({
            key: group.key,
            name: group.name,
            avatar: group.avatar,
            msgCount: group.msgCount,
            share: group.share,
        })),
        summary: {
            msgCount: summary.msgCount ?? 0,
            wordCount: summary.wordCount ?? 0,
            activeUsers: user ? 1 : 0,
        },
        segments: res?.segments ?? [],
        platforms: [],
        series: res?.series ?? [],
        hidden: null,
    };
};
const mapOverview = (res) => ({
    users: (res?.topUsers ?? []).map(mapUser),
    targets: (res?.topGroups ?? []).map((group) => ({
        key: group.key,
        name: group.name,
        avatar: group.avatar,
        msgCount: group.msgCount,
        share: group.share,
    })),
    series: res?.series ?? [],
    segments: res?.segments ?? [],
    platforms: res?.platforms ?? [],
    summary: res?.summary ?? { msgCount: 0, wordCount: 0, activeUsers: 0 },
    hidden: null,
});
const mapMembers = (res) => ({
    users: (res?.items ?? []).map(mapUser),
    rankFor: res?.rankFor
        ? { rank: res.rankFor.rank, user: mapUser(res.rankFor.user) }
        : undefined,
    targets: [],
    series: [],
    segments: [],
    platforms: [],
    summary: res?.summary ?? { msgCount: 0, activeUsers: 0 },
    hidden: res?.hidden ?? null,
});
export function createWaterQuery(stats, account) {
    return async function waterQuery(options = {}) {
        if (options.view === 'scope') {
            return stats.waterScope(account ? { account } : {});
        }
        if (options.view === 'visibility' || options.view === 'history') {
            return stats.waterVisibility({
                ...(account ? { account } : {}),
                ...(options.group ? { group: options.group } : {}),
                view: options.view,
            });
        }
        if (Array.isArray(options.ranges)) {
            const results = await Promise.all(options.ranges.map((range) => stats.waterMember({
                ...rangeOf({ ...options, ...range }, account),
                user: options.user,
            })));
            return results.map((res) => {
                const mapped = mapMemberDetail(res);
                return { segments: mapped.segments, users: mapped.users };
            });
        }
        if (options.view === 'rank') {
            const res = await stats.waterMembers({
                ...rangeOf(options, account),
                page: 1,
                pageSize: options.topN || 10,
                sort: 'msgCount',
                order: 'desc',
                ...(options.rankFor != null ? { rankFor: options.rankFor } : {}),
                includeHidden: true,
            });
            return mapMembers(res);
        }
        // `#水群查询群列表` / 个人活跃群：按用户查询并返回群分布。
        if (options.user && !options.view && (options.granularity == null || options.granularity === 'total')) {
            const res = await stats.waterMember({ ...rangeOf(options, account), user: options.user });
            return mapMemberDetail(res);
        }
        const granularity = options.granularity || (options.view === 'active' ? 'total' : 'day');
        const res = await stats.waterOverview({
            ...rangeOf(options, account),
            granularity,
            top: options.topN ?? 1,
        });
        return mapOverview(res);
    };
}

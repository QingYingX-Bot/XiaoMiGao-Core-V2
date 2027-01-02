import { accountLabel } from './account-label.mjs';
import { statsWaitingMessage } from './stats-time.mjs';
import { resolveTarget, resolveRobotTarget, currentAccount, currentUser, currentGroup } from './message-stats/targets.mjs';
import { personalSummary, robotSummary } from './message-stats/summary.mjs';
import { showClassic } from './message-stats/views.mjs';
import { createWaterQuery } from './message-stats/query.mjs';
import { wrapHtml } from './message-stats/classic/templates.mjs';
import { avatar, clearAvatars } from './message-stats/avatar.mjs';
import { MiGaoPlugin } from 'migao';
import { randomUUID } from 'node:crypto';
const raw = (x) => (x == null ? undefined : String(x).replace(/^\d+:/, ''));
const clean = (x) => String(x ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .slice(0, 52);
const usableAvatar = (value, event) => {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text)
        return '';
    return typeof event?.normalizeAvatar === 'function' ? event.normalizeAvatar(text) || '' : text;
};
export default class MessageStats extends MiGaoPlugin {
    constructor() {
        super({
            name: '水群统计',
            event: 'message',
            priority: 300,
            rule: [
                { reg: /^#机器人统计(?:\s.*)?$/, fnc: 'robots', permission: 'master' },
                {
                    reg: /^#(水群可见性|水群刷新昵称|水群清理缓存)(?:\s.*)?$/,
                    fnc: 'show',
                    permission: 'master',
                },
                {
                    reg: /^#(?!水群机器人\s+全局(?:\s|$)|水群统计\s+榜(?:\s|$))(水群(日|周|月|年|总)?榜|昨日水群榜|上月水群榜|水群统计|我的统计|水群信息|水群查询群列表|水群查询|水群机器人|统计范围|水群帮助)(?:\s.*)?$/,
                    fnc: 'show',
                },
                { reg: /^#水群(校验|重算|重解析|备份|健康|去重)$/, permission: 'master', fnc: 'manage' },
            ],
        });
    }
    async robots(e) {
        if (!e.isMaster)
            return false;
        if (!Bot.statistics?.config?.enabled)
            return this.reply('消息统计未开启');
        if (Bot.statistics.waitingForStart)
            return this.reply(statsWaitingMessage(Bot.statistics.config));
        const words = e.msg.trim().split(/\s+/);
        const target = resolveRobotTarget(e, words.slice(1), { rejectUnknownNumeric: true });
        if (target.error)
            return this.reply(target.error);
        return robotSummary(this, target.args, target.id ? { id: target.id, name: target.name } : undefined);
    }
    async manage(e) {
        if (!e.isMaster)
            return false;
        const service = Bot.statistics;
        if (!service?.config.enabled)
            return this.reply('统计未开启');
        const op = e.msg.slice(3);
        if (['重算', '重解析'].includes(op)) {
            const result = await service.rebuild({ reparse: op === '重解析' });
            return this.reply('统计已切换至版本 ' + result.generation + '，处理 ' + result.processed + ' 条');
        }
        if (op === '备份') {
            await service.call('backup');
            return this.reply('本地备份完成');
        }
        if (op === '去重') {
            const n = await service.waterDedupe?.();
            return this.reply(`已标记 ${n ?? 0} 条跨适配器重复消息`);
        }
        const r = await (op === '校验' ? service.call('verify', { deep: true }) : service.health());
        return this.reply('统计消息 ' +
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
                    (r.attachments || []).map((x) => x.status + ' ' + x.n).join(' / ')));
    }
    async show(e) {
        const stats = Bot.statistics;
        if (!stats?.config.enabled)
            return this.reply('消息统计未开启');
        let [cmd, ...args] = e.msg.slice(1).trim().split(/\s+/);
        let robotTarget;
        if (cmd === '水群统计') {
            if (args[0] === '榜')
                return false;
            const actions = new Map([['帮助', '水群帮助'], ['信息', '水群信息'], ['范围', '统计范围']]);
            if (actions.has(args[0]))
                cmd = actions.get(args[0]);
        }
        else if (cmd === '水群查询') {
            if (args[0] === '消息')
                cmd = '我的统计';
            if (args[0] === '群列表')
                cmd = '水群查询群列表';
        }
        else if (cmd === '水群机器人') {
            if (args[0] === '全局')
                return false;
            const target = resolveRobotTarget(e, args, { rejectUnknownNumeric: false });
            if (target.error)
                return this.reply(target.error);
            args = target.args;
            if (target.id)
                robotTarget = { id: target.id, name: target.name };
            if (args[0] === '收发') {
                cmd = '水群机器人收发';
                args.shift();
            }
            if (cmd === '水群机器人' && !args.length)
                cmd = '水群机器人收发';
            if (cmd === '水群机器人' && args.some((arg) => /^\d+$/.test(String(arg)))) {
                return this.reply('未找到该机器人账号');
            }
        }
        if (stats.waitingForStart && !['水群帮助', '水群可见性', '水群清理缓存', '水群刷新昵称'].includes(cmd))
            return this.reply(statsWaitingMessage(stats.config));
        const id = e.statisticsIdentity || {};
        const actorAccount = currentAccount(e);
        let account = robotTarget?.id;
        let accountName = robotTarget?.name;
        let group = currentGroup(e);
        if (!actorAccount || (!e.isGroup && !e.isPrivate && !e.group_id && !e.user_id))
            return this.reply('请在群内或私聊查询');
        if ((e.isGroup || e.group_id) && !group)
            return this.reply('未能识别群');
        const user = currentUser(e);
        if (cmd === '我的统计')
            return personalSummary(this, account, user);
        let mention = id.mention ||
            raw(e.message?.find((x) => x.type === 'at' && !x.is_you && x.qq !== 'all' && String(x.qq) !== String(account ?? ''))
                ?.qq || e.at);
        let groupName = e.group_name || e.group?.group_name;
        const robotReport = cmd === '水群机器人收发';
        if (cmd === '水群统计' || cmd === '水群查询') {
            const kind = cmd === '水群查询' ? 'user' : 'group';
            const target = await resolveTarget(e, kind, args, account);
            if (target.error)
                return this.reply(target.error);
            if (kind === 'group' && args.length) {
                group = target.id;
                groupName = target.name || group;
            }
            else if (kind === 'user') {
                mention = target.id;
            }
            args = [];
        }
        const admin = (o) => {
            if (!e.isMaster)
                throw Error('仅主人可修改');
            return stats.waterAdmin({ ...o, ...(account ? { account } : {}) });
        };
        if (['水群清理缓存', '水群刷新昵称'].includes(cmd)) {
            if (!e.isMaster)
                return this.reply('仅主人可执行');
            if (cmd === '水群清理缓存')
                return this.reply('已清理头像缓存 ' + (await clearAvatars(stats.dir)) + ' 项');
            if (!group)
                return this.reply('请在群内使用（需要群成员列表）');
            const members = await Promise.resolve()
                .then(() => e.group?.getMemberMap?.(true))
                .catch(() => null);
            if (!members?.size)
                return this.reply('拉取群成员列表失败（适配器未就绪或平台不支持）');
            const profiles = Array.from(members, ([key, m]) => ({
                user: raw(m.member_id || m.user_id || key),
                nickname: clean(m.nickname || m.username),
                card: clean(m.card || m.member_nickname),
            }));
            return this.reply('已刷新 ' + (await admin({ group, profiles })) + ' 位成员');
        }
        const config = stats.config.ranking;
        /** 私聊/全局概览走消息库 overview；测试桩没有该方法时返回 null 由视图按空数据渲染 */
        const overview = async (options = {}) => {
            if (typeof stats.overview !== 'function')
                return null;
            return stats.overview({ ...options, ...((options.account ?? account) ? { account: options.account ?? account } : {}) });
        };
        const store = {
            admin,
            avatars: new Map(),
            names: new Map(),
            query: createWaterQuery(stats, account),
            avatar: async (url, id) => {
                if (config.format !== 'image')
                    return '';
                const fallback = id ? e.statisticsAvatar?.(id) : '';
                const target = usableAvatar(url, e) || usableAvatar(fallback, e);
                if (!target)
                    return '';
                try {
                    return await avatar(target, stats.dir, { hosts: config.avatar_hosts, cacheDays: config.avatar_cache_days });
                }
                catch {
                    return '';
                }
            },
        };
        let reply;
        await showClassic({
            account, robotReport, accountLabel: account ? accountLabel(account, accountName) : '全部机器人',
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
                commands: stats.commands && (options => stats.commands({ ...options, ...(account ? { account } : {}), limit: 10 })),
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
                reply = await this.reply(message);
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
        }, cmd);
        return reply;
    }
}

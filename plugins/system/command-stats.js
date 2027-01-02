import { accountLabel } from './account-label.mjs';
import { statsWaitingMessage } from './stats-time.mjs';
import { resolveTarget, currentUser, currentGroup, currentAccount } from './message-stats/targets.mjs';
import { randomUUID } from 'node:crypto';
import { MiGaoPlugin } from 'migao';
import { wrapHtml } from './message-stats/classic/templates.mjs';
import { reportPage, reportHeader, metricStrip, reportSection, rankingRows, progressRow, trendBlock, emptyBlock, reportFooter, fmtCount } from './stats-layout.mjs';
import { parseRange, shiftDays } from './message-stats/range.mjs';
const fmt = (n) => Number(n ?? 0).toLocaleString('zh-CN');
const DAY_MS = 86_400_000;
const RANGE_KEYS = new Set(['日', '今天', '今日', '当天', '周', '本周', '这周', '月', '本月', '这个月', '年', '今年', '本年', '总', '全部', '累计', '历史', '所有']);
function daySpan(from, to) {
    const a = Date.parse(`${from}T00:00:00Z`);
    const b = Date.parse(`${to}T00:00:00Z`);
    if (!Number.isFinite(a) || !Number.isFinite(b) || b < a)
        return 1;
    return Math.round((b - a) / DAY_MS) + 1;
}
function parseArgs(msg) {
    const text = String(msg ?? '').trim();
    const base = text.slice(1).split(/\s+/)[0];
    const scope = ['我的命令统计', '群命令统计', '全局命令统计'].includes(base) ? base : '我的命令统计';
    const args = text.replace(/^#(?:我的|群|全局)?命令统计/, '').trim().split(/\s+/).filter(Boolean);
    const personal = base === '命令统计';
    const oldScope = personal && ['我的', '本群', '群', '全局'].includes(args[0]);
    const target = personal && !oldScope && args.length && !RANGE_KEYS.has(args[0]) && !/^近?\d+[天日]$/.test(args[0]) && args[0] !== 'all'
        ? args.shift() : undefined;
    const invalid = oldScope || (personal && target && (args.length > 1 || (args.length && !RANGE_KEYS.has(args[0]) && !/^近?\d+[天日]$/.test(args[0]))));
    let rangeKey = '月';
    let limit = 10;
    for (const arg of args) {
        if (RANGE_KEYS.has(arg) || /^近?\d+[天日]$/.test(arg))
            rangeKey = arg;
        else if (arg.toLowerCase() === 'all')
            limit = 200;
        else if (/^\d+$/.test(arg))
            limit = Math.max(1, Math.min(200, Number(arg)));
    }
    return { rangeKey, limit, scope, target, invalid };
}
/**
 * #命令统计 [QQ号|OpenID|@成员] [周期]
 *
 * 其他成员仅开放当前群，跨会话查询限本人或主人。
 */
export default class CommandStats extends MiGaoPlugin {
    constructor() {
        super({
            name: '命令统计',
            dsc: '#命令统计',
            event: 'message',
            priority: 4000,
            rule: [
                { event: 'message.private', reg: /^#群命令统计(?:\s+.*)?$/, fnc: 'groupOnly' },
                { reg: /^#我的命令统计(?:\s+.*)?$/, fnc: 'show' },
                { reg: /^#命令统计(?!\s+(?:我的|本群|群|全局)(?:\s|$))(?:\s+.*)?$/, fnc: 'show' },
                { reg: /^#(?:群|全局)命令统计(?:\s+.*)?$/, fnc: 'show', permission: 'master' },
            ],
        });
    }
    groupOnly() {
        return this.reply('请在群内使用 #群命令统计');
    }
    async show() {
        const stats = Bot.statistics;
        if (!stats?.config?.enabled)
            return this.reply('消息统计未开启');
        if (typeof stats.commands !== 'function')
            return this.reply('命令统计不可用：统计服务尚未更新');
        const { rangeKey, limit, scope: cmd, target, invalid } = parseArgs(this.e?.msg);
        if (cmd !== '我的命令统计' && !this.e.isMaster)
            return this.reply('仅主人可查询此范围，请使用 #命令统计 查看本人数据');
        if (stats.waitingForStart)
            return this.reply(statsWaitingMessage(stats.config));
        if (invalid)
            return this.reply('用法：#命令统计 [QQ号/OpenID/@成员] [周期]');
        const range = parseRange(rangeKey);
        const account = currentAccount(this.e);
        const global = cmd === '全局命令统计';
        const query = { from: range.from, to: range.to, limit };
        if (!global && !account)
            return this.reply('未能识别当前机器人账号');
        if (!global)
            query.account = account;
        let scope = global ? '全局 · 所有机器人' : '当前机器人';
        if (cmd === '群命令统计') {
            if (this.e.isPrivate || !(this.e.isGroup || this.e.group_id))
                return this.groupOnly();
            query.group = currentGroup(this.e);
            if (!query.group)
                return this.reply('未能识别当前群');
            scope = '当前机器人 · 本群 · ' + accountLabel(account);
        }
        else if (cmd === '我的命令统计') {
            const me = currentUser(this.e);
            const person = await resolveTarget(this.e, 'user', target ? [target] : [], account);
            if (person.error)
                return this.reply(person.error);
            query.user = person.id;
            if (!query.user)
                return this.reply('未能识别当前用户');
            scope = '机器人 ' + accountLabel(account) + ' · ' + (query.user === me ? '我的' : person.name || query.user) + ' · 私聊及群聊';
            if (query.user !== me && !this.e.isMaster) {
                if (this.e.isPrivate || !currentGroup(this.e))
                    return this.reply('仅可在群内查询其他成员的本群命令');
                query.group = currentGroup(this.e);
                scope = '机器人 ' + accountLabel(account) + ' · 本群 · ' + (person.name || query.user);
            }
        }
        const data = await stats.commands(query);
        const periods = data.periods;
        const counters = periods ? [
            { label: '今日调用', value: fmt(periods.today) }, { label: '本周调用', value: fmt(periods.week) },
            { label: '本月调用', value: fmt(periods.month) }, { label: '累计调用', value: fmt(periods.total) },
        ] : [];
        const rangeLabel = `${scope} · ${range.allTime ? '全部时间' : `${range.from} ~ ${range.to}`}`;
        const total = Number(data.total || 0);
        const failed = Number(data.outcomes?.failed || 0);
        const permission = Number(data.outcomes?.permission || 0);
        const unknown = Number(data.outcomes?.unknown || 0);
        const commands = (data.commands || []).map((item) => ({
            label: item.command,
            count: Number(item.count || 0),
            plugin: item.plugin || '',
            handler: item.handler || '',
        }));
        const plugins = (data.plugins || []).map((item) => ({
            label: item.plugin || '未知',
            count: Number(item.count || 0),
            pct: total ? (Number(item.count || 0) / total) * 100 : 0,
        }));
        let trend;
        if (!range.allTime && total > 0 && daySpan(range.from, range.to) <= 31) {
            const byDay = new Map((data.series || []).map((item) => [String(item.day), Number(item.count || 0)]));
            const labels = [];
            const values = [];
            const days = daySpan(range.from, range.to);
            for (let i = 0; i < days; i += 1) {
                const day = shiftDays(range.from, i);
                labels.push(day.slice(5));
                values.push(byDay.get(day) ?? 0);
            }
            const peak = values.reduce((best, value, index) => (value > best.value ? { value, index } : best), { value: -1, index: 0 });
            trend = {
                title: '调用趋势',
                labels,
                values,
                note: peak.value > 0 ? `峰值 ${labels[peak.index]} · ${fmt(peak.value)} 次` : undefined,
            };
        }
        const pctText = (value) => {
            const text = Number(value ?? 0).toFixed(1);
            return `${text.endsWith('.0') ? text.slice(0, -2) : text}%`;
        };
        const timing = data.averageMs == null ? '' : ' · 命中均耗 ' + fmt(data.averageMs) + 'ms';
        const rangeNote = `失败 ${fmt(failed)} · 无权限 ${fmt(permission)} · 未识别 ${fmt(unknown)} · 参数与聊天内容不记录` + timing;
        const sections = [];
        if (total) {
            if (trend)
                sections.push(reportSection({ title: trend.title || '调用趋势', body: trendBlock(trend) }));
            if (commands.length) {
                sections.push(reportSection({
                    title: `命令排行（Top ${commands.length}）`,
                    body: rankingRows(commands.map((item) => ({
                        label: item.label,
                        count: item.count,
                        sub: item.plugin ? `${item.plugin}/${item.handler || '—'}` : '',
                    }))),
                }));
            }
            if (plugins.length) {
                sections.push(reportSection({
                    title: '插件分布',
                    body: plugins.map((item) => progressRow({
                        label: item.label,
                        pct: item.pct,
                        value: `${fmtCount(item.count)} · ${pctText(item.pct)}`,
                        labelWidth: 160,
                        valueWidth: 170,
                    })).join(''),
                }));
            }
        }
        const html = reportPage(`
      ${reportHeader({ eyebrow: 'Command Stats', title: '命令调用统计', subtitle: `${rangeLabel} · 仅统计最终命中的命令` })}
      ${counters.length ? metricStrip(counters) : ''}
      ${total ? metricStrip([
            { label: '调用总数', value: fmt(total) },
            { label: '独立命令', value: fmt(data.uniqueCommands) },
            { label: '独立插件', value: fmt(data.uniquePlugins) },
            { label: '调用用户', value: fmt(data.users) },
        ]) : ''}
      ${total ? sections.join('') : reportSection({ body: emptyBlock('该范围内没有命令调用记录', '命令调用统计只记录实际完成并最终命中的规则命令（含无前缀别名）') })}
      ${reportFooter(rangeNote)}
    `);
        try {
            const img = await this.render('ranking', {
                selector: '#container',
                documentHtml: wrapHtml(html, ''),
                imgType: 'png',
                saveId: randomUUID(),
            });
            if (img)
                return this.reply(img);
        }
        catch { }
        const lines = [
            `命令调用统计 · ${rangeLabel}`,
            '',
            counters.map(x => x.label + ' ' + x.value).join(' · '),
            `调用总数 ${fmt(total)} · 独立命令 ${fmt(data.uniqueCommands)} · 独立插件 ${fmt(data.uniquePlugins)} · 调用用户 ${fmt(data.users)}`,
            `失败 ${fmt(failed)} · 无权限 ${fmt(permission)} · 未识别 ${fmt(unknown)}` + timing,
            '',
        ];
        if (!commands.length)
            lines.push('该范围内没有命令调用记录');
        for (const [i, item] of commands.entries()) {
            lines.push(`${i + 1}. ${item.label} · ${fmt(item.count)} 次${item.plugin ? ` · ${item.plugin}/${item.handler || '—'}` : ''}`);
        }
        if (plugins.length)
            lines.push('', `插件分布：${plugins.map((p) => `${p.label} ${fmt(p.count)}`).join(' · ')}`);
        return this.reply(lines.join('\n'));
    }
}

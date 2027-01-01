import { accountLabel } from '../account-label.mjs';
import { randomUUID } from 'node:crypto';
import { wrapHtml } from './classic/templates.mjs';
import { parseRange } from './range.mjs';
import { metricStrip, rankingRows, reportHeader, reportPage, reportSection, reportFooter } from '../stats-layout.mjs';
async function summary(plugin, title, subtitle, metrics, rows = []) {
    const html = reportPage([
        reportHeader({ eyebrow: 'Message Stats', title, subtitle }),
        metricStrip(metrics.map(([label, value]) => ({ label, value: String(value) }))),
        rows.length ? reportSection({ title: '账号对比', note: '按收发合计排序', body: rankingRows(rows) }) : '',
        reportFooter('消息归档 · 按机器人收到或成功发送的消息计数'),
    ].join(''));
    if (Bot.statistics.config.ranking?.format !== 'text') {
        let image;
        try {
            image = await plugin.render('ranking', {
                selector: '#container', documentHtml: wrapHtml(html, ''), imgType: 'png', saveId: randomUUID(),
            });
        }
        catch { }
        if (image)
            return plugin.reply(image);
    }
    return plugin.reply([
        title + ' · ' + subtitle,
        ...metrics.map(([label, value]) => label + ' ' + value),
        ...rows.map(row => row.label + ' · ' + row.sub),
    ].join('\n'));
}
export async function robotSummary(plugin, args, target = undefined) {
    if (typeof Bot.statistics.robots !== 'function')
        return plugin.reply('机器人统计服务不可用');
    const range = parseRange(args[0] || '日');
    const accounts = await Bot.statistics.robots({
        from: range.from,
        to: range.to,
        ...(target?.id ? { account: target.id } : {}),
    });
    const received = accounts.reduce((n, a) => n + a.received, 0);
    const sent = accounts.reduce((n, a) => n + a.sent, 0);
    const rows = accounts.map(a => ({
        label: accountLabel(a.bot, a.nickname, Bot, a.adapter), sub: `收 ${a.received} · 发 ${a.sent} · 命令 ${a.commands ?? 0} · 渲染 ${a.renders ?? "—"}`, count: a.received + a.sent,
    })).sort((a, b) => b.count - a.count);
    const label = target?.id
        ? accountLabel(target.id, target.name, Bot)
        : '全部机器人';
    return summary(plugin, target?.id ? '机器人统计' : '全局消息统计', label + ' · ' + range.label, [['机器人账号', rows.length], ['总接收', received], ['总发送', sent], ['收发合计', received + sent]], rows);
}
export async function personalSummary(plugin, account, user) {
    if (!user)
        return plugin.reply('未能识别当前用户');
    const [group, direct] = await Promise.all(['group', 'private'].map(scene => Bot.statistics.overview({ ...(account ? { account } : {}), user, scene, range: 'total' })));
    return summary(plugin, '我的消息统计', (account ? accountLabel(account) : '全部机器人') + ' · 同一用户标识 · 群聊与私聊', [['今日发言', group.recv + direct.recv], ['累计发言', group.recvAll + direct.recvAll],
        ['群聊发言', group.recvAll], ['私聊发言', direct.recvAll]]);
}

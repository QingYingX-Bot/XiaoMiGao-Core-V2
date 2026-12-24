// XiaoMiGao · templates/message-stats/bot-rank.ts
import { html } from './templates.mjs';
import { cardShell, pageShell, T } from './tokens.mjs';
import { emptyState, footNote, formatCount, formatShare, header, rankRow, section, statInline } from './components.mjs';
function rowOf(row, options) {
    const sub = [
        row.wordCount !== undefined ? `${formatCount(row.wordCount)} 字` : '',
        options.showActiveDays && row.activeDays !== undefined ? `活跃 ${row.activeDays} 天` : '',
        row.lastAt !== undefined && options.formatTime ? `最后 ${options.formatTime(row.lastAt)}` : '',
    ].filter(Boolean).join(' · ');
    const name = options.meKey && row.key === options.meKey ? `${row.name}（你）` : row.name;
    return rankRow({
        rank: row.rank,
        name,
        ...(sub ? { sub } : {}),
        value: formatCount(row.msgCount),
        extra: formatShare(row.share),
        ...(options.last ? { last: true } : {}),
        ...(options.showAvatar ? { avatar: { url: row.avatarUrl, size: options.avatarSize, shape: options.avatarShape } } : {}),
    });
}
export function messageRankTemplate(data) {
    const options = {
        showAvatar: Boolean(data.showAvatar),
        avatarSize: data.avatarSize ?? 60,
        avatarShape: data.avatarShape ?? 'circle',
        showActiveDays: data.showActiveDays !== false,
        ...(data.formatTime ? { formatTime: data.formatTime } : {}),
        ...(data.meKey ? { meKey: data.meKey } : {}),
    };
    const rows = data.rows
        .map((row, index) => rowOf(row, {
        ...options,
        last: Boolean(data.me) && index === data.rows.length - 1,
    }))
        .join('');
    const meRow = data.me
        ? `<div style="margin-top:16px;padding-top:16px;border-top:1px dashed ${T.stroke}">${rowOf(data.me, { ...options, last: true })}</div>`
        : '';
    const middle = data.emptyNote
        ? section({ body: emptyState({ title: data.emptyNote, hint: '配置的起点还没到，不是统计坏了' }) })
        : section({
            title: data.sectionTitle ?? '发言排行',
            body: (rows || `<div style="padding:28px 0;text-align:center;font-size:14px;color:${T.mute}">该范围内没有可统计的发言</div>`) + meRow,
        });
    return html `<main data-xmg-template="bot.message.rank" style="${pageShell()}">
  <div style="${cardShell()}">
    ${header({ eyebrow: 'Message Stats', title: data.title, sub: data.subtitle, titleSize: 26 })}
    ${statInline(data.metrics)}
    ${middle}
    ${footNote(data.rangeNote)}
  </div>
</main>`;
}

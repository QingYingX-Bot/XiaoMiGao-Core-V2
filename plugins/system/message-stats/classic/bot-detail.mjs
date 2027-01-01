// XiaoMiGao · templates/message-stats/bot-detail.ts
import { escapeHtml, html } from './templates.mjs';
import { cardShell, pageShell, T } from './tokens.mjs';
import { avatar, emptyState, footNote, formatCount, header, section, statRow, miniStats, lineChart } from './components.mjs';
const e = (v) => escapeHtml(v);
function cell(text, align, tone) {
    const style = tone === 'head'
        ? `font-size:16px;font-weight:600;color:${T.sub}`
        : tone === 'strong'
            ? `font-size:17px;font-weight:600;color:${T.ink}`
            : `font-size:17px;font-weight:500;color:${T.sub}`;
    return `<td style="padding:15px 12px;text-align:${align};${style};border-bottom:1px solid ${T.stroke};font-variant-numeric:tabular-nums;white-space:nowrap">${e(text)}</td>`;
}
function table(headers, rows) {
    const head = `<tr>${headers.map((h, i) => cell(h, i === 0 ? 'left' : 'right', 'head')).join('')}</tr>`;
    const body = rows
        .map(row => `<tr>${[cell(row.label, 'left', 'strong'), ...row.cells.map(c => cell(c, 'right', 'body'))].join('')}</tr>`)
        .join('');
    return `<table style="width:100%;border-collapse:collapse"><thead>${head}</thead><tbody>${body}</tbody></table>`;
}
function profile(data) {
    const name = data.displayName;
    const alias = data.card && data.card !== name ? `<span style="font-size:17px;font-weight:500;color:${T.sub}"> · ${e(data.card)}</span>` : '';
    const last = data.lastAtText ? `<div style="font-size:16px;color:${T.mute};margin-top:8px">最后发言 ${e(data.lastAtText)}</div>` : '';
    return `<div style="display:flex;align-items:center;gap:20px;padding:32px 40px 28px;border-bottom:1px solid ${T.stroke}">
    ${avatar({ url: data.avatarUrl, label: name, size: data.avatarSize ?? 60 })}
    <div style="min-width:0">
      <div style="font-size:27px;font-weight:700;letter-spacing:-.5px;color:${T.ink};line-height:1.3;word-break:break-word">${e(name)}${alias}</div>
      ${last}
    </div>
  </div>`;
}
export function botMessageDetail(data) {
    if (data.emptyNote) {
        return html `<main data-xmg-template="bot.message.detail" style="${pageShell()}">
  <div style="${cardShell()}">
    ${header({ eyebrow: 'Bot Message Stats', title: data.title, sub: data.subtitle })}
    ${section({ body: emptyState({ title: data.emptyNote, hint: '请核对统计范围和日期' }) })}
    ${footNote(data.rangeNote)}
  </div>
</main>`;
    }
    const periodTable = table(['维度', ...data.periods.map(period => period.label)], [
        { label: '消息数', cells: data.periods.map(period => formatCount(period.msgCount)) },
        { label: '字数', cells: data.periods.map(period => formatCount(period.wordCount)) },
    ]);
    const typeTable = data.typeRows.length
        ? table(['类型', ...data.periods.map(period => period.label)], data.typeRows.map(row => ({ label: row.label, cells: row.cells.map(value => formatCount(value)) })))
        : '';
    const body = [
        section({ title: '周期统计', body: periodTable }),
        data.hours ? section({ title: '发言时段', body: lineChart(data.hours, {
                labels: data.hours.map((_, h) => h + '时'), height: 210, formatValue: formatCount,
            }), borderTop: true }) : '',
        data.firstAtText ? section({ title: '首次发言', body: e(data.firstAtText), borderTop: true }) : '',
        data.groups?.length ? section({ title: '活跃群排行', body: miniStats(data.groups), borderTop: true }) : '',
        typeTable ? section({ title: '消息类型', body: typeTable, borderTop: true }) : '',
    ].join('');
    return html `<main data-xmg-template="bot.message.detail" style="${pageShell()}">
  <div style="${cardShell()}">
    ${header({ eyebrow: 'Bot Message Stats', title: data.title, sub: data.subtitle })}
    ${profile(data)}
    ${statRow(data.metrics)}
    ${body}
    ${footNote(data.rangeNote)}
  </div>
</main>`;
}

// XiaoMiGao · templates/message-stats/bot-card.ts
import { escapeHtml, html } from './templates.mjs';
import { cardShell, pageShell, rankColor, T } from './tokens.mjs';
import { emptyState, footNote, formatCount, header, lineChart, miniStats, progressRow, section, statRow } from './components.mjs';
const e = (v) => escapeHtml(v);
function bar(pct, height = 4) {
    const safe = Math.max(0, Math.min(100, Number(pct) || 0));
    return `<div style="height:${height}px;border-radius:${height / 2}px;background:rgba(15,23,42,.05);margin-top:5px;overflow:hidden">
      <div style="height:${height}px;border-radius:${height / 2}px;width:${safe}%;background:linear-gradient(90deg,var(--xmg-accent),var(--xmg-accent-soft))"></div>
    </div>`;
}
function pctText(pct) {
    const text = pct.toFixed(1);
    return `${text.endsWith('.0') ? text.slice(0, -2) : text}%`;
}
export function nonEmptyRows(rows) {
    return rows.filter(row => row.count > 0);
}
export function limitRows(rows, limit) {
    if (limit <= 0 || rows.length <= limit)
        return rows;
    const head = rows.slice(0, limit);
    const tail = rows.slice(limit);
    const count = tail.reduce((sum, row) => sum + row.count, 0);
    const pct = tail.reduce((sum, row) => sum + row.pct, 0);
    if (count <= 0)
        return head;
    const names = tail.map(row => row.label).join('/');
    return [...head, { label: `其他（${names}）`, count, pct }];
}
function distribution(rows, labelWidth = 0) {
    if (!rows.length) {
        return `<div style="padding:12px 0;font-size:17px;color:${T.mute}">暂无数据</div>`;
    }
    return rows
        .map(row => progressRow({
        label: row.label,
        pct: row.pct,
        value: `${formatCount(row.count)} · ${pctText(row.pct)}`,
        ...(labelWidth ? { labelWidth } : {}),
        valueWidth: 200,
    }))
        .join('');
}
function groupBar(row, index, max) {
    const pct = max > 0 ? Math.max(2, Math.min(100, (row.count / max) * 100)) : 0;
    return `<div style="position:relative;display:flex;align-items:center;gap:10px;padding:13px 16px;border-radius:10px;overflow:hidden;margin-bottom:8px">
      <div style="position:absolute;left:0;top:0;bottom:0;width:${pct}%;background:linear-gradient(90deg,var(--xmg-accent-soft),var(--xmg-accent));opacity:.16;border-radius:8px"></div>
      <div style="position:relative;width:30px;flex:none;text-align:right;font-size:17px;font-weight:700;color:${rankColor(index + 1)};font-variant-numeric:tabular-nums">${index + 1}</div>
      <div style="position:relative;flex:1;min-width:0;font-size:18px;font-weight:600;color:${T.ink};line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${e(row.label)}</div>
      <div style="position:relative;flex:none;font-size:17px;font-weight:700;color:${T.ink};font-variant-numeric:tabular-nums">${formatCount(row.count)}</div>
    </div>`;
}
function groupList(rows) {
    if (!rows.length) {
        return `<div style="padding:12px 0;font-size:17px;color:${T.mute}">暂无数据</div>`;
    }
    const max = rows.reduce((best, row) => Math.max(best, row.count), 1);
    return rows.map((row, index) => groupBar(row, index, max)).join('');
}
function trendBody(trend) {
    if (!trend.values.length) {
        return `<div style="padding:12px 0;font-size:17px;color:${T.mute}">暂无数据</div>`;
    }
    const chart = lineChart(trend.values, {
        labels: trend.labels,
        height: 250,
        formatValue: value => formatCount(value),
    });
    const note = trend.note ? `<div style="font-size:15px;color:${T.mute};margin-top:16px">${e(trend.note)}</div>` : '';
    return chart + note;
}
export function botMessageCard(data) {
    if (data.emptyNote) {
        return html `<main data-xmg-template="bot.message.card" style="${pageShell()}">
  <div style="${cardShell()}">
    ${header({ eyebrow: data.eyebrow ?? 'Bot Message Stats', title: data.title, sub: data.subtitle })}
    ${statRow(data.metrics)}
    ${section({ body: emptyState({ title: data.emptyNote, hint: data.emptyHint ?? '请核对统计范围和日期' }) })}
    ${data.privateStats ? section({ title: data.privateStats.title ?? '私聊消息', body: miniStats(data.privateStats.items), borderTop: true }) : ''}
    ${footNote(data.rangeNote)}
  </div>
</main>`;
    }
    const segments = limitRows(nonEmptyRows(data.segments ?? []), data.segmentLimit ?? 6);
    const platforms = nonEmptyRows(data.platforms ?? []);
    const blocks = [];
    for (const row of data.strips || [])
        blocks.push(section({ title: row.title, body: miniStats(row.items), borderTop: blocks.length > 0 }));
    if (data.privateStats)
        blocks.push(section({ title: data.privateStats.title ?? '私聊消息', body: miniStats(data.privateStats.items), borderTop: blocks.length > 0 }));
    if (data.trend)
        blocks.push(section({ title: data.trend.title ?? '活跃趋势', body: trendBody(data.trend), borderTop: blocks.length > 0 }));
    if (data.hourly)
        blocks.push(section({ title: data.hourly.title, body: trendBody(data.hourly), borderTop: true }));
    if (data.groups?.length) {
        blocks.push(section({ title: data.groupsTitle ?? '群排行', body: groupList(data.groups), borderTop: blocks.length > 0 }));
    }
    for (const list of data.lists || []) {
        if (list.rows?.length)
            blocks.push(section({ title: list.title, body: groupList(list.rows), borderTop: blocks.length > 0 }));
    }
    if (segments.length) {
        blocks.push(section({ title: data.segmentsTitle ?? '发言类型分布', body: distribution(segments, 260), borderTop: blocks.length > 0 }));
    }
    if (platforms.length > 1) {
        blocks.push(section({ title: data.platformsTitle ?? '平台分布', body: distribution(platforms), borderTop: blocks.length > 0 }));
    }
    return html `<main data-xmg-template="bot.message.card" style="${pageShell()}">
  <div style="${cardShell()}">
    ${header({ eyebrow: data.eyebrow ?? 'Bot Message Stats', title: data.title, sub: data.subtitle })}
    ${statRow(data.metrics)}
    ${blocks.join('')}
    ${footNote(data.rangeNote)}
  </div>
</main>`;
}

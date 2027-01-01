/**
 * 状态 / 命令统计 / 渲染统计共用的扁平报表布局。
 *
 * 参考椰奶状态页的信息层级（概览 → 指标 → 明细 → 页脚），
 * 不使用卡片容器、阴影或背景图，只用细分隔线和排版建立层次。
 */
import { migaoFooter } from 'migao';
import { escapeHtml } from './message-stats/classic/templates.mjs';
import { lineChart } from './message-stats/classic/components.mjs';
const e = (v) => escapeHtml(v);
export const C = {
    ink: '#0F172A',
    sub: '#64748B',
    mute: '#94A3B8',
    accent: '#4F46E5',
    accentSoft: '#818CF8',
    stroke: 'rgba(15,23,42,.08)',
    faint: 'rgba(15,23,42,.05)',
};
export const fmtCount = (v) => Number(v ?? 0).toLocaleString('zh-CN');
export const fmtPct = (v) => `${Math.max(0, Math.min(100, Number(v) || 0)).toFixed(1)}%`;
export function reportPage(inner, { template = 'bot.stats.report', width = 860 } = {}) {
    return `<main data-xmg-template="${template}" style="width:${width}px;margin:0;padding:36px 40px 32px;box-sizing:border-box;background:linear-gradient(160deg,#FAFBFC 0%,#F1F5F9 55%,#EEF2FF 100%);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif;color:${C.ink}">${inner}</main>`;
}
export function reportHeader({ eyebrow = '', title = '', subtitle = '', badges = [] } = {}) {
    return `<header style="display:flex;align-items:flex-start;justify-content:space-between;gap:20px;padding-bottom:20px">
    <div style="min-width:0">
      <div style="display:flex;align-items:center;gap:8px;font-size:12px;font-weight:800;color:${C.accent};letter-spacing:1.1px;text-transform:uppercase"><span style="width:7px;height:7px;border-radius:50%;background:${C.accent};display:inline-block"></span>${e(eyebrow)}</div>
      <div style="font-size:34px;font-weight:800;letter-spacing:-.6px;line-height:1.25;margin-top:6px">${e(title)}</div>
      ${subtitle ? `<div style="font-size:15px;color:${C.sub};margin-top:8px;line-height:1.5">${e(subtitle)}</div>` : ''}
    </div>
    ${badges.length ? `<div style="display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;max-width:360px">${badges.map((badge) => `<span style="font-size:12px;font-weight:700;color:#334155;padding:5px 10px;border-radius:999px;background:rgba(15,23,42,.055)">${e(badge)}</span>`).join('')}</div>` : ''}
  </header>`;
}
export function metricStrip(items) {
    if (!items?.length)
        return '';
    return `<div style="display:flex;border-top:1px solid ${C.stroke};border-bottom:1px solid ${C.stroke}">
    ${items.map((item, index) => `<div style="flex:1;min-width:0;padding:20px 10px;text-align:center;${index ? `border-left:1px solid ${C.stroke}` : ''}">
      <div style="font-size:32px;font-weight:800;letter-spacing:-.8px;color:${C.accent};font-variant-numeric:tabular-nums;line-height:1.2;word-break:break-word">${e(item.value)}</div>
      <div style="font-size:14px;font-weight:600;color:${C.sub};margin-top:8px">${e(item.label)}</div>
    </div>`).join('')}
  </div>`;
}
export function reportSection({ title = '', note = '', body = '', padding = '24px 0' } = {}) {
    return `<section style="border-top:1px solid ${C.stroke};padding:${padding}">
    ${title || note ? `<div style="display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin-bottom:16px">
      ${title ? `<div style="font-size:19px;font-weight:800;letter-spacing:-.2px;color:${C.ink}">${e(title)}</div>` : ''}
      ${note ? `<div style="font-size:12px;color:${C.mute}">${e(note)}</div>` : ''}
    </div>` : ''}
    ${body}
  </section>`;
}
export function ringGauge({ label, value, detail, color = C.accent }) {
    const pct = Math.max(0, Math.min(100, Number(value) || 0));
    const radius = 48;
    const circumference = 2 * Math.PI * radius;
    const offset = circumference * (1 - pct / 100);
    return `<div style="flex:1;min-width:0;text-align:center;padding:4px 12px">
    <div style="position:relative;width:116px;height:116px;margin:0 auto">
      <svg viewBox="0 0 120 120" width="116" height="116" style="transform:rotate(-90deg);display:block">
        <circle cx="60" cy="60" r="${radius}" fill="none" stroke="${C.faint}" stroke-width="10" />
        <circle cx="60" cy="60" r="${radius}" fill="none" stroke="${color}" stroke-width="10" stroke-linecap="round" stroke-dasharray="${circumference.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}" />
      </svg>
      <div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:22px;font-weight:800;color:${C.ink};font-variant-numeric:tabular-nums">${fmtPct(pct)}</div>
    </div>
    <div style="font-size:16px;font-weight:800;margin-top:10px;color:${C.ink}">${e(label)}</div>
    <div style="font-size:12px;color:${C.sub};line-height:1.6;margin-top:5px;word-break:break-word">${e(detail)}</div>
  </div>`;
}
export function progressRow({ label, pct, value, color = C.accent, labelWidth = 150, valueWidth = 160 }) {
    const safe = Math.max(0, Math.min(100, Number(pct) || 0));
    return `<div style="display:flex;align-items:center;gap:14px;padding:7px 0">
    <div style="width:${labelWidth}px;flex:none;font-size:14px;font-weight:600;color:${C.ink};overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${e(label)}</div>
    <div style="flex:1;min-width:0;height:7px;border-radius:4px;background:${C.faint};overflow:hidden"><div style="height:7px;width:${safe}%;border-radius:4px;background:${color}"></div></div>
    <div style="width:${valueWidth}px;flex:none;text-align:right;font-size:14px;font-weight:700;color:${C.ink};font-variant-numeric:tabular-nums">${e(value)}</div>
  </div>`;
}
export function rankingRows(rows) {
    if (!rows?.length)
        return `<div style="padding:14px 0;font-size:14px;color:${C.mute}">暂无数据</div>`;
    const max = rows.reduce((best, row) => Math.max(best, Number(row.count) || 0), 1);
    const medals = ['#B45309', '#64748B', '#92400E'];
    return rows.map((row, index) => {
        const pct = Math.max(2, Math.min(100, ((Number(row.count) || 0) / max) * 100));
        const color = index < 3 ? medals[index] : C.mute;
        return `<div style="padding:9px 0 10px">
      <div style="display:flex;align-items:baseline;gap:12px">
        <div style="width:24px;flex:none;text-align:right;font-size:15px;font-weight:800;color:${color};font-variant-numeric:tabular-nums">${index + 1}</div>
        <div style="flex:1;min-width:0">
          <div style="display:flex;align-items:baseline;gap:10px">
            <div style="flex:1;min-width:0;font-size:16px;font-weight:700;color:${C.ink};overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${e(row.label)}</div>
            ${row.sub ? `<div style="flex:none;font-size:12px;color:${C.mute};max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${e(row.sub)}</div>` : ''}
            <div style="flex:none;font-size:15px;font-weight:800;color:${C.ink};font-variant-numeric:tabular-nums">${e(row.value ?? fmtCount(row.count))}</div>
          </div>
          <div style="height:5px;border-radius:3px;background:${C.faint};margin-top:6px;overflow:hidden"><div style="height:5px;width:${pct}%;border-radius:3px;background:linear-gradient(90deg,${C.accent},${C.accentSoft})"></div></div>
        </div>
      </div>
    </div>`;
    }).join('');
}
export function trendBlock(trend) {
    if (!trend?.values?.length)
        return `<div style="padding:14px 0;font-size:14px;color:${C.mute}">暂无数据</div>`;
    const chart = lineChart(trend.values, {
        labels: trend.labels,
        height: 230,
        formatValue: trend.formatValue ?? ((value) => fmtCount(value)),
    });
    const note = trend.note ? `<div style="font-size:13px;color:${C.mute};margin-top:10px">${e(trend.note)}</div>` : '';
    return chart + note;
}
export function emptyBlock(title, hint = '') {
    return `<div style="padding:36px 0;text-align:center">
    <div style="font-size:17px;font-weight:700;color:${C.ink};line-height:1.6">${e(title)}</div>
    ${hint ? `<div style="font-size:13px;color:${C.mute};margin-top:8px;line-height:1.6">${e(hint)}</div>` : ''}
  </div>`;
}
export function reportFooter(left, right = migaoFooter(), { divider = true } = {}) {
    return `<footer style="display:flex;justify-content:space-between;gap:16px;${divider ? `border-top:1px solid ${C.stroke};` : ''}padding-top:18px;font-size:12px;color:${C.mute};line-height:1.6">
    <div style="min-width:0;flex:1">${e(left)}</div>
    <div style="flex:none">${e(right)}</div>
  </footer>`;
}

// XiaoMiGao · templates/_shared/components.ts
import { escapeHtml } from './templates.mjs';
import { T, rankColor } from './tokens.mjs';
const e = (v) => escapeHtml(v);
export function formatCount(value) {
    return Number(value ?? 0).toLocaleString('en-US');
}
export function formatShare(value) {
    const percent = Number(value ?? 0) * 100;
    return `${percent >= 10 ? percent.toFixed(0) : percent.toFixed(1)}%`;
}
export function dot(color = 'var(--xmg-accent)', size = 8) {
    return `<div style="width:${size}px;height:${size}px;border-radius:50%;background:${color}"></div>`;
}
export function eyebrow(text) {
    return `<div style="font-size:15px;font-weight:600;color:${T.sub};letter-spacing:.9px;text-transform:uppercase">${e(text)}</div>`;
}
export function num(text) {
    return `<span style="font-variant-numeric:tabular-nums">${e(text)}</span>`;
}
export function chip(text, tone = 'sub') {
    const fg = { ink: T.ink, sub: T.sub, accent: 'var(--xmg-accent)' }[tone];
    return `<div style="display:inline-flex;align-items:center;padding:4px 11px;border-radius:${T.r.sm};background:rgba(15,23,42,.04);color:${fg};font-size:14px;font-weight:600">${e(text)}</div>`;
}
export function header(props) {
    return `<div style="padding:40px 40px 32px;border-bottom:1px solid ${T.stroke}">
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px">
        ${dot('var(--xmg-accent)')}
        <div style="font-size:15px;font-weight:600;color:${T.sub};letter-spacing:.9px;text-transform:uppercase">${e(props.eyebrow)}</div>
      </div>
      <div style="font-size:${props.titleSize ?? 36}px;font-weight:700;letter-spacing:-.5px;line-height:1.35;color:${T.ink};overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical">${e(props.title)}</div>
      ${props.sub ? `<div style="font-size:18px;color:${T.sub};margin-top:10px;font-weight:500">${e(props.sub)}</div>` : ''}
    </div>`;
}
export function section(props) {
    const padding = props.padding ?? '36px 40px 40px';
    const border = props.borderTop ? `border-top:1px solid ${T.stroke};` : '';
    const title = props.title
        ? `<div style="font-size:20px;font-weight:700;letter-spacing:-.2px;margin-bottom:24px;color:${T.ink}">${e(props.title)}</div>`
        : '';
    return `<div style="${border}padding:${padding}">${title}${props.body}</div>`;
}
export function divider() {
    return `<div style="border-top:1px solid ${T.stroke}"></div>`;
}
export function footNote(text) {
    return `<div style="padding:22px 40px 28px;border-top:1px solid ${T.stroke};font-size:15px;color:${T.mute};line-height:1.6">${e(text)}</div>`;
}
export function statRow(items) {
    if (!items.length)
        return '';
    return `<div style="display:flex;border-bottom:1px solid ${T.stroke}">
      ${items.map((m, i) => `<div style="flex:1;padding:32px 24px;text-align:center;${i ? `border-left:1px solid ${T.stroke}` : ''}">
        <div style="font-size:42px;font-weight:700;letter-spacing:-.8px;color:var(--xmg-accent);font-variant-numeric:tabular-nums">${e(m.value)}</div>
        <div style="font-size:16px;font-weight:600;color:${T.sub};margin-top:10px;letter-spacing:.4px">${e(m.label)}</div>
      </div>`).join('')}
    </div>`;
}
export function miniStats(items) {
    if (!items?.length)
        return '';
    return `<div style="display:flex;gap:14px;flex-wrap:wrap">
      ${items.map(m => `<div style="flex:1 1 150px;min-width:150px;padding:18px 14px;border-radius:12px;background:rgba(15,23,42,.03);text-align:center">
        <div style="font-size:24px;font-weight:700;color:${T.ink};font-variant-numeric:tabular-nums;line-height:1.25">${e(m.value)}</div>
        <div style="font-size:13px;font-weight:600;color:${T.sub};margin-top:6px;letter-spacing:.2px">${e(m.label)}</div>
      </div>`).join('')}
    </div>`;
}
export function statInline(items) {
    if (!items.length)
        return '';
    const sep = `<span style="color:${T.mute}"> · </span>`;
    return `<div style="padding:18px 40px;border-bottom:1px solid ${T.stroke};font-size:15px;color:${T.sub};line-height:1.75">
      ${items.map(m => `${e(m.label)} <span style="color:${T.ink};font-weight:600;font-variant-numeric:tabular-nums">${e(m.value)}</span>`).join(sep)}
    </div>`;
}
export function statCard(props) {
    return `<div style="flex:1;padding:20px;border-radius:${T.r.md};background:rgba(15,23,42,.03);text-align:center">
      <div style="font-size:34px;font-weight:700;letter-spacing:-.8px;color:${T.ink};font-variant-numeric:tabular-nums">${e(props.value)}</div>
      <div style="font-size:12px;font-weight:600;color:${T.sub};margin-top:6px">${e(props.label)}</div>
      ${props.delta ? `<div style="font-size:12px;color:${T.mute};margin-top:4px">${e(props.delta)}</div>` : ''}
    </div>`;
}
export function bar(pct, opts: any = {}) {
    const h = opts.h ?? 12;
    const w = opts.width ?? '100%';
    const safe = Math.max(0, Math.min(100, Number(pct) || 0));
    return `<div style="width:${w};background:rgba(15,23,42,.05);border-radius:${T.r.sm};height:${h}px;overflow:hidden">
      <div style="background:linear-gradient(90deg,var(--xmg-accent),var(--xmg-accent-soft));height:${h}px;width:${safe}%;border-radius:${T.r.sm}"></div>
    </div>`;
}
export function progressRow(props) {
    const w = props.labelWidth ?? 76;
    const vw = props.valueWidth ?? 118;
    return `<div style="display:flex;align-items:flex-start;gap:16px;margin-bottom:20px">
      <div style="width:${w}px;flex:none;font-size:17px;font-weight:500;color:${T.sub};line-height:1.5;word-break:break-word">${e(props.label)}</div>
      <div style="flex:1;min-width:0;margin-top:5px">${bar(props.pct)}</div>
      <div style="width:${vw}px;flex:none;text-align:right;font-size:17px;font-weight:600;font-variant-numeric:tabular-nums;line-height:1.5">${e(props.value)}</div>
    </div>`;
}
export function ring(props) {
    const size = props.size ?? 96;
    const th = props.thickness ?? 10;
    const safe = Math.max(0, Math.min(100, Number(props.pct) || 0));
    return `<div style="width:${size}px;height:${size}px;border-radius:50%;background:conic-gradient(var(--xmg-accent) ${safe}%,rgba(15,23,42,.06) ${safe}% 100%);display:flex;align-items:center;justify-content:center">
      <div style="width:${size - th * 2}px;height:${size - th * 2}px;border-radius:50%;background:#fff;display:flex;align-items:center;justify-content:center;font-size:${Math.round(size / 4)}px;font-weight:700;color:${T.ink};font-variant-numeric:tabular-nums">${e(props.label ?? `${safe}%`)}</div>
    </div>`;
}
export function lineChart(values, opts: any = {}) {
    if (!values.length)
        return '';
    const W = 856;
    const H = opts.height ?? 200;
    const n = values.length;
    const dense = n > 10;
    const padTop = opts.formatValue && !dense ? 36 : 16;
    const padBottom = opts.labels?.length ? 34 : 12;
    const padX = 40;
    const plotH = H - padTop - padBottom;
    const max = values.reduce((best, value) => Math.max(best, Number(value) || 0), 0);
    const scale = max > 0 ? max : 1;
    const stepX = n > 1 ? (W - padX * 2) / (n - 1) : 0;
    const px = (index) => padX + index * stepX;
    const py = (value) => padTop + (1 - Math.max(0, value) / scale) * plotH;
    const base = padTop + plotH;
    const points = values.map((value, index) => `${px(index).toFixed(1)},${py(value).toFixed(1)}`).join(' ');
    const area = `${px(0).toFixed(1)},${base.toFixed(1)} ${points} ${px(n - 1).toFixed(1)},${base.toFixed(1)}`;
    const dots = dense
        ? ''
        : values.map((value, index) => `<circle cx="${px(index).toFixed(1)}" cy="${py(value).toFixed(1)}" r="6" fill="${T.surface}" stroke="var(--xmg-accent)" stroke-width="3" />`).join('');
    const valueLabels = opts.formatValue && !dense
        ? values.map((value, index) => `<text x="${px(index).toFixed(1)}" y="${(py(value) - 16).toFixed(1)}" text-anchor="middle" font-size="16" font-weight="600" fill="${T.sub}">${e(opts.formatValue(value))}</text>`).join('')
        : '';
    const stride = Math.ceil(n / 9);
    const xLabels = opts.labels?.length
        ? opts.labels.map((label, index) => dense && index % stride ? '' : `<text x="${px(index).toFixed(1)}" y="${(H - 8).toFixed(1)}" text-anchor="middle" font-size="15" fill="${T.mute}">${e(label)}</text>`).join('')
        : '';
    return `<svg viewBox="0 0 ${W} ${H}" width="100%" style="display:block" role="img" aria-label="趋势">
      <defs><linearGradient id="xmg-trend-fill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--xmg-accent)" stop-opacity="0.22" />
        <stop offset="100%" stop-color="var(--xmg-accent)" stop-opacity="0" />
      </linearGradient></defs>
      <polygon points="${area}" fill="url(#xmg-trend-fill)" />
      <line x1="${padX}" y1="${base.toFixed(1)}" x2="${W - padX}" y2="${base.toFixed(1)}" stroke="${T.stroke}" stroke-width="1.5" />
      <polyline points="${points}" fill="none" stroke="var(--xmg-accent)" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round" />
      ${dots}${valueLabels}${xLabels}
    </svg>`;
}
export function list(rows) {
    return rows.join('');
}
function firstVisibleChar(label) {
    const chars = Array.from(String(label ?? '').trim());
    return chars[0] ?? '?';
}
export function avatar(props) {
    const size = props.size ?? 60;
    const radius = props.shape === 'square' ? T.r.md : '50%';
    const initial = firstVisibleChar(props.label);
    const img = props.url
        ? `<img src="${e(props.url)}" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:${radius}">`
        : '';
    return `<div style="position:relative;width:${size}px;height:${size}px;flex:none;border-radius:${radius};background:rgba(15,23,42,.06);overflow:hidden;display:flex;align-items:center;justify-content:center">
      <div style="font-size:${Math.max(11, Math.round(size * 0.42))}px;font-weight:700;color:${T.sub};line-height:1">${e(initial)}</div>
      ${img}
    </div>`;
}
export function rankBadge(index) {
    const medal = T.medals[index];
    const bg = index < 3 ? `${medal}14` : 'rgba(15,23,42,.04)';
    const fg = index < 3 ? medal : T.mute;
    return `<div style="width:38px;height:38px;border-radius:${T.r.sm};background:${bg};color:${fg};display:flex;align-items:center;justify-content:center;font-size:17px;font-weight:700;flex-shrink:0">${index + 1}</div>`;
}
export function rankRow(props) {
    const accent = rankColor(props.rank);
    const border = props.last ? 'none' : `1px solid ${T.stroke}`;
    const avatarSize = props.avatar?.size ?? 60;
    const badgeSize = Math.round(avatarSize * 0.40);
    const badgeBg = props.rank <= 3 ? T.medals[props.rank - 1] : 'rgba(15,23,42,.62)';
    const badge = `<div style="position:absolute;left:-4px;top:-4px;box-sizing:border-box;min-width:${badgeSize}px;height:${badgeSize}px;padding:0 4px;border-radius:999px;background:${badgeBg};color:#FFFFFF;font-size:${Math.round(avatarSize * 0.20)}px;font-weight:700;line-height:${badgeSize - 4}px;text-align:center;font-variant-numeric:tabular-nums;border:2px solid ${T.surface}">${e(String(props.rank))}</div>`;
    const slot = props.avatar
        ? `<div style="position:relative;flex:none;width:${avatarSize}px;height:${avatarSize}px">${avatar({ url: props.avatar.url, label: props.name, size: avatarSize, shape: props.avatar.shape })}${badge}</div>`
        : '';
    const rankCell = props.avatar
        ? ''
        : `<div style="width:40px;flex:none;text-align:right;font-size:22px;font-weight:700;color:${accent};font-variant-numeric:tabular-nums;line-height:1.4">${e(String(props.rank))}</div>`;
    const rowAlign = props.avatar ? 'center' : 'flex-start';
    const valueCell = `<div style="flex:none;text-align:right;font-size:21px;font-weight:600;color:${T.ink};font-variant-numeric:tabular-nums;line-height:1.4">${e(props.value)}${props.extra ? `<span style="color:${T.mute};font-weight:500"> · ${e(props.extra)}</span>` : ''}</div>`;
    return `<div style="display:flex;align-items:${rowAlign};gap:14px;padding:14px 0;border-bottom:${border}">
    ${rankCell}
    ${slot}
    <div style="flex:1;min-width:0">
      <div style="display:flex;align-items:baseline;gap:14px">
        <div style="flex:1;min-width:0;font-size:22px;font-weight:600;color:${T.ink};line-height:1.4;word-break:break-word">${e(props.name)}</div>
        ${props.note !== undefined ? `<div style="flex:none;font-size:16px;color:${T.mute};line-height:1.4">${e(props.note)}</div>` : ''}
        ${valueCell}
      </div>
      ${props.sub ? `<div style="font-size:16px;color:${T.mute};line-height:1.5;margin-top:5px">${e(props.sub)}</div>` : ''}
    </div>
  </div>`;
}
export function listRow(props) {
    const border = props.last ? 'none' : `1px solid ${T.stroke}`;
    return `<div style="display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:20px 0;border-bottom:${border}">
      <div style="min-width:0">
        <div style="font-size:19px;font-weight:600;color:${T.ink};line-height:1.5;word-break:break-word">${e(props.title)}</div>
        ${props.sub ? `<div style="font-size:15px;color:${T.mute};margin-top:5px;line-height:1.5">${e(props.sub)}</div>` : ''}
      </div>
      ${props.value !== undefined ? `<div style="flex:none;font-size:19px;font-weight:600;color:${T.ink};font-variant-numeric:tabular-nums;line-height:1.5">${e(props.value)}</div>` : ''}
    </div>`;
}
export function legend(items) {
    return `<div style="display:flex;flex-wrap:wrap;gap:16px">
      ${items.map(item => `<div style="display:flex;align-items:center;gap:6px">
        ${dot(item.color, 7)}
        <div style="font-size:15px;color:${T.sub}">${e(item.label)}</div>
      </div>`).join('')}
    </div>`;
}
export function emptyState(props) {
    return `<div style="padding:44px 0;text-align:center">
      <div style="font-size:20px;font-weight:600;color:${T.ink};line-height:1.6">${e(props.title)}</div>
      ${props.hint ? `<div style="font-size:16px;color:${T.mute};margin-top:12px">${e(props.hint)}</div>` : ''}
    </div>`;
}
export function errorState(props) {
    return `<div style="padding:44px 0;text-align:center">
      <div style="font-size:20px;font-weight:600;color:#B91C1C;line-height:1.6">${e(props.title)}</div>
      ${props.hint ? `<div style="font-size:16px;color:${T.mute};margin-top:12px">${e(props.hint)}</div>` : ''}
    </div>`;
}
export function loadingState(title = '统计中…') {
    return `<div style="padding:44px 0;text-align:center">
      <div style="font-size:15px;font-weight:600;color:${T.sub};line-height:1.6">${e(title)}</div>
      <div style="font-size:12.5px;color:${T.mute};margin-top:8px">数据还在汇总，稍后再试</div>
    </div>`;
}

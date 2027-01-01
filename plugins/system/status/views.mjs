import { C, reportPage, reportHeader, ringGauge, reportFooter } from '../stats-layout.mjs';
import { esc, num, hasNum, fmtCount, fmtPct, fmtBytes, fmtSpeed, fmtMs, fmtDuration, fmtDurationShort, fmtClock, fmtDateTime, fmtHour, fmtTemp, fmtGHz, memoryUsed, memoryPercent, displayAdapterName } from './format.mjs';
import { overallStatus } from './health.mjs';
import { formatStatsTime } from '../stats-time.mjs';
const COLORS = { cpu: '#4F46E5', mem: '#F59E0B', swap: '#7C3AED', rx: '#0EA5E9', tx: '#10B981', cmd: '#EC4899', disk: '#0284C7' };
const STATUS_WIDTH = 1120;
const CONTENT_WIDTH = STATUS_WIDTH - 80;
const PANEL_WIDTH = CONTENT_WIDTH - 32;
const HALF_WIDTH = Math.floor((CONTENT_WIDTH - 28) / 2);
const HALF_PANEL_WIDTH = HALF_WIDTH - 32;
const COMPACT_WIDTH = 1000;
function reportSection({ title, note, body, padding = '14px 16px' }) {
    return `<section style="margin-top:12px;padding:${padding};background:rgba(255,255,255,.62);border:1px solid ${C.stroke};border-radius:12px">
    ${title || note ? `<div style="display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin-bottom:12px">
      ${title ? `<div style="font-size:17px;font-weight:800;letter-spacing:-.2px;color:${C.ink}">${esc(title)}</div>` : ''}
      ${note ? `<div style="font-size:11px;color:${C.mute}">${esc(note)}</div>` : ''}
    </div>` : ''}
    ${body}
  </section>`;
}
function metricStrip(items) {
    if (!items?.length)
        return '';
    return `<div style="display:flex;border-top:1px solid ${C.stroke};border-bottom:1px solid ${C.stroke}">
    ${items.map((item, index) => `<div style="flex:1;min-width:0;padding:14px 8px;text-align:center;${index ? `border-left:1px solid ${C.stroke}` : ''}">
      <div style="font-size:26px;font-weight:800;letter-spacing:-.5px;color:${C.accent};font-variant-numeric:tabular-nums;line-height:1.2;word-break:break-word">${esc(item.value)}</div>
      <div style="font-size:12px;font-weight:600;color:${C.sub};margin-top:6px">${esc(item.label)}</div>
    </div>`).join('')}
  </div>`;
}
function columns(...sections) {
    return `<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;align-items:start">${sections.join('')}</div>`;
}
function columnsFill(...sections) {
    return `<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;align-items:stretch">${sections.join('')}</div>`;
}
function stateColor(state) {
    if (state === '在线')
        return '#16A34A';
    if (state === '在线（未验证）')
        return '#65A30D';
    if (state === '连接中')
        return '#D97706';
    if (state === '连接异常')
        return '#DC2626';
    return '#64748B';
}
function pill(text, color = C.sub, bg = 'rgba(15,23,42,.05)') {
    return `<span style="display:inline-block;font-size:12px;font-weight:700;color:${color};background:${bg};border-radius:999px;padding:4px 9px;line-height:1.2">${esc(text)}</span>`;
}
function kv(label, value, { strong = false, color = C.ink, last = false } = {}) {
    return `<div style="display:flex;align-items:baseline;justify-content:space-between;gap:12px;padding:7px 0;${last ? '' : `border-bottom:1px solid ${C.faint};`}font-size:13px;line-height:1.5">
    <div style="color:${C.sub};flex:none">${esc(label)}</div>
    <div style="color:${color};font-weight:${strong ? 800 : 600};text-align:right;word-break:break-word;font-variant-numeric:tabular-nums">${esc(value)}</div>
  </div>`;
}
function kvGrid(items) {
    return `<div style="display:grid;grid-template-columns:1fr 1fr;column-gap:18px">${items.map(([label, value], i) => kv(label, value, { last: i >= items.length - 2 })).join('')}</div>`;
}
function miniMetric(label, value, { sub = '', color = C.ink } = {}) {
    return `<div style="min-width:0;padding:9px 10px;background:rgba(15,23,42,.025);border-radius:7px">
    <div style="font-size:11px;color:${C.sub};font-weight:600;line-height:1.4">${esc(label)}</div>
    <div style="font-size:18px;font-weight:800;color:${color};font-variant-numeric:tabular-nums;line-height:1.35;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(value)}</div>
    ${sub ? `<div style="font-size:10px;color:${C.mute};line-height:1.4;margin-top:2px">${esc(sub)}</div>` : ''}
  </div>`;
}
function bar(pct, color = C.accent, height = 7) {
    const safe = Math.max(0, Math.min(100, num(pct)));
    return `<div style="height:${height}px;border-radius:${height}px;background:${C.faint};overflow:hidden"><div style="height:${height}px;width:${safe}%;border-radius:${height}px;background:${color}"></div></div>`;
}
function chart(series, labels, { height = 130, formatValue = (v) => fmtCount(v), aria = '趋势', width = PANEL_WIDTH } = {}) {
    const active = (series || []).filter((s) => Array.isArray(s.values) && s.values.length);
    if (!active.length)
        return `<div style="padding:12px 0;font-size:13px;color:${C.mute}">暂无趋势数据</div>`;
    const W = width, padL = 42, padR = 12, padT = 14, padB = 24;
    const plotW = W - padL - padR, plotH = height - padT - padB;
    const n = Math.max(...active.map((s) => s.values.length));
    const max = Math.max(1, ...active.flatMap((s) => s.values.map((v) => num(v))));
    const x = (i) => padL + (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW);
    const y = (v) => padT + (1 - Math.max(0, num(v)) / max) * plotH;
    const grid = [0, 0.5, 1].map((f) => `<line x1="${padL}" x2="${W - padR}" y1="${(padT + f * plotH).toFixed(1)}" y2="${(padT + f * plotH).toFixed(1)}" stroke="${C.faint}" stroke-width="1"/><text x="${padL - 6}" y="${(padT + f * plotH + 4).toFixed(1)}" text-anchor="end" font-size="10" fill="${C.mute}">${esc(formatValue(max * (1 - f)))}</text>`).join('');
    const lines = active.map((s) => {
        const vals = s.values;
        const points = vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
        const dots = n <= 12 ? vals.map((v, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="3" fill="${s.color || C.accent}"/>`).join('') : '';
        return `<polyline points="${points}" fill="none" stroke="${s.color || C.accent}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>${dots}`;
    }).join('');
    const stride = Math.max(1, Math.ceil(n / 7));
    const xLabels = (labels || []).map((label, i) => (i % stride === 0 || i === n - 1) && label != null
        ? `<text x="${x(i).toFixed(1)}" y="${height - 6}" text-anchor="middle" font-size="10" fill="${C.mute}">${esc(label)}</text>` : '').join('');
    const legend = active.map((s) => `<span style="display:inline-flex;align-items:center;gap:5px;font-size:11px;color:${C.sub};margin-right:12px"><span style="width:8px;height:8px;border-radius:50%;background:${s.color || C.accent};display:inline-block"></span>${esc(s.name)}</span>`).join('');
    return `<div style="margin-top:8px"><div style="display:flex;flex-wrap:wrap;gap:2px 0;margin-bottom:4px">${legend}</div><svg viewBox="0 0 ${W} ${height}" width="100%" style="display:block" role="img" aria-label="${esc(aria)}">${grid}${lines}${xLabels}</svg></div>`;
}
function visibleAccounts(s) {
    return (s.accounts || []).filter((a) => !['stdin', 'mock'].includes(String(a.id)));
}
function frameworkProcesses(s) {
    const value = s?.processes?.framework;
    const list = Array.isArray(value?.list) ? value.list : Array.isArray(value) ? value : [];
    return list;
}
function processStateColor(state) {
    if (state === '运行中')
        return '#15803D';
    if (state === '未运行')
        return '#DC2626';
    return '#B45309';
}
function processCard(p) {
    const color = processStateColor(p.state);
    const state = p.state || '—';
    const sub = [
        hasNum(p.cpuPercent) ? `CPU ${fmtPct(p.cpuPercent)}` : '',
        hasNum(p.uptime) ? fmtDurationShort(p.uptime) : '',
    ].filter(Boolean).join(' · ');
    return `<div style="min-width:0;padding:10px;background:rgba(15,23,42,.025);border-radius:8px">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
      <div style="font-size:13px;font-weight:800;color:${C.ink};overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(p.label || p.name || p.id)}</div>
      <span style="font-size:11px;font-weight:800;color:${color};flex:none">${esc(state)}</span>
    </div>
    <div style="font-size:11px;color:${C.mute};margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(p.name || '')}${p.pid ? ` · PID ${p.pid}` : ''}</div>
    <div style="font-size:19px;font-weight:800;color:${C.ink};margin-top:6px;font-variant-numeric:tabular-nums">${esc(fmtBytes(p.rss))}</div>
    <div style="font-size:11px;color:${C.sub};margin-top:2px">${esc(sub || '—')}</div>
  </div>`;
}
function accountLabelOf(a) {
    if (a.label)
        return a.label;
    const id = a.id || '';
    const name = a.nickname || a.name || '';
    if (name && name !== id)
        return `${name}(${id})`;
    return name || id || '未知账号';
}
function accountMetricCells(a, { withCumulative = false } = {}) {
    const p = a.currentPeriod || {};
    const total = a.totalPeriod || {};
    const fields = [
        ['今日接收', 'received'], ['今日发送', 'sent'], ['今日命令', 'commands'], ['今日渲染', 'renders'],
    ];
    return fields.map(([label, key]) => {
        const value = p[key];
        const totalValue = total[key];
        const showTotal = withCumulative && hasNum(totalValue) && (!hasNum(value) || Number(totalValue) !== Number(value));
        return miniMetric(label, hasNum(value) ? fmtCount(value) : '—', {
            sub: showTotal ? `累计 ${fmtCount(totalValue)}` : '',
        });
    }).join('');
}
function accountBlock(a, s) {
    const color = stateColor(a.state);
    const label = accountLabelOf(a);
    const initial = Array.from(String(a.name || a.id || '?').trim())[0] || '?';
    const avatar = a.avatar
        ? `<img src="${esc(a.avatar)}" alt="" style="width:46px;height:46px;border-radius:50%;object-fit:cover;flex:none">`
        : `<div style="width:46px;height:46px;border-radius:50%;background:rgba(79,70,229,.12);color:${C.accent};display:flex;align-items:center;justify-content:center;font-size:18px;font-weight:800;flex:none">${esc(initial)}</div>`;
    const contacts = a.contacts || {};
    const contactText = [
        contacts.friends != null ? `好友 ${fmtCount(contacts.friends)}` : '',
        contacts.groups != null ? `群 ${fmtCount(contacts.groups)}` : '',
        contacts.members != null ? `群成员 ${fmtCount(contacts.members)}` : '',
    ].filter(Boolean).join(' · ') || '联系人 —';
    const today = accountMetricCells(a, { withCumulative: true });
    const queue = a.queue ? ` · 队列 ${num(a.queue.queued)}/${num(a.queue.running)}` : '';
    return `<div style="padding:16px 0;border-top:1px solid ${C.stroke}">
    <div style="display:flex;align-items:center;gap:12px">
      ${avatar}
      <div style="flex:1;min-width:0">
        <div style="font-size:17px;font-weight:800;color:${C.ink};overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(label)}</div>
        <div style="font-size:12px;color:${C.sub};margin-top:4px">${esc(displayAdapterName(a.adapter))}${a.protocol ? ` · ${esc(a.protocol)}` : ''}${a.uptime ? ` · 运行 ${esc(fmtDurationShort(a.uptime))}` : ''}${esc(queue)}</div>
      </div>
      <div style="flex:none;text-align:right"><span style="font-size:12px;font-weight:800;color:${color}">● ${esc(a.state)}</span></div>
    </div>
    <div style="display:flex;gap:14px;margin-top:9px;font-size:12px;color:${C.sub};flex-wrap:wrap"><span>${esc(contactText)}</span></div>
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:10px">${today}</div>
  </div>`;
}
function sectionOverview(s, overall) {
    const alerts = s.alerts || [];
    const alertHtml = alerts.length
        ? `<div style="border-left:3px solid ${alerts[0].level === 'critical' ? '#DC2626' : '#D97706'};padding:10px 14px;background:${alerts[0].level === 'critical' ? 'rgba(220,38,38,.06)' : 'rgba(217,119,6,.06)'};margin-bottom:14px">
        ${alerts.slice(0, 6).map((a) => `<div style="display:flex;gap:10px;font-size:13px;line-height:1.7"><span style="color:${a.level === 'critical' ? '#DC2626' : '#B45309'};font-weight:800;flex:none">${a.level === 'critical' ? '严重' : '注意'}</span><span style="color:${C.ink};font-weight:700">${esc(a.title)}</span><span style="color:${C.sub}">${esc(a.detail)}</span></div>`).join('')}
        ${alerts.length > 6 ? `<div style="font-size:12px;color:${C.mute};margin-top:4px">另有 ${alerts.length - 6} 项提示</div>` : ''}
      </div>`
        : overall.level === 'ok'
            ? `<div style="border-left:3px solid #16A34A;padding:9px 14px;background:rgba(22,163,74,.06);margin-bottom:14px;font-size:13px;color:#15803D;font-weight:700">● 运行正常 · 当前未发现需要处理的异常</div>`
            : `<div style="border-left:3px solid ${C.mute};padding:9px 14px;background:rgba(100,116,139,.06);margin-bottom:14px;font-size:13px;color:${C.sub};font-weight:700">● ${esc(overall.label)}</div>`;
    const processes = frameworkProcesses(s);
    const runningProcesses = processes.filter((p) => p.state === '运行中').length;
    const metrics = [
        { label: '在线机器人', value: `${visibleAccounts(s).filter((a) => a.online).length} / ${visibleAccounts(s).length}` },
        ...(processes.length ? [{ label: '进程', value: `${runningProcesses} / ${processes.length}` }] : []),
        { label: '插件', value: fmtCount(s.framework?.plugins ?? s.runtime?.plugins ?? 0) },
        { label: '系统运行', value: fmtDurationShort(s.uptime?.system) },
        { label: '主进程运行', value: s.uptime?.processText || fmtDurationShort(s.uptime?.process) },
    ];
    return alertHtml + metricStrip(metrics) + `<div style="display:flex;justify-content:space-between;gap:12px;font-size:12px;color:${C.mute};padding-top:10px"><span>状态：${esc(overall.label)}</span><span>采样 ${esc(fmtClock(s.time))} · 每 5 秒更新</span></div>`;
}
function sectionAccounts(s) {
    const accounts = visibleAccounts(s);
    if (!accounts.length)
        return reportSection({ title: '机器人账号', note: '在线与归档账号', body: `<div style="font-size:13px;color:${C.mute};padding:8px 0">暂无机器人账号</div>` });
    const auxiliary = s.framework?.auxiliary || [];
    return reportSection({
        title: '机器人账号', note: `${accounts.filter((a) => a.online).length} 在线 / ${accounts.length} 个账号`,
        body: accounts.map((a) => accountBlock(a, s)).join('') +
            (auxiliary.length ? `<div style="font-size:12px;color:${C.mute};padding-top:10px;border-top:1px solid ${C.stroke}">辅助适配器：${esc(auxiliary.join(' · '))}</div>` : ''),
    });
}
function sectionFramework(s, { toHalf = false } = {}) {
    const m = s.messages;
    const fw = s.framework || {};
    const plugins = fw.plugins ?? s.runtime?.plugins ?? 0;
    const rules = fw.rules ?? s.runtime?.rules ?? 0;
    const tasks = fw.tasks ?? s.runtime?.tasks ?? 0;
    const adapters = fw.adapters ?? s.runtime?.adapters ?? [];
    if (!m?.available) {
        return reportSection({
            title: '框架运行统计', note: '全部机器人',
            body: `<div style="font-size:13px;color:${C.mute};line-height:1.7">${m?.waiting ? `统计尚未开始${m.startAt ? ' · ' + esc(formatStatsTime(m.startAt)) + ' 开始' : ''}` : '消息统计未开启或不可用'}</div>
        <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:12px">${miniMetric('插件', fmtCount(plugins))}${miniMetric('规则', fmtCount(rules))}${miniMetric('定时任务', fmtCount(tasks))}${miniMetric('适配器', fmtCount(adapters.length))}</div>`,
        });
    }
    const today = m.today || {}, yesterday = m.yesterday || {}, total = m.total || {};
    const metrics = [
        { label: '今日接收', value: fmtCount(today.received) }, { label: '今日发送', value: fmtCount(today.sent) },
        { label: '今日命令', value: fmtCount(today.commands) }, { label: '今日渲染', value: fmtCount(today.renders) },
    ];
    const trend = m.trend || [];
    const labels = trend.map((row) => (row.at ? fmtHour(row.at) : ''));
    const chartHtml = chart([
        { name: '接收', color: COLORS.rx, values: trend.map((r) => r.received) },
        { name: '发送', color: COLORS.tx, values: trend.map((r) => r.sent) },
        { name: '命令', color: COLORS.cmd, values: trend.map((r) => r.commands) },
    ], labels, { height: 130, aria: '最近 24 小时消息趋势', width: toHalf ? HALF_PANEL_WIDTH - 8 : PANEL_WIDTH });
    const summary = `昨日 收 ${fmtCount(yesterday.received)} · 发 ${fmtCount(yesterday.sent)} · 命令 ${fmtCount(yesterday.commands)} · 渲染 ${fmtCount(yesterday.renders)}　|　累计 收 ${fmtCount(total.received)} · 发 ${fmtCount(total.sent)} · 命令 ${fmtCount(total.commands)} · 渲染 ${fmtCount(total.renders)}`;
    return reportSection({
        title: '框架运行统计', note: '全部机器人 · 近 24 小时趋势',
        body: metricStrip(metrics) + `<div style="font-size:12px;color:${C.sub};padding-top:10px;line-height:1.7">${esc(summary)}</div>${chartHtml}
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:12px">${miniMetric('插件', fmtCount(plugins))}${miniMetric('规则', fmtCount(rules))}${miniMetric('定时任务', fmtCount(tasks))}${miniMetric('适配器', `${adapters.length} 个`)}</div>`,
    });
}
function sectionResources(s, { compact = false, toHalf = false } = {}) {
    const cpu = s.cpu || {}, mem = s.mem || {};
    const used = memoryUsed(mem);
    const memPct = memoryPercent(mem);
    const swapPct = mem.swapTotal ? (mem.swapUsed / mem.swapTotal) * 100 : 0;
    const tempColor = cpu.tempCrit && cpu.temp >= cpu.tempCrit ? '#DC2626' : cpu.temp >= 90 ? '#D97706' : C.ink;
    const cpuDetail = [cpu.brand, `${cpu.cores} 核${cpu.physicalCores ? ` / ${cpu.physicalCores} 物理核` : ''}`, cpu.currentSpeed ? fmtGHz(cpu.currentSpeed) : ''].filter(Boolean).join(' · ');
    const gauges = `<div style="display:flex;gap:12px">
    ${ringGauge({ label: 'CPU', value: cpu.load, detail: cpuDetail, color: COLORS.cpu })}
    ${ringGauge({ label: '内存 RAM', value: memPct, detail: `已用 ${fmtBytes(used)} / ${fmtBytes(mem.total)} · 可用 ${fmtBytes(mem.available)}`, color: COLORS.mem })}
    ${ringGauge({ label: '交换 SWAP', value: swapPct, detail: mem.swapTotal ? `已用 ${fmtBytes(mem.swapUsed)} / ${fmtBytes(mem.swapTotal)}` : '未启用', color: COLORS.swap })}
  </div>`;
    const loadAvg = (cpu.loadAvg || []).map((v) => Number(v).toFixed(2)).join(' / ');
    const detail = `<div style="display:flex;gap:16px;flex-wrap:wrap;font-size:12px;color:${C.sub};margin-top:12px;line-height:1.8">
    <span>负载 <b style="color:${C.ink}">${esc(loadAvg || '—')}</b></span>
    <span>用户 <b style="color:${C.ink}">${fmtPct(cpu.loadUser)}</b></span><span>系统 <b style="color:${C.ink}">${fmtPct(cpu.loadSystem)}</b></span><span>空闲 <b style="color:${C.ink}">${fmtPct(cpu.loadIdle)}</b></span>
    <span>温度 <b style="color:${tempColor}">${esc(fmtTemp(cpu.temp))}${cpu.tempCrit ? ` / 临界 ${Math.round(cpu.tempCrit)}°C` : ''}</b></span>
    ${mem.cached > 0 ? `<span>缓存 <b style="color:${C.ink}">${esc(fmtBytes(mem.cached))}</b></span>` : ''}
    ${cpu.throttled
        ? `<span style="color:#DC2626;font-weight:800">热降频中${cpu.throttleMs ? ` · 累计 ${esc(fmtDurationShort(cpu.throttleMs / 1000))}` : ''}</span>`
        : cpu.throttleCount > 0
            ? `<span style="color:#B45309;font-weight:700">累计热降频 ${fmtCount(cpu.throttleCount)} 次${cpu.throttleMs ? ` · ${esc(fmtDurationShort(cpu.throttleMs / 1000))}` : ''}</span>`
            : ''}
  </div>`;
    const cores = (cpu.coresLoad || []).length
        ? `<div style="margin-top:14px"><div style="font-size:13px;font-weight:700;color:${C.ink};margin-bottom:8px">各核心占用</div><div style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px 18px">${cpu.coresLoad.map((c) => `<div><div style="display:flex;justify-content:space-between;font-size:11px;color:${C.sub};margin-bottom:4px"><span>Core ${num(c.core)}</span><span style="font-variant-numeric:tabular-nums">${fmtPct(c.load)}</span></div>${bar(c.load, COLORS.cpu, 5)}</div>`).join('')}</div></div>`
        : '';
    const hist = s.history || [];
    const chartHtml = chart([
        { name: 'CPU', color: COLORS.cpu, values: hist.map((h) => h.cpu) },
        { name: '内存', color: COLORS.mem, values: hist.map((h) => h.mem) },
        { name: 'Swap', color: COLORS.swap, values: hist.map((h) => h.swap) },
    ], hist.map((h) => fmtClock(h.at)), { height: 130, formatValue: (v) => `${Math.round(num(v))}%`, aria: '最近 5 分钟资源趋势', width: toHalf ? HALF_PANEL_WIDTH - 8 : PANEL_WIDTH });
    return reportSection({ title: '系统资源', note: compact ? '实时占用' : '最近 5 分钟趋势', body: gauges + detail + (compact ? '' : cores + chartHtml) });
}
function sectionDisks(s, { compact = false } = {}) {
    const disks = s.disks || [];
    const body = disks.length ? disks.map((d, i) => `<div style="padding:10px 0;${i < disks.length - 1 ? `border-bottom:1px solid ${C.faint};` : ''}">
      <div style="display:flex;justify-content:space-between;gap:12px;font-size:14px;color:${C.ink}"><div style="font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(d.mount)} <span style="font-weight:500;color:${C.mute};font-size:12px">${esc(d.type)}</span></div><div style="flex:none;font-variant-numeric:tabular-nums;color:#334155">${esc(fmtBytes(d.used))} / ${esc(fmtBytes(d.size))} · <b>${fmtPct(d.use)}</b></div></div>
      <div style="margin-top:6px">${bar(d.use, d.use >= 85 ? '#DC2626' : COLORS.disk)}</div>
      <div style="font-size:11px;color:${C.mute};margin-top:4px">可用 ${esc(fmtBytes(d.available))}</div>
    </div>`).join('') : `<div style="font-size:13px;color:${C.mute};padding:8px 0">暂无磁盘数据</div>`;
    const io = s.diskIO || {};
    const ioHtml = `<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:10px;padding-top:10px;border-top:1px solid ${C.faint}">${miniMetric('读取速度', fmtSpeed(io.read))}${miniMetric('写入速度', fmtSpeed(io.write))}${miniMetric('磁盘忙碌', hasNum(io.busy) ? fmtPct(io.busy) : '—')}${miniMetric('IO 等待', hasNum(io.wait) ? fmtMs(io.wait) : '—')}</div>`;
    const diskTotal = s.disksTotal ?? disks.length;
    const diskNote = disks.length < diskTotal ? `前 ${disks.length} / 共 ${diskTotal} 个挂载点` : `${diskTotal} 个挂载点`;
    return reportSection({ title: '磁盘与存储', note: compact ? diskNote : `${diskNote} · IO`, body: body + (compact ? '' : ioHtml) });
}
function sectionNetwork(s, { compact = false } = {}) {
    const net = s.network;
    if (!net)
        return reportSection({ title: '网络状态', note: '实时流量', body: `<div style="font-size:13px;color:${C.mute};padding:8px 0">暂无网络数据</div>` });
    const metrics = [
        miniMetric('下载速度', fmtSpeed(net.rx_sec), { color: COLORS.rx }), miniMetric('上传速度', fmtSpeed(net.tx_sec), { color: COLORS.tx }),
        miniMetric('累计下载', fmtBytes(net.rx_bytes)), miniMetric('累计上传', fmtBytes(net.tx_bytes)),
    ].join('');
    const hist = s.history || [];
    const chartHtml = chart([
        { name: '下载', color: COLORS.rx, values: hist.map((h) => h.rx ?? 0) },
        { name: '上传', color: COLORS.tx, values: hist.map((h) => h.tx ?? 0) },
    ], hist.map((h) => fmtClock(h.at)), { height: 165, formatValue: (v) => fmtBytes(v), aria: '最近 5 分钟网络流量', width: HALF_PANEL_WIDTH - 8 });
    const err = (net.rx_dropped || net.tx_dropped || net.rx_errors || net.tx_errors)
        ? `丢包 ↓${fmtCount(net.rx_dropped)} / ↑${fmtCount(net.tx_dropped)} · 错误 ↓${fmtCount(net.rx_errors)} / ↑${fmtCount(net.tx_errors)}` : '丢包与错误：无';
    return reportSection({
        title: '网络状态', note: `${net.iface} · ${net.state || '未知'}${net.speed ? ` · ${net.speed}Mbps` : ''}`,
        body: `<div style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px">${metrics}</div>${compact ? '' : `<div style="font-size:11px;color:${C.mute};margin-top:7px">${esc(err)}</div>${chartHtml}`}`,
    });
}
function sectionServices(s) {
    const redis = s.redis || {}, db = s.sqlite || {};
    const redisBody = !redis.available
        ? `<div style="font-size:13px;color:${C.mute}">Redis 未配置或不可用</div>`
        : `<div style="display:flex;justify-content:space-between;gap:8px;font-size:13px;margin-bottom:6px"><b style="color:${C.ink}">${esc(redis.kind || 'Redis')}</b>${pill(redis.connected ? '已连接' : '连接异常', redis.connected ? '#15803D' : '#DC2626', redis.connected ? 'rgba(22,163,74,.08)' : 'rgba(220,38,38,.08)')}</div>
      ${kvGrid([
            ['版本', redis.version], ['运行', redis.uptime], ['内存', redis.memory], ['峰值', redis.memoryPeak],
            ['连接', redis.clients], ['阻塞', redis.blocked], ['DB', redis.db], ['过期键', redis.expires],
            ['命令', redis.commands], ['OPS', redis.ops], ['命中率', redis.hitRate],
        ])}`;
    const dbStatus = db.offline ? '未就绪' : db.waiting ? '等待起点' : db.available ? '正常' : db.enabled ? '不可用' : '未开启';
    const dbColor = db.offline || (db.enabled && !db.available) ? '#DC2626' : db.waiting ? '#D97706' : db.available ? '#15803D' : C.mute;
    const dbBody = !db.enabled
        ? `<div style="font-size:13px;color:${C.mute}">统计未开启</div>`
        : `<div style="display:flex;justify-content:space-between;gap:8px;font-size:13px;margin-bottom:6px"><b style="color:${C.ink}">SQLite 统计库</b>${pill(dbStatus, dbColor)}</div>
      ${db.waiting ? `<div style="font-size:12px;color:#B45309;margin-bottom:6px">统计起点 ${esc(db.startAt ? formatStatsTime(db.startAt) : '—')}</div>` : ''}
      ${kvGrid([
            ['结构版本', db.schema ? `v${db.schema}` : '—'], ['数据库', fmtBytes(db.databaseBytes)], ['WAL', fmtBytes(db.walBytes)],
            ['待处理', fmtCount(db.queue)], ['最老等待', fmtMs(db.oldestMs)], ['恢复记录', fmtCount(db.recovery)],
            ['写入异常', fmtCount(db.writeErrors)], ['报表队列', fmtCount(db.reports)], ['计数异常', fmtCount(db.logCountFailures)],
        ])}`;
    const body = redis.available
        ? `<div style="display:flex;gap:26px"><div style="flex:1;min-width:0">${redisBody}</div><div style="flex:1;min-width:0;border-left:1px solid ${C.stroke};padding-left:26px">${dbBody}</div></div>`
        : `${redisBody}<div style="margin-top:12px;padding-top:12px;border-top:1px solid ${C.stroke}">${dbBody}</div>`;
    return reportSection({ title: '数据服务', note: 'Redis 与统计数据库', body });
}
function sectionRenderAndNode(s) {
    const r = s.render || {}, fw = s.framework || {};
    const backends = r.backends || [];
    const backendRows = backends.length
        ? backends.map((b, i) => `<div style="display:flex;justify-content:space-between;gap:12px;padding:7px 0;${i < backends.length - 1 ? `border-bottom:1px solid ${C.faint};` : ''}font-size:13px"><div><b style="color:${C.ink}">${esc(b.id)}</b><span style="color:${C.mute};font-size:11px"> ${esc(b.type)}${b.id === r.preferred ? ' · 主后端' : ''}</span></div><div style="color:${b.failures >= 3 ? '#DC2626' : C.sub};font-weight:600">${esc(b.runtimeState)}${b.failures ? ` · 失败 ${b.failures}` : ''}</div></div>`).join('')
        : `<div style="font-size:13px;color:${C.mute}">没有可用渲染后端</div>`;
    const today = r.today;
    const renderMetrics = today ? [
        miniMetric('今日渲染', fmtCount(today.count)), miniMetric('成功率', fmtPct(today.successRate), { color: today.fail ? '#D97706' : '#15803D' }),
        miniMetric('平均耗时', fmtMs(today.avgMs)), miniMetric('缓存命中', fmtPct(today.cacheHitRate)),
    ].join('') : `<div style="font-size:12px;color:${C.mute};padding:8px 0">今日渲染统计暂无数据</div>`;
    const cache = r.cache || {};
    const node = [
        miniMetric('进程内存', fmtBytes(fw.rss)), miniMetric('V8 堆', `${fmtBytes(fw.heapUsed)} / ${fmtBytes(fw.heapTotal)}`),
        miniMetric('事件循环 P99', hasNum(fw.eventLoop?.p99) ? fmtMs(fw.eventLoop.p99) : '—'), miniMetric('进程 CPU', hasNum(fw.cpuPercent) ? fmtPct(fw.cpuPercent) : '—'),
    ].join('');
    const perf = (s.performance || []).length
        ? `<table style="width:100%;border-collapse:collapse;margin-top:8px"><thead><tr>${['指标', '次数', '平均', 'P50', 'P95'].map((h, i) => `<th style="text-align:${i ? 'right' : 'left'};font-size:11px;color:${C.mute};font-weight:600;padding-bottom:5px">${h}</th>`).join('')}</tr></thead><tbody>${s.performance.map((p) => `<tr>${[p.name, fmtCount(p.count), fmtMs(p.avg), fmtMs(p.p50), fmtMs(p.p95)].map((v, i) => `<td style="text-align:${i ? 'right' : 'left'};padding:5px 0;border-top:1px solid ${C.faint};font-size:12px;color:${i ? C.sub : C.ink};font-variant-numeric:tabular-nums">${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>`
        : `<div style="font-size:12px;color:${C.mute};margin-top:8px">最近 5 分钟暂无耗时采样</div>`;
    return reportSection({
        title: '渲染与框架性能', note: 'Shotium / Puppeteer · Node',
        body: `<div style="display:flex;gap:26px"><div style="flex:1;min-width:0"><div style="font-size:13px;font-weight:700;color:${C.ink};margin-bottom:6px">渲染服务</div>${backendRows}<div style="font-size:12px;color:${C.sub};margin-top:8px">运行 ${fmtCount(r.active)} / 并发 ${hasNum(r.concurrency) ? r.concurrency : '—'} · 等待 ${fmtCount(r.waiting)} · 缓存 ${fmtCount(cache.entries)} 条 · ${esc(fmtBytes(cache.bytes))}${cache.maxBytes ? ` / ${esc(fmtBytes(cache.maxBytes))}` : ''}${cache.disk ? ' · 磁盘缓存' : ''}</div><div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:10px">${renderMetrics}</div></div>
      <div style="flex:1;min-width:0;border-left:1px solid ${C.stroke};padding-left:26px"><div style="font-size:13px;font-weight:700;color:${C.ink};margin-bottom:6px">主进程性能</div><div style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px">${node}</div><div style="font-size:12px;color:${C.sub};margin-top:8px;line-height:1.7">事件循环均值 ${esc(fmtMs(fw.eventLoop?.mean))} · 利用率 ${hasNum(fw.eventLoop?.utilization) ? fmtPct(fw.eventLoop.utilization) : '—'}${fw.heapLimit ? ` · 堆上限 ${esc(fmtBytes(fw.heapLimit))}` : ''}</div></div></div>
      <div style="margin-top:14px;border-top:1px solid ${C.faint};padding-top:10px"><div style="font-size:13px;font-weight:700;color:${C.ink}">最近 5 分钟处理耗时</div>${perf}</div>`,
    });
}
function sectionProcessesCompact(s) {
    const list = frameworkProcesses(s);
    if (!list.length)
        return '';
    const totalRss = list.reduce((sum, p) => sum + (hasNum(p.rss) ? num(p.rss) : 0), 0);
    const running = list.filter((p) => p.state === '运行中').length;
    return reportSection({
        title: '进程',
        note: `${running} / ${list.length} 运行中 · 合计 ${fmtBytes(totalRss)}`,
        body: `<div style="display:grid;grid-template-columns:repeat(${Math.min(4, list.length)},minmax(0,1fr));gap:8px">${list.map(processCard).join('')}</div>`,
    });
}
function sectionProcesses(s) {
    const p = s.processes || {};
    const framework = frameworkProcesses(s);
    const frameworkTable = framework.length ? `<div style="font-size:13px;font-weight:700;color:${C.ink};margin-bottom:6px">框架进程</div>
    <table style="width:100%;border-collapse:collapse">
      <thead><tr>${['进程', '状态', '运行', 'CPU', '内存 / 堆'].map((h, i) => `<th style="text-align:${i ? 'right' : 'left'};font-size:11px;color:${C.mute};font-weight:600;padding-bottom:5px">${h}</th>`).join('')}</tr></thead>
      <tbody>${framework.map((row) => {
        const color = processStateColor(row.state);
        const state = row.state || '—';
        const queue = row.queue != null ? ` · 队列 ${fmtCount(row.queue)}` : '';
        const heap = hasNum(row.heapUsed) && hasNum(row.heapTotal)
            ? `<div style="font-size:10px;color:${C.mute};font-weight:500">堆 ${esc(fmtBytes(row.heapUsed))} / ${esc(fmtBytes(row.heapTotal))}</div>`
            : '';
        return `<tr>
          <td style="padding:7px 0;border-top:1px solid ${C.faint};font-size:12px;color:${C.ink};font-weight:700">${esc(row.label || row.name || row.id)}<div style="font-weight:500;color:${C.mute};font-size:10px">${esc(row.name || '')}${row.pid ? ` · PID ${row.pid}` : ''}</div></td>
          <td style="padding:7px 0;border-top:1px solid ${C.faint};text-align:right;font-size:12px;color:${color};font-weight:700;white-space:nowrap">● ${esc(state)}${esc(queue)}</td>
          <td style="padding:7px 0;border-top:1px solid ${C.faint};text-align:right;font-size:12px;color:${C.sub};font-variant-numeric:tabular-nums">${hasNum(row.uptime) ? esc(fmtDurationShort(row.uptime)) : '—'}</td>
          <td style="padding:7px 0;border-top:1px solid ${C.faint};text-align:right;font-size:12px;color:${C.sub};font-variant-numeric:tabular-nums">${hasNum(row.cpuPercent) ? esc(fmtPct(row.cpuPercent)) : '—'}</td>
          <td style="padding:7px 0;border-top:1px solid ${C.faint};text-align:right;font-size:12px;color:${C.ink};font-weight:700;font-variant-numeric:tabular-nums">${esc(fmtBytes(row.rss))}${heap}</td>
        </tr>`;
    }).join('')}</tbody>
    </table>` : '';
    const overview = `<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px">${miniMetric('全部进程', fmtCount(p.all))}${miniMetric('运行中', fmtCount(p.running), { color: '#15803D' })}${miniMetric('睡眠', fmtCount(p.sleeping))}${miniMetric('阻塞', fmtCount(p.blocked), { color: p.blocked ? '#D97706' : C.ink })}</div>`;
    const related = p.related || (p.top || []).filter((row) => row.related);
    const relatedHtml = related.length ? `<div style="margin-top:12px;font-size:12px;color:${C.sub}"><b style="color:${C.ink}">相关子进程</b>　${related.map((r) => `${esc(r.label)} PID ${r.pid} · ${fmtBytes(r.mem)}`).join('　')}</div>` : '';
    const rows = (p.top || []).length ? p.top.map((row, i) => `<tr>
    <td style="padding:7px 0;border-top:1px solid ${C.faint};font-size:12px;color:${C.ink};font-weight:${row.current ? 800 : 600}">${esc(row.label || row.name)} <span style="font-weight:400;color:${C.mute};font-size:11px">PID ${row.pid}</span></td>
    <td style="padding:7px 0;border-top:1px solid ${C.faint};text-align:right;font-size:12px;color:${C.sub};font-variant-numeric:tabular-nums">${num(row.cpu).toFixed(1)}%</td>
    <td style="padding:7px 0;border-top:1px solid ${C.faint};text-align:right;font-size:12px;color:${C.ink};font-weight:700;font-variant-numeric:tabular-nums">${esc(fmtBytes(row.mem))}</td>
  </tr>`).join('') : `<tr><td colspan="3" style="padding:12px 0;font-size:13px;color:${C.mute}">暂无进程数据</td></tr>`;
    const table = `<table style="width:100%;border-collapse:collapse;margin-top:10px"><thead><tr><th style="text-align:left;font-size:11px;color:${C.mute};font-weight:600;padding-bottom:4px">系统进程 Top / PID</th><th style="text-align:right;font-size:11px;color:${C.mute};font-weight:600;padding-bottom:4px">CPU</th><th style="text-align:right;font-size:11px;color:${C.mute};font-weight:600;padding-bottom:4px">内存</th></tr></thead><tbody>${rows}</tbody></table>`;
    return reportSection({
        title: '进程信息',
        note: `${framework.length ? `${framework.length} 个框架进程 · ` : ''}系统共 ${fmtCount(p.all)} 个进程`,
        body: (frameworkTable ? `${frameworkTable}<div style="margin-top:14px;padding-top:12px;border-top:1px solid ${C.stroke}">` : '') + overview + relatedHtml + table + (frameworkTable ? '</div>' : ''),
    });
}
function sectionSystem(s) {
    const os = s.os || {}, fw = s.framework || {};
    const renderer = (s.render?.backends || []).map((b) => b.id).join(' / ') || '—';
    const adapters = (fw.adapters || []).map(displayAdapterName).join(' / ') || '—';
    const rows = [
        ['操作系统', [os.distro, os.release].filter(Boolean).join(' ') || '—'],
        ['主机', [s.hostname, s.system?.model || s.system?.manufacturer].filter(Boolean).join(' · ') || '—'],
        ['内核', os.kernel || '—'],
        ['平台', `${s.platform || os.platform || '—'} ${s.arch || os.arch || ''}`],
        ['系统运行', fmtDuration(s.uptime?.system)],
        ['主进程运行', s.uptime?.processText || fmtDuration(s.uptime?.process)],
        ['Node / V8', `${s.node || fw.node || '—'} · V8 ${s.v8 || fw.v8 || '—'}`],
        ['MiGao', `v${s.version || fw.version || '0.0.0'}`],
        ['渲染后端', renderer], ['适配器', adapters],
        ['辅助适配器', (fw.auxiliary || []).join(' / ') || '无'],
    ];
    return reportSection({ title: '系统信息', note: '运行环境与组件', body: `<div style="display:grid;grid-template-columns:1fr 1fr;column-gap:26px">${rows.map(([k, v], i) => `<div style="display:flex;gap:12px;padding:6px 0;${i < rows.length - 2 ? `border-bottom:1px solid ${C.faint};` : ''}font-size:12px;line-height:1.6"><div style="width:72px;flex:none;color:${C.sub};font-weight:600">${esc(k)}</div><div style="flex:1;min-width:0;color:${C.ink};font-weight:600;word-break:break-word">${esc(v)}</div></div>`).join('')}</div>` });
}
function accountBlockCompact(a) {
    const color = stateColor(a.state);
    const label = accountLabelOf(a);
    const initial = Array.from(String(a.name || a.id || '?').trim())[0] || '?';
    const avatar = a.avatar
        ? `<img src="${esc(a.avatar)}" alt="" style="width:38px;height:38px;border-radius:50%;object-fit:cover;flex:none">`
        : `<div style="width:38px;height:38px;border-radius:50%;background:rgba(79,70,229,.12);color:${C.accent};display:flex;align-items:center;justify-content:center;font-size:16px;font-weight:800;flex:none">${esc(initial)}</div>`;
    const today = accountMetricCells(a);
    return `<div style="padding:12px 0;border-top:1px solid ${C.stroke}">
    <div style="display:flex;align-items:center;gap:12px">
      ${avatar}
      <div style="flex:1;min-width:0">
        <div style="font-size:16px;font-weight:800;color:${C.ink};overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(label)}</div>
        <div style="font-size:12px;color:${C.sub};margin-top:4px">${esc(displayAdapterName(a.adapter || '未知适配器'))}${a.protocol ? ` · ${esc(a.protocol)}` : ''}</div>
      </div>
      <div style="flex:none;font-size:12px;font-weight:800;color:${color}">● ${esc(a.state)}</div>
    </div>
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:9px">${today}</div>
  </div>`;
}
function sectionAccountsCompact(s) {
    const accounts = visibleAccounts(s);
    if (!accounts.length)
        return reportSection({ title: '机器人账号', note: '在线账号', body: `<div style="font-size:13px;color:${C.mute};padding:8px 0">暂无机器人账号</div>` });
    const auxiliary = s.framework?.auxiliary || [];
    return reportSection({
        title: '机器人账号', note: `${accounts.filter((a) => a.online).length} 在线 / ${accounts.length} 个账号`,
        body: accounts.map(accountBlockCompact).join('') +
            (auxiliary.length ? `<div style="font-size:12px;color:${C.mute};padding-top:8px;border-top:1px solid ${C.stroke}">辅助适配器：${esc(auxiliary.join(' · '))}</div>` : ''),
    });
}
function sectionFrameworkCompact(s) {
    const m = s.messages;
    const fw = s.framework || {};
    const plugins = fw.plugins ?? s.runtime?.plugins ?? 0;
    const rules = fw.rules ?? s.runtime?.rules ?? 0;
    const tasks = fw.tasks ?? s.runtime?.tasks ?? 0;
    const adapters = fw.adapters ?? s.runtime?.adapters ?? [];
    if (!m?.available) {
        return reportSection({
            title: '框架运行统计', note: '全部机器人 · 今日',
            body: `<div style="font-size:13px;color:${C.mute};line-height:1.7">${m?.waiting ? `统计尚未开始${m.startAt ? ' · ' + esc(formatStatsTime(m.startAt)) + ' 开始' : ''}` : '消息统计未开启或不可用'}</div>
        <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:12px">${miniMetric('插件', fmtCount(plugins))}${miniMetric('规则', fmtCount(rules))}${miniMetric('定时任务', fmtCount(tasks))}${miniMetric('适配器', fmtCount(adapters.length))}</div>`,
        });
    }
    const today = m.today || {};
    const metrics = [
        { label: '今日接收', value: fmtCount(today.received) }, { label: '今日发送', value: fmtCount(today.sent) },
        { label: '今日命令', value: fmtCount(today.commands) }, { label: '今日渲染', value: fmtCount(today.renders) },
    ];
    const trend = m.trend || [];
    const trendLabels = trend.map((row) => (row.at ? fmtHour(row.at) : ''));
    const accountCount = visibleAccounts(s).length;
    const trendHeight = accountCount <= 1 ? 0 : Math.min(220, 96 + (accountCount - 2) * 110);
    const chartHtml = trend.length && trendHeight
        ? chart([
            { name: '接收', color: COLORS.rx, values: trend.map((r) => r.received) },
            { name: '发送', color: COLORS.tx, values: trend.map((r) => r.sent) },
            { name: '命令', color: COLORS.cmd, values: trend.map((r) => r.commands) },
        ], trendLabels, { height: trendHeight, aria: '最近 24 小时消息', width: HALF_PANEL_WIDTH - 8 })
        : '';
    return reportSection({
        title: '框架运行统计', note: '全部机器人 · 今日',
        body: metricStrip(metrics) + `<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:12px">${miniMetric('插件', fmtCount(plugins))}${miniMetric('规则', fmtCount(rules))}${miniMetric('定时任务', fmtCount(tasks))}${miniMetric('适配器', `${adapters.length} 个`)}</div>${chartHtml}`,
    });
}
function sectionHealthCompact(s) {
    const redis = s.redis || {}, db = s.sqlite || {}, r = s.render || {};
    const redisText = !redis.available ? 'Redis 未配置/不可用' : redis.connected ? 'Redis 已连接' : 'Redis 连接异常';
    const redisColor = redis.available && redis.connected ? '#15803D' : '#B45309';
    const dbText = !db.enabled ? '统计未开启' : db.offline ? 'SQLite 未就绪' : db.waiting ? '统计等待起点' : db.available ? 'SQLite 正常' : 'SQLite 不可用';
    const dbColor = !db.enabled ? C.mute : db.available && !db.offline && !db.waiting ? '#15803D' : '#B45309';
    const backends = r.backends || [];
    const renderText = backends.length ? `${backends.map((b) => b.id).join(' / ')} 已加载` : '渲染后端不可用';
    const renderColor = backends.length ? '#15803D' : '#B45309';
    const today = r.today;
    return reportSection({
        title: '服务健康', note: 'Redis · SQLite · 渲染',
        body: `<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center">${pill(redisText, redisColor)}${pill(dbText, dbColor)}${pill(renderText, renderColor)}${today ? `<span style="font-size:12px;color:${C.sub}">今日渲染 ${fmtCount(today.count)} 次${today.fail ? ` · 失败 ${fmtCount(today.fail)}` : ''}</span>` : ''}</div>`,
    });
}
export function buildStatusHtml(s, { renderer = '' } = {}) {
    const overall = overallStatus(s.alerts || [], visibleAccounts(s));
    const rendererText = renderer || (s.render?.backends || []).map((b) => b.id).join(' / ') || '—';
    const updated = fmtDateTime(s.time || Date.now());
    const badges = [`v${s.version || '0.0.0'}`, `Node ${s.node || process.version}`, `${rendererText} 渲染`];
    return reportPage(`
    ${reportHeader({ eyebrow: 'MiGao Status', title: 'MiGao 状态', subtitle: `运行摘要 · 更新 ${updated}`, badges })}
    ${reportSection({ title: '运行概览', note: overall.label, body: sectionOverview(s, overall), padding: '14px 16px' })}
    ${columnsFill(sectionAccountsCompact(s), sectionFrameworkCompact(s))}
    ${sectionResources(s, { compact: true })}
    ${sectionProcessesCompact(s)}
    ${columns(sectionDisks(s, { compact: true }), `<div style="min-width:0">${sectionNetwork(s, { compact: true })}${sectionHealthCompact(s)}</div>`)}
    ${reportFooter(`每 5 秒采样 · 完整监控请用 #状态pro · ${rendererText} 渲染`, undefined, { divider: false })}
  `, { width: COMPACT_WIDTH });
}
export function buildStatusProHtml(s, { renderer = '' } = {}) {
    const overall = overallStatus(s.alerts || [], visibleAccounts(s));
    const rendererText = renderer || (s.render?.backends || []).map((b) => b.id).join(' / ') || '—';
    const updated = fmtDateTime(s.time || Date.now());
    const badges = [`v${s.version || '0.0.0'}`, `Node ${s.node || process.version}`, `${rendererText} 渲染`];
    return reportPage(`
    ${reportHeader({ eyebrow: 'MiGao Status', title: 'MiGao 状态', subtitle: `系统与运行监控 · 更新 ${updated}`, badges })}
    ${reportSection({ title: '运行概览', note: overall.label, body: sectionOverview(s, overall), padding: '16px 18px' })}
    ${sectionAccounts(s)}
    ${sectionFramework(s)}
    ${sectionResources(s)}
    ${sectionProcesses(s)}
    ${columns(sectionDisks(s), sectionNetwork(s))}
    ${sectionServices(s)}
    ${sectionRenderAndNode(s)}
    ${sectionSystem(s)}
    ${reportFooter(`每 5 秒采样 · 渲染 ${rendererText} · 失败回落文字版`, undefined, { divider: false })}
  `, { width: STATUS_WIDTH });
}
export function buildStatusText(s, { pro = false } = {}) {
    const alerts = s.alerts || [];
    const overall = overallStatus(alerts, visibleAccounts(s));
    const cpu = s.cpu || {}, mem = s.mem || {};
    const processes = frameworkProcesses(s);
    const lines = [
        `MiGao v${s.version || '0.0.0'} 状态 · ${overall.label}`,
        `更新：${fmtDateTime(s.time || Date.now())} · Node ${s.node || process.version} · 渲染 ${(s.render?.backends || []).map((b) => b.id).join('/') || '—'}`,
        `运行：系统 ${fmtDuration(s.uptime?.system)} · 主进程 ${s.uptime?.processText || fmtDuration(s.uptime?.process)} · 插件 ${s.framework?.plugins ?? 0} 个`,
        ...visibleAccounts(s).map((a) => `${accountLabelOf(a)} · ${a.state} · 今日 收 ${fmtCount(a.currentPeriod?.received)} / 发 ${fmtCount(a.currentPeriod?.sent)}`),
        ...(processes.length ? [`进程：${processes.map((p) => `${p.label || p.name} ${fmtBytes(p.rss)}${p.state && p.state !== '运行中' ? `（${p.state}）` : ''}`).join(' · ')}`] : []),
        `资源：CPU ${fmtPct(cpu.load)} ${fmtTemp(cpu.temp)} · 内存 ${fmtPct(memoryPercent(mem))}（已用 ${fmtBytes(memoryUsed(mem))} / 可用 ${fmtBytes(mem.available)}） · Swap ${fmtPct(mem.swapTotal ? (mem.swapUsed / mem.swapTotal) * 100 : 0)}`,
        ...(alerts.length ? alerts.map((a) => `${a.level === 'critical' ? '严重' : '注意'}：${a.title} · ${a.detail}`) : ['异常：无']),
    ];
    if (pro) {
        const r = s.render || {}, fw = s.framework || {}, db = s.sqlite || {}, redis = s.redis || {};
        lines.push(`账号：${visibleAccounts(s).map((a) => `${accountLabelOf(a)}${a.online ? '在线' : '离线'}`).join(' / ') || '—'}`);
        if (processes.length)
            lines.push(`进程详情：${processes.map((p) => `${p.label || p.name} PID ${p.pid ?? '—'} · ${p.state || '—'} · ${fmtBytes(p.rss)}${hasNum(p.cpuPercent) ? ` · CPU ${fmtPct(p.cpuPercent)}` : ''}${hasNum(p.uptime) ? ` · ${fmtDurationShort(p.uptime)}` : ''}`).join(' / ')}`);
        lines.push(`服务：${redis.available ? (redis.connected ? 'Redis 正常' : 'Redis 异常') : 'Redis 未配置'} · ${db.enabled && db.available && !db.offline ? 'SQLite 正常' : 'SQLite 异常'} · ${r.backends?.length ? r.backends.map((b) => b.id).join('/') + ' 已加载' : '渲染后端不可用'}`);
        lines.push(`系统：${[s.os?.distro, s.os?.release].filter(Boolean).join(' ')} · ${s.os?.kernel || '—'} · ${s.platform} ${s.arch} · V8 ${s.v8 || fw.v8 || '—'} · 适配器 ${(fw.adapters || []).map(displayAdapterName).join(' / ') || '—'}`);
    }
    return lines.join('\n');
}
export function buildStatusProText(s) {
    return buildStatusText(s, { pro: true });
}

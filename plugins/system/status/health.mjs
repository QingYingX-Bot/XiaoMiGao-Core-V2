import { num, fmtPct, fmtBytes, memoryUsed, memoryPercent } from './format.mjs';
// Thresholds are intentionally conservative: the status page should surface
// real incidents without turning normal idle variance into red banners.
export function buildAlerts(s) {
    const out = [];
    const add = (level, title, detail) => out.push({ level, title, detail });
    const cpu = s.cpu || {};
    const memPct = memoryPercent(s.mem);
    if (cpu.tempCrit && num(cpu.temp) >= num(cpu.tempCrit))
        add('critical', 'CPU 温度达到临界值', `${Math.round(num(cpu.temp))}°C · 临界 ${Math.round(num(cpu.tempCrit))}°C`);
    else if (cpu.temp && num(cpu.temp) >= 90)
        add('warning', 'CPU 温度偏高', `${Math.round(num(cpu.temp))}°C`);
    if (cpu.throttled)
        add('critical', 'CPU 正在热降频', '检测到热降频计数增加，请检查散热与通风');
    if (num(cpu.load) >= 90)
        add('warning', 'CPU 使用率过高', fmtPct(cpu.load));
    if (memPct >= 85)
        add('warning', '内存使用率过高', `${fmtPct(memPct)} · 已用 ${fmtBytes(memoryUsed(s.mem))} · 可用 ${fmtBytes(s.mem?.available)}`);
    for (const d of s.disks || []) {
        if (num(d.use) >= 85)
            add('warning', `磁盘空间不足 · ${d.mount}`, `${fmtPct(d.use)} · 可用 ${fmtBytes(d.available)}`);
    }
    const stats = s.sqlite || {};
    if (stats.enabled && stats.offline)
        add('warning', '统计数据库未就绪', '统计服务当前不可用');
    if (stats.enabled && stats.oldestMs > 1000)
        add('warning', '统计写入排队', `最老请求 ${Math.round(stats.oldestMs)}ms`);
    if (stats.recovery > 0)
        add('warning', '存在未恢复统计记录', `${stats.recovery} 条待恢复`);
    if (stats.writeErrors > 0)
        add('warning', '统计写入出现异常', `${stats.writeErrors} 次`);
    if (s.redis?.available && !s.redis.connected)
        add('warning', 'Redis 连接异常', s.redis.kind || '连接不可用');
    const backends = s.render?.backends || [];
    if (!backends.length)
        add('warning', '没有可用渲染后端', '图片渲染将回落为文字');
    else if (backends.every((b) => num(b.failures) >= 3))
        add('warning', '渲染后端连续失败', `${backends.length} 个后端异常`);
    if (s.framework?.eventLoop?.p99 > 100)
        add('warning', '事件循环延迟偏高', `P99 ${Math.round(s.framework.eventLoop.p99)}ms`);
    for (const a of s.accounts || []) {
        if (a.configured && a.state === '连接异常')
            add('warning', `机器人连接异常 · ${a.label}`, a.reason || '适配器报告连接失败');
    }
    const processes = Array.isArray(s.processes?.framework?.list) ? s.processes.framework.list : [];
    for (const p of processes) {
        if (!p || p.id === 'core')
            continue;
        if (p.state === '未运行')
            add('warning', `${p.label || p.name || '子进程'}未运行`, p.pid ? `PID ${p.pid}` : '进程未启动');
        else if (p.state === '未连接')
            add('warning', `${p.label || p.name || '子进程'}未连接`, p.pid ? `PID ${p.pid} · IPC 未连接` : 'IPC 未连接');
    }
    return out.sort((a, b) => (a.level === b.level ? 0 : a.level === 'critical' ? -1 : 1));
}
export function overallStatus(alerts, accounts) {
    if (alerts.some((a) => a.level === 'critical'))
        return { level: 'critical', label: '需要处理' };
    if (alerts.length)
        return { level: 'warning', label: '部分降级' };
    if (!accounts?.some((a) => a.online))
        return { level: 'idle', label: '等待账号上线' };
    return { level: 'ok', label: '运行正常' };
}

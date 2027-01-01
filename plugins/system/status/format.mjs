// Status report formatting helpers. All output is presentation-only.
export const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
export const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
export const hasNum = (v) => v != null && Number.isFinite(Number(v));
export const fmtCount = (v) => Number(v ?? 0).toLocaleString('zh-CN');
export const fmtPct = (v) => `${Math.max(0, Math.min(100, num(v))).toFixed(1)}%`;
export const fmtBytes = (v) => {
    if (!hasNum(v))
        return '—';
    const n = Math.max(0, Number(v));
    if (n >= 1024 ** 4)
        return `${(n / 1024 ** 4).toFixed(2)} TB`;
    if (n >= 1024 ** 3)
        return `${(n / 1024 ** 3).toFixed(2)} GB`;
    if (n >= 1024 ** 2)
        return `${(n / 1024 ** 2).toFixed(1)} MB`;
    if (n >= 1024)
        return `${(n / 1024).toFixed(1)} KB`;
    return `${Math.round(n)} B`;
};
export const fmtGB = (v) => (hasNum(v) ? `${(Number(v) / 1024 ** 3).toFixed(2)} GB` : '—');
export const fmtSpeed = (v) => (hasNum(v) ? `${fmtBytes(v)}/s` : '—');
export const fmtMs = (v) => (hasNum(v) ? `${Number(v) >= 1000 ? (Number(v) / 1000).toFixed(2) + 's' : Math.round(Number(v)) + 'ms'}` : '—');
export const fmtDuration = (seconds) => {
    let s = Math.max(0, Math.floor(num(seconds)));
    const d = Math.floor(s / 86400);
    s -= d * 86400;
    const h = Math.floor(s / 3600);
    s -= h * 3600;
    const m = Math.floor(s / 60);
    s -= m * 60;
    const pad = (v) => String(v).padStart(2, '0');
    return d > 0 ? `${d}天 ${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(h)}:${pad(m)}:${pad(s)}`;
};
export const fmtDurationShort = (seconds) => {
    let s = Math.max(0, Math.floor(num(seconds)));
    const d = Math.floor(s / 86400);
    s -= d * 86400;
    const h = Math.floor(s / 3600);
    s -= h * 3600;
    const m = Math.floor(s / 60);
    if (d > 0)
        return `${d}天${h}时`;
    if (h > 0)
        return `${h}时${m}分`;
    if (m > 0)
        return `${m}分`;
    return `${s}秒`;
};
export const pad2 = (v) => String(v).padStart(2, '0');
export const fmtClock = (ms = Date.now()) => {
    const d = new Date(Number(ms));
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
};
export const fmtDateTime = (ms = Date.now()) => {
    const d = new Date(Number(ms));
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${fmtClock(ms)}`;
};
export const fmtHour = (ms) => `${pad2(new Date(Number(ms)).getHours())}:00`;
export const fmtTemp = (v) => (hasNum(v) && Number(v) > 0 ? `${Math.round(Number(v))}°C` : '—');
export const fmtGHz = (v) => (hasNum(v) && Number(v) > 0 ? `${Number(v).toFixed(2)} GHz` : '—');
// Linux's systeminformation mem.used is total - free and includes reclaimable
// page cache. Prefer MemAvailable so the gauge and alert reflect pressure.
export function memoryUsed(mem) {
    const total = num(mem?.total);
    if (total > 0 && hasNum(mem?.available))
        return Math.max(0, Math.min(total, total - Number(mem.available)));
    return num(mem?.active) || num(mem?.used);
}
export function memoryPercent(mem) {
    const total = num(mem?.total);
    return total > 0 ? (memoryUsed(mem) / total) * 100 : 0;
}
// User-facing adapter labels. Internal adapter ids/names and log prefixes stay unchanged.
export function displayAdapterName(value) {
    const name = String(value ?? '').trim();
    const lower = name.toLowerCase();
    if (lower === 'icqq' || lower === 'qq')
        return 'QQ';
    if (lower === 'qqbot' || lower === 'qbot')
        return 'QQBot';
    return name || '未知适配器';
}

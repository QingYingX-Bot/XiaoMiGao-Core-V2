const DEFAULT_TIME_ZONE = 'Asia/Shanghai';
/** Format statistics timestamps for chat/UI without exposing raw ISO offsets. */
export function formatStatsTime(value, timeZone = DEFAULT_TIME_ZONE) {
    if (!value)
        return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime()))
        return String(value);
    try {
        return new Intl.DateTimeFormat('sv-SE', {
            timeZone: timeZone || DEFAULT_TIME_ZONE,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
        }).format(date);
    }
    catch {
        return String(value);
    }
}
export function statsWaitingMessage(config = {}) {
    const at = formatStatsTime(config?.start_at, config?.timezone);
    return at ? `统计尚未开始 · ${at} 开始` : '统计尚未开始';
}

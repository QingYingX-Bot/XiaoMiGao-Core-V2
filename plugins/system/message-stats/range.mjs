// Adapted from XiaoMiGao message-stats and message/range.
export const chinaDayOf = (ms) => new Date(ms + 28800000).toISOString().slice(0, 10);
export const DEFAULT_RANGE_DAYS = 7;
const MAX_RECENT_DAYS = 365;
const DAY_MS = 86_400_000;
const EPOCH_FLOOR = '1970-01-01';
function epochDay(day) {
    const [y, m, d] = day.split('-').map(Number);
    return Math.floor(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1) / DAY_MS);
}
function dayOfEpoch(days) {
    return new Date(days * DAY_MS).toISOString().slice(0, 10);
}
export function shiftDays(day, delta) {
    return dayOfEpoch(epochDay(day) + delta);
}
function weekday(day) {
    return new Date(epochDay(day) * DAY_MS).getUTCDay();
}
export function weekStart(day) {
    return shiftDays(day, -((weekday(day) + 6) % 7));
}
export function monthStart(day) {
    return `${day.slice(0, 7)}-01`;
}
export function yearStart(day) {
    return `${day.slice(0, 4)}-01-01`;
}
export function previousMonthRange(day) {
    const [y, m] = day.split('-').map(Number);
    const year = y ?? 1970;
    const month = m ?? 1;
    const prevYear = month === 1 ? year - 1 : year;
    const prevMonth = month === 1 ? 12 : month - 1;
    const last = new Date(Date.UTC(prevYear, prevMonth, 0)).getUTCDate();
    const mm = String(prevMonth).padStart(2, '0');
    return {
        from: `${prevYear}-${mm}-01`,
        to: `${prevYear}-${mm}-${String(last).padStart(2, '0')}`,
    };
}
const KEY_ALL = new Set(['总', '全部', '累计', '历史', '所有']);
const KEY_YEAR = new Set(['年', '今年', '本年']);
const KEY_MONTH = new Set(['月', '本月', '这个月']);
const KEY_PREV_MONTH = new Set(['上月', '上个月', '前月']);
const KEY_WEEK = new Set(['周', '本周', '这周']);
const KEY_TODAY = new Set(['日', '今天', '今日', '当天']);
const KEY_YESTERDAY = new Set(['昨天', '昨日']);
function normalize(keyword) {
    if (!keyword)
        return '';
    return keyword
        .trim()
        .replace(/^#+/, '')
        .replace(/\s+/g, '')
        .replace(/[\uFF10-\uFF19]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}
function recentDays(key) {
    const match = /^近?(\d{1,3})[天日]$/.exec(key);
    if (!match)
        return 0;
    const days = Number(match[1]);
    if (!Number.isFinite(days) || days < 1)
        return 0;
    return Math.min(days, MAX_RECENT_DAYS);
}
export function parseRange(keyword, options = {}) {
    const today = chinaDayOf(options.now ?? Date.now());
    const key = normalize(keyword);
    if (KEY_ALL.has(key)) {
        const from = options.earliest && options.earliest <= today ? options.earliest : EPOCH_FLOOR;
        return { from, to: today, label: '全部', allTime: true };
    }
    if (KEY_YEAR.has(key))
        return { from: yearStart(today), to: today, label: '今年', allTime: false };
    if (KEY_MONTH.has(key))
        return { from: monthStart(today), to: today, label: '本月', allTime: false };
    if (KEY_PREV_MONTH.has(key)) {
        const { from, to } = previousMonthRange(today);
        return { from, to, label: '上月', allTime: false };
    }
    if (KEY_WEEK.has(key))
        return { from: weekStart(today), to: today, label: '本周', allTime: false };
    if (KEY_TODAY.has(key))
        return { from: today, to: today, label: '今天', allTime: false };
    if (KEY_YESTERDAY.has(key)) {
        const day = shiftDays(today, -1);
        return { from: day, to: day, label: '昨天', allTime: false };
    }
    const days = recentDays(key) || DEFAULT_RANGE_DAYS;
    return {
        from: shiftDays(today, -(days - 1)),
        to: today,
        label: `近 ${days} 天`,
        allTime: false,
    };
}

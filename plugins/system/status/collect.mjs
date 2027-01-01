import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import si from 'systeminformation';
import { runtimePaths } from 'migao';
import { avatar } from '../message-stats/avatar.mjs';
import { accountLabel } from '../account-label.mjs';
import { getNodeStats, getPerformance } from './perf.mjs';
import { num, hasNum, memoryUsed, displayAdapterName } from './format.mjs';
const cache = new Map();
let lastThrottle = null;
let lastThrottleMs = null;
const avatarCache = new Map();
const AUX = new Set(['stdin', 'mock']);
// QQBot reports placeholders for bot events, and its 0/0 fallback is a tiny
// generic image. Keep every plausible source and try them in order; a failed
// remote URL must not prevent the QQ-number fallback from being attempted.
function avatarCandidatesFor(id, live, archive) {
    const placeholder = /^https?:\/\/thirdqq\.qlogo\.cn\/bqqthird(?:\/|$)/i;
    const lowRes = /\/qqapp\/[^/]+\/0\/0(?:\?|$)/i;
    const usable = (value) => typeof value === 'string' && value.trim() && !placeholder.test(value.trim()) && !lowRes.test(value.trim());
    const candidates = [];
    const add = (value) => {
        if (!usable(value))
            return;
        const url = value.trim();
        if (!candidates.includes(url))
            candidates.push(url);
    };
    add(live?.info?.avatar);
    add(live?.avatar);
    add(archive?.avatar);
    if (/^\d{5,12}$/.test(String(id)))
        candidates.push(`https://q1.qlogo.cn/g?b=qq&nk=${id}&s=140`);
    const appid = live?.info?.appid || live?.info?.appId;
    if (appid)
        candidates.push(`https://q.qlogo.cn/qqapp/${appid}/0/0`);
    return [...new Set(candidates)];
}
function avatarSourceFor(id, live, archive) {
    return avatarCandidatesFor(id, live, archive)[0] || '';
}
export { avatarSourceFor, avatarCandidatesFor };
function withTimeout(promise, ms, fallback) {
    let timer;
    return Promise.race([
        Promise.resolve(promise).catch(() => fallback),
        new Promise((resolve) => {
            timer = setTimeout(() => resolve(fallback), ms);
            timer.unref?.();
        }),
    ]).finally(() => clearTimeout(timer));
}
async function cached(key, ttl, work, fallback, force = false) {
    const hit = cache.get(key);
    if (!force && hit && Date.now() - hit.at < ttl)
        return hit.value;
    const value = await withTimeout(Promise.resolve().then(work), 4000, fallback);
    cache.set(key, { at: Date.now(), value });
    return value;
}
export function clearCollectCache() {
    cache.clear();
    avatarCache.clear();
    lastThrottle = null;
    lastThrottleMs = null;
}
function parseRedisInfo(text) {
    const out = {};
    for (const line of String(text ?? '').split(/\r?\n/)) {
        const i = line.indexOf(':');
        if (i > 0)
            out[line.slice(0, i)] = line.slice(i + 1);
    }
    return out;
}
function linuxThermal() {
    const result = { crit: null, max: null };
    if (process.platform !== 'linux')
        return result;
    try {
        const hwmons = fs.readdirSync('/sys/class/hwmon');
        for (const h of hwmons) {
            const base = `/sys/class/hwmon/${h}`;
            let name = '';
            try {
                name = fs.readFileSync(`${base}/name`, 'utf8').trim();
            }
            catch { }
            if (!/coretemp|k10temp|zenpower|cpu_thermal/i.test(name))
                continue;
            const read = (file) => {
                try {
                    const v = Number(fs.readFileSync(`${base}/${file}`, 'utf8').trim());
                    return Number.isFinite(v) ? v / 1000 : null;
                }
                catch {
                    return null;
                }
            };
            const temp = read('temp1_input');
            const crit = read('temp1_crit') ?? read('temp1_max');
            if (temp != null && result.crit == null) {
                result.crit = crit;
                result.max = read('temp1_max');
            }
        }
    }
    catch { }
    return result;
}
// Throttle counters change continuously, so do not put them in the 10 minute
// static hardware cache.
function readThrottle() {
    const result = { count: null, totalMs: null, maxMs: null };
    if (process.platform !== 'linux')
        return result;
    const read = (file) => {
        try {
            const v = Number(fs.readFileSync(`/sys/devices/system/cpu/cpu0/thermal_throttle/${file}`, 'utf8').trim());
            return Number.isFinite(v) ? v : null;
        }
        catch {
            return null;
        }
    };
    result.count = read('package_throttle_count');
    result.totalMs = read('package_throttle_total_time_ms');
    result.maxMs = read('package_throttle_max_time_ms');
    return result;
}
async function getStatic(deps, force = false) {
    return cached('static', 10 * 60_000, async () => {
        const [osInfo, sys, cpu, time, iface] = await Promise.all([
            withTimeout(si.osInfo(), 4000, {}),
            withTimeout(si.system(), 4000, {}),
            withTimeout(si.cpu(), 4000, {}),
            withTimeout(si.time(), 4000, {}),
            withTimeout(si.networkInterfaceDefault(), 2000, ''),
        ]);
        return {
            osInfo, sys, cpu, time, iface,
            thermal: linuxThermal(),
        };
    }, {}, force);
}
async function collectHardware(deps, staticInfo, force = false) {
    const [load, temp, currentSpeed, mem, fsSize, diskIO, net, proc] = await Promise.all([
        cached('load', 3500, () => si.currentLoad(), {}, force),
        cached('temp', 7000, () => si.cpuTemperature(), {}, force),
        cached('speed', 3500, () => si.cpuCurrentSpeed(), {}, force),
        cached('mem', 3500, () => si.mem(), {}, force),
        cached('fsSize', 30_000, () => si.fsSize(), [], force),
        cached('diskIO', 3500, () => si.disksIO(), {}, force),
        cached('net', 3500, () => si.networkStats(staticInfo?.iface || '*'), [], force),
        cached('proc', 25_000, () => si.processes(), { all: 0, list: [] }, force),
    ]);
    return { load, temp, currentSpeed, mem, fsSize, diskIO, net, proc };
}
function pickNetwork(list, preferred) {
    const arr = Array.isArray(list) ? list : list ? [list] : [];
    if (!arr.length)
        return null;
    if (preferred) {
        const match = arr.find((n) => n.iface === preferred);
        if (match)
            return match;
    }
    return arr.slice().sort((a, b) => (a.operstate === 'up' ? 0 : 1) - (b.operstate === 'up' ? 0 : 1))[0] || null;
}
function collectDisks(fsSize) {
    const sorted = (Array.isArray(fsSize) ? fsSize : [])
        .filter((d) => d && num(d.size) > 1024 * 1024)
        .filter((d) => !['overlay', 'squashfs', 'efivarfs', 'tmpfs'].includes(String(d.type || '').toLowerCase()))
        .filter((d) => !String(d.mount || '').startsWith('/sys/') && !String(d.mount || '').startsWith('/proc/') && !String(d.mount || '').startsWith('/dev/'))
        .filter((d) => !String(d.mount || '').includes('/docker/rootfs/'))
        .sort((a, b) => num(b.size) - num(a.size));
    return {
        total: sorted.length,
        list: sorted.slice(0, 4).map((d) => ({
            mount: d.mount || d.fs || '—', type: d.type || d.fs || '',
            size: num(d.size), used: num(d.used), available: num(d.available), use: num(d.use),
        })),
    };
}
function collectProcesses(proc) {
    const list = Array.isArray(proc?.list) ? proc.list : [];
    const rows = list.map((p) => {
        const pid = num(p.pid);
        const current = pid === process.pid;
        const related = current || num(p.parentPid) === process.pid;
        return {
            pid, name: p.name || '—', cpu: num(p.cpu), mem: num(p.memRss) * 1024,
            current, related, label: current ? 'MiGao 主进程' : related ? '框架子进程' : p.name || '—',
        };
    });
    const top = rows.slice().sort((a, b) => b.mem - a.mem).slice(0, 12);
    const related = rows.filter((r) => r.related).slice(0, 6);
    return {
        all: num(proc?.all), running: num(proc?.running), sleeping: num(proc?.sleeping),
        blocked: num(proc?.blocked), top, related,
    };
}
async function collectRedis(deps, force = false) {
    return cached('redis', 25_000, async () => {
        const redis = deps?.redis ?? globalThis.redis;
        const fallback = {
            available: false, connected: false, kind: '不可用', version: '—', memory: '—',
            memoryPeak: '—', clients: '—', blocked: '—', db: '—', keys: '—', expires: '—',
            avgTtl: '—', commands: '—', ops: '—', hitRate: '—', uptime: '—',
        };
        if (!redis)
            return fallback;
        const Memory = deps?.MemoryRedis;
        const memory = (typeof Memory === 'function' && redis instanceof Memory) || redis?.constructor?.name === 'MemoryRedis';
        const info = await withTimeout(Promise.resolve().then(() => redis.info?.()), 1500, '');
        const map = parseRedisInfo(info);
        const connected = redis?.isOpen !== false && redis?.isReady !== false;
        const configuredDb = Number(deps?.cfg?.redis?.db);
        const dbIndex = Number.isSafeInteger(configuredDb) && configuredDb >= 0 ? configuredDb : Number(redis?.options?.database ?? 0);
        const dbMatch = String(map[`db${dbIndex}`] ?? '').match(/keys=(\d+)(?:,expires=(\d+))?(?:,avg_ttl=(\d+))?/);
        const hits = num(map.keyspace_hits), misses = num(map.keyspace_misses);
        return {
            available: true, connected,
            kind: memory ? (connected ? '内存存储 · 降级' : '内存存储 · 不可用') : connected ? 'Redis · 已连接' : 'Redis · 连接异常',
            version: map.redis_version || '—', memory: map.used_memory_human || '—',
            memoryPeak: map.used_memory_peak_human || '—', clients: map.connected_clients || '—',
            blocked: map.blocked_clients || '0', db: dbMatch ? `${dbMatch[1]} keys` : '—',
            keys: dbMatch?.[1] || '—', expires: dbMatch?.[2] || '—', avgTtl: dbMatch?.[3] || '—',
            commands: map.total_commands_processed || '—', ops: map.instantaneous_ops_per_sec || '—',
            hitRate: hits + misses > 0 ? `${((hits / (hits + misses)) * 100).toFixed(1)}%` : '—',
            uptime: map.uptime_in_seconds ? fmtDuration(map.uptime_in_seconds) : '—',
        };
    }, { available: false, connected: false, kind: '不可用' }, force);
}
function fmtDuration(seconds) {
    let s = Math.max(0, Math.floor(num(seconds)));
    const d = Math.floor(s / 86400);
    s -= d * 86400;
    const h = Math.floor(s / 3600);
    s -= h * 3600;
    const m = Math.floor(s / 60);
    return d ? `${d}天 ${h}时` : h ? `${h}时 ${m}分` : `${m}分`;
}
async function collectSqlite(deps, force = false) {
    return cached('sqlite', 12_000, async () => {
        const stats = deps?.Bot?.statistics;
        const enabled = Boolean(stats?.config?.enabled);
        if (!stats || !enabled)
            return { available: false, enabled, waiting: Boolean(stats?.waitingForStart), dashboard: null, monitor: null };
        const [dashboard, monitor] = await Promise.all([
            typeof stats.dashboard === 'function' ? withTimeout(Promise.resolve().then(() => stats.dashboard()), 1800, null) : null,
            typeof stats.monitor === 'function' ? withTimeout(Promise.resolve().then(() => stats.monitor()), 1800, null) : null,
        ]);
        return {
            available: Boolean(dashboard || (monitor && !monitor.offline)), enabled,
            waiting: Boolean(stats.waitingForStart), startAt: stats.config?.start_at || '',
            dashboard, monitor: monitor || {},
        };
    }, { available: false, enabled: false, dashboard: null, monitor: null }, force);
}
function collectRender(deps, sqlite) {
    let status = {};
    try {
        status = deps?.renderService?.status?.() || {};
    }
    catch { }
    const backends = (Array.isArray(status.backends) ? status.backends : []).map((b) => {
        const runtime = b.runtime;
        const runtimeState = typeof runtime === 'string' ? runtime : runtime?.ready === false ? '未就绪' : runtime?.running ? '运行中' : '已加载';
        return { id: b.id || '—', type: b.type || 'image', failures: num(b.failures), runtimeState, capabilities: b.capabilities || [] };
    });
    const todayRaw = sqlite?.dashboard?.render || null;
    const today = todayRaw ? {
        count: num(todayRaw.n), ok: num(todayRaw.ok), fail: num(todayRaw.n) - num(todayRaw.ok),
        successRate: num(todayRaw.n) ? (num(todayRaw.ok) / num(todayRaw.n)) * 100 : 0,
        avgMs: todayRaw.ms == null ? null : num(todayRaw.ms),
        cacheHits: num(todayRaw.hits), cacheHitRate: num(todayRaw.n) ? (num(todayRaw.hits) / num(todayRaw.n)) * 100 : 0,
    } : null;
    const cache = status.cache || {};
    return {
        backends, preferred: deps?.cfg?.renderer?.name || backends[0]?.id || '—',
        active: num(status.active), pending: num(status.pending), waiting: num(status.waiting),
        concurrency: status.concurrency ?? null, stopping: Boolean(status.stopping),
        fallbacks: Array.isArray(status.fallbacks) ? status.fallbacks : [],
        cache: {
            enabled: cache.enabled !== false, entries: num(cache.entries), bytes: num(cache.bytes),
            maxBytes: num(cache.maxBytes), hits: num(cache.hits), misses: num(cache.misses), disk: Boolean(cache.disk),
        },
        today,
    };
}
async function collectAccounts(deps, sqlite, force = false) {
    const Bot = deps?.Bot;
    const stats = deps?.Bot?.statistics;
    const dashboard = sqlite?.dashboard;
    const archived = new Map();
    for (const a of dashboard?.accounts || [])
        archived.set(String(a.bot), a);
    const liveIds = [...(Bot?.uin ?? [])].map(String);
    const ids = new Set([...liveIds, ...archived.keys()]);
    for (const id of AUX)
        ids.delete(id);
    const statusMap = new Map();
    for (const adapter of Bot?.adapter ?? []) {
        try {
            const list = adapter?.status?.();
            if (Array.isArray(list))
                for (const row of list) {
                    const key = String(row.uin || row.appid || '');
                    if (key)
                        statusMap.set(key, row);
                }
        }
        catch { }
    }
    const out = [];
    for (const id of ids) {
        const live = Bot?.bots?.[id];
        const archive = archived.get(id);
        const adapter = live?.adapter || live?.version;
        const adapterName = displayAdapterName(adapter?.name || adapter?.id || archive?.adapter || '未知适配器');
        const status = statusMap.get(id);
        const adapterOffline = ['failed', 'disconnected', 'stopped'].includes(status?.state);
        const online = status?.state === 'connected' || status?.state === 'connected-unverified' ||
            (liveIds.includes(id) && !adapterOffline);
        let state = online ? '在线' : '离线';
        if (status?.state === 'connected-unverified')
            state = '在线（未验证）';
        else if (['connecting', 'pending', 'webhook-awaiting'].includes(status?.state))
            state = '连接中';
        else if (['failed', 'disconnected', 'stopped'].includes(status?.state))
            state = status.state === 'failed' ? '连接异常' : '离线';
        const contacts = {
            friends: live?.fl && Number.isFinite(live.fl.size) ? live.fl.size : null,
            groups: live?.gl && Number.isFinite(live.gl.size) ? live.gl.size : null,
            members: (() => {
                if (!live?.gl || typeof live.gl.values !== 'function')
                    return null;
                let total = 0, known = false;
                for (const g of live.gl.values()) {
                    const n = num(g?.group_member_num ?? g?.member_count ?? g?.memberCount);
                    if (n > 0) {
                        total += n;
                        known = true;
                    }
                }
                return known ? total : null;
            })(),
        };
        const queue = status?.queue || null;
        const avatarSources = avatarCandidatesFor(id, live, archive);
        const avatarSource = avatarSources[0] || '';
        const periods = archive?.periods || null;
        const currentPeriod = periods ? (archive.periods.find((p) => p.day === dashboard?.today) || periods[0]) : null;
        const yesterdayPeriod = periods ? periods[1] : null;
        const totalPeriod = periods ? periods[2] : null;
        out.push({
            id, name: live?.nickname || archive?.nickname || '', label: accountLabel(id, archive?.nickname, Bot, adapterName),
            avatar: avatarSource, avatarSources, adapter: adapterName, protocol: live?.version?.version || live?.version?.name || '',
            version: live?.version?.version || '', state, online, configured: liveIds.includes(id),
            uptime: live?.stat?.start_time ? Math.max(0, Date.now() / 1000 - num(live.stat.start_time)) : null,
            contacts, queue, periods, currentPeriod, yesterdayPeriod, totalPeriod, archived: Boolean(archive),
            reason: status?.reason || '',
        });
    }
    const root = stats?.dir || path.join(os.tmpdir(), 'migao-status-avatars');
    const hosts = deps?.Bot?.statistics?.config?.ranking?.avatar_hosts ?? deps?.cfg?.statistics?.ranking?.avatar_hosts ?? [];
    await Promise.all(out.map(async (a) => {
        const sources = a.avatarSources || (a.avatar ? [a.avatar] : []);
        if (!sources.length || /^data:image\//i.test(a.avatar))
            return;
        const key = `${a.id}:${sources.join('|')}`;
        const hit = avatarCache.get(key);
        if (hit && Date.now() - hit.at < (hit.value ? 10 * 60_000 : 60_000)) {
            a.avatar = hit.value;
            return;
        }
        let value = '';
        for (const source of sources) {
            value = await withTimeout(avatar(source, root, { hosts }), 1600, '');
            if (value)
                break;
        }
        avatarCache.set(key, { at: Date.now(), value });
        a.avatar = value;
    }));
    return out.sort((a, b) => Number(b.online) - Number(a.online) || a.label.localeCompare(b.label, 'zh-CN'));
}
function messagesFrom(dashboard, sqlite, deps) {
    if (dashboard) {
        const all = Array.isArray(dashboard.all) ? dashboard.all : [];
        return {
            available: true, today: all[0] || null, yesterday: all[1] || null, total: all[2] || null,
            trend: (dashboard.trend || []).map((row) => ({ ...row })),
            waiting: Boolean(sqlite?.waiting), startAt: sqlite?.startAt || '',
        };
    }
    return { available: false, waiting: Boolean(sqlite?.waiting), startAt: sqlite?.startAt || '', today: null, yesterday: null, total: null, trend: [] };
}
function readHostPid(file) {
    try {
        const value = Number(fs.readFileSync(file, 'utf8').trim());
        return Number.isSafeInteger(value) && value > 0 ? value : null;
    }
    catch {
        return null;
    }
}
function pidAlive(pid) {
    if (!Number.isSafeInteger(pid) || pid <= 0)
        return false;
    try {
        process.kill(pid, 0);
        return true;
    }
    catch {
        return false;
    }
}
function processUptimeFromRow(row) {
    if (!row?.started)
        return null;
    const at = new Date(String(row.started).replace(' ', 'T')).getTime();
    return Number.isFinite(at) ? Math.max(0, (Date.now() - at) / 1000) : null;
}
function hostProcessLabel(source) {
    if (source === 'icqq')
        return { label: 'QQ适配器', name: 'MiGao-ICQQ' };
    if (source === 'qqbot')
        return { label: 'QQBot适配器', name: 'MiGao-QQBot' };
    return { label: `${displayAdapterName(source)}适配器`, name: `MiGao-${source.toUpperCase()}` };
}
export async function collectFrameworkProcesses(deps, node, proc) {
    const paths = deps?.runtimePaths || runtimePaths();
    const hostRoot = path.join(paths.run, 'hosts');
    const adapterRoot = path.join(hostRoot, 'adapters');
    const osRows = new Map();
    for (const row of Array.isArray(proc?.list) ? proc.list : []) {
        const pid = num(row?.pid);
        if (pid)
            osRows.set(pid, row);
    }
    const isolation = (() => {
        try {
            return deps?.cfg?.isolation?.() || { stats: false, adapters: false };
        }
        catch {
            return { stats: false, adapters: false };
        }
    })();
    const rows = [{
            id: 'core', role: 'core', label: '主进程', name: 'MiGao', pid: process.pid,
            state: '运行中', online: true,
            cpuPercent: node.cpuPercent,
            rss: node.memory.rss, heapUsed: node.memory.heapUsed, heapTotal: node.memory.heapTotal,
            heapLimit: node.heap?.heap_size_limit ?? null,
            uptime: process.uptime(), eventLoop: node.eventLoop, queue: null,
        }];
    const sources = new Set();
    for (const source of deps?.Bot?.adapters?.connections?.keys?.() || [])
        sources.add(String(source));
    for (const proxy of deps?.Bot?.adapter || []) {
        if (proxy?.source && !AUX.has(String(proxy.source)))
            sources.add(String(proxy.source));
    }
    try {
        for (const entry of fs.readdirSync(adapterRoot, { withFileTypes: true }))
            if (entry.isDirectory())
                sources.add(entry.name);
    }
    catch { }
    const order = ['icqq', 'qqbot'];
    const sortedSources = isolation.adapters === false ? [] : [...sources].filter((s) => !AUX.has(s)).sort((a, b) => {
        const ia = order.indexOf(a), ib = order.indexOf(b);
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    });
    const adapterWork = Promise.all(sortedSources.map(async (source) => {
        const pid = readHostPid(path.join(adapterRoot, source, 'pid'));
        let metrics = null;
        try {
            metrics = await withTimeout(deps?.Bot?.adapters?.hostMetrics?.(source) ?? null, 1500, { offline: true });
        }
        catch { }
        return { source, pid, metrics };
    }));
    const statsWork = isolation.stats === true
        ? (async () => {
            const pid = readHostPid(path.join(hostRoot, 'stats', 'pid'));
            let metrics = null;
            try {
                metrics = await withTimeout(deps?.Bot?.statistics?.hostMetrics?.() ?? null, 1500, { offline: true });
            }
            catch { }
            return { pid, metrics };
        })()
        : Promise.resolve(null);
    const [adapterRows, statsRow] = await Promise.all([adapterWork, statsWork]);
    for (const { source, pid, metrics } of adapterRows) {
        const osRow = pid ? osRows.get(pid) : null;
        const rpcOnline = Boolean(metrics && !metrics.offline);
        const rpcPid = Number(metrics?.pid);
        const finalPid = Number.isSafeInteger(rpcPid) && rpcPid > 0 ? rpcPid : pid;
        const alive = rpcOnline || Boolean(finalPid && (osRows.has(finalPid) || pidAlive(finalPid)));
        const meta = hostProcessLabel(source);
        rows.push({
            id: source, role: 'adapter', source,
            label: meta.label, name: meta.name, pid: finalPid,
            state: rpcOnline ? '运行中' : alive ? '未连接' : '未运行',
            online: rpcOnline,
            cpuPercent: metrics?.cpuPercent ?? (osRow ? num(osRow.cpu) : null),
            rss: metrics?.memory?.rss ?? (osRow ? num(osRow.memRss) * 1024 : null),
            heapUsed: metrics?.memory?.heapUsed ?? null,
            heapTotal: metrics?.memory?.heapTotal ?? null,
            heapLimit: null,
            uptime: metrics?.uptime ?? (osRow ? processUptimeFromRow(osRow) : null),
            eventLoop: metrics?.eventLoop ?? null,
            queue: metrics?.queue ?? null,
            coreConnected: metrics?.coreConnected ?? rpcOnline,
        });
    }
    if (statsRow) {
        const { pid, metrics } = statsRow;
        const osRow = pid ? osRows.get(pid) : null;
        const rpcOnline = Boolean(metrics && !metrics.offline);
        const rpcPid = Number(metrics?.pid);
        const finalPid = Number.isSafeInteger(rpcPid) && rpcPid > 0 ? rpcPid : pid;
        const alive = rpcOnline || Boolean(finalPid && (osRows.has(finalPid) || pidAlive(finalPid)));
        rows.push({
            id: 'stats', role: 'stats', label: '统计服务', name: 'MiGao-Stats',
            pid: finalPid,
            state: rpcOnline ? '运行中' : alive ? '未连接' : '未运行',
            online: rpcOnline,
            cpuPercent: metrics?.cpuPercent ?? (osRow ? num(osRow.cpu) : null),
            rss: metrics?.memory?.rss ?? (osRow ? num(osRow.memRss) * 1024 : null),
            heapUsed: metrics?.memory?.heapUsed ?? null,
            heapTotal: metrics?.memory?.heapTotal ?? null,
            heapLimit: null,
            uptime: metrics?.uptime ?? (osRow ? processUptimeFromRow(osRow) : null),
            eventLoop: metrics?.eventLoop ?? null,
            queue: metrics?.queue ?? null,
            recovery: metrics?.recovery ?? null,
        });
    }
    const totalRss = rows.reduce((sum, p) => sum + (hasNum(p.rss) ? num(p.rss) : 0), 0);
    return {
        list: rows,
        count: rows.length,
        running: rows.filter((p) => p.state === '运行中' || p.state === '未连接').length,
        online: rows.filter((p) => p.online).length,
        totalRss,
    };
}
export async function collectBase(deps = {}, { force = false } = {}) {
    const staticInfo = await getStatic(deps, force);
    const [hardware, redis, sqlite] = await Promise.all([
        collectHardware(deps, staticInfo, force), collectRedis(deps, force), collectSqlite(deps, force),
    ]);
    const accountList = await collectAccounts(deps, sqlite, force);
    const node = getNodeStats();
    const cpuStatic = staticInfo.cpu || {};
    const cpu = hardware.load || {};
    const temp = hardware.temp || {};
    const speed = hardware.currentSpeed || {};
    const mem = hardware.mem || {};
    const fsSize = hardware.fsSize || [];
    const diskIO = hardware.diskIO || {};
    const net = pickNetwork(hardware.net, staticInfo.iface);
    const thermal = staticInfo.thermal || {};
    const cpuTemp = num(temp.main) || num(temp.max) || 0;
    const throttle = readThrottle();
    const throttled = (throttle.count != null && lastThrottle != null && throttle.count > lastThrottle) ||
        (throttle.totalMs != null && lastThrottleMs != null && throttle.totalMs > lastThrottleMs);
    if (throttle.count != null)
        lastThrottle = throttle.count;
    if (throttle.totalMs != null)
        lastThrottleMs = throttle.totalMs;
    const coreLoads = (Array.isArray(cpu.cpus) ? cpu.cpus : []).slice(0, 32).map((c, i) => ({
        core: i, load: num(c.load), speed: Array.isArray(speed.cores) ? speed.cores[i] : null,
    }));
    const { list: disks, total: disksTotal } = collectDisks(fsSize);
    const processes = collectProcesses(hardware.proc);
    const frameworkProcesses = await collectFrameworkProcesses(deps, node, hardware.proc);
    processes.framework = frameworkProcesses;
    const framework = {
        version: deps?.cfg?.package?.real_version || deps?.cfg?.package?.version || '0.0.0',
        node: process.version, v8: node.v8, platform: process.platform, arch: process.arch,
        hostname: staticInfo.osInfo?.hostname || os.hostname(),
        os: {
            distro: staticInfo.osInfo?.distro || os.type(), release: staticInfo.osInfo?.release || '',
            kernel: staticInfo.osInfo?.kernel || os.release(), platform: staticInfo.osInfo?.platform || process.platform,
            arch: staticInfo.osInfo?.arch || process.arch,
        },
        system: { manufacturer: staticInfo.sys?.manufacturer || '', model: staticInfo.sys?.model || '' },
        cpu: {
            brand: cpuStatic.brand || cpuStatic.manufacturer || 'CPU', manufacturer: cpuStatic.manufacturer || '',
            cores: num(cpuStatic.cores) || os.cpus().length, physicalCores: num(cpuStatic.physicalCores) || 0,
            speed: num(cpuStatic.speed), speedMin: num(cpuStatic.speedMin), speedMax: num(cpuStatic.speedMax),
            currentSpeed: num(speed.avg), temp: cpuTemp, tempMax: num(temp.max) || null,
            tempCrit: thermal.crit, throttled, throttleCount: throttle.count, throttleMs: throttle.totalMs, throttleMaxMs: throttle.maxMs,
            load: num(cpu.currentLoad), loadUser: num(cpu.currentLoadUser), loadSystem: num(cpu.currentLoadSystem),
            loadIdle: num(cpu.currentLoadIdle), loadAvg: Array.isArray(cpu.avgLoad) && cpu.avgLoad.length ? cpu.avgLoad : (process.platform === 'linux' ? os.loadavg() : []),
            coresLoad: coreLoads,
        },
        mem: {
            total: num(mem.total), used: memoryUsed(mem), rawUsed: num(mem.used), active: num(mem.active),
            available: num(mem.available), cached: num(mem.buffcache), swapTotal: num(mem.swapTotal ?? mem.swaptotal),
            swapUsed: num(mem.swapUsed ?? mem.swapused), swapFree: num(mem.swapFree ?? mem.swapfree),
        },
        uptime: {
            system: num(staticInfo.time?.uptime) || os.uptime(), process: process.uptime(),
            processText: deps?.Bot?.getTimeDiff?.() || '',
        },
        disks,
        disksTotal,
        diskIO: {
            read: diskIO.rIO_sec, write: diskIO.wIO_sec, total: diskIO.tIO_sec,
            wait: diskIO.tWaitTime, busy: diskIO.busyPercent, waitPercent: diskIO.tWaitPercent,
        },
        network: net ? {
            iface: net.iface, state: net.operstate || '', speed: net.speed ?? null,
            rx_sec: net.rx_sec, tx_sec: net.tx_sec, rx_bytes: num(net.rx_bytes), tx_bytes: num(net.tx_bytes),
            rx_dropped: num(net.rx_dropped), tx_dropped: num(net.tx_dropped),
            rx_errors: num(net.rx_errors), tx_errors: num(net.tx_errors),
        } : null,
        redis,
        sqlite: {
            available: Boolean(sqlite.available), enabled: Boolean(sqlite.enabled), waiting: Boolean(sqlite.waiting),
            offline: Boolean(sqlite.monitor?.offline), startAt: sqlite.startAt || '',
            schema: sqlite.monitor?.schema ?? null, databaseBytes: sqlite.monitor?.databaseBytes ?? null,
            walBytes: sqlite.monitor?.walBytes ?? null, queue: num(sqlite.monitor?.queue),
            oldestMs: num(sqlite.monitor?.oldestMs), recovery: num(sqlite.monitor?.recovery),
            writeErrors: num(sqlite.monitor?.writeErrors), reports: num(sqlite.monitor?.reports),
            logCountFailures: num(sqlite.monitor?.logCountFailures),
        },
        render: collectRender(deps, sqlite),
        framework: {
            node: process.version, v8: node.v8,
            statsEnabled: Boolean(deps?.Bot?.statistics?.config?.enabled), statsWaiting: Boolean(sqlite.waiting),
            plugins: deps?.PluginsLoader?.priority?.length ?? 0,
            rules: (deps?.PluginsLoader?.priority ?? []).reduce((n, i) => n + (i.plugin?.rule?.length || 0), 0),
            tasks: deps?.PluginsLoader?.task?.length ?? 0,
            adapters: (deps?.Bot?.adapter ?? []).map((a) => a?.name || a?.id).filter(Boolean).map(displayAdapterName),
            auxiliary: (deps?.Bot?.adapter ?? []).map((a) => a?.id || a?.name).filter((x) => AUX.has(String(x))),
            renderers: (deps?.renderService?.renderers ? [...deps.renderService.renderers.keys()] : []),
            rss: node.memory.rss, heapUsed: node.memory.heapUsed, heapTotal: node.memory.heapTotal,
            heapLimit: node.heap?.heap_size_limit ?? null, cpuPercent: node.cpuPercent,
            eventLoop: node.eventLoop,
        },
        messages: messagesFrom(sqlite.dashboard, sqlite, deps),
        accounts: accountList,
        processes,
        performance: getPerformance(),
        time: Date.now(),
    };
    return framework;
}

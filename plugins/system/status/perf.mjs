import { channel } from 'node:diagnostics_channel';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import v8 from 'node:v8';
const WINDOW = 5 * 60_000;
const MAX_SAMPLES = 2000;
const state = {
    subscribed: false,
    samples: new Map(),
    loop: monitorEventLoopDelay({ resolution: 20 }),
    loopEnabled: false,
    cpuUsage: null,
    cpuAt: 0,
    elu: null,
};
function onTiming(message) {
    if (!message || typeof message !== 'object')
        return;
    const now = Date.now();
    for (const [name, value] of Object.entries(message)) {
        if (!Number.isFinite(value) || value < 0)
            continue;
        let list = state.samples.get(name);
        if (!list)
            state.samples.set(name, (list = []));
        list.push({ at: now, ms: value });
        if (list.length > MAX_SAMPLES)
            list.splice(0, list.length - MAX_SAMPLES);
    }
}
export function startPerf() {
    if (!state.subscribed) {
        channel('migao.status.timings').subscribe(onTiming);
        state.subscribed = true;
    }
    if (!state.loopEnabled) {
        state.loop.reset();
        state.loop.enable();
        state.loopEnabled = true;
    }
}
export function stopPerf() {
    if (state.subscribed) {
        channel('migao.status.timings').unsubscribe(onTiming);
        state.subscribed = false;
    }
    if (state.loopEnabled) {
        state.loop.disable();
        state.loopEnabled = false;
    }
}
export function resetPerf() {
    state.samples.clear();
    state.cpuUsage = null;
    state.cpuAt = 0;
    state.elu = null;
}
function percentile(sorted, p) {
    if (!sorted.length)
        return null;
    return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}
export function getPerformance() {
    const now = Date.now();
    const out = [];
    for (const [name, list] of state.samples) {
        while (list.length && now - list[0].at > WINDOW)
            list.shift();
        if (!list.length) {
            state.samples.delete(name);
            continue;
        }
        const values = list.map((x) => x.ms).sort((a, b) => a - b);
        const sum = values.reduce((a, b) => a + b, 0);
        out.push({
            name, count: values.length, avg: sum / values.length,
            p50: percentile(values, 0.5), p95: percentile(values, 0.95), last: list[list.length - 1].ms,
        });
    }
    return out.sort((a, b) => b.count - a.count);
}
export function getNodeStats() {
    const now = performance.now();
    const usage = process.cpuUsage();
    let cpuPercent = null;
    if (state.cpuUsage && now > state.cpuAt) {
        const user = usage.user - state.cpuUsage.user;
        const system = usage.system - state.cpuUsage.system;
        cpuPercent = Math.max(0, ((user + system) / 1000) / (now - state.cpuAt) * 100);
    }
    state.cpuUsage = usage;
    state.cpuAt = now;
    let elu = null;
    try {
        const current = performance.eventLoopUtilization();
        const previous = state.elu;
        elu = previous ? performance.eventLoopUtilization(current, previous) : current;
        state.elu = current;
    }
    catch { }
    let eventLoop = {
        mean: null, p50: null, p99: null, max: null,
        utilization: elu ? Math.max(0, Math.min(100, elu.utilization * 100)) : null,
    };
    if (state.loopEnabled) {
        const ns = (v) => (Number.isFinite(v) ? v / 1e6 : null);
        eventLoop = {
            ...eventLoop,
            mean: ns(state.loop.mean), p50: ns(state.loop.percentile(50)),
            p99: ns(state.loop.percentile(99)), max: ns(state.loop.max),
        };
    }
    const memory = process.memoryUsage();
    const heap = v8.getHeapStatistics();
    return { cpuPercent, eventLoop, memory, heap, v8: process.versions.v8 };
}

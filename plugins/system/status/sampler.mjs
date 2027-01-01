import { collectBase, clearCollectCache } from './collect.mjs';
import { buildAlerts } from './health.mjs';
import { memoryPercent } from './format.mjs';
import { startPerf, stopPerf, resetPerf } from './perf.mjs';
const KEY = Symbol.for('migao.status.sampler.v1');
const state = (globalThis[KEY] ||= {
    running: false, timer: null, deps: null, last: null, lastAt: 0,
    history: [], inFlight: null, interval: 5000,
});
function point(s) {
    return {
        at: s.time, cpu: s.cpu?.load ?? 0,
        mem: memoryPercent(s.mem),
        swap: s.mem?.swapTotal ? (s.mem.swapUsed / s.mem.swapTotal) * 100 : 0,
        rx: s.network?.rx_sec ?? null, tx: s.network?.tx_sec ?? null,
        read: s.diskIO?.read ?? null, write: s.diskIO?.write ?? null,
    };
}
async function refresh(deps, force = false) {
    if (state.inFlight)
        return state.inFlight;
    const run = (async () => {
        const s = await collectBase(deps, { force });
        const p = point(s);
        state.history.push(p);
        if (state.history.length > 60)
            state.history.splice(0, state.history.length - 60);
        s.history = state.history.slice();
        s.alerts = buildAlerts(s);
        state.last = s;
        state.lastAt = Date.now();
        return s;
    })();
    state.inFlight = run.finally(() => { state.inFlight = null; });
    return state.inFlight;
}
export async function startSampler(deps, { interval = 5000 } = {}) {
    state.deps = deps;
    state.interval = Math.max(1000, Number(interval) || 5000);
    if (state.running)
        return state.last || refresh(deps, true);
    state.running = true;
    startPerf();
    try {
        await refresh(deps, true);
    }
    catch { }
    if (!state.running)
        return state.last;
    state.timer = setInterval(() => {
        if (!state.running || state.inFlight)
            return;
        void refresh(state.deps, false).catch(() => { });
    }, state.interval);
    state.timer.unref?.();
    return state.last;
}
export function stopSampler() {
    state.running = false;
    if (state.timer)
        clearInterval(state.timer);
    state.timer = null;
    state.deps = null;
    stopPerf();
}
export function isSamplerRunning() {
    return state.running;
}
export async function getStatusSnapshot(deps, { ttl = 5000, force = false } = {}) {
    if (!force && state.last && Date.now() - state.lastAt < ttl && (!state.deps || state.deps === deps))
        return state.last;
    if (state.inFlight)
        return state.inFlight;
    return refresh(deps, force);
}
export function clearStatusCache() {
    state.last = null;
    state.lastAt = 0;
    state.history = [];
    state.inFlight = null;
    clearCollectCache();
    resetPerf();
}

// Backward-compatible facade for the status plugin. Collection and rendering
// live in plugins/system/status/ so the command entry stays small.
export { startSampler, stopSampler, getStatusSnapshot, clearStatusCache, isSamplerRunning } from './status/sampler.mjs';
export { buildStatusHtml, buildStatusProHtml, buildStatusText, buildStatusProText } from './status/views.mjs';
export { collectBase } from './status/collect.mjs';
export { buildAlerts, overallStatus } from './status/health.mjs';

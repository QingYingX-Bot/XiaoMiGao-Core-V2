import { channel } from 'node:diagnostics_channel'

// Process-local numeric durations only; no payloads, account IDs or plugin names.
export const timings = channel('migao.status.timings')

// Configuration must be unambiguous even on hosts outside China.
export function statisticsStart(value: unknown): number {
  if (value === undefined || value === '') return 0
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/.test(value))
    throw Error('statistics.start_at requires ISO 8601 with an explicit offset')
  const ms = Date.parse(value)
  if (!Number.isFinite(ms) || ms <= 0 || new Date(value.slice(0, 19) + 'Z').toISOString().slice(0, 19) !== value.slice(0, 19))
    throw Error('Invalid statistics.start_at')
  return ms
}

export function eventTime(x: any, now: number) {
  const t = Number(x) ? Number(x) * (Number(x) < 1e11 ? 1000 : 1) : Date.parse(x)
  return Number.isFinite(t) && t > 0 && t <= now + 300000 ? Math.floor(t) : now
}

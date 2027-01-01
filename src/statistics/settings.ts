import path from 'node:path'
import { readObject, mergeConfig, defaultRoot } from '../../src/bootstrap/config-layout.js'
import { runtimePaths } from '../../src/bootstrap/paths.js'
import { statisticsStart } from './start.js'

export function settings(paths: any = runtimePaths()) {
  const config = mergeConfig(
    readObject(path.join(defaultRoot, 'statistics.yaml')),
    readObject(path.join(paths.config, 'statistics.yaml')),
  )
  for (const [v, max] of [
    [config.database.batch_size, 5000],
    [config.identity.group_refresh_hours, 720],
    [config.cache.overview_ttl, 86400],
    [config.cache.ranking_ttl, 86400],
    [config.database.busy_timeout_ms, 30000],
    [config.ranking.max_rows, 100],
    [config.ranking.trend_days, 365],
    [config.media.concurrency, 8],
    [config.media.max_file_mb, 128],
    [config.media.max_total_mb, 1048576],
    [config.media.min_free_mb, 1048576],
  ])
    if (!Number.isSafeInteger(v) || v < 1 || v > max) throw Error('Invalid statistics limit')
  if (
    !['metadata', 'selective', 'full'].includes(config.media.mode) ||
    !Array.isArray(config.media.hosts) ||
    !Array.isArray(config.media.types) ||
    ![...config.media.hosts, ...config.media.types].every((x) => typeof x === 'string' && x.trim()) ||
    !['image', 'text'].includes(config.ranking.format)
  )
    throw Error('Invalid media policy')
  for (const v of [
    config.enabled,
    ...Object.values(config.capture),
    ...Object.values(config.policy),
    config.logging.private_content,
    config.ranking.avatar,
    config.cache.enabled,
  ])
    if (typeof v !== 'boolean') throw Error('Invalid statistics switch')
  new Intl.DateTimeFormat('sv-SE', { timeZone: config.timezone })
  const hours = config.database.backup_hours
  if (!Number.isInteger(hours) || hours < 0 || hours > 720) throw Error('Invalid backup interval')
  statisticsStart(config.start_at)
  return config
}

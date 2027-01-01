import { existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { runtimePaths } from '../bootstrap/paths.js'
import { pluginStatisticsParsers } from '../bootstrap/plugin-manifests.js'
import { lockDirectory, readInstance } from '../bootstrap/instance-guard.js'
import { Database } from '../../lib/storage/sqlite/database.js'
import { Statistics } from '../../lib/statistics/service.js'
import { settings } from '../../lib/statistics/settings.js'

export async function stats(args) {
  const [cmd, ...rest] = args
  const options = {}
  const deep = cmd === 'verify' && rest[0] === '--deep'
  if (deep) rest.shift()
  while (rest.length) {
    const flag = rest.shift(),
      k = flag.slice(2),
      v = rest.shift()
    if (
      cmd !== 'reparse' ||
      !flag.startsWith('--') ||
      Object.hasOwn(options, k) ||
      !['group', 'from', 'to'].includes(k) ||
      !v ||
      (k !== 'group' && !/^\d{4}-\d\d-\d\d$/.test(v))
    )
      throw Error('reparse [--group ID] [--from YYYY-MM-DD] [--to YYYY-MM-DD]')
    if (k !== 'group' && (!Number.isFinite(Date.parse(v)) || new Date(v).toISOString().slice(0, 10) !== v))
      throw Error('Invalid date')
    options[k] = v
  }
  if (options.from > options.to) throw Error('Invalid date range')
  if (!['status', 'verify', 'backup', 'reparse', 'rebuild', 'rollback'].includes(cmd))
    throw Error('用法 node migao.mjs stats status|verify|backup|reparse|rebuild|rollback')
  const paths = runtimePaths()
  if (readInstance(paths)) throw Error('运行中请通过框架统计服务查询或重算，离线 CLI 不与运行实例并写')
  if (!existsSync(path.join(path.dirname(paths.pending), 'statistics.sqlite'))) throw Error('尚无统计数据库')
  const release = lockDirectory(paths.data)
  try {
    if (['status', 'verify'].includes(cmd)) {
      const parsers = {}
      for (const item of pluginStatisticsParsers()) parsers[item.source] = await import(pathToFileURL(item.file).href)
      const db = new Database(path.dirname(paths.pending), settings(paths), true, parsers)
      try {
        const result = cmd === 'status' ? db.health() : db.verify({ deep })
        console.log(JSON.stringify({ schema: db.version, readonly: true, ...result }, null, 2))
        if (result.ok === false) process.exitCode = 1
      } finally {
        db.close()
      }
      return
    }
    const service = new Statistics(paths)
    service.offline = true
    if (!service.config.enabled) throw Error('统计未启用')
    try {
      await service.start()
      const result = ['reparse', 'rebuild', 'rollback'].includes(cmd)
        ? await service.rebuild({ ...options, rollback: cmd === 'rollback', reparse: cmd === 'reparse' })
        : await service.call(cmd)
      console.log(JSON.stringify(result, null, 2))
      if (result?.ok === false) process.exitCode = 1
    } finally {
      await service.close()
    }
  } finally {
    release()
  }
}

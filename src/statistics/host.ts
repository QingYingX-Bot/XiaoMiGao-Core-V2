import fs from 'node:fs/promises'
import path from 'node:path'
import { runtimePaths } from '../../src/bootstrap/paths.js'
import { runtimeDirectory } from '../../src/bootstrap/instance-config.js'
import { fileURLToPath } from 'node:url'
import { logEnabled, setLog, setLogDir, setLogProcess, logger, writeLog } from '../core/log.js'
import { sampleProcessMetrics } from '../core/process-metrics.js'
import cfg from '../core/config/index.js'
import { redisInit } from '../core/redis.js'
import { createStorage } from '../storage/redis/index.js'
import { Statistics } from './service.js'
import { settings } from './settings.js'
import { RpcServer } from '../adapters/ipc.js'
import { hostPaths } from '../adapters/paths.js'

export async function startStatsHost(): Promise<void> {
  process.umask(0o077)
  process.chdir(runtimeDirectory(fileURLToPath(new URL('../../', import.meta.url))))
  const paths = runtimePaths()
  setLogProcess('stats')
  setLogDir(paths.logs)
  setLog()
  cfg.initCfg({ watch: false })

  const redis = await redisInit()
  const storage = createStorage(redis, cfg.redis)
  const config = settings(paths)
  const statistics = new Statistics(paths, storage.statistics, config)
  await statistics.start()

  const files = hostPaths('stats', paths)
  await fs.mkdir(files.directory, { recursive: true, mode: 0o700 })
  await fs.writeFile(files.pid, String(process.pid), { mode: 0o600 })

  const server = new RpcServer({
    socketPath: files.socket,
    tokenFile: files.token,
    role: 'stats',
    expectedRoles: ['core', 'adapter'],
    onRequest: async (method, params) => {
      if (method === 'settings') return config
      if (method === 'host.metrics') {
        return {
          ...sampleProcessMetrics('stats'),
          queue: statistics.pending?.size ?? null,
          recovery: statistics.recovery?.count ?? null,
        }
      }
      if (method === 'capture') return statistics.capture(params?.meta, params?.input)
      if (method === 'delivery') return statistics.delivery(params?.meta, params?.results, params?.original, params?.parts)
      if (method === 'admit') return statistics.admit(params?.id)
      if (method === 'process') return statistics.process(params?.data)
      if (method === 'markDequeued') return statistics.markDequeued(params?.id)
      if (method === 'takeCounts') return statistics.takeCounts(params?.id, params?.log)
      if (method === 'logStats') {
        const line = params?.line
        if (typeof line === 'string' && logEnabled('info', 'Stats'))
          writeLog('info', 'Stats', params?.origin ? [params.origin, line] : [line])
        return
      }
      if (method === 'renderEvent') return statistics.renderEvent(params?.data)
      if (method === 'overview') return statistics.overview(params)
      if (method === 'rank') return statistics.rank(params)
      if (method === 'waterOverview') return statistics.waterOverview(params)
      if (method === 'waterMembers') return statistics.waterMembers(params)
      if (method === 'waterMember') return statistics.waterMember(params)
      if (method === 'waterGroups') return statistics.waterGroups(params)
      if (method === 'waterGroup') return statistics.waterGroup(params)
      if (method === 'waterScope') return statistics.waterScope(params)
      if (method === 'waterVisibility') return statistics.waterVisibility(params)
      if (method === 'lookupTarget') return statistics.lookupTarget(params)
      if (method === 'accountReport') return statistics.accountReport(params?.account)
      if (method === 'robots') return statistics.robots(params)
      if (method === 'commands') return statistics.commands(params)
      if (method === 'renderStats') return statistics.renderStats(params)
      if (method === 'group') return statistics.group(params)
      if (method === 'trend') return statistics.trend(params)
      if (method === 'member') return statistics.member(params)
      if (method === 'bot') return statistics.bot(params)
      if (method === 'dashboard') return statistics.dashboard()
      if (method === 'waterAdmin') return statistics.waterAdmin(params)
      if (method === 'waterDedupe') return statistics.waterDedupe(params)
      if (method === 'monitor') return statistics.monitor()
      if (method === 'health') return statistics.health()
      if (method === 'rebuild') return statistics.rebuild(params)
      throw new Error(`Unsupported statistics operation: ${method}`)
    },
  })
  await server.listen()

  let stopping = false
  const stop = async (code = 0) => {
    if (stopping) return
    stopping = true
    await server.close().catch(() => {})
    await statistics.close().catch(() => {})
    await fs.rm(files.pid, { force: true }).catch(() => {})
    try { await redis?.quit?.() } catch {}
    process.exit(code)
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => { void stop(0) })
  }
  process.on('uncaughtException', error => {
    logger.error(error)
    void stop(1)
  })
  process.on('unhandledRejection', error => {
    logger.error(error)
    void stop(1)
  })
  logger.mark(`独立统计进程已就绪 · pid=${process.pid}`)
}

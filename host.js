#!/usr/bin/env node
/** Dedicated statistics / adapter host entry used by process isolation. */
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
process.umask(0o077)
import { runtimeDirectory } from './src/bootstrap/instance-config.js'

process.chdir(runtimeDirectory(fileURLToPath(new URL('.', import.meta.url))))
if (!fs.existsSync(new URL('./lib/adapters/host.js', import.meta.url))) {
  console.error('lib/ 尚未构建，请先运行 node migao.mjs build')
  process.exit(1)
}
const kind = process.env.MIGAO_HOST_KIND || process.argv[2] || 'adapter'
if (kind === 'stats') {
  const { startStatsHost } = await import('./lib/statistics/host.js')
  await startStatsHost()
} else {
  const source = process.env.MIGAO_ADAPTER_SOURCE || process.argv[3] || process.argv[2]
  if (!['icqq', 'qqbot'].includes(String(source))) {
    console.error('未知适配器宿主：' + source)
    process.exit(1)
  }
  process.env.MIGAO_ADAPTER_HOST = String(source)
  const { startAdapterHost } = await import('./lib/adapters/host.js')
  await startAdapterHost(String(source))
}

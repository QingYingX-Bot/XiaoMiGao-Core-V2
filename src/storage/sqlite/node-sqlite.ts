import { createRequire } from 'node:module'
import type * as Sqlite from 'node:sqlite'

/**
 * Node 22/24 的 node:sqlite 仍会打印 ExperimentalWarning。
 * 框架依赖该内置模块提供统计 SQLite；这里只在加载瞬间过滤 SQLite 的实验性提示，
 * 其他 Node 警告保持原样。
 */
const require = createRequire(import.meta.url)
const originalEmitWarning = process.emitWarning
process.emitWarning = function (warning: any, ...args: any[]) {
  const message = typeof warning === 'string' ? warning : warning?.message
  if (/SQLite is an experimental feature/i.test(String(message || ''))) return
  return (originalEmitWarning as any).call(process, warning, ...args)
} as typeof process.emitWarning
let sqlite: typeof Sqlite
try {
  sqlite = require('node:sqlite') as typeof Sqlite
} finally {
  process.emitWarning = originalEmitWarning
}

export const DatabaseSync = sqlite.DatabaseSync
export const backup = sqlite.backup

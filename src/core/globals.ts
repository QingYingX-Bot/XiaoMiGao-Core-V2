import { runtimePaths } from '../../src/bootstrap/paths.js'
/** 全局变量注入；Mys-plugin 顶层代码依赖这些全局，必须在任何插件 import 之前完成 */
import { fileURLToPath } from 'node:url'
import { pluginRoot } from '../../src/bootstrap/plugin-paths.js'
import { logger } from './log.js'
import plugin from './plugin.js'
import segment, { extendSegment } from './segment.js'

export async function injectGlobals(bot: any, options: { renderer?: boolean } = {}) {
  const g = globalThis as any
  if (g.Bot && g.Bot !== bot && ['starting', 'ready', 'stopping'].includes(g.Bot.lifecycle?.state))
    throw new Error('An active framework runtime is already installed')
  bot.host = Object.freeze({ name: 'migao', installRoot: fileURLToPath(new URL('../../', import.meta.url)), runtimeRoot: process.cwd(), pluginRoot: pluginRoot(), paths: runtimePaths() })
  g.Bot = bot
  g.logger = logger
  g.plugin = plugin
  g.segment = segment
  if (options.renderer !== false) {
    const { default: Renderer } = await import('../render/Renderer.js')
    g.Renderer = Renderer
  }
  if (!g.start_type) g.start_type = 'internal'
  await extendSegment()
  return g
}

export function injectRedis(redis: any) {
  ;(globalThis as any).redis = redis
  return redis
}

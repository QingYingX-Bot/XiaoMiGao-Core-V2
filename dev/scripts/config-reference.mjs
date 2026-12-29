import fs from 'node:fs'
import path from 'node:path'
import { defaultRoot, readObject } from '../../src/bootstrap/config-layout.js'

const output = new URL('../../docs/configuration-reference.md', import.meta.url)
const lines = [
  '# MiGao 配置字段',
  '',
  '由 `pnpm docs:config` 从框架默认配置生成。只列框架默认值，不读取实例，也不导入第三方插件 schema。目录、优先级和校验见[配置指南](configuration.md)。',
  '',
  '生效列给出可靠的应用方式。热读指启用监听后，文件变更约 5 秒通过校验，后续读取使用新值。已创建的连接和任务仍需重启。PM2 表内为生成模板，生成时注入实例路径、进程名、解释器和环境。',
]
function effect(name, key) {
  if (name === 'statistics' && (key.startsWith('policy.') || key === 'timezone')) return '已有库执行重算'
  if (name === 'core' && key === 'perf.count_flush_ms') return '仅旧宿主兼容，新统计忽略'
  if (name === 'compat' && key.startsWith('legacy.')) return '热读（经 cfg.bot 暴露给旧插件）'
  if (name === 'pm2') return 'PM2 重载'
  if (['groups', 'permissions'].includes(name) || (name === 'logger' && (key === 'log_level' || key === 'log_retention_days' || key.startsWith('log_channels'))) ||
      (name === 'core' && ['no_handler_tip', 'no_handler_tip_prefix'].includes(key))) return '热读'
  return '重启'
}
function row(name, key, value) {
  if (Array.isArray(value) && value.length && typeof value[0] === 'object') return row(name, key + '[]', value[0])
  if (value && !Array.isArray(value) && typeof value === 'object' && Object.keys(value).length) {
    for (const [k, v] of Object.entries(value)) row(name, key ? key + '.' + k : k, v)
    return
  }
  lines.push('|`' + key + '`|`' + JSON.stringify(value).replaceAll('|', '&#124;') + '`|' + effect(name, key) + '|')
}
const entries = fs.readdirSync(defaultRoot, { recursive: true }).filter(f => f.endsWith('.yaml')).map(f => f.split(path.sep).join('/').slice(0, -5))
for (const name of entries.sort()) {
  lines.push('', '## ' + name + '.yaml', '', '|字段|默认值|生效|', '|---|---|---|')
  row(name, '', readObject(path.join(defaultRoot, name + '.yaml')))
}
const content = lines.join('\n') + '\n'
if (process.argv.includes('--check')) {
  if (fs.readFileSync(output, 'utf8') !== content) throw Error('配置字段文档需要重新生成')
} else fs.writeFileSync(output, content)
console.log('配置分区', entries.length, '字段', lines.filter(s => s.startsWith('|`')).length)

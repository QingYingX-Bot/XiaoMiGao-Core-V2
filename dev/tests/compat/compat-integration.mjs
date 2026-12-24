/**
 * 生态兼容层 · 真实内核集成测试
 *
 * 启动当前 MiGao 内核（bot.run + Mock 适配器 + plugins/compat 钩子），走完整链路：
 *
 *   Mock 适配器 → Bot.em → loader.deal → beforeMessage 钩子（plugins/compat）
 *     → 三个生态宿主 → 外来插件回复 → e.reply → Mock 适配器记录
 *
 * 同时验证「拦截」语义：同一个指令云崽插件也写了规则，兼容层命中后云崽插件不应再回复。
 *
 * 运行前需安装可选依赖：cd plugins/compat && pnpm install --ignore-scripts
 * 跑：node dev/tests/compat/compat-integration.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const RUN = path.join(ROOT, '.tmp-plugins-compat')
const original = process.cwd()

if (!fs.existsSync(path.join(ROOT, 'plugins/compat/node_modules/koishi'))) {
  console.log('跳过：未安装 plugins/compat 依赖（cd plugins/compat && pnpm install --ignore-scripts）')
  process.exit(0)
}

fs.rmSync(RUN, { recursive: true, force: true })
for (const dir of ['config', 'plugins', 'logs', 'data', 'temp', 'runtime']) fs.mkdirSync(path.join(RUN, dir), { recursive: true })
process.chdir(RUN)
process.env.MIGAO_CONFIG_DIR = 'config'
process.env.MIGAO_PLUGINS_DIR = 'plugins'
process.env.MIGAO_MOCK = '1'
process.env.MIGAO_REDIS = 'memory'
process.env.JIULI_GS_COMPAT_DATA = path.join(RUN, 'data/gsuid_compat')

try {
  fs.symlinkSync(path.join(ROOT, 'plugins/compat'), path.join(RUN, 'plugins/compat'), 'junction')
} catch (err) {
  console.error('无法为 plugins/compat 建立 junction：', err?.message)
  process.exit(1)
}

const copyTree = (from, to) => {
  fs.mkdirSync(to, { recursive: true })
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.isSymbolicLink()) continue
    const src = path.join(from, entry.name)
    const dest = path.join(to, entry.name)
    if (entry.isDirectory()) copyTree(src, dest)
    else fs.copyFileSync(src, dest)
  }
}
copyTree(path.join(ROOT, 'plugins/adapter'), path.join(RUN, 'plugins/adapter'))

/* 配置：当前实例配置布局 */
fs.writeFileSync('config/plugins.yaml', 'file_watch: false\nlog_level: off\nbuiltin_adapters: [mock]\nplugin_load_timeout: 40\n')
fs.writeFileSync('config/permissions.yaml', 'master:\n  - "mock:10001"\n')
fs.writeFileSync('config/server.yaml', 'port: 0\nurl: http://127.0.0.1/\n')
fs.writeFileSync('config/statistics.yaml', 'enabled: false\n')
fs.writeFileSync(
  'config/compat.yaml',
  ['enabled: true', 'timeout_ms: 10000', 'intercept: true', 'ecosystems:', '  koishi:', '    enabled: true', '  gscore:', '    enabled: true', '  astrbot:', '    enabled: true', ''].join('\n'),
)

/* 云崽插件探针：与外来插件抢同一个指令 */
fs.mkdirSync('plugins/探针', { recursive: true })
fs.writeFileSync(
  'plugins/探针/index.js',
  `import { JiuLiPlugin } from 'jiuli'
export default class CompatProbe extends JiuLiPlugin {
  constructor() {
    super({
      name: '兼容探针',
      dsc: '与外来插件抢同一指令',
      rule: [
        { reg: '^jl测试', fnc: 'koishiProbe' },
        { reg: '^gs查询深渊', fnc: 'gsProbe' },
        { reg: '^#探针$', fnc: 'alive' },
      ],
    })
  }
  async koishiProbe() { return this.reply('[云崽插件] 也匹配到了 jl测试') }
  async gsProbe() { return this.reply('[云崽插件] 也匹配到了 gs查询深渊') }
  async alive() { return this.reply('[云崽插件] 探针存活') }
}
`,
)

const sleep = ms => new Promise(r => setTimeout(r, ms))
const results = []
const check = (name, ok, extra) => {
  results.push({ name, ok })
  console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ` — ${extra}` : ''}`)
}

const { default: Bot } = await import('../../../lib/core/bot.js')
const { injectGlobals } = await import('../../../lib/core/globals.js')
const { setLog } = await import('../../../lib/core/log.js')
const compat = (await import('../../../src/ecosystems/index.js')).compat
setLog('off')
const bot = new Bot()
await injectGlobals(bot)
const startedAt = Date.now()
await bot.run()

for (let i = 0; i < 100 && !globalThis.__migao_mock_emit; i++) await sleep(100)

/** 等三个宿主就绪（koishi 首次 import + 两个 Python 进程启动都要时间） */
let status
for (let i = 0; i < 60; i++) {
  await sleep(1000)
  status = compat.status()
  if (status.hosts.length >= 3 && status.hosts.every(h => (h.plugins ?? 0) > 0)) break
}
check(
  '三个生态宿主都加载到插件',
  status?.hosts?.length >= 3 && status.hosts.every(h => (h.plugins ?? 0) > 0),
  JSON.stringify(status?.hosts?.map(h => `${h.id}:${h.plugins ?? 0}`)),
)
check('宿主启动未报错', status?.hosts?.every(h => h.ok !== false), JSON.stringify(status?.hosts?.map(h => h.error).filter(Boolean)))
check(`宿主就绪耗时 ${Math.round((Date.now() - startedAt) / 1000)}s（含插件加载）`, true)

const emit = globalThis.__migao_mock_emit
const SENT = globalThis.__migao_mock_sent
const textOf = rec =>
  (Array.isArray(rec?.msg) ? rec.msg : [rec?.msg])
    .map(m => (typeof m === 'string' ? m : m?.type === 'text' ? m.text : ''))
    .join('')

const say = async (msg, extra = {}) => {
  SENT.length = 0
  emit({ user_id: '10001', msg, ...extra })
  await sleep(1500)
  return SENT.map(textOf)
}

/* 1. Koishi */
{
  const out = await say('jl测试 你好')
  check('Koishi 插件在真实分发链路里被触发', out.some(t => /Koishi 插件收到：你好/.test(t)), JSON.stringify(out))
  check('Koishi 命中后拦截云崽插件（不双回复）', !out.some(t => /云崽插件/.test(t)), JSON.stringify(out))
}

/* 2. GsCore */
{
  const out = await say('gs查询深渊 5层')
  check('GsCore 插件在真实分发链路里被触发', out.some(t => /GsCore 查询深渊：5层/.test(t)), JSON.stringify(out))
  check('GsCore 命中后拦截云崽插件', !out.some(t => /云崽插件/.test(t)), JSON.stringify(out))
}
{
  const out = await say('查询深渊 5层')
  check('GsCore 前缀展开（无前缀写法）也生效', out.some(t => /GsCore 查询深渊：5层/.test(t)), JSON.stringify(out))
}

/* 3. AstrBot */
{
  const out = await say('astr命令 小明')
  check('AstrBot 插件在真实分发链路里被触发', out.some(t => /你好 小明！/.test(t)), JSON.stringify(out))
}

/* 4. 不拦截无关消息：云崽插件照常响应 */
{
  const out = await say('#探针')
  check('无关消息仍由云崽插件处理', out.some(t => /探针存活/.test(t)), JSON.stringify(out))
}

/* 5. 外来插件都不认识的消息：不拦截、不报错 */
{
  const out = await say('一句谁都不认识的话')
  check('无人认识的消息不产生回复', out.length === 0, JSON.stringify(out))
}

await compat.stop()
await bot.shutdown()
process.chdir(original)
fs.rmSync(RUN, { recursive: true, force: true })

const failed = results.filter(r => !r.ok).length
console.log(failed ? `\n${failed} 项失败` : '\n全部通过')
process.exit(failed ? 1 : 0)

import fs from 'node:fs'
import path from 'node:path'

/**
 * 旧云崽路径转发（构建步骤生成）
 *
 * 旧插件把相对路径写死在源码里，Node 无法重定向物理路径，只能在 lib/ 下放真实文件。
 * 只为仍在使用的插件保留最小集合：Mys-plugin 读 lib/config/config.js、lib/common/common.js、
 * lib/renderer/loader.js；ICQQ-Plugin 读 lib/config/config.js、lib/plugins/config.js。
 * lib/ 是编译产物（不入库），这些文件在每次构建时生成并清理过期转发。
 */
const forwardMark = '旧路径转发（构建生成'

/** 需要生成的旧路径转发（lib/<文件> → 相对框架编译产物） */
const legacyForwards = [
  { file: 'lib/config/config.js', target: '../core/config/index.js' },
  { file: 'lib/common/common.js', target: '../core/common.js' },
  { file: 'lib/renderer/loader.js', target: '../render/index.js' },
  { file: 'lib/plugins/config.js', target: '../core/plugin-config.js' },
]

function forwardContent(file, target) {
  return [
    `/** ${forwardMark}，勿手工修改）：目标 ${target} */`,
    `export * from '${target}'`,
    `export { default } from '${target}'`,
    '',
  ].join('\n')
}

/** 构建应产出的 lib/ 旧路径转发清单 */
export function legacyForwardFiles(root) {
  return legacyForwards.map(({ file, target }) => ({
    file: path.join(root, file),
    content: forwardContent(file, target),
  }))
}

/** 转发文件缺失或内容过期：视为构建不完整 */
export function needsLegacyForwards(root) {
  for (const { file, content } of legacyForwardFiles(root)) {
    const stat = fs.statSync(file, { throwIfNoEntry: false })
    if (!stat?.isFile() || fs.readFileSync(file, 'utf8') !== content) return true
  }
  return false
}

/** 写入 lib/ 旧路径转发，返回实际写入数量；顺带清理过期转发与空目录 */
export function writeCompatForwards(root) {
  const expected = legacyForwardFiles(root)
  const keep = new Set(expected.map(entry => entry.file))
  let written = 0
  for (const { file, content } of expected) {
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content) continue
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
    written++
  }
  /** 删除不再需要的旧转发（只删带生成标记的文件），避免留下悬空模块 */
  const lib = path.join(root, 'lib')
  if (!fs.existsSync(lib)) return written
  for (const entry of fs.readdirSync(lib, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.js')) continue
    const target = path.join(entry.parentPath, entry.name)
    if (keep.has(target)) continue
    if (fs.readFileSync(target, 'utf8').split('\n', 1)[0].includes(forwardMark)) fs.rmSync(target)
  }
  pruneEmptyDirs(lib)
  return written
}

/** 清掉 lib 内的空目录（含上一轮删转发留下的空壳）；不删 lib 本身 */
function pruneEmptyDirs(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const child = path.join(dir, entry.name)
    pruneEmptyDirs(child)
    if (!fs.readdirSync(child).length) fs.rmdirSync(child)
  }
}

/** 清空 lib/：删除或改名源码后 tsc 不会清理旧产物，构建前统一重建 */
export function cleanLib(root) {
  fs.rmSync(path.join(root, 'lib'), { recursive: true, force: true })
}

// Only TypeScript participates in emission. Handwritten CLI files run directly.
export function needsBuild(root) {
  if (needsLegacyForwards(root)) return true
  const src = path.join(root, 'src')
  const marker = path.join(root, 'lib/index.js')
  if (!fs.existsSync(marker)) return true
  const timestamp = fs.statSync(marker).mtimeMs
  if (fs.statSync(path.join(root,'tsconfig.json')).mtimeMs > timestamp) return true
  for (const name of fs.readdirSync(src,{recursive:true})) {
    const rel = String(name).split(path.sep).join('/')
    if (rel === 'plugins/system' || rel.startsWith('plugins/system/')) continue
    if (!rel.endsWith('.ts')) continue
    if (fs.statSync(path.join(src,rel)).mtimeMs > timestamp) return true
    if (rel.endsWith('.d.ts')) continue
    for (const ext of ['.js','.d.ts']) {
      const file = path.join(root,'lib',rel.slice(0,-3)+ext)
      const stat = fs.statSync(file,{throwIfNoEntry:false})
      if (!stat?.isFile() || !stat.size) return true
    }
  }
  return false
}

/** src/plugins/system 的 TS 源与 plugins/system 的编译产物一一对应（.mts → .mjs）。 */
function systemOutputs(root) {
  const src = path.join(root, 'src/plugins/system')
  if (!fs.existsSync(src)) return []
  const rows = []
  for (const name of fs.readdirSync(src, { recursive: true })) {
    const rel = String(name).split(path.sep).join('/')
    if (rel.endsWith('.d.ts') || !/\.m?ts$/.test(rel)) continue
    const outputRel = rel.endsWith('.mts') ? rel.slice(0, -4) + '.mjs' : rel.slice(0, -3) + '.js'
    rows.push({ source: path.join(src, rel), output: path.join(root, 'plugins/system', outputRel) })
  }
  return rows
}

/** 内置 system 插件源文件、产物或删除残留发生变化时返回 true。 */
export function needsSystemBuild(root) {
  const rows = systemOutputs(root)
  if (!rows.length) return false
  const configTime = Math.max(
    ...['tsconfig.json', 'tsconfig.system.json'].map(file => {
      const stat = fs.statSync(path.join(root, file), { throwIfNoEntry: false })
      return stat?.isFile() ? stat.mtimeMs : 0
    }),
  )
  for (const row of rows) {
    const stat = fs.statSync(row.output, { throwIfNoEntry: false })
    if (!stat?.isFile() || !stat.size) return true
    if (stat.mtimeMs < Math.max(fs.statSync(row.source).mtimeMs, configTime)) return true
  }
  const expected = new Set(rows.map(row => row.output))
  const out = path.join(root, 'plugins/system')
  if (fs.existsSync(out)) {
    for (const name of fs.readdirSync(out, { recursive: true })) {
      const file = path.join(out, name)
      if (!/\.(?:m?js)$/.test(String(name))) continue
      if (!expected.has(file)) return true
    }
  }
  return false
}

/** 清掉 plugins/system 下的编译产物，保留模板等非生成文件。 */
export function cleanSystemPlugins(root) {
  const out = path.join(root, 'plugins/system')
  if (!fs.existsSync(out)) return
  for (const name of fs.readdirSync(out, { recursive: true })) {
    if (!/\.(?:m?js)$/.test(String(name))) continue
    fs.rmSync(path.join(out, name), { force: true })
  }
}

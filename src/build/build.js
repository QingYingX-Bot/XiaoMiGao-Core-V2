import fs from 'node:fs'
import path from 'node:path'

/**
 * 云崽兼容转发层（构建步骤生成）
 *
 * 旧云崽插件把相对路径写死在源码里（`../../lib/config/config.js`、`../../lib/puppeteer/puppeteer.js`…），
 * Node 无法重定向这类物理路径，因此 lib/ 下必须有真实文件。
 * lib/ 本身是编译产物（不入库），转发文件由构建步骤写入，目标统一指向 plugins/compat/yunzai。
 * 旧包名（jiuli / md5 / node-fetch / oicq）走 package.json 的 link 依赖，不在此列。
 */
const compatRoot = 'plugins/compat/yunzai'
/** 旧包名模块按包名解析，不需要 lib/ 物理镜像 */
const compatSkip = ['modules/']
/** 转发文件首行标记，用来识别本步骤生成的产物（清理时只删自己的文件） */
const forwardMark = '云崽兼容转发（构建生成'

/** 需要镜像到 lib/ 的兼容源码，返回相对 plugins/compat/yunzai 的 posix 路径 */
function compatSources(root) {
  const dir = path.join(root, compatRoot)
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.js'))
    .map(entry => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .filter(file => !compatSkip.some(skip => file.startsWith(skip)))
    .sort()
}

/** 转发文件内容：lib/<file> 同级目录深度决定回退层数，兼容层下每个文件都导出 default */
function forwardContent(source) {
  const up = '../'.repeat(source.split('/').length)
  const specifier = up + compatRoot + '/' + source
  return [
    `/** ${forwardMark}，勿手工修改）：目标 ${compatRoot}/${source} */`,
    `export * from '${specifier}'`,
    `export { default } from '${specifier}'`,
    '',
  ].join('\n')
}

/** 构建应产出的 lib/ 兼容转发文件清单 */
export function compatForwards(root) {
  return compatSources(root).map(source => ({
    file: path.join('lib', source),
    content: forwardContent(source),
  }))
}

/** 转发文件缺失或与当前兼容层不一致：视为构建不完整 */
export function needsCompatForwards(root) {
  for (const { file, content } of compatForwards(root)) {
    const target = path.join(root, file)
    const stat = fs.statSync(target, { throwIfNoEntry: false })
    if (!stat?.isFile() || fs.readFileSync(target, 'utf8') !== content) return true
  }
  return false
}

/** 写入 lib/ 兼容转发文件，返回实际写入数量 */
export function writeCompatForwards(root) {
  const expected = compatForwards(root)
  const keep = new Set(expected.map(entry => path.join(root, entry.file)))
  let written = 0
  for (const { file, content } of expected) {
    const target = path.join(root, file)
    if (fs.existsSync(target) && fs.readFileSync(target, 'utf8') === content) continue
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content)
    written++
  }
  /** 兼容源删除后清掉旧转发：tsc 不清理已删源码的编译产物，别让插件加载到悬空模块 */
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
  if (needsCompatForwards(root)) return true
  const src = path.join(root, 'src')
  const marker = path.join(root, 'lib/index.js')
  if (!fs.existsSync(marker)) return true
  const timestamp = fs.statSync(marker).mtimeMs
  if (fs.statSync(path.join(root,'tsconfig.json')).mtimeMs > timestamp) return true
  for (const name of fs.readdirSync(src,{recursive:true})) {
    if (!name.endsWith('.ts')) continue
    if (fs.statSync(path.join(src,name)).mtimeMs > timestamp) return true
    if (name.endsWith('.d.ts')) continue
    for (const ext of ['.js','.d.ts']) {
      const file = path.join(root,'lib',name.slice(0,-3)+ext)
      const stat = fs.statSync(file,{throwIfNoEntry:false})
      if (!stat?.isFile() || !stat.size) return true
    }
  }
  return false
}

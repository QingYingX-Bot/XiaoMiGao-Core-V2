#!/usr/bin/env node
/**
 * 编译内置 system 插件：src/plugins/system/*.ts|.mts → plugins/system/*.js|.mjs
 *
 * 增量同步而不是每次清空重建：
 *   - 源码/产物/多余文件都没变化时直接跳过；
 *   - 编译到临时目录后按内容比较，只覆盖发生变化的产物，并清理已删除源码的残留；
 *   - 未变化的产物不改 mtime，避免运行中的 Core 文件监听把所有 system 插件重新卸载/加载一遍。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { needsSystemBuild } from '../../src/build/build.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
const out = path.join(root, 'plugins', 'system')
const force = process.argv.includes('--force')

if (!force && !needsSystemBuild(root)) process.exit(0)

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'migao-system-plugins-'))
try {
  const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc')
  execFileSync(process.execPath, [tsc, '-p', path.join(root, 'tsconfig.system.json'), '--outDir', tmp], {
    cwd: root,
    stdio: 'inherit',
  })

  const srcRoot = path.join(root, 'src', 'plugins', 'system')
  const configTime = Math.max(
    ...['tsconfig.json', 'tsconfig.system.json'].map(file => {
      const stat = fs.statSync(path.join(root, file), { throwIfNoEntry: false })
      return stat?.isFile() ? stat.mtimeMs : 0
    }),
  )
  const sourceTimes = new Map()
  for (const name of fs.readdirSync(srcRoot, { recursive: true })) {
    const rel = String(name).split(path.sep).join('/')
    if (rel.endsWith('.d.ts') || !/\.m?ts$/.test(rel)) continue
    const outRel = rel.endsWith('.mts') ? rel.slice(0, -4) + '.mjs' : rel.slice(0, -3) + '.js'
    sourceTimes.set(
      path.join(out, outRel),
      Math.max(fs.statSync(path.join(srcRoot, rel)).mtimeMs, configTime),
    )
  }

  const emitted = new Set()
  let changed = 0
  for (const entry of fs.readdirSync(tmp, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const src = path.join(entry.parentPath, entry.name)
    const rel = path.relative(tmp, src)
    if (!/\.m?js$/.test(rel)) continue
    const dst = path.join(out, rel)
    emitted.add(dst)
    const next = fs.readFileSync(src)
    if (fs.existsSync(dst) && fs.readFileSync(dst).equals(next)) {
      // 内容没变时对齐一次时间戳，避免源码被 touch 后每次构建都重复比较
      const required = sourceTimes.get(dst)
      if (required && fs.statSync(dst).mtimeMs < required) {
        const stamp = Math.ceil(required)
        fs.utimesSync(dst, new Date(stamp), new Date(stamp))
      }
      continue
    }
    fs.mkdirSync(path.dirname(dst), { recursive: true })
    fs.writeFileSync(dst, next)
    changed++
  }

  if (fs.existsSync(out)) {
    for (const entry of fs.readdirSync(out, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.m?js$/.test(entry.name)) continue
      const file = path.join(entry.parentPath, entry.name)
      if (emitted.has(file)) continue
      fs.rmSync(file)
      changed++
    }
  }

  if (changed) console.log(`[build-system-plugins] 更新 ${changed} 个产物`)
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}

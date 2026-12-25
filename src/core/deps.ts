/**
 * 系统外部命令自检
 *
 * 插件普遍依赖外部命令（ffmpeg 用于转视频 / 合成语音 / 图片合成），
 * 缺了只在插件运行时报 `Command failed: ffmpeg …`，从报错里很难看出是缺命令。
 * 这里只探测与列出缺失项；运行期不安装系统包，由管理员显式处理。
 */
import util from './util.js'

export interface SystemDep {
  /** 命令名 */
  cmd: string
  /** 缺了会影响什么 */
  desc: string
}

/** 需要自检的外部命令 */
export const SYSTEM_DEPS: SystemDep[] = [
  { cmd: 'ffmpeg', desc: '插件转视频 / 合成语音 / 图片合成' },
]

/** 已探测到的命令（cmd → 路径），避免重复探测 */
const found = new Map<string, string>()

/** 探测命令路径，命中则记入缓存 */
export async function depPath(dep: SystemDep | string): Promise<string> {
  const cmd = typeof dep === 'string' ? dep : dep.cmd
  const cached = found.get(cmd)
  if (cached) return cached
  const path = await util.cmdPath(cmd)
  if (path) found.set(cmd, path)
  return path || ''
}

/** 当前缺失的依赖 */
export async function missingDeps(): Promise<SystemDep[]> {
  const missing: SystemDep[] = []
  for (const dep of SYSTEM_DEPS) {
    const path = await depPath(dep)
    if (!path) missing.push(dep)
    else util.makeLog('debug', `${dep.cmd} · ${path}`, 'Deps')
  }
  return missing
}

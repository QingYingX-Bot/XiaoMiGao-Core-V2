import { performance } from 'node:perf_hooks'

/**
 * 进程自报指标：由 Adapter / Stats 宿主通过 IPC 提供给 #状态。
 * 每个进程各自保存上一次 CPU 采样，用于计算两次采样之间的 CPU 百分比。
 */
let lastCpu: NodeJS.CpuUsage | null = null
let lastAt = 0
let lastElu: ReturnType<typeof performance.eventLoopUtilization> | null = null

export function sampleProcessMetrics(role: string) {
  const now = performance.now()
  const usage = process.cpuUsage()
  let cpuPercent: number | null = null
  if (lastCpu && now > lastAt) {
    const user = usage.user - lastCpu.user
    const system = usage.system - lastCpu.system
    cpuPercent = Math.max(0, ((user + system) / 1000) / (now - lastAt) * 100)
  }
  lastCpu = usage
  lastAt = now
  let eventLoop: any = null
  try {
    const current = performance.eventLoopUtilization()
    const delta = lastElu ? performance.eventLoopUtilization(current, lastElu) : current
    eventLoop = {
      utilization: Math.max(0, Math.min(100, (delta?.utilization || 0) * 100)),
    }
    lastElu = current
  } catch {}
  const memory = process.memoryUsage()
  return {
    role,
    pid: process.pid,
    uptime: process.uptime(),
    cpuPercent,
    memory: {
      rss: memory.rss,
      heapUsed: memory.heapUsed,
      heapTotal: memory.heapTotal,
      external: memory.external,
      arrayBuffers: memory.arrayBuffers,
    },
    eventLoop,
    node: process.version,
  }
}

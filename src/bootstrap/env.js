/**
 * 统一环境变量入口。
 * 当前变量使用 MIGAO_*，旧 XMG_* / JIULI_* 只作为低优先级回退。
 */
const fallbacks = {
  MIGAO_RUNTIME_DIR: ['XMG_RUNTIME_DIR'],
  MIGAO_CONFIG_DIR: ['JIULI_CONFIG_DIR'],
  MIGAO_PLUGINS_DIR: ['JIULI_PLUGINS_DIR'],
  MIGAO_PROCESS_NAME: ['XMG_PROCESS_NAME'],
  MIGAO_SESSION: ['JIULI_SESSION'],
  MIGAO_CHILD: ['JIULI_CHILD'],
  MIGAO_PID: ['JIULI_PID'],
  MIGAO_REDIS: ['JIULI_REDIS'],
  MIGAO_FORCE_TTY: ['FORCE_TTY'],
}

/** 当前变量及其旧回退名；空字符串视为未设置 */
export function envKeys(name) {
  return [name, ...(fallbacks[name] ?? [])]
}

export function envValue(name, env = process.env) {
  for (const key of envKeys(name)) {
    const value = env[key]
    if (value !== undefined && value !== '') return value
  }
  return undefined
}

export function envFlag(name, env = process.env) {
  return envValue(name, env) === '1'
}

import cfg from './config/index.js'

export const MIGAO_NAME = 'MiGao'

export function migaoVersion() {
  return String(cfg.package?.real_version || cfg.package?.version || '0.0.0')
}

export function migaoFooter(version = migaoVersion()) {
  const value = String(version ?? '').trim().replace(/^v/i, '')
  return value ? `Created By ${MIGAO_NAME} v${value}` : `Created By ${MIGAO_NAME}`
}

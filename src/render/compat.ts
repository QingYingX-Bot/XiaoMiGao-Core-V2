/** 静态 HTML 中会被 Shotium 忽略或无法完整还原的特性。 */
export function hasExecutableScript(html: string): boolean {
  return /<script\b/i.test(String(html || ''))
}

export function findStaticCompatibilityIssue(html: string): string | undefined {
  const source = String(html || '')
  if (hasExecutableScript(source)) return 'script'
  const embedded = /<(iframe|frame|object|embed)\b/i.exec(source)
  if (embedded) return `包含 <${embedded[1].toLowerCase()}>`
  return undefined
}

/** 后端进程级故障不能归因到某个模板，避免把模板永久切到 Puppeteer。 */
export function isShotiumTransientError(message: string): boolean {
  return /Shotium (?:disposed|worker stopped|restarting|restart limit exceeded)/i.test(String(message || ''))
}

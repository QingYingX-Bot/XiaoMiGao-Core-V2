const patterns: RegExp[] = [
  /password|secret|token|cookie|login_ticket|MIGAO-VERIFY-/i,
  /密码|密钥|凭据|令牌|验证码|绑定ck/i,
  /#设置主人/i,
  /#[^\s:：]{0,32}主人\s+\S+/i,
  /#[^\s:：]{0,32}设置[^:\s]*[:：]\s*\S+/i,
]

export function registerSensitivePattern(pattern: RegExp | string) {
  const value = pattern instanceof RegExp ? pattern : new RegExp(pattern, 'i')
  if (!patterns.includes(value)) patterns.push(value)
  return () => {
    const index = patterns.indexOf(value)
    if (index >= 0) patterns.splice(index, 1)
  }
}

export function isSensitiveText(value: any) {
  const text = String(value ?? '')
  return patterns.some(pattern => pattern.test(text))
}

export function isSensitiveInput(value: any) {
  return /[\r\n]/.test(String(value ?? '')) || isSensitiveText(value)
}

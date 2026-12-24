/** Stable destination identity without passwords or tokens. */
export function redisIdentity(config: {host?: string; port?: number | string; db?: number | string; identity?: string}) {
  return config.identity || JSON.stringify(['redis', config.host || '127.0.0.1', Number(config.port) || 6379, Number(config.db) || 0])
}

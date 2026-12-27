// Never allow a renderer to navigate to user-provided URLs.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile, lstat, readdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
const ttl = 7 * 86400000
async function directory(root) {
  const dir = join(root, 'avatars')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  if (!(await lstat(dir)).isDirectory()) throw Error('Invalid avatar directory')
  return dir
}
export async function clearAvatars(root, expired = false) {
  const dir = await directory(root)
  let n = 0
  for (const key of await readdir(dir)) {
    if (!/^[a-f0-9]{64}\.uri$/.test(key)) continue
    const file = join(dir, key)
    const st = await lstat(file).catch(() => null)
    if (st?.isFile() && (!expired || Date.now() - st.mtimeMs >= ttl)) {
      if (
        await unlink(file).then(
          () => true,
          () => false,
        )
      )
        n++
    }
  }
  return n
}
let lastSweep = 0
function privateHost(hostname) {
  const host = hostname.toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    const [a, b] = host.split('.').map(Number)
    return a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a === 0
  }
  return host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')
}
export async function avatar(input, root, options = {}) {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (!raw) return ''
  try {
    const url = new URL(raw)
    const allowed = Array.isArray(options.hosts) ? options.hosts.map((host) => String(host).trim().toLowerCase()).filter(Boolean) : []
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      privateHost(url.hostname) ||
      (allowed.length && !allowed.includes(url.hostname))
    )
      return ''
    const dir = await directory(root)
    if (Date.now() - lastSweep > 86400000) {
      lastSweep = Date.now()
      await clearAvatars(root, true)
    }
    const file = join(dir, createHash('sha256').update(input).digest('hex') + '.uri')
    const st = await lstat(file).catch(() => null)
    if (st && !st.isFile()) return ''
    if (st && st.size < 180000 && Date.now() - st.mtimeMs < ttl) {
      const src = await readFile(file, 'utf8')
      if (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(src)) return src
    }
    const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(1200) })
    const mime = res.headers.get('content-type')
    if (!res.ok || !/^image\/(png|jpeg|webp)$/.test(mime)) {
      await res.body?.cancel()
      return ''
    }
    let size = 0
    const parts = []
    for await (const chunk of res.body) {
      size += chunk.length
      if (size > 131072) return ''
      parts.push(chunk)
    }
    const src = 'data:' + mime + ';base64,' + Buffer.concat(parts).toString('base64')
    if (st) await unlink(file).catch(() => {})
    await writeFile(file, src, { mode: 0o600, flag: 'wx' }).catch(() => {})
    return src
  } catch {
    return ''
  }
}

import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

// A separate emergency inbox, never mixed with legacy Redis journals.
export class Recovery {
  root: string
  count: number
  constructor(dir: any) {
    this.root = path.join(dir, 'recovery')
    this.count = 0
  }
  async check() {
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 })
    if ((await fs.lstat(this.root)).isSymbolicLink()) throw Error('Unsafe statistics inbox')
  }
  async save(op: any, data: any) {
    await this.check()
    const file = path.join(this.root, Date.now() + '-' + randomUUID())
    await fs.writeFile(file + '.tmp', JSON.stringify({ op, data }), { mode: 0o600, flag: 'wx', flush: true })
    await fs.rename(file + '.tmp', file + '.json')
    this.count++
    return file + '.json'
  }
  async acknowledge(file: any) {
    await fs.unlink(file)
    this.count--
  }
  async recover(call: any) {
    await this.check()
    for (const name of (await fs.readdir(this.root)).sort()) {
      if (!/^\d+-[a-f0-9-]+\.(json|tmp)$/.test(name)) continue
      const file = path.join(this.root, name)
      if (!(await fs.lstat(file)).isFile()) throw Error('Invalid statistics journal')
      try {
        const { op, data } = JSON.parse(await fs.readFile(file, 'utf8'))
        if (!['capture', 'delivery', 'process', 'media'].includes(op)) throw Error('Invalid operation')
        data.request ??= 'recovery-' + name
        await call(op, data)
        await fs.unlink(file)
      } catch {
        this.count++
      }
    }
  }
}

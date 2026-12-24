import fs from 'node:fs'
import path from 'node:path'

import { createHash } from 'node:crypto'

// A checkout may reset all mtimes. Hash portable paths and file bytes instead.
export function buildDigest(root) {
  const files = ['tsconfig.json']
  for (const dir of ['src','lib']) {
    for (const entry of fs.readdirSync(path.join(root,dir), {recursive:true,withFileTypes:true})) {
      if (entry.isDirectory()) continue
      if (!entry.isFile()) throw Error('Unexpected build entry: '+entry.name)
      files.push(path.relative(root,path.join(entry.parentPath,entry.name)).split(path.sep).join('/'))
    }
  }
  const hash = createHash('sha256')
  for (const file of files.sort()) {
    const bytes = fs.readFileSync(path.join(root,file))
    hash.update(JSON.stringify([file,bytes.length])).update(bytes)
  }
  return hash.digest('hex')
}

export function verifyRelease(root) {
  const pkg = path.join(root,'package.json')
  if (!fs.existsSync(pkg)) return false
  const metadata = JSON.parse(fs.readFileSync(pkg,'utf8'))
  if (!Object.hasOwn(metadata,'migaoBuild')) return false
  if (metadata.migaoBuild !== buildDigest(root))
    throw Error('MiGao 预编译包不完整或内容已变化，请重新部署完整发布目录')
  return true
}

// Only TypeScript participates in emission. Handwritten CLI files run directly.
export function needsBuild(root) {
  if (verifyRelease(root)) return false
  const src = path.join(root, 'src')
  const marker = path.join(root, 'lib/index.js')
  if (!fs.existsSync(marker)) return true
  const timestamp = fs.statSync(marker).mtimeMs
  if (fs.statSync(path.join(root,'tsconfig.json')).mtimeMs > timestamp) return true
  for (const name of fs.readdirSync(src,{recursive:true})) {
    if (!name.endsWith('.ts') || name.startsWith('compat'+path.sep)) continue
    if (fs.statSync(path.join(src,name)).mtimeMs > timestamp) return true
    if (name.endsWith('.d.ts')) continue
    for (const ext of ['.js','.d.ts']) {
      const file = path.join(root,'lib',name.slice(0,-3)+ext)
      const stat = fs.statSync(file,{throwIfNoEntry:false})
      if (!stat?.isFile() || !stat.size) return true
    }
  }
  return false
}

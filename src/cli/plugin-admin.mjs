import { pluginRoot } from '../bootstrap/plugin-paths.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
/** Installed plugins must explicitly declare their local administrative command. */
export async function pluginAdmin(command, args, context) {
  const root = pluginRoot(context.runtimeRoot)
  const candidates = []
  for (const item of await fs.readdir(root, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })) {
    if (!item.isDirectory() && !item.isSymbolicLink()) continue
    const directory = path.join(root, item.name)
    let manifest
    try { manifest = JSON.parse(await fs.readFile(path.join(directory, 'package.json'), 'utf8')) } catch { continue }
    if (manifest.migao?.adminCommand !== command) continue
    if (manifest.migao.adminEntry !== './cli.mjs') throw new Error('Unsupported plugin CLI entry')
    candidates.push(directory)
  }
  if (!candidates.length) return false
  if (candidates.length !== 1) throw new Error('Multiple installed plugins declare the same administrative command')
  process.env.MIGAO_INSTALL_ROOT = context.installRoot
  const { main } = await import(pathToFileURL(path.join(candidates[0], 'cli.mjs')).href)
  await main(args, context)
  return true
}

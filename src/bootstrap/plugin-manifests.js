import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { pluginRoot } from './plugin-paths.js'

/** Read installed plugin manifests without importing plugin code. */
export function pluginManifests(root = pluginRoot()) {
  const found = []
  let entries = []
  try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch (error) {
    if (error.code === 'ENOENT') return found
    throw error
  }
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
    const directory = path.join(root, entry.name)
    let manifest
    try { manifest = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8')) } catch { continue }
    const metadata = manifest?.migao
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) continue
    found.push({ name: entry.name, directory, manifest, metadata })
  }
  return found.sort((a, b) => a.name.localeCompare(b.name))
}

export function pluginConfigDescriptors(root = pluginRoot()) {
  const descriptors = []
  for (const plugin of pluginManifests(root)) {
    const config = plugin.metadata.config
    if (!config || typeof config !== 'object' || Array.isArray(config)) continue
    const configPath = String(config.path ?? '').replace(/^\/+|\/+$/g, '')
    if (!configPath || configPath.split('/').some(part => !part || part === '.' || part === '..'))
      throw new Error(`Invalid plugin config path: ${plugin.name}`)
    const schemaEntry = String(config.schema ?? '')
    if (!schemaEntry) throw new Error(`Missing plugin config schema: ${plugin.name}`)
    descriptors.push({
      name: plugin.name,
      directory: plugin.directory,
      path: configPath,
      schemaFile: path.resolve(plugin.directory, schemaEntry),
      exportName: config.export || 'normalizeConfig',
      summaryExport: config.summaryExport || 'summarizeConfig',
      defaultsExport: config.defaultsExport || 'defaults',
      legacy: Array.isArray(config.legacy) ? config.legacy.map(String) : [],
    })
  }
  const paths = new Set()
  for (const item of descriptors) {
    if (paths.has(item.path)) throw new Error(`Duplicate plugin config path: ${item.path}`)
    paths.add(item.path)
  }
  return descriptors
}

export async function loadPluginConfigModule(descriptor) {
  return import(pathToFileURL(descriptor.schemaFile).href)
}

export function pluginDataMigrations(root = pluginRoot()) {
  return pluginManifests(root).flatMap(plugin => {
    const entry = plugin.metadata.dataMigration
    if (!entry) return []
    return [{ name: plugin.name, directory: plugin.directory, file: path.resolve(plugin.directory, String(entry)) }]
  })
}

export function pluginStatisticsParsers(root = pluginRoot()) {
  return pluginManifests(root).flatMap(plugin => {
    const entry = plugin.metadata.statisticsParser
    if (!entry) return []
    const source = String(plugin.metadata.adapter?.source ?? '').trim()
    if (!source) throw new Error(`Missing plugin adapter source: ${plugin.name}`)
    return [{ name: plugin.name, source, file: path.resolve(plugin.directory, String(entry)) }]
  })
}

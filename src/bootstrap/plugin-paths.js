import { runtimePaths } from './paths.js'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

/** Shared by runtime loading and CLI operations; relative overrides belong to the instance. */
export function pluginRoot(runtimeRoot = process.cwd(), env = process.env) {
  return runtimePaths(runtimeRoot, env).extensions
}

export function frameworkDependencyHint(directory, installRoot) {
  const relative = path.relative(directory, installRoot).split(path.sep).join('/') || '.'
  return `在 ${path.join(directory, 'package.json')} 声明 "migao": "link:${relative}"，然后在该插件目录执行 pnpm install；不要从 registry 安装同名框架包。`
}

/** Native paths for file IO and file URLs for HTML assets share the configured root. */
export function pluginResources(name, template, runtimeRoot = process.cwd()) {
  const directory = path.join(pluginRoot(runtimeRoot), name, 'resources')
  return { directory, url: pathToFileURL(directory + path.sep).href,
    template: template === undefined ? undefined : path.join(directory, template) }
}

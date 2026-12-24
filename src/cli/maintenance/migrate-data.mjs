// Offline only. Keep opaque database files intact and never follow symlinks.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { runtimePaths, assertDataLayout } from '../../bootstrap/paths.js'
import { alive, lockDirectory } from '../../bootstrap/instance-guard.js'
import { pluginManifests } from '../../bootstrap/plugin-manifests.js'
import { pluginRoot } from '../../bootstrap/plugin-paths.js'
const root = path.resolve(process.env.MIGAO_RUNTIME_DIR || process.env.XMG_RUNTIME_DIR || '.')
const paths = runtimePaths(root)
const { data, run } = paths
const lock = data + '.migration-lock'
const args = process.argv.slice(2)
if (args.length && (args.length !== 1 || args[0] !== '--apply')) throw Error('Usage: node migao.mjs data migrate [--apply]')
const apply = args.length === 1
const here = name => path.join(data, name)
const exists = file => !!fs.lstatSync(file, { throwIfNoEntry: false })

const migrations = []
for (const item of pluginManifests(pluginRoot(root))) {
  const entry = item.metadata.dataMigration
  if (!entry) continue
  const module = await import(pathToFileURL(path.resolve(item.directory, String(entry))).href)
  if (module.plan && typeof module.plan !== 'function') throw Error('Invalid migration entry: ' + item.name)
  migrations.push({ name: item.name, module })
}

function stopped() {
  if (alive(path.join(run, 'instance.pid'))) throw Error('MiGao still active')
  for (const { module } of migrations) module.checkStopped?.({ root, data, run, paths })
}
function digest(root) {
  const hash = createHash('sha256')
  const buffer = Buffer.alloc(1024 * 1024)
  function visit(file) {
    const stat = fs.lstatSync(file)
    if (stat.isDirectory()) {
      for (const item of fs.readdirSync(file).sort()) visit(path.join(file, item))
    } else {
      if (!stat.isFile()) throw Error('Unexpected file type: ' + file)
      const fd = fs.openSync(file, 'r')
      try {
        const sum = createHash('sha256')
        let n
        while ((n = fs.readSync(fd, buffer)) > 0) sum.update(buffer.subarray(0, n))
        hash.update(sum.digest())
      } finally { fs.closeSync(fd) }
    }
    hash.update(path.relative(root, file) + '\0')
  }
  visit(root)
  return hash.digest('hex')
}
function plan() {
  const moves = [], dropEmpty = [], emptyDirs = []
  function move(from, to) {
    if (!exists(here(from))) return
    if (exists(here(to))) throw Error('Destination exists: ' + to)
    if (from.endsWith('.json') ? !fs.statSync(here(from)).isFile() : !fs.statSync(here(from)).isDirectory())
      throw Error('Unexpected layout: ' + from)
    moves.push([from, to])
  }
  move('stdin', 'adapters/stdin')
  move('framework/count-batches', 'framework/statistics/pending')
  move('messageJson', 'plugins/keywords')
  move('plugins/system/mys-ck.json', 'plugins/mys-compat/mys-ck.json')
  for (const { name, module } of migrations) {
    const existsData = name => exists(here(name))
    const result = module.plan?.({ root, data, run, paths, exists: existsData, list: dir => existsData(dir) ? fs.readdirSync(here(dir)) : [] }) || {}
    for (const pair of result.moves || []) {
      if (!Array.isArray(pair) || pair.length !== 2) throw Error('Invalid migration move: ' + name)
      move(String(pair[0]), String(pair[1]))
    }
    for (const dir of result.emptyDirs || []) if (exists(here(dir)) && !fs.readdirSync(here(dir)).length) emptyDirs.push(String(dir))
    for (const dir of result.dropEmpty || []) if (exists(here(dir))) dropEmpty.push(String(dir))
  }
  return { moves, emptyDirs: [...new Set(emptyDirs)], dropEmpty: [...new Set(dropEmpty)] }
}
function migrate() {
  stopped()
  if (!exists(data)) return
  const original = digest(data)
  const { moves, emptyDirs, dropEmpty } = plan()
  const empty = [...new Set(['db', 'plugins/system', ...emptyDirs])].filter(name => exists(here(name)) && !fs.readdirSync(here(name)).length)
  console.log('moves', moves.length, 'empty directories', empty.length)
  if (!apply || !(moves.length || empty.length || dropEmpty.length)) return
  const backup = fs.mkdtempSync(path.join(path.dirname(data), '.migao-data-backup-'))
  console.log('Recovery directory:', backup)
  const stage = path.join(backup, 'stage')
  const previous = path.join(backup, 'data')
  try {
    fs.cpSync(data, stage, { recursive: true, preserveTimestamps: true })
    if (digest(stage) !== original) throw Error('Copy mismatch')
    for (const [from, to] of moves) {
      const dest = path.join(stage, to)
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.renameSync(path.join(stage, from), dest)
      if (digest(dest) !== digest(here(from))) throw Error('Move mismatch')
    }
    function restrict(dir) {
      fs.chmodSync(dir, 0o700)
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const child = path.join(dir, entry.name)
        if (entry.isDirectory()) restrict(child)
        else fs.chmodSync(child, 0o600)
      }
    }
    fs.chmodSync(stage, 0o700)
    if (exists(path.join(stage, 'adapters'))) restrict(path.join(stage, 'adapters'))
    const history = path.join(stage, 'adapters/stdin/history')
    if (exists(history)) fs.chmodSync(history, 0o600)
    function removeEmpty(dir) {
      for (const name of fs.readdirSync(dir)) removeEmpty(path.join(dir, name))
      fs.rmdirSync(dir)
    }
    for (const dir of dropEmpty) if (exists(path.join(stage, dir))) removeEmpty(path.join(stage, dir))
    for (const name of empty) {
      const dir = path.join(stage, name)
      if (exists(dir) && !fs.readdirSync(dir).length) fs.rmdirSync(dir)
    }
    if (digest(data) !== original) throw Error('Source changed')
    stopped()
    fs.renameSync(data, previous)
    try { fs.renameSync(stage, data) }
    catch (error) { fs.renameSync(previous, data); throw error }
    console.log('Backup:', previous)
  } catch (error) {
    if (!exists(previous) && exists(data) && exists(stage)) fs.rmSync(stage, { recursive: true })
    if (fs.readdirSync(backup).length === 0) fs.rmdirSync(backup)
    throw error
  }
}
assertDataLayout(paths, { migration: true })
if (apply && !exists(path.dirname(data))) process.exit(0)
if (apply) fs.mkdirSync(lock, { mode: 0o700 })
try {
  const unlock = exists(data) ? lockDirectory(data) : undefined
  try { migrate() } finally { unlock?.() }
} finally { if (apply) fs.rmdirSync(lock) }

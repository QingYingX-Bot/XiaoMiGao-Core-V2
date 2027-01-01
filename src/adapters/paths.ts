import path from 'node:path'
import { runtimePaths } from '../../src/bootstrap/paths.js'

export function hostRoot(paths = runtimePaths()) {
  return path.join(paths.run, 'hosts')
}

export function hostPaths(kind: 'stats' | string, paths = runtimePaths()) {
  const directory = kind === 'stats'
    ? path.join(hostRoot(paths), 'stats')
    : path.join(hostRoot(paths), 'adapters', kind)
  return Object.freeze({
    directory,
    socket: path.join(directory, 'ipc.sock'),
    token: path.join(directory, 'token'),
    pid: path.join(directory, 'pid'),
  })
}

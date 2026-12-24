// Keep the CLI alive while its supervisor drains the worker. A terminal may
// signal the whole process group, while a service manager may signal only us.
export function waitForForeground(child, target = process) {
  return new Promise((resolve, reject) => {
    let forwarded = false
    const handlers = new Map()
    function cleanup() {
      for (const [signal, handler] of handlers) target.off(signal, handler)
      child.off('error', failed)
      child.off('exit', finished)
    }
    function failed(error) {
      cleanup()
      reject(error)
    }
    function finished(code, signal) {
      cleanup()
      resolve(code ?? (forwarded && ['SIGINT', 'SIGTERM', 'SIGHUP'].includes(signal) ? 0 : 1))
    }
    child.once('exit', finished)
    child.once('error', failed)
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      const handler = () => {
        if (forwarded || child.exitCode != null || child.signalCode != null) return
        forwarded = true
        child.kill(signal)
      }
      handlers.set(signal, handler)
      target.on(signal, handler)
    }
  })
}

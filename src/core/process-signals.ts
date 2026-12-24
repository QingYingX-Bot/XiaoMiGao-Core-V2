/** All normal termination signals share the same shutdown promise. */
export function bindTerminationSignals(stop: () => Promise<unknown>, done: (code: number) => void, target: NodeJS.Process = process) {
  let pending: Promise<unknown> | undefined
  const onSignal = () => {
    if (pending) return
    pending = Promise.resolve().then(stop)
    pending.then(() => done(0), () => done(1))
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) target.on(signal, onSignal)
  return () => {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) target.off(signal, onSignal)
  }
}

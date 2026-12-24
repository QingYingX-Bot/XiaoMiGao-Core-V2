import type { ChildProcess } from 'node:child_process'

/** Only pass a child owned by this runtime; never search for or kill unrelated PIDs. */
export async function stopChild(child: ChildProcess, graceMs = 2000, killMs = 1000): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return
  await new Promise<void>((resolve, reject) => {
    let grace: ReturnType<typeof setTimeout> | undefined
    let deadline: ReturnType<typeof setTimeout> | undefined
    const finish = (error?: Error) => {
      clearTimeout(grace)
      clearTimeout(deadline)
      child.off('exit', onExit)
      child.off('error', onError)
      if (error) reject(error)
      else resolve()
    }
    const onExit = () => finish()
    const onError = (error: Error) => finish(error)
    child.once('exit', onExit)
    child.once('error', onError)
    grace = setTimeout(() => {
      deadline = setTimeout(() => finish(new Error(`Child ${child.pid} did not exit after SIGKILL`)), killMs)
      try { child.kill('SIGKILL') } catch (error) { finish(error as Error) }
    }, graceMs)
    try { child.kill('SIGTERM') } catch (error) { finish(error as Error) }
  })
}

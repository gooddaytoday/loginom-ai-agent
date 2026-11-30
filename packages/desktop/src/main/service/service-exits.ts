import { ChildProcess } from "node:child_process"
import { channel } from "node:diagnostics_channel"

export type ServiceExit = {
  readonly pid: number
  readonly exitCode: number | null
  readonly signal: NodeJS.Signals | null
}

export function observeServiceExits() {
  const children = new Map<number, ChildProcess>()
  const recentlyExited: ServiceExit[] = []
  // The channel publishes the ChildProcess before its spawn event supplies the PID.
  const spawned = channel("child_process")

  const onChild: Parameters<typeof spawned.subscribe>[0] = (message) => {
    if (!(message instanceof Object) || !("process" in message)) return
    const child = message.process

    if (!(child instanceof ChildProcess)) return

    child.once("spawn", () => {
      const pid = child.pid
      const service = child.spawnargs.lastIndexOf("serve")

      if (pid === undefined || service < 0 || child.spawnargs[service + 1] !== "--service") return
      children.set(pid, child)
      child.once("exit", (exitCode, signal) => {
        children.delete(pid)
        recentlyExited.push({ pid, exitCode, signal })

        if (recentlyExited.length > 4) recentlyExited.shift()
      })
    })
  }

  spawned.subscribe(onChild)

  return {
    watch(pid: number, report: (result: ServiceExit) => void) {
      const child = children.get(pid)

      if (child) {
        const onExit = (exitCode: number | null, signal: NodeJS.Signals | null) => report({ pid, exitCode, signal })
        child.once("exit", onExit)

        return () => child.off("exit", onExit)
      }

      const exited = recentlyExited.findLast((result) => result.pid === pid)
      let cancelled = false

      // Only PID liveness is available for a service started by an earlier Desktop process.
      const check = () => {
        if (cancelled) return

        if (exited) return report(exited)

        try {
          process.kill(pid, 0)
        } catch (error) {
          if (error instanceof Error && "code" in error && error.code === "ESRCH")
            report({ pid, exitCode: null, signal: null })
        }
      }

      queueMicrotask(check)
      const timer = setInterval(check, 1000).unref()

      return () => {
        cancelled = true
        clearInterval(timer)
      }
    },
    close() {
      spawned.unsubscribe(onChild)
    },
  }
}

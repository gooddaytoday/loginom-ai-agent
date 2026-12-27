export type HealthCheck = { wait: Promise<void>; cancel: () => void }

export function createSidecarHealthCheck(input: {
  check: (signal: AbortSignal) => Promise<boolean>
  exit: Promise<number>
  intervalMs?: number
  timeoutMs?: number
}): HealthCheck {
  const controller = new AbortController()
  const aborted = Promise.withResolvers<never>()
  const state = { settled: false }
  const intervalMs = input.intervalMs ?? 100
  const abort = (error: Error) => {
    if (state.settled) return
    state.settled = true
    if (timer) clearTimeout(timer)
    controller.abort(error)
    aborted.reject(error)
  }
  const timer =
    input.timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          abort(new Error(`Sidecar health check timed out after ${input.timeoutMs}ms`))
        }, input.timeoutMs)

  void input.exit.then((code) => {
    abort(new Error(`Sidecar exited before health check passed with code ${code}`))
  })

  const poll = (async () => {
    while (!controller.signal.aborted) {
      await abortableDelay(intervalMs, controller.signal)
      if (controller.signal.aborted) return
      if (await input.check(controller.signal)) return
    }
  })()
  void poll.catch(() => undefined)
  void aborted.promise.catch(() => undefined)

  const wait = Promise.race([poll, aborted.promise]).then(
    () => {
      if (state.settled) return
      state.settled = true
      if (timer) clearTimeout(timer)
      controller.abort()
    },
    (error) => {
      if (timer) clearTimeout(timer)
      throw error
    },
  )

  return {
    wait,
    cancel: () => abort(new Error("Sidecar health check cancelled")),
  }
}

export async function checkHealth(url: string, password?: string | null, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false
  const healthUrls = parseHealthUrls(url)
  if (!healthUrls) return false

  const headers = new Headers()
  if (password) {
    const auth = Buffer.from(`loginom-ai-agent:${password}`).toString("base64")
    headers.set("authorization", `Basic ${auth}`)
  }

  for (const healthUrl of healthUrls) {
    if (signal?.aborted) return false
    try {
      const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(3000)]) : AbortSignal.timeout(3000)
      const res = await fetch(healthUrl, {
        method: "GET",
        headers,
        signal: requestSignal,
      })
      if (res.ok) return true
    } catch {}
  }
  return false
}

function parseHealthUrls(url: string) {
  try {
    return [new URL("/api/health", url), new URL("/global/health", url)]
  } catch {
    return undefined
  }
}

function abortableDelay(duration: number, signal: AbortSignal) {
  if (signal.aborted) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timeout)
      signal.removeEventListener("abort", done)
      resolve()
    }
    const timeout = setTimeout(done, duration)
    signal.addEventListener("abort", done, { once: true })
  })
}

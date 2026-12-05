import { WINDOWS_POWERSHELL_TIMEOUT_MS } from "../windows-powershell"
import { LOOPBACK, mergeNoProxy } from "./bypass"
import { runtimeNoProxyKey } from "./environment"
import { PROXY_PROBE_TIMEOUT_MS } from "./probe"
import { CHROMIUM_PROXY_TIMEOUT_MS, resolveSystemProxy, type ProxyStage, type ResolveSystemProxyInput } from "./resolve"
import { serviceProxySourceKey } from "./service-status"
import { failedResult } from "./types"

type DesktopServiceProxyInput = ResolveSystemProxyInput & { systemOnly?: boolean }

type Timings = Partial<Record<ProxyStage, number>>

export class DesktopProxyTimeout extends Error {
  readonly state = "failed"
  readonly notices = ["timeout"] as const

  constructor(readonly timingsMs: Timings) {
    super("Detecting the system proxy timed out.")
  }
}

export async function desktopServiceProxy(input: DesktopServiceProxyInput, timeoutMs?: number) {
  const platform = input.platform ?? process.platform
  // A SOCKS route can be checked for HTTP support before the probe of the selected routes.
  const budget =
    timeoutMs ??
    (platform === "win32"
      ? (input.deadlineMs ?? WINDOWS_POWERSHELL_TIMEOUT_MS) +
        (input.chromiumTimeoutMs ?? CHROMIUM_PROXY_TIMEOUT_MS) +
        2 * PROXY_PROBE_TIMEOUT_MS +
        1000
      : 10_000)
  // The service launcher overlays these values on the original environment.
  const cleared = input.systemOnly ? {
    HTTP_PROXY: "", HTTPS_PROXY: "", ALL_PROXY: "", NO_PROXY: "",
    ...(platform !== "win32" ? { http_proxy: "", https_proxy: "", all_proxy: "", no_proxy: "" } : {}),
    LOGINOM_AI_AGENT_SYSTEM_PROXY: "",
    [runtimeNoProxyKey]: "",
  } : {}
  const inherited = input.systemOnly
    ? Object.fromEntries(Object.entries(input.environment ?? {}).filter(([key]) => !Object.hasOwn(cleared, key.toUpperCase())))
    : input.environment ?? {}
  const controller = new AbortController()
  const signal = input.signal ? AbortSignal.any([input.signal, controller.signal]) : controller.signal
  const timer = setTimeout(() => controller.abort(), budget)
  const timingsMs: Timings = {}
  let endStage: (() => void) | undefined
  const startStage = (stage: ProxyStage) => {
    const started = performance.now()
    const finish = () => {
      if (endStage !== finish) return
      timingsMs[stage] = (timingsMs[stage] ?? 0) + Math.round(performance.now() - started)
      endStage = undefined
    }
    endStage = finish
    return finish
  }
  using abort = signal.aborted ? undefined : abortResult(signal)
  const result = await Promise.resolve(
    abort ? Promise.race([resolveSystemProxy({ ...input, environment: inherited, signal }, startStage), abort.result]) : failedResult("timeout"),
  ).finally(() => clearTimeout(timer))
  endStage?.()
  const notices = result.notices.map((notice) => notice.code)
  if (
    platform === "win32" &&
    !input.signal?.aborted &&
    (result.state === "failed" || result.state === "direct") &&
    notices.includes("timeout")
  ) {
    throw new DesktopProxyTimeout(timingsMs)
  }
  const noProxy = mergeNoProxy(LOOPBACK, inherited).join(",")
  const applied = result.environment
  const source =
    result.state === "off"
      ? "disabled"
      : result.state === "failed"
        ? "unavailable"
        : result.state === "direct"
          ? "none"
          : result.summary.source
  const environment: Record<string, string> = {
    ...cleared,
    ...(applied
      ? {
          ...applied,
          [runtimeNoProxyKey]: JSON.stringify([applied.HTTP_PROXY, applied.HTTPS_PROXY, applied.NO_PROXY, noProxy]),
        }
      : { NO_PROXY: noProxy, ...(platform !== "win32" ? { no_proxy: noProxy } : {}) }),
    [serviceProxySourceKey]: source,
  }
  return { environment, state: result.state, notices, timingsMs }
}

function abortResult(signal: AbortSignal) {
  const { promise, resolve } = Promise.withResolvers<ReturnType<typeof failedResult>>()
  const abort = () => resolve(failedResult("timeout"))
  signal.addEventListener("abort", abort, { once: true })
  return { result: promise, [Symbol.dispose]: () => signal.removeEventListener("abort", abort) }
}

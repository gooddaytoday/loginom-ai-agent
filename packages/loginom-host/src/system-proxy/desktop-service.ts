import { LOOPBACK, mergeNoProxy } from "./bypass"
import { runtimeNoProxyKey } from "./environment"
import { resolveSystemProxy, type ResolveSystemProxyInput } from "./resolve"
import { serviceProxySourceKey } from "./service-status"
import { failedResult } from "./types"

type DesktopServiceProxyInput = ResolveSystemProxyInput & { systemOnly?: boolean }

export async function desktopServiceProxy(input: DesktopServiceProxyInput, timeoutMs = 10_000) {
  const platform = input.platform ?? process.platform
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
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  using abort = signal.aborted ? undefined : abortResult(signal)
  const result = await Promise.resolve(
    abort ? Promise.race([resolveSystemProxy({ ...input, environment: inherited, signal }), abort.result]) : failedResult("timeout"),
  ).finally(() => clearTimeout(timer))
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
  return { environment, state: result.state, notices: result.notices.map((notice) => notice.code) }
}

function abortResult(signal: AbortSignal) {
  const { promise, resolve } = Promise.withResolvers<ReturnType<typeof failedResult>>()
  const abort = () => resolve(failedResult("timeout"))
  signal.addEventListener("abort", abort, { once: true })
  return { result: promise, [Symbol.dispose]: () => signal.removeEventListener("abort", abort) }
}

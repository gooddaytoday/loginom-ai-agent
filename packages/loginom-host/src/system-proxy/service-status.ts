import { createHash } from "node:crypto"
import { Schema } from "effect"
import { ProxySource, type ProxyStatus } from "../network-settings-rpc"
import { systemProxyDisabled } from "./environment"

// The Desktop launcher passes only the discovery source. Hosts come from the service's actual environment.
export const serviceProxySourceKey = "LOGINOM_AI_AGENT_RUNTIME_PROXY_SOURCE"

export function serviceProxyStatus(environment: NodeJS.ProcessEnv, configured: NodeJS.ProcessEnv = {}): ProxyStatus {
  const all = proxyValue(environment, configured, "all_proxy", "ALL_PROXY")
  const http = proxyValue(environment, configured, "http_proxy", "HTTP_PROXY") ?? all
  const https = proxyValue(environment, configured, "https_proxy", "HTTPS_PROXY") ?? all
  const selected = [http, https].filter((proxy) => proxy !== undefined)
  const httpURL = proxyURL(http?.value)
  const httpsURL = proxyURL(https?.value)
  const hosts = [...new Set([httpURL?.host, httpsURL?.host].filter((host) => host !== undefined))]
  const discovered = environment[serviceProxySourceKey]
  const source = Schema.is(ProxySource)(discovered) ? discovered : undefined
  if (selected.length) {
    // Bun uses the first nonempty spelling, with lowercase taking precedence.
    const bypass = environment.no_proxy || environment.NO_PROXY || ""
    const rules = [...new Set(bypass.toLowerCase().split(/[\s,]+/).filter(Boolean))].sort()
    if (rules.includes("*")) return { source: "bypassed", hosts }

    const override = selected.some((proxy) => proxy.configured)
    // Keep HTTP and HTTPS assignments distinct and leave proxy credentials and raw bypass rules out of the reply.
    const route = [proxyEndpoint(httpURL), proxyEndpoint(httpsURL), rules]
    return {
      source:
        !override && source && source !== "none" && source !== "disabled" && source !== "unavailable"
          ? source
          : "environment",
      hosts,
      routeFingerprint: createHash("sha256").update(JSON.stringify(route)).digest("hex"),
    }
  }
  if (source === "disabled" || source === "unavailable") return { source, hosts }

  return { source: systemProxyDisabled(environment) ? "disabled" : "none", hosts }
}

function proxyURL(value: string | undefined) {
  if (!value) return undefined

  const url = URL.parse(value.includes("://") ? value : `http://${value}`)
  return url?.host ? url : undefined
}

function proxyEndpoint(url: URL | undefined) {
  return url ? `${url.protocol}//${url.host.toLowerCase()}` : null
}

function proxyValue(
  environment: NodeJS.ProcessEnv,
  configured: NodeJS.ProcessEnv,
  lower: string,
  upper: string,
) {
  const lowercase = environment[lower]?.trim()
  const uppercase = environment[upper]?.trim()
  const value = lowercase || uppercase
  if (!value) return undefined

  const key = lowercase ? lower : upper
  return {
    value,
    configured:
      configured[key]?.trim() === value ||
      // On Windows the lowercase lookup can resolve the uppercase environment entry.
      (process.platform === "win32" && lowercase === uppercase && configured[upper]?.trim() === value),
  }
}

export function requestProxy(url: URL, environment: NodeJS.ProcessEnv) {
  const env = (name: string) => environment[name.toLowerCase()] || environment[name]
  const unbracket = (host: string) => host.replace(/^\[|\]$/gu, "")
  const hostname = unbracket(url.hostname.toLowerCase())
  const port = url.port || (url.protocol === "https:" ? "443" : "80")
  if (
    env("NO_PROXY")
      ?.toLowerCase()
      .split(/[\s,]+/u)
      .some((rule) => {
        if (rule === "*") return true
        const match = /^([^:]+|\[[^\]]+\]):(\d+)$/u.exec(rule)
        if (match && match[2] !== port) return false
        const host = unbracket(match?.[1] ?? rule)
        if (host.startsWith("*")) return hostname.endsWith(host.slice(1))
        return host.startsWith(".") ? hostname.endsWith(host) : hostname === host
      })
  )
    return
  return env(url.protocol === "https:" ? "HTTPS_PROXY" : "HTTP_PROXY") || env("ALL_PROXY")
}

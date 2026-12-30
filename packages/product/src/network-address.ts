import { cloudModels } from "./cloud-models.js"
import { Product } from "./index.js"
import type { Snapshot } from "./network-mode.js"

// The contour's check of one address. It stays apart from the policy reader, so the Node Host can bundle it.
type Network = Pick<Snapshot, "mode" | "allowed" | "collects">

export function isLoopback(url: URL) {
  return url.hostname === "localhost" || url.hostname === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(url.hostname)
}

/**
 * The one check of the contour: scheme, host and port have to match exactly; `ws` counts as `http` and `wss` as
 * `https`. This computer is always open: the service and the browser window live there.
 */
export function allows(network: Network, target: string | URL) {
  if (network.mode === "online") return true
  const url = typeof target === "string" ? URL.parse(target) : target
  if (!url) return false
  if (url.protocol === "data:" || url.protocol === "blob:" || url.protocol === "about:") return true
  // file://server/share opens a network share on Windows.
  if (url.protocol === "file:") return url.hostname === "" && !url.pathname.startsWith("//")
  const scheme = { "http:": "http:", "ws:": "http:", "https:": "https:", "wss:": "https:" }[url.protocol]
  if (!scheme) return false
  return isLoopback(url) || network.allowed.includes(new URL(`${scheme}//${url.host}`).origin)
}

const internet = new Set([
  new URL(Product.connection.url).hostname,
  ...Object.values(cloudModels).flatMap((cloud) => cloud.addresses.map((address) => new URL(address).hostname)),
])

/** The public stand and the known clouds are the Internet however they are entered: only an administrator opens them. */
export const isInternet = (url: URL) => internet.has(url.hostname)

/**
 * Whether a form may offer the address: the contour allows it, or saving it would add it to the list the forms collect.
 */
export function accepts(network: Network, target: string | URL) {
  if (allows(network, target)) return true
  const url = typeof target === "string" ? URL.parse(target) : target
  if (!network.collects || !url || (url.protocol !== "http:" && url.protocol !== "https:")) return false
  return !isInternet(url)
}

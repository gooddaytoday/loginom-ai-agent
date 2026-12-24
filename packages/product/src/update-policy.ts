import type { Mode } from "./network-mode.js"
import type { Fields } from "./policy.js"

export type UpdateChannel = "stable" | "unstable"

export function parseUpdateFeed(value: string) {
  const url = new URL(value.endsWith("/") ? value : value + "/")
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
    throw Error("LOGINOM_UPDATE_FEED_INVALID")
  return url
}

export function resolveUpdateSettings(input: {
  /** The network of the one snapshot; the closed contour downloads nothing, not even from the administrator's feed. */
  network: Mode
  policy: Fields
  feed: string | null
  preference: UpdateChannel | null | undefined
}) {
  const { network, policy } = input
  const channel = policy.channel ?? input.preference ?? "stable"
  const builtIn = network === "online" && policy.feedUrl === undefined

  if (network === "online" && policy.feedUrl) {
    const base = parseUpdateFeed(policy.feedUrl)
    const source = { kind: "policy" as const, feed: new URL(channel + "/", base).href, base: base.href }
    return { network, channel, builtIn, source }
  }

  const source =
    builtIn && input.feed
      ? { kind: "generic" as const, feed: new URL(channel + "/", parseUpdateFeed(input.feed)).href }
      : undefined
  return { network, channel, builtIn, source }
}

/** Every destination of a machine-policy feed must stay in its HTTPS origin and directory. */
export function policyFeedTargetAllowed(target: URL, feed: string) {
  const base = new URL(feed)
  return (
    target.protocol === "https:" &&
    target.origin === base.origin &&
    target.pathname.startsWith(base.pathname) &&
    !target.username &&
    !target.password
  )
}

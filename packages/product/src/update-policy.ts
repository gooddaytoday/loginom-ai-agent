import type { Mode } from "./network-mode"

export type UpdateChannel = "stable" | "unstable"
export type UpdateAdminPolicy = {
  updates?: "on" | "off"
  channel?: UpdateChannel
  feedUrl?: string
  network?: Mode
}

export class UpdateAdminPolicyError extends Error {
  constructor(readonly field: "document" | "updates" | "channel" | "feedUrl" | "network") {
    super("LOGINOM_UPDATE_POLICY_INVALID")
  }
}

export function parseUpdateFeed(value: string) {
  const url = new URL(value.endsWith("/") ? value : value + "/")
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
    throw Error("LOGINOM_UPDATE_FEED_INVALID")
  return url
}

export function parseUpdateAdminPolicy(value: unknown): UpdateAdminPolicy {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new UpdateAdminPolicyError("document")
  const updates = "updates" in value ? value.updates : undefined
  const channel = "channel" in value ? value.channel : undefined
  const feedUrl = "feedUrl" in value ? value.feedUrl : undefined
  const network = "network" in value ? value.network : undefined
  if (network !== undefined && network !== "online" && network !== "intranet" && network !== "device")
    throw new UpdateAdminPolicyError("network")
  if (updates !== undefined && updates !== "on" && updates !== "off") throw new UpdateAdminPolicyError("updates")
  if (channel !== undefined && channel !== "stable" && channel !== "unstable") throw new UpdateAdminPolicyError("channel")
  if (feedUrl !== undefined) {
    if (typeof feedUrl !== "string" || !feedUrl.trim()) throw new UpdateAdminPolicyError("feedUrl")
    try {
      parseUpdateFeed(feedUrl)
    } catch {
      throw new UpdateAdminPolicyError("feedUrl")
    }
  }
  return { updates, channel, feedUrl, network }
}

/** A device restriction in either the profile or the machine policy blocks downloads. */
export function resolveUpdateNetwork(profile: Mode, policy: UpdateAdminPolicy): Mode {
  if (profile === "device" || policy.network === "device") return "device"
  if (profile === "intranet" || policy.network === "intranet") return "intranet"
  return "online"
}

export function resolveUpdateSettings(input: {
  network?: Mode
  policy: UpdateAdminPolicy
  feed: string | null
  preference: UpdateChannel | null | undefined
}) {
  const { policy } = input
  const network = resolveUpdateNetwork(input.network ?? "online", policy)
  const channel = policy.channel ?? input.preference ?? "stable"
  const builtIn = network === "online" && policy.feedUrl === undefined

  if (policy.feedUrl && (network === "online" || (network === "intranet" && policy.updates === "on"))) {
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

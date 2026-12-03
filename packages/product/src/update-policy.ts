export type UpdateChannel = "stable" | "unstable"
export type UpdateAdminPolicy = {
  updates?: "on" | "off"
  channel?: UpdateChannel
  feedUrl?: string
  network?: "online" | "intranet" | "device"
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

import { settingEffect } from "@loginom-ai-agent/product/permissions"
import { Wildcard } from "@opencode/util/wildcard"
import type { ConfigEntry } from "@opencode/client/promise"

/** Developer commands the product lists only while the terminal is on. */
export const developerCommands = new Set(["terminal", "mcp", "reload", "connect", "init", "review"])

export const developerSkill = "opencode"

/**
 * Whether the composer's lists offer terminal and developer items. In the product they follow the "Terminal"
 * permission, which is off until the person turns it on; other servers keep every item.
 */
export function listsTerminalItems(server: string, config: readonly ConfigEntry[] | undefined) {
  if (server !== "sidecar") return true

  const rules = (config ?? []).flatMap((entry) => (entry.type === "document" ? (entry.info.permissions ?? []) : []))

  return settingEffect("terminal", rules, (input, pattern) => Wildcard.match(input, pattern)) !== "deny"
}

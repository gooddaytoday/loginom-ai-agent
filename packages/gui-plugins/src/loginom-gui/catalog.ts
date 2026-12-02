import type { Context } from "@opencode/plugin/gui"

export const tiers = ["loginom", "verified", "community", "own"] as const

export const kinds = ["action", "skill", "scenario", "connection"] as const

export const tabs = ["catalog", "installed", "mine"] as const

export type Tier = (typeof tiers)[number]

export type Kind = (typeof kinds)[number]

export type Tab = (typeof tabs)[number]

export interface Item {
  id: string
  tier: Tier
  kind: Kind
  installed: boolean
  readiness: "ready" | "soon"
  packageLabel?: "composerCheck" | "composerImprove" | "composerCompare"
}

export const documentAction = { id: "package-docs", tier: "loginom", kind: "action", installed: true, readiness: "ready" } as const satisfies Item

export const checkAction = { id: "package-linter", tier: "loginom", kind: "action", installed: true, readiness: "ready", packageLabel: "composerCheck" } as const satisfies Item

export const improveAction = { id: "package-improve", tier: "loginom", kind: "action", installed: false, readiness: "ready", packageLabel: "composerImprove" } as const satisfies Item

export const catalogItems = [
  { id: "loginom-automation", tier: "loginom", kind: "skill", installed: true, readiness: "ready" },
  documentAction,
  { id: "loginom-dashboard", tier: "loginom", kind: "skill", installed: true, readiness: "ready" },
  checkAction,
  improveAction,
  { id: "regression-studio", tier: "loginom", kind: "action", installed: false, readiness: "soon" },
  { id: "scenario-tournament", tier: "loginom", kind: "action", installed: false, readiness: "soon", packageLabel: "composerCompare" },
  { id: "migration-bridge", tier: "loginom", kind: "action", installed: false, readiness: "soon" },
] as const satisfies readonly Item[]

export const bundledItems = catalogItems.filter((item) => item.installed)

export function stageDEntriesEnabled(channel: Context["app"]["channel"]) {
  const override = import.meta.env.VITE_LOGINOM_STAGE_D_ENTRIES

  if (override === "0") return false

  return override === "1" || channel === "local" || channel === "dev"
}

export function isReady<T extends Item>(item: T): item is T & { readiness: "ready" } {
  return item.readiness === "ready"
}

export const upcomingPackageActions = catalogItems
  .filter((item) => "packageLabel" in item)
  .filter((item) => !isReady(item))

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
  packageLabel?: "composerImprove" | "composerReview" | "composerDashboard" | "composerCompare"
}

export const improveAction = { id: "package-improve", tier: "loginom", kind: "action", installed: false, readiness: "ready", packageLabel: "composerImprove" } as const satisfies Item
export const reviewAction = { id: "package-review", tier: "loginom", kind: "skill", installed: true, readiness: "ready", packageLabel: "composerReview" } as const satisfies Item
export const dashboardAction = { id: "loginom-dashboard", tier: "loginom", kind: "skill", installed: true, readiness: "ready", packageLabel: "composerDashboard" } as const satisfies Item

export const catalogItems = [
  { id: "loginom-automation", tier: "loginom", kind: "skill", installed: true, readiness: "ready" },
  dashboardAction,
  reviewAction,
  { id: "workflow-refactor", tier: "loginom", kind: "skill", installed: true, readiness: "ready" },
  improveAction,
  { id: "regression-studio", tier: "loginom", kind: "action", installed: false, readiness: "soon" },
  { id: "scenario-tournament", tier: "loginom", kind: "action", installed: false, readiness: "soon", packageLabel: "composerCompare" },
  { id: "migration-bridge", tier: "loginom", kind: "action", installed: false, readiness: "soon" },
  { id: "data-enrichment", tier: "loginom", kind: "connection", installed: false, readiness: "soon" },
] as const satisfies readonly Item[]

export const bundledItems = catalogItems.filter((item) => item.installed)

export function stageDEntriesEnabled() {
  return import.meta.env.VITE_LOGINOM_STAGE_D_ENTRIES !== "0"
}

export function isReady<T extends Item>(item: T): item is T & { readiness: "ready" } {
  return item.readiness === "ready"
}

export const upcomingPackageActions = catalogItems
  .filter((item) => "packageLabel" in item)
  .filter((item) => !isReady(item))

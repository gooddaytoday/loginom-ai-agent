import { existsSync, lstatSync, realpathSync } from "node:fs"
import { dirname, join, parse, relative, resolve, sep } from "node:path"
import { DASHBOARD_SESSION_MARKER, dashboardSessionMarker, isDashboardWorkDirectory } from "@loginom-ai-agent/product/dashboard-root"
import { isDashboardSampleRevoked, readDashboardDraftId, readDashboardSnapshotId } from "@loginom-ai-agent/dashboard/agent/folder"
import { Global } from "@opencode-ai/core/global"
import type { PermissionV1 } from "@opencode-ai/core/v1/permission"
import type { TaskScope } from "@/session/task-scope"

export const dashboardRules = (profile: TaskScope.Profile): PermissionV1.Rule[] =>
  profile === "loginom-dashboard" ? [{ permission: "dashboard_publish", pattern: "*", action: "ask" }] : []

export const dashboardRoot = () => join(Global.Path.data, "dashboards")

// The profile follows the session directory chosen by Desktop or CLI, never model input.
export function isDashboardWork(directory: string) {
  return isDashboardWorkDirectory(directory, dashboardRoot())
}

export type SampleAccess = { snapshotId?: string; revoked: boolean }

export function captureSampleAccess(directory: string): SampleAccess | undefined {
  if (!isDashboardWork(directory)) return
  let work: string
  try {
    work = realpathSync(directory)
  } catch {
    return { revoked: true }
  }
  const snapshotId = readDashboardSnapshotId(work)
  return { snapshotId, revoked: !snapshotId || isDashboardSampleRevoked(work, snapshotId) }
}

function isSampleAccessDenied(work: string, sample?: SampleAccess) {
  if (isDashboardSampleRevoked(work)) return true
  if (!sample) return false
  if (sample.revoked || !sample.snapshotId) return true
  const current = readDashboardSnapshotId(work)
  if (!current || current !== sample.snapshotId) return true
  return isDashboardSampleRevoked(work, sample.snapshotId)
}

export function dashboardPathError(directory: string, target: string, write = false, required = false, sample?: SampleAccess) {
  if (!isDashboardWork(directory)) {
    if (required) throw Error("LOGINOM_SCOPE_DENIED")
    return
  }
  const work = realpathSync(directory)
  const allowed = write ? join(work, "src") : work
  const entry = (path: string) => lstatSync(path, { throwIfNoEntry: false })
  const denied = write
    ? "Сессия dashboard: запись разрешена только в src/"
    : "Сессия dashboard: доступна только рабочая папка"
  // Removing a symlink with .. changes IO semantics, while resolve/realpath discard it lexically.
  let prefix = parse(target).root
  for (const part of target.slice(prefix.length).split(process.platform === "win32" ? /[\\/]/ : sep)) {
    if (part === ".." && entry(prefix)?.isSymbolicLink()) return denied
    prefix = resolve(prefix, part)
  }
  const normalized = resolve(target)
  if (write && entry(normalized)?.isSymbolicLink()) return "Сессия dashboard: запись в символьную ссылку запрещена"
  let existing = normalized
  while (!entry(existing) && dirname(existing) !== existing) existing = dirname(existing)
  if (entry(existing)?.isSymbolicLink() && !existsSync(existing))
    return "Сессия dashboard: путь ведёт в недоступную ссылку"
  const real = join(realpathSync(existing), relative(existing, normalized))
  if (real !== allowed && !real.startsWith(allowed + sep)) return denied
  if (!write && isDashboardSamplePath(work, real) && isSampleAccessDenied(work, sample))
    return "Сессия dashboard: образец данных отозван после публикации"
}

function isDashboardSamplePath(work: string, real: string) {
  const rel = relative(work, real)
  if (!rel || rel.startsWith("..") || rel === ".") return false
  const first = rel.split(/[\\/]/)[0] ?? ""
  return (process.platform === "win32" || process.platform === "darwin" ? first.toLowerCase() : first) === "sample.json"
}

export function grepExcludes(directory: string, cwd: string, sample?: SampleAccess) {
  if (!isDashboardWork(directory)) return
  let work: string
  let target: string
  try {
    work = realpathSync(directory)
    target = realpathSync(cwd)
  } catch {
    return
  }
  if (target !== work) return
  if (sample ? (sample.revoked || !sample.snapshotId || isDashboardSampleRevoked(work)) : isDashboardSampleRevoked(work))
    return ["/sample.json", "/sample.json/**"]
}

export const baseProfile = (directory: string): TaskScope.Profile =>
  isDashboardWork(directory) ? "loginom-dashboard" : "default"

export function draftMarker(directory: string) {
  if (baseProfile(directory) === "loginom-dashboard") return readDashboardDraftId(directory) ?? true
}

export function metadata(metadata?: Record<string, unknown>, marker?: ReturnType<typeof dashboardSessionMarker>) {
  const clean = { ...metadata }
  delete clean[DASHBOARD_SESSION_MARKER]
  return marker
    ? { ...clean, [DASHBOARD_SESSION_MARKER]: marker }
    : metadata
      ? clean
      : undefined
}

export function profile(session: { directory: string; metadata?: Record<string, unknown> }) {
  const current = draftMarker(session.directory)
  const marker = dashboardSessionMarker(session.metadata?.[DASHBOARD_SESSION_MARKER])
  if (marker !== current && (marker || typeof current === "string"))
    throw Error("LOGINOM_SCOPE_DENIED")
  return current ? "loginom-dashboard" : "default"
}

export * as DashboardSession from "./dashboard-session"

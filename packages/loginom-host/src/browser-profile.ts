import { lstat, mkdtemp, realpath, rm, rmdir } from "node:fs/promises"
import { dirname, isAbsolute, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

// Host-owned temporary Chromium profile. Chromium keeps files open after its
// Node parent is killed, so removal retries within one bounded budget.
export type BrowserProfile = { root: string; path: string; rootId: string; id: string }

export const browserProfileRetireTimeout = 5_000

// A drive-relative root such as `\Temp` would resolve against different
// current drives in Host and Runtime, so Windows requires a drive letter.
export function browserProfileRoot(candidates: readonly (string | undefined)[], platform = process.platform) {
  return candidates.find((path) => path && (platform === "win32" ? /^[A-Za-z]:[\\/]/.test(path) : isAbsolute(path)))
}

export async function ownBrowserProfile(root: string) {
  const parent = await realpath(root)
  const created = await mkdtemp(join(parent, "lb"))
  const path = await realpath(created)
  const [rootStats, stats] = await Promise.all([lstat(parent, { bigint: true }), lstat(path, { bigint: true })])
  if (dirname(path) !== parent || !plainDirectory(rootStats) || !plainDirectory(stats)) {
    // rmdir removes only the empty directory just created and never follows a link.
    await rmdir(created).catch(() => undefined)
    throw Error("LOGINOM_RUNTIME_FAILED")
  }
  return { root: parent, path, rootId: identity(rootStats), id: identity(stats) } satisfies BrowserProfile
}

// Call only after the Runtime process has exited. True only when the owned
// directory no longer exists under its unchanged root; a replaced, linked or
// moved tree is never removed.
export async function retireBrowserProfile(profile: BrowserProfile, budget = browserProfileRetireTimeout) {
  const deadline = Date.now() + budget
  for (let attempt = 1; ; attempt++) {
    // Recheck ownership immediately before every removal and after the last one.
    const state = await profileState(profile)
    if (state !== "owned") return state === "gone"
    const left = deadline - Date.now()
    if (attempt > 7 || left <= 0) return false
    const removed = await Promise.race([
      rm(profile.path, { recursive: true, force: true }).then(() => true as const, () => false as const),
      delay(left, "expired" as const, { ref: false }),
    ])
    // Do not start a second removal over one that is still running.
    if (removed === "expired") return false
    if (!removed && attempt < 7) await delay(Math.min(attempt * 200, Math.max(0, deadline - Date.now())))
  }
}

async function profileState(profile: BrowserProfile) {
  const stats = await lstat(profile.path, { bigint: true }).catch((error: unknown) =>
    error && typeof error === "object" && "code" in error && error.code === "ENOENT" ? null : undefined)
  if (stats === undefined) return "foreign" as const
  // Missing counts as removed only while the recorded root is still the same directory.
  if (stats === null) return (await sameDirectory(profile.root, profile.rootId)) ? "gone" as const : "foreign" as const
  if (!plainDirectory(stats) || identity(stats) !== profile.id) return "foreign" as const
  return (await realpath(profile.path).catch(() => undefined)) === profile.path ? "owned" as const : "foreign" as const
}

async function sameDirectory(path: string, id: string) {
  const stats = await lstat(path, { bigint: true }).catch(() => undefined)
  return !!stats && plainDirectory(stats) && identity(stats) === id &&
    (await realpath(path).catch(() => undefined)) === path
}

function plainDirectory(stats: { isDirectory(): boolean; isSymbolicLink(): boolean }) {
  return stats.isDirectory() && !stats.isSymbolicLink()
}

// Birth time distinguishes a recreated directory that reuses the inode number.
function identity(stats: { dev: bigint; ino: bigint; birthtimeNs: bigint }) {
  return `${stats.dev}:${stats.ino}:${stats.birthtimeNs}`
}

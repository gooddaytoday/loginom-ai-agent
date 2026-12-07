import fs from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

type BrowserProfile = { root: string; path: string; rootId: string; id: string }

const driveQualified = /^[A-Za-z]:[\\/]/

export async function ownWindowsBrowserProfile(environment: NodeJS.ProcessEnv) {
  const candidates = [
    { root: environment.TEMP },
    { root: environment.TMP },
    { root: environment.LOCALAPPDATA, appFallback: true },
    { root: tmpdir() },
  ]
  for (const { root, appFallback } of candidates) {
    if (!root || !driveQualified.test(root)) continue
    const profile = await (async () => {
      if (!appFallback) return ownBrowserProfile(root)
      const parent = await fs.realpath(root)
      if (!driveQualified.test(parent)) return
      const path = join(parent, "LoginomAIAgentTemp")
      await fs.mkdir(path, { mode: 0o700 }).catch((error: unknown) => {
        if (!error || typeof error !== "object" || !("code" in error) || error.code !== "EEXIST") throw error
      })
      if (await fs.realpath(path) === path) return ownBrowserProfile(path)
    })().catch(() => undefined)
    if (profile) return profile
  }
  throw Error("LOGINOM_RUNTIME_FAILED")
}

export async function ownBrowserProfile(root: string) {
  const parent = await fs.realpath(root)
  if (process.platform === "win32" && !driveQualified.test(parent)) throw Error("LOGINOM_RUNTIME_FAILED")
  const rootStats = await fs.lstat(parent, { bigint: true })
  if (!plainDirectory(rootStats)) throw Error("LOGINOM_RUNTIME_FAILED")
  const rootId = identity(rootStats)
  const created = await fs.mkdtemp(join(parent, "lb"))
  const stats = await fs.lstat(created, { bigint: true })
  const path = await fs.realpath(created)
  if (dirname(path) !== parent || !plainDirectory(stats) || !(await sameDirectory(parent, rootId)))
    throw Error("LOGINOM_RUNTIME_FAILED")
  return { root: parent, path, rootId, id: identity(stats) } satisfies BrowserProfile
}

export async function beforeCleanupDeadline<T>(deadline: number, work: () => Promise<T>) {
  const left = deadline - performance.now()
  if (left <= 0) return
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<undefined>((resolve) => { timer = setTimeout(resolve, Math.ceil(left), undefined) })
  try {
    const result = await Promise.race([work(), expired])
    if (performance.now() < deadline) return result
  } finally {
    clearTimeout(timer)
  }
}

// Call only after confirmed worker exit. A missing profile counts as removed
// only while its root still has the recorded identity.
export function retireBrowserProfile(profile: BrowserProfile, deadline = performance.now() + 5_000) {
  return beforeCleanupDeadline(deadline, async () => {
    for (let attempt = 1; performance.now() < deadline; attempt++) {
      if (!(await sameDirectory(profile.root, profile.rootId))) return false
      const stats = await fs.lstat(profile.path, { bigint: true }).catch((error: unknown) =>
        missing(error) ? null : undefined)
      if (stats === null) return true
      if (!stats || !plainDirectory(stats) || identity(stats) !== profile.id || await fs.realpath(profile.path).catch(() => undefined) !== profile.path)
        return false
      if (attempt > 7 || performance.now() >= deadline) break
      const removed = await removeDirectory(profile.path, deadline).then(() => true, () => false)
      if (!removed && attempt < 7) await delay(Math.max(0, Math.min(attempt * 200, deadline - performance.now())))
    }
    return performance.now() < deadline ? false : undefined
  })
}

export function retirePickerProfile(path: string, deadline: number) {
  return beforeCleanupDeadline(deadline, async () => {
    for (let attempt = 0; performance.now() < deadline; attempt++) {
      try {
        await removeTree(path, deadline)
        return true
      } catch (error) {
        if (missing(error)) return true
        if (attempt === 4) return false
        await delay(Math.max(0, Math.min((attempt + 1) * 100, deadline - performance.now())))
      }
    }
  })
}

// Recursive rm can keep issuing deletes after a timeout. Budget each new
// filesystem mutation and unlink directory links without descending into them.
async function removeTree(path: string, deadline: number) {
  if (performance.now() >= deadline) return
  const stats = await fs.lstat(path)
  if (performance.now() >= deadline) return
  if (plainDirectory(stats)) return removeDirectory(path, deadline)
  await fs.unlink(path)
}

async function removeDirectory(path: string, deadline: number) {
  for (const child of await fs.readdir(path)) {
    if (performance.now() >= deadline) return
    await removeTree(join(path, child), deadline).catch((error: unknown) => {
      if (!missing(error)) throw error
    })
  }
  if (performance.now() < deadline) await fs.rmdir(path)
}

function missing(error: unknown) {
  return error && typeof error === "object" && "code" in error && error.code === "ENOENT"
}

async function sameDirectory(path: string, id: string) {
  const stats = await fs.lstat(path, { bigint: true }).catch(() => undefined)
  return !!stats && plainDirectory(stats) && identity(stats) === id &&
    (await fs.realpath(path).catch(() => undefined)) === path
}

function plainDirectory(stats: { isDirectory(): boolean; isSymbolicLink(): boolean }) {
  return stats.isDirectory() && !stats.isSymbolicLink()
}

// Birth time distinguishes a recreated directory that reuses the inode number.
function identity(stats: { dev: bigint; ino: bigint; birthtimeNs: bigint }) {
  return `${stats.dev}:${stats.ino}:${stats.birthtimeNs}`
}

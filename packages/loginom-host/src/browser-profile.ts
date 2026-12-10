import fs from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { Option, Schema } from "effect"

const Profile = Schema.Struct({ root: Schema.String, path: Schema.String, rootId: Schema.String, id: Schema.String })
type BrowserProfile = typeof Profile.Type
const readProfile = Schema.decodeUnknownOption(Schema.fromJsonString(Profile))
const retirementMarker = /^browser-retirement-[0-9a-f-]{36}\.json$/
const retiring = new Set<string>()

const driveQualified = /^[A-Za-z]:[\\/]/

export async function prepareWindowsBrowserProfile(
  environment: NodeJS.ProcessEnv,
  stateDir: string,
  deadline: number,
  signal?: AbortSignal,
) {
  const stop = new AbortController()
  const allocation = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal
  let pending: Promise<BrowserProfile> | undefined
  let profile: BrowserProfile | undefined
  try {
    profile = await beforeCleanupDeadline(deadline, () => {
      pending = (async () => {
        await sweepBrowserProfiles(stateDir, Math.min(deadline, performance.now() + 1_000), allocation)
        return ownWindowsBrowserProfile(environment, allocation)
      })()
      return pending
    }, signal)
    return profile
  } finally {
    if (!profile) {
      stop.abort()
      // An already dispatched mkdtemp can finish after the caller has returned.
      void pending?.then(discardEmptyProfile).catch(() => undefined)
    }
  }
}

async function ownWindowsBrowserProfile(environment: NodeJS.ProcessEnv, signal: AbortSignal) {
  const candidates = [
    { root: environment.TEMP },
    { root: environment.TMP },
    { root: environment.LOCALAPPDATA, appFallback: true },
    { root: tmpdir() },
  ]
  for (const { root, appFallback } of candidates) {
    signal.throwIfAborted()
    if (!root || !driveQualified.test(root)) continue
    const profile = await (async () => {
      if (!appFallback) return ownBrowserProfile(root, signal)
      const parent = await fs.realpath(root)
      if (!driveQualified.test(parent)) return
      signal.throwIfAborted()
      const path = join(parent, "LoginomAIAgentTemp")
      await fs.mkdir(path, { mode: 0o700 }).catch((error: unknown) => {
        if (!error || typeof error !== "object" || !("code" in error) || error.code !== "EEXIST") throw error
      })
      if (await fs.realpath(path) === path) return ownBrowserProfile(path, signal)
    })().catch(() => undefined)
    if (profile) return profile
  }
  throw Error("LOGINOM_RUNTIME_FAILED")
}

export async function ownBrowserProfile(root: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const parent = await fs.realpath(root)
  if (process.platform === "win32" && !driveQualified.test(parent)) throw Error("LOGINOM_RUNTIME_FAILED")
  const rootStats = await fs.lstat(parent, { bigint: true })
  if (!plainDirectory(rootStats)) throw Error("LOGINOM_RUNTIME_FAILED")
  const rootId = identity(rootStats)
  signal?.throwIfAborted()
  const path = await fs.mkdtemp(join(parent, "lb"))
  const stats = await fs.lstat(path, { bigint: true })
  if (!plainDirectory(stats)) throw Error("LOGINOM_RUNTIME_FAILED")
  const profile = { root: parent, path, rootId, id: identity(stats) }
  try {
    if (dirname(path) !== parent || await fs.realpath(path) !== path || !(await sameDirectory(parent, rootId)))
      throw Error("LOGINOM_RUNTIME_FAILED")
    signal?.throwIfAborted()
    return profile
  } catch (error) {
    await discardEmptyProfile(profile)
    throw error
  }
}

async function discardEmptyProfile(profile: BrowserProfile) {
  if (dirname(profile.path) !== profile.root || !(await sameDirectory(profile.root, profile.rootId))) return
  const stats = await fs.lstat(profile.path, { bigint: true }).catch(() => undefined)
  if (stats && plainDirectory(stats) && identity(stats) === profile.id)
    await fs.rmdir(profile.path).catch(() => undefined)
}

export async function beforeCleanupDeadline<T>(deadline: number, work: () => Promise<T>, signal?: AbortSignal) {
  const left = deadline - performance.now()
  if (left <= 0 || signal?.aborted) return
  const expired = Promise.withResolvers<undefined>()
  const expire = () => expired.resolve(undefined)
  const timer = setTimeout(expire, Math.ceil(left))
  signal?.addEventListener("abort", expire, { once: true })
  try {
    const result = await Promise.race([work(), expired.promise])
    if (!signal?.aborted && performance.now() < deadline) return result
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener("abort", expire)
  }
}

// Only confirmed Runtime exit makes a profile eligible for a later sweep.
// The marker lives in Host state, outside the Chromium profile and TEMP.
export async function retireClosedBrowserProfile(profile: BrowserProfile, stateDir: string, attempt: string, deadline: number) {
  const marker = join(stateDir, `browser-retirement-${attempt}.json`)
  const temporary = marker + ".tmp"
  retiring.add(marker)
  try {
    const recorded = fs.writeFile(temporary, JSON.stringify(profile), { flag: "wx", mode: 0o600 })
      .then(() => fs.rename(temporary, marker))
      .catch(() => undefined)
    const removed = await retireBrowserProfile(profile, deadline)
    await beforeCleanupDeadline(deadline, () => removed
      ? recorded.then(() => fs.unlink(marker).catch(() => undefined))
      : recorded)
    return removed
  } finally {
    retiring.delete(marker)
  }
}

function sweepBrowserProfiles(stateDir: string, deadline: number, signal: AbortSignal) {
  return beforeCleanupDeadline(deadline, async () => {
    const names = await fs.readdir(stateDir).catch(() => [])
    for (const name of names) {
      if (signal.aborted || performance.now() >= deadline) return
      if (!retirementMarker.test(name)) continue
      const marker = join(stateDir, name)
      if (retiring.has(marker)) continue
      const markerDeadline = Math.min(deadline, performance.now() + 250)
      await beforeCleanupDeadline(markerDeadline, async () => {
        const stats = await fs.lstat(marker).catch(() => undefined)
        if (!stats?.isFile() || stats.isSymbolicLink() || stats.size > 16_384 || signal.aborted || performance.now() >= markerDeadline) return
        const profile = readProfile(await fs.readFile(marker, "utf8").catch(() => ""))
        if (Option.isNone(profile) || signal.aborted) return
        const { root, path } = profile.value
        if (!driveQualified.test(root) || dirname(path) !== root || !/^lb[a-z0-9]{6}$/i.test(basename(path))) return
        if (await retireBrowserProfile(profile.value, markerDeadline, 1) &&
          performance.now() < markerDeadline && !signal.aborted)
          await fs.unlink(marker).catch(() => undefined)
      }, signal)
    }
  }, signal)
}

// Call only after confirmed worker exit. A missing profile counts as removed
// only while its root still has the recorded identity.
export function retireBrowserProfile(profile: BrowserProfile, deadline = performance.now() + 5_000, attempts = 7) {
  return beforeCleanupDeadline(deadline, async () => {
    for (let attempt = 1; performance.now() < deadline; attempt++) {
      if (!(await sameDirectory(profile.root, profile.rootId))) return false
      const stats = await fs.lstat(profile.path, { bigint: true }).catch((error: unknown) =>
        missing(error) ? null : undefined)
      if (stats === null) return true
      if (!stats || !plainDirectory(stats) || identity(stats) !== profile.id || await fs.realpath(profile.path).catch(() => undefined) !== profile.path)
        return false
      if (attempt > attempts || performance.now() >= deadline) break
      const removed = await removeDirectory(profile.path, deadline).then(() => true, () => false)
      if (!removed && attempt < attempts) await delay(Math.max(0, Math.min(attempt * 200, deadline - performance.now())))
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

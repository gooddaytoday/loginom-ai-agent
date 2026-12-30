import { createHash } from "node:crypto"
import type { Dirent } from "node:fs"
import { appendFile, lstat, readdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises"
import { tmpdir, uptime } from "node:os"
import { basename, join, relative } from "node:path"
import { Option, Schema } from "effect"
import { alive } from "../../loginom-runtime/client/lib/local-diagnostics.mjs"

export const RUN_RETENTION = Object.freeze({
  ageMs: 14 * 24 * 60 * 60 * 1000,
  bytes: 1024 ** 3,
  startupBytes: 5 * 1024 ** 2,
})

const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
const attemptName = new RegExp(`^${uuid}$`)
// A conversation, or the random name of a package view and a dashboard operation.
const conversationName = /^[0-9a-f]{64}$/
const chatName = new RegExp(`^(?:[0-9a-f]{64}|${uuid})$`)
// A process that died while it sealed the journal leaves copies of it.
const attemptFile = new RegExp(`^(?:execution-events\\.jsonl(?:\\.${uuid}\\.tmp(?:\\.ready|\\.previous)?)?|session\\.json|tools\\.json)$`)
const closeReceipt = new RegExp(`^runtime-close-\\d+-${uuid}\\.json(?:\\.tmp)?$`)
const startupJournal = /^startup-(?:phases|failures)(?:\.old)?\.jsonl$/
const diagnosticFile = /^(?:events\.jsonl|records-lost)$/

const decodeOwner = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ pid: Schema.Int.check(Schema.isGreaterThan(0)), profile: Schema.optionalKey(Schema.String) })),
)

type Leftover = { time: number; size: number; paths: string[]; directory?: string; journal?: boolean; chat?: string }

/**
 * Removes what finished runs leave in a runtime state directory: journals, tool catalogs, browser profiles and diagnostics
 * older than 14 days, then the oldest ones above the common size limit; close receipts and startup journals by age alone.
 * Results (`artifacts`, `d`, `server-cache`), package receipts and every unknown name stay. Reads sizes and times only:
 * one journal can be larger than the whole limit.
 */
export async function retainRuns(
  stateDir: string,
  options: { signal?: AbortSignal; now?: number; booted?: number; limits?: typeof RUN_RETENTION } = {},
) {
  if (options.signal?.aborted) return
  const limits = options.limits ?? RUN_RETENTION
  const now = options.now ?? Date.now()
  const booted = options.booted ?? Date.now() - uptime() * 1000
  const failures: string[] = []
  const removed = { count: 0, bytes: 0 }
  const guard = <T>(work: Promise<T>) =>
    work.catch((error: unknown) => {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "UNKNOWN"
      if (code !== "ENOENT") failures.push(code)
      return undefined
    })
  // A link in place of a directory would lead out of the profile.
  const list = async (directory: string, match: (entry: Dirent) => boolean) =>
    (await guard(lstat(directory)))?.isDirectory()
      ? ((await guard(readdir(directory, { withFileTypes: true }))) ?? []).filter(match)
      : []
  const directories = async (directory: string, name: RegExp) =>
    (await list(directory, (entry) => entry.isDirectory() && name.test(entry.name))).map((entry) => join(directory, entry.name))
  const files = async (directory: string, name: RegExp) =>
    (await list(directory, (entry) => entry.isFile() && name.test(entry.name))).map((entry) => join(directory, entry.name))
  const measure = async (paths: string[]) => {
    const infos = (await Promise.all(paths.map((path) => guard(lstat(path))))).filter((info) => info !== undefined)
    return { time: Math.max(0, ...infos.map((info) => info.mtimeMs)), size: infos.reduce((sum, info) => sum + info.size, 0) }
  }
  const treeSize = async (directory: string): Promise<number> => {
    let size = 0
    for (const entry of await list(directory, () => true)) {
      if (options.signal?.aborted) return size
      const path = join(directory, entry.name)
      size += entry.isDirectory() ? await treeSize(path) : ((await guard(lstat(path)))?.size ?? 0)
    }
    return size
  }

  for (const directory of [stateDir, ...(await directories(stateDir, /^startup-\d+$/))])
    for (const path of await files(directory, /^startup-(?:phases|failures)\.jsonl$/))
      if (((await guard(lstat(path)))?.size ?? 0) > limits.startupBytes)
        await guard(rename(path, path.replace(/\.jsonl$/, ".old.jsonl")))

  // Listed before the runs: a run writes `session.json` before its first diagnostics, so a live one is recognized below.
  const diagnostics = await directories(join(stateDir, "diagnostics"), /^[0-9a-f]{64}$/)
  const records: Leftover[] = []
  const activity: { chat: string; time: number }[] = []
  const owned: string[] = []
  for (const generation of await directories(join(stateDir, "generations"), /^\d+$/))
    for (const chat of await directories(join(generation, "chats"), chatName))
      for (const directory of await directories(join(chat, "attempts"), attemptName)) {
        if (options.signal?.aborted) return
        const entries = await list(directory, () => true)
        const named = (name: RegExp) => entries.filter((entry) => entry.isFile() && name.test(entry.name)).map((entry) => join(directory, entry.name))
        const own = await guard(lstat(directory))
        if (!own) continue
        const [note] = named(/^owner\.json$/)
        const owner = Option.getOrUndefined(decodeOwner(note && (await readFile(note, "utf8").catch(() => undefined))))
        // Only proof that the owner is gone finishes a run. Any Host of this profile, of any version, may own the others.
        // The previous version names no owner. Its run cannot have outlived a restart of the system.
        const finished = named(/^terminal-close\.jsonl$/).length > 0 || (owner ? !alive(owner.pid) : own.mtimeMs < booted)
        const paths = named(attemptFile)
        const profiles = [
          ...entries.filter((entry) => entry.isDirectory() && entry.name === "browser-profile").map((entry) => join(directory, entry.name)),
          ...(owner?.profile ? await temporaryProfile(owner.profile) : []),
        ]
        const measured = await measure(paths)
        const time = measured.time || own.mtimeMs
        // An emptied directory is dated by its cleanup, so without files only a known live owner tells of a conversation.
        if (conversationName.test(basename(chat)) && (paths.length || (owner && !finished))) activity.push({ chat: basename(chat), time })
        if (!paths.length && !profiles.length) continue
        if (!finished) {
          owned.push(directory)
          continue
        }
        const sizes = await Promise.all(profiles.map(treeSize))
        records.push({
          directory,
          chat: basename(chat),
          journal: paths.some((path) => path.endsWith("execution-events.jsonl")),
          paths: [...paths, ...profiles],
          time,
          size: sizes.reduce((sum, size) => sum + size, measured.size),
        })
      }
  // Every run of the last conversation stays whatever its age and size: a failure can be in the run before a window restart.
  const last = activity.toSorted((a, b) => b.time - a.time)[0]?.chat
  const kept = records.filter((record) => record.chat !== undefined && record.chat === last)
  const live = new Set(await Promise.all([...owned, ...kept.flatMap((record) => record.directory ?? [])].map(diagnosticsName)))
  for (const directory of diagnostics) {
    if (options.signal?.aborted) return
    if (live.has(basename(directory))) continue
    const paths = await files(directory, diagnosticFile)
    records.push({ ...(await measure(paths)), paths, directory })
  }
  // Small and already bounded, so only their age counts: one large journal must not take the fresh ones with it.
  const small: Leftover[] = []
  for (const directory of await directories(stateDir, /^startup-\d+$/)) {
    const paths = await files(directory, startupJournal)
    small.push({ ...(await measure(paths)), paths, directory })
  }
  for (const path of [...(await files(stateDir, closeReceipt)), ...(await files(stateDir, startupJournal))])
    small.push({ ...(await measure([path])), paths: [path] })

  const old = (record: Leftover) => now - record.time > limits.ageMs
  const newest = records.filter((record) => !kept.includes(record) && record.paths.length).sort((a, b) => b.time - a.time)
  let total = kept.reduce((sum, record) => sum + record.size, 0)
  const first = newest.findIndex((record) => old(record) || (total += record.size) > limits.bytes)
  const expired = [...small.filter((record) => record.paths.length && old(record)), ...(first < 0 ? [] : newest.slice(first).reverse())]
  for (const record of expired) {
    if (options.signal?.aborted) break
    // Exclusive creation does not follow a link. Without space for the note the journal still has to go.
    if (record.journal && record.directory)
      await writeFile(join(record.directory, "journal-expired.json"), JSON.stringify({ version: 1, expired_at: new Date(now).toISOString() }) + "\n", {
        mode: 0o600,
        flag: "wx",
      }).catch(() => undefined)
    const before = failures.length
    for (const path of record.paths)
      await guard(rm(path, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }))
    // Only an emptied directory goes; a run keeps its results, so this leaves it.
    if (record.directory) await rmdir(record.directory).catch(() => undefined)
    if (failures.length > before) continue
    removed.count++
    removed.bytes += record.size
  }
  if (!removed.count && !failures.length) return
  await appendFile(
    join(stateDir, "startup-phases.jsonl"),
    JSON.stringify({
      version: 1,
      recorded_at: new Date().toISOString(),
      phase: "runtime.retention",
      status: failures.length ? "failed" : "ready",
      pid: process.pid,
      removed: removed.count,
      bytes: removed.bytes,
      ...(failures.length ? { failed: failures.length, errors: [...new Set(failures)] } : {}),
    }) + "\n",
    { mode: 0o600 },
  ).catch(() => undefined)

  // Windows keeps the profile outside the run (MAX_PATH). Only the name that `mkdtemp` gave there is accepted.
  async function temporaryProfile(recorded: string) {
    const path = join(tmpdir(), basename(recorded))
    if (!/^lb[A-Za-z0-9]{6}$/.test(basename(recorded)) || relative(recorded, path) !== "") return []
    return (await guard(lstat(path)))?.isDirectory() ? [path] : []
  }
}

async function diagnosticsName(directory: string) {
  const id = await readFile(join(directory, "session.json"), "utf8").then((text) => JSON.parse(text).sessionId).catch(() => undefined)
  return createHash("sha256").update("dock:" + id).digest("hex")
}

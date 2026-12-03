import { randomUUID } from "node:crypto"
import { constants, type Stats } from "node:fs"
import { lstat, mkdir, open, readdir, rename, rm } from "node:fs/promises"
import { join } from "node:path"
import { Schema } from "effect"
import { uncertainCall } from "../errors"
import { Step, StepOperationId, unknownWriteStep, WriteVerdict } from "../step-state"

export { SavedCopyReadback, WriteOutcomeInput, WriteOutcomeResult, WriteVerdict } from "../step-state"

const identity = Schema.NonEmptyString
const path = Schema.String.check(Schema.isPattern(/^\/(?:[^/\\\x00-\x1f]+\/)*[^/\\\x00-\x1f]+\.lgp$/i))
export const SavedCopyDigest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))
export const SaveFileSnapshot = Schema.Struct({
  sha256: SavedCopyDigest,
  size: Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0)),
  time: Schema.Finite,
})
const digest = SavedCopyDigest
const id = Schema.String.check(Schema.isPattern(/^[a-f0-9-]{36}$/))
const receipt = Schema.Struct({ owner: id, operationID: Schema.NullOr(identity), fresh: Schema.Boolean })
const baseline = Schema.Struct({
  document: Schema.NullOr(identity), workflow: Schema.NullOr(identity),
  packagePath: Schema.NullOr(path), savedDigest: Schema.NullOr(digest), draft: Schema.Boolean,
})
const Write = Schema.Struct({
  effect: Schema.Literals(["save", "node", "package", "other"]),
  operation: identity,
  paths: Schema.Array(path),
  receipt,
  baseline,
})
export const WriteIntent = Schema.Union([
  Schema.Struct({ effect: Schema.Literal("read") }),
  Schema.Struct({ effect: Schema.Literal("control"), owner: id, operationId: StepOperationId }),
  Write,
])
const Record = Schema.Struct({
  ...Write.fields,
  id, chat: digest, turn: identity, call: identity,
  generation: Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0)),
  server: digest,
  status: WriteVerdict,
  step: Schema.optional(Step),
  copyRetryKey: Schema.optional(digest),
  copyScope: Schema.optional(digest),
  acceptedFile: Schema.optional(SaveFileSnapshot),
  priorAcceptance: Schema.optional(id),
  createdAt: Schema.Number,
  settledAt: Schema.optional(Schema.Number),
})
export type WriteRecord = typeof Record.Type
const retentionMs = 24 * 60 * 60 * 1000

export function writeStep(status: typeof WriteVerdict.Type): typeof Step.Type {
  if (status === "unknown" || status === "resolved_by_user") return unknownWriteStep
  if (status === "not_applied") return { outcome: "not_applied", retryAvailable: true, persistence: "unknown", save: null }
  return { outcome: "completed", retryAvailable: false, persistence: "unknown", save: null }
}

export async function writeOutcomes(
  directory: string,
  historicalCopyScope?: (generation: number) => Promise<string | undefined>,
) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const privateFile = (info: Stats) =>
    (!process.getuid || info.uid === process.getuid()) && (process.platform === "win32" || (info.mode & 0o077) === 0)
  const info = await lstat(directory)
  if (!info.isDirectory() || !privateFile(info)) throw Error("LOGINOM_WRITE_JOURNAL_INVALID")
  const entries = new Map<string, WriteRecord>()
  const active = new Set<string>()
  for (const name of await readdir(directory)) {
    if (!name.endsWith(".json")) continue
    const handle = await open(join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const info = await handle.stat()
      if (!info.isFile() || !privateFile(info)) throw Error("LOGINOM_WRITE_JOURNAL_INVALID")
      const entry = Schema.decodeUnknownSync(Record)(JSON.parse(await handle.readFile("utf8")))
      if (name !== `${entry.id}.json`) throw Error("LOGINOM_WRITE_JOURNAL_INVALID")
      const copyScope = entry.copyScope ?? (entry.copyRetryKey ? await historicalCopyScope?.(entry.generation) : undefined)
      entries.set(entry.id, { ...entry, ...(copyScope && { copyScope }) })
    } finally {
      await handle.close()
    }
  }
  async function sync() {
    if (process.platform === "win32") return
    const handle = await open(directory, constants.O_RDONLY)
    try { await handle.sync() } finally { await handle.close() }
  }
  async function put(entry: WriteRecord) {
    const temporary = join(directory, `${entry.id}-${randomUUID()}.tmp`)
    const handle = await open(temporary, "wx", 0o600)
    try {
      await handle.writeFile(JSON.stringify(entry))
      await handle.sync()
    } finally { await handle.close() }
    await rename(temporary, join(directory, `${entry.id}.json`))
    await sync()
    entries.set(entry.id, entry)
  }
  function retained(entry: WriteRecord, now = Date.now()) {
    return active.has(entry.id) || entry.status === "unknown" || entry.status === "resolved_by_user" ||
      // Keep the durable proof that a later Save consumed an accepted baseline.
      (entry.status === "applied" && entry.priorAcceptance !== undefined) ||
      now - (entry.settledAt ?? entry.createdAt) < retentionMs
  }
  async function prune(now: number) {
    const expired = [...entries.values()].filter((entry) => !retained(entry, now))
    for (const entry of expired) {
      await rm(join(directory, `${entry.id}.json`), { force: true })
      entries.delete(entry.id)
    }
    if (expired.length) await sync()
  }
  const pathKey = (value: string) => value.normalize("NFC").toLowerCase()
  function acceptanceFor(server: string, packagePath: string) {
    const key = pathKey(packagePath)
    const settled = new Set([...entries.values()]
      .filter((entry) => entry.status === "applied" || entry.status === "resolved_by_user")
      .map((entry) => entry.priorAcceptance))
    return [...entries.values()].find((entry) => entry.server === server && entry.status === "resolved_by_user" &&
      entry.acceptedFile && entry.baseline.packagePath && pathKey(entry.baseline.packagePath) === key &&
      !settled.has(entry.id))
  }
  await prune(Date.now())
  return {
    async begin(input: Omit<WriteRecord, "id" | "status" | "step" | "createdAt" | "settledAt" | "acceptedFile" | "priorAcceptance">) {
      await prune(Date.now())
      // Package Copy can explicitly resume its own durable runtime journal.
      // Every other active or unknown write still participates in admission.
      const resumable = !input.copyRetryKey || !input.copyScope ? undefined : [...entries.values()].find((entry) =>
        entry.copyRetryKey === input.copyRetryKey && entry.copyScope === input.copyScope &&
        entry.server === input.server && entry.chat === input.chat && entry.status === "unknown" && !active.has(entry.id))
      const targets = [...new Set([...input.paths, ...(resumable?.paths ?? [])])]
      const paths = targets.map(pathKey)
      const conflict = [...entries.values()].find((entry) => entry !== resumable && entry.server === input.server &&
        (active.has(entry.id) || entry.status === "unknown") &&
        (entry.paths.some((value) => paths.includes(pathKey(value))) ||
          (!paths.length && !input.baseline.draft) || (!entry.paths.length && !entry.baseline.draft) ||
          (entry.chat === input.chat && (entry.baseline.draft || input.baseline.draft))))
      if (conflict) throw uncertainCall(conflict.chat === input.chat ? conflict.receipt.operationID ?? undefined : undefined)
      if (resumable) {
        active.add(resumable.id)
        return { ...resumable, paths: targets }
      }
      const acceptance = input.effect === "save" && input.baseline.packagePath
        ? acceptanceFor(input.server, input.baseline.packagePath) : undefined
      const entry = {
        ...input, id: randomUUID(), status: "not_applied", createdAt: Date.now(),
        ...(acceptance && { priorAcceptance: acceptance.id }),
      } satisfies WriteRecord
      active.add(entry.id)
      entries.set(entry.id, entry)
      try { await put(entry) } catch (error) { active.delete(entry.id); throw error }
      return entry
    },
    pending: (chat: string) => [...entries.values()].filter((entry) => entry.chat === chat && entry.status === "unknown"),
    unsettled: (chat: string) => [...entries.values()].filter((entry) =>
      entry.chat === chat && (active.has(entry.id) || entry.status === "unknown")),
    hasPending: (server: string) => [...entries.values()].some((entry) => entry.server === server && (active.has(entry.id) || entry.status === "unknown")),
    find(chat: string, writeID?: string, operationId?: string, callID?: string) {
      if (writeID !== undefined) {
        const entry = entries.get(writeID)
        return entry?.chat === chat && retained(entry) && (operationId === undefined || entry.receipt.operationID === operationId) ? entry : undefined
      }
      const recent = [...entries.values()]
        .filter((entry) => entry.chat === chat && retained(entry) &&
          (operationId === undefined || entry.receipt.operationID === operationId) &&
          (callID === undefined || entry.effect === "save" && entry.call === callID))
        .sort((left, right) => right.createdAt - left.createdAt)
      return recent.find((entry) => entry.status === "unknown" || active.has(entry.id)) ?? recent[0]
    },
    active: (entry: WriteRecord) => active.has(entry.id),
    acceptedFile: (entry: WriteRecord) => entry.priorAcceptance
      ? entries.get(entry.priorAcceptance)?.acceptedFile : undefined,
    hasAcceptance: (chat: string) => [...entries.values()].some((entry) =>
      entry.chat === chat && entry.status === "resolved_by_user"),
    canReaccept(entry: WriteRecord) {
      const path = entry.baseline.packagePath
      return !!path && acceptanceFor(entry.server, path)?.id === entry.id &&
        ![...entries.values()].some((other) => other.id !== entry.id && other.server === entry.server &&
          (active.has(other.id) || other.status === "unknown") &&
          (other.paths.some((target) => pathKey(target) === pathKey(path)) || (!other.paths.length && !other.baseline.draft)))
    },
    accept(entry: WriteRecord, acceptedFile: typeof SaveFileSnapshot.Type) {
      return put({ ...entry, status: "resolved_by_user", step: writeStep("resolved_by_user"), acceptedFile, settledAt: Date.now() })
    },
    reserveCheck(entry: WriteRecord) {
      if (active.has(entry.id) || entries.get(entry.id) !== entry) return false
      active.add(entry.id)
      return true
    },
    dispatch: (entry: WriteRecord) => put({ ...entry, status: "unknown" }),
    release: (entry: WriteRecord) => { active.delete(entry.id) },
    finish(entry: WriteRecord, verdict: "applied" | "not_applied", step?: typeof Step.Type) {
      return put({ ...entry, status: verdict, settledAt: Date.now(), ...(step ? { step } : {}) })
    },
  }
}

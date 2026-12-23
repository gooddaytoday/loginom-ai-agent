import { randomUUID } from "node:crypto"
import { constants, type Stats } from "node:fs"
import { lstat, mkdir, open, readdir, rename, rm } from "node:fs/promises"
import { join } from "node:path"
import { Schema } from "effect"
import { uncertainCall } from "../errors"
import { type ConfirmedWriteAcceptance, Step, StepOperationId, unknownWriteStep, WriteCallRef, WriteVerdict } from "../step-state"

export { SavedCopyReadback, WriteOutcomeInput, WriteOutcomeResult, WriteVerdict } from "../step-state"

const identity = Schema.NonEmptyString
const path = Schema.String.check(Schema.isPattern(/^\/(?:[^/\\\x00-\x1f]+\/)*[^/\\\x00-\x1f]+\.lgp$/i))
export const SavedCopyDigest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))
export const SaveFileSnapshot = Schema.Struct({
  sha256: SavedCopyDigest,
  size: Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0)),
  time: Schema.Finite,
})
export const FileObservation = Schema.Union([SaveFileSnapshot, Schema.Struct({ missing: Schema.Literal(true) })])
export const AcceptedTarget = Schema.Struct({ path, file: FileObservation })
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
  acceptedTargets: Schema.optional(Schema.Array(AcceptedTarget)),
  // The user checked the package by hand and cleared an unknown write. No file was read, so nothing is accepted.
  clearedByUser: Schema.optional(Schema.Literal(true)),
  acceptedPublication: Schema.optional(Schema.String),
  reacceptedCalls: Schema.optional(Schema.Array(WriteCallRef)),
  checkedTargets: Schema.optional(Schema.Array(Schema.Struct({ path, acceptance: id, acceptedAt: Schema.Number }))),
  copySave: Schema.optionalKey(Schema.Struct({ revision: digest, fingerprint: Schema.optionalKey(digest) })),
  createdAt: Schema.Number,
  settledAt: Schema.optional(Schema.Number),
  dispatchedAt: Schema.optional(Schema.Number),
  changedPath: Schema.optional(path),
})
export type WriteRecord = typeof Record.Type
const retentionMs = 24 * 60 * 60 * 1000

export function writeStep(status: typeof WriteVerdict.Type): typeof Step.Type {
  if (status === "unknown" || status === "resolved_by_user") return unknownWriteStep
  if (status === "not_applied") return { outcome: "not_applied", retryAvailable: true, persistence: "unknown", save: null }
  if (status === "released") return { outcome: "released", retryAvailable: false, persistence: "unknown", save: null }
  return { outcome: "completed", retryAvailable: false, persistence: "unknown", save: null }
}

export function stepWriteVerdict(
  step: typeof Step.Type,
  retryAvailable = step.retryAvailable,
): Exclude<typeof WriteVerdict.Type, "unknown" | "resolved_by_user"> | undefined {
  if (step.outcome === "completed") return "applied"
  if (step.outcome === "not_applied" && retryAvailable) return "not_applied"
  if (step.outcome === "released" && !retryAvailable && !step.retryAvailable &&
    (step.reason === "node_removed" || step.reason === "partial_effect")) return "released"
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
  // D41: the unknown write of another conversation that refused a call, by conversation and call (memory only).
  const refusedBy = new Map<string, string>()
  let lastEvent = 0
  for (const name of await readdir(directory)) {
    if (!name.endsWith(".json")) continue
    const handle = await open(join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const info = await handle.stat()
      if (!info.isFile() || !privateFile(info)) throw Error("LOGINOM_WRITE_JOURNAL_INVALID")
      const entry = Schema.decodeUnknownSync(Record)(JSON.parse(await handle.readFile("utf8")))
      if (name !== `${entry.id}.json`) throw Error("LOGINOM_WRITE_JOURNAL_INVALID")
      const copyScope = entry.copyScope ?? (entry.copyRetryKey ? await historicalCopyScope?.(entry.generation) : undefined)
      // D71: earlier builds journaled a download of a server file as a write. It changes nothing in Loginom, so its
      // unknown outcome must not hold the chat or the package.
      const download = entry.status === "unknown" && entry.operation.startsWith("dock_storage_download_")
      entries.set(entry.id, { ...entry, ...(copyScope && { copyScope }), ...(download && { status: "not_applied" as const }) })
      lastEvent = Math.max(lastEvent, entry.createdAt, entry.settledAt ?? 0, entry.dispatchedAt ?? 0)
    } finally {
      await handle.close()
    }
  }
  function eventTime() {
    lastEvent = Math.max(Date.now(), lastEvent + 1)
    return lastEvent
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
      // Keep evidence that a specific file was written after acceptance.
      (!!confirmedFile(entry) && (entry.priorAcceptance !== undefined || !!entry.checkedTargets?.length)) ||
      now - (entry.settledAt ?? entry.createdAt) < retentionMs
  }
  function resetTime(entry: WriteRecord) {
    if (entry.status === "applied") return entry.settledAt ?? entry.createdAt
    return entry.dispatchedAt ?? (entry.status === "unknown" ? entry.createdAt : 0)
  }
  const chatScope = (entry: WriteRecord) => entry.chat + ":" + entry.server
  function latestResets() {
    const resets = new Map<string, { entry: WriteRecord; time: number }>()
    for (const entry of entries.values()) {
      const time = resetTime(entry)
      const scope = chatScope(entry)
      if (time > (resets.get(scope)?.time ?? 0)) resets.set(scope, { entry, time })
    }
    return resets
  }
  async function prune(now: number) {
    const acceptedScopes = new Set([...entries.values()]
      .filter((entry) => entry.status === "resolved_by_user").map(chatScope))
    // Keep the latest reset so pruning cannot reintroduce an old Continue hint.
    const resets = new Set([...latestResets()].filter(([scope]) => acceptedScopes.has(scope)).map(([, reset]) => reset.entry))
    const expired = [...entries.values()].filter((entry) => !retained(entry, now) && !resets.has(entry))
    for (const entry of expired) {
      await rm(join(directory, `${entry.id}.json`), { force: true })
      entries.delete(entry.id)
    }
    if (expired.length) await sync()
  }
  const pathKey = (value: string) => value.normalize("NFC").toLowerCase()
  function acceptedTargets(entry: WriteRecord) {
    return entry.acceptedTargets ?? (entry.acceptedFile && entry.baseline.packagePath
      ? [{ path: entry.baseline.packagePath, file: entry.acceptedFile }] : [])
  }
  function confirmedFile(entry: WriteRecord) {
    if (entry.status !== "applied") return
    // Older Package Copy records kept the receipt's path, including on replay.
    if (entry.effect !== "save") return entry.changedPath
    if (entry.receipt.fresh && entry.step?.persistence === "saved_through") return entry.step.save?.path
  }
  function acceptanceFor(server: string, packagePath: string) {
    const key = pathKey(packagePath)
    const accepted = [...entries.values()].filter((entry) => entry.server === server && entry.status === "resolved_by_user" &&
      acceptedTargets(entry).some((target) => pathKey(target.path) === key))
      .sort((left, right) => (right.settledAt ?? right.createdAt) - (left.settledAt ?? left.createdAt) ||
        right.createdAt - left.createdAt)[0]
    if (!accepted) return
    const acceptedAt = accepted.settledAt ?? accepted.createdAt
    const consumed = [...entries.values()].some((entry) => {
      const file = confirmedFile(entry)
      if (!file || pathKey(file) !== key) return false
      return entry.priorAcceptance === accepted.id && (entry.settledAt ?? entry.createdAt) >= acceptedAt ||
        entry.checkedTargets?.some((target) =>
          target.acceptance === accepted.id && target.acceptedAt === acceptedAt && pathKey(target.path) === key)
    })
    if (!consumed) return { acceptance: accepted.id, acceptedAt }
  }
  function overlaps(entry: WriteRecord, targets: readonly string[]) {
    return entry.paths.some((value) => targets.includes(pathKey(value))) ||
      active.has(entry.id) && entry.checkedTargets?.some(({path}) => targets.includes(pathKey(path))) ||
      (!entry.paths.length && !entry.baseline.draft)
  }
  // An upload puts a file into the server storage. It names a package only because that package was open, so its lost
  // outcome holds the conversation that could send the file again and nobody else.
  const foreignUpload = (entry: WriteRecord, chat: string) =>
    entry.chat !== chat && entry.operation === "dock_artifact_deliver" && !active.has(entry.id)
  await prune(Date.now())
  return {
    async begin(input: Omit<WriteRecord, "id" | "status" | "step" | "createdAt" | "settledAt" | "acceptedFile" | "priorAcceptance" | "acceptedTargets" | "clearedByUser" | "acceptedPublication" | "reacceptedCalls" | "checkedTargets" | "dispatchedAt" | "changedPath">) {
      await prune(Date.now())
      // Package Copy can explicitly resume its own durable runtime journal.
      // Every other active or unknown write still participates in admission.
      const resumable = !input.copyRetryKey || !input.copyScope ? undefined : [...entries.values()].find((entry) =>
        entry.copyRetryKey === input.copyRetryKey && entry.copyScope === input.copyScope &&
        entry.server === input.server && entry.chat === input.chat && entry.status === "unknown" && !active.has(entry.id))
      const targets = [...new Set([...input.paths, ...(resumable?.paths ?? [])])]
      const requestedPaths = new Map(targets.map((path) => [pathKey(path), path]))
      const checks = new Map<string, NonNullable<WriteRecord["checkedTargets"]>[number]>()
      for (const path of targets) {
        const acceptance = acceptanceFor(input.server, path)
        if (!acceptance) continue
        const accepted = entries.get(acceptance.acceptance)
        if (accepted?.effect === "save" && input.effect !== "save") continue
        // Check the other accepted file while its snapshot still applies.
        const paired = accepted?.effect === "package"
          ? acceptedTargets(accepted).map((target) => target.path).filter((target) =>
              acceptanceFor(input.server, target)?.acceptance === accepted.id)
          : [path]
        for (const target of paired) {
          const key = pathKey(target)
          checks.set(acceptance.acceptance + ":" + key, { path: requestedPaths.get(key) ?? target, ...acceptance })
        }
      }
      const checkedTargets = [...checks.values()]
      const paths = [...targets, ...checkedTargets.map(({path}) => path)].map(pathKey)
      const conflict = [...entries.values()].find((entry) => entry !== resumable && entry.server === input.server &&
        !foreignUpload(entry, input.chat) && (active.has(entry.id) || entry.status === "unknown") &&
        (overlaps(entry, paths) || (!paths.length && !input.baseline.draft) ||
          (entry.chat === input.chat && (entry.baseline.draft || input.baseline.draft))))
      if (conflict?.chat === input.chat) throw uncertainCall(conflict.receipt.operationID ?? undefined)
      // D41 (function 7): a call that another conversation's unknown write blocks names its own operation, so its card
      // asks by call and offers to clear that write first. A copy keeps its copy operation reference; a running write
      // of another conversation is no record to clear.
      if (conflict) {
        const clearable = conflict.status === "unknown" && !active.has(conflict.id)
        const blocked = clearable && !input.copyRetryKey
        // The card of a refused copy asks by call too: without this it offered an unrelated write of the server.
        if (clearable) refusedBy.set(input.chat + "\0" + input.call, conflict.id)
        throw uncertainCall(blocked ? input.receipt.operationID ?? undefined : undefined, undefined, blocked)
      }
      if (resumable) {
        active.add(resumable.id)
        return { ...resumable, paths: targets }
      }
      const entry = {
        ...input, id: randomUUID(), status: "not_applied", createdAt: eventTime(),
        ...(checkedTargets.length && { checkedTargets }),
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
    // D41: paths that an active or unknown write still holds on this server, in any conversation. Admission refuses every
    // later write to them until the user clears the record, so a new agent copy must take another name.
    reservedPaths: (server: string, except?: string) => [...new Set([...entries.values()]
      .filter((entry) => entry.id !== except && entry.server === server && (active.has(entry.id) || entry.status === "unknown"))
      .flatMap((entry) => [...entry.paths, ...(entry.checkedTargets ?? []).map(({ path }) => path)]))],
    // Unknown writes of other conversations that admission holds against this one on the same server; the one that
    // refused the given call comes first.
    blockers: (chat: string, server: string, call?: string) => {
      const refused = call === undefined ? undefined : refusedBy.get(chat + "\0" + call)
      return [...entries.values()].filter((entry) =>
        entry.chat !== chat && entry.server === server && entry.status === "unknown" && !active.has(entry.id) &&
        !foreignUpload(entry, chat))
        .sort((a, b) => Number(b.id === refused) - Number(a.id === refused))
    },
    find(chat: string, writeID?: string, operationId?: string, callID?: string) {
      if (writeID !== undefined) {
        const entry = entries.get(writeID)
        return entry?.chat === chat && retained(entry) && (operationId === undefined || entry.receipt.operationID === operationId) ? entry : undefined
      }
      const recent = [...entries.values()]
        .filter((entry) => entry.chat === chat && retained(entry) &&
          (operationId === undefined || entry.receipt.operationID === operationId) &&
          (callID === undefined || (entry.effect === "save" || entry.operation === "dock_prepare" && !!entry.copyRetryKey) && entry.call === callID))
        .sort((left, right) => right.createdAt - left.createdAt)
      return recent.find((entry) => entry.status === "unknown" || active.has(entry.id)) ?? recent[0]
    },
    active: (entry: WriteRecord) => active.has(entry.id),
    acceptedCopyPreparations: (chat: string) => [...entries.values()].filter((entry) =>
      entry.chat === chat && entry.status === "resolved_by_user" && entry.acceptedPublication !== undefined),
    acceptedTargets: (entry: WriteRecord) => (entry.checkedTargets ?? []).map(({ path, acceptance, acceptedAt }) => {
      const accepted = entries.get(acceptance)
      const target = accepted && (accepted.settledAt ?? accepted.createdAt) === acceptedAt
        ? acceptedTargets(accepted).find((target) => pathKey(target.path) === pathKey(path))
        : undefined
      if (!target || !accepted) throw Error("LOGINOM_ACCEPTED_FILE_UNAVAILABLE")
      const contents = accepted.effect === "save" ? "save" as const : "copy" as const
      const fileConflict = accepted.chat === entry.chat ? { writeID: accepted.id, contents } : undefined
      return { path, file: target.file, fileConflict }
    }),
    acceptedCalls: (chat: string) => [...entries.values()]
      .filter((entry) => entry.chat === chat && entry.status === "resolved_by_user")
      .flatMap((entry) => [{ messageID: entry.turn, callID: entry.call }, ...entry.reacceptedCalls ?? []]),
    confirmedAcceptances(chat: string) {
      const confirmed: (typeof ConfirmedWriteAcceptance.Type)[] = []
      for (const entry of entries.values()) {
        const file = confirmedFile(entry)
        if (!file) continue
        const key = pathKey(file)
        for (const target of entry.checkedTargets ?? []) {
          if (pathKey(target.path) !== key) continue
          const accepted = entries.get(target.acceptance)
          if (accepted?.chat !== chat || accepted.server !== entry.server || accepted.status !== "resolved_by_user") continue
          const revision = { writeID: accepted.id, acceptedAt: target.acceptedAt }
          if (entry.chat === chat) {
            confirmed.push({ ...revision, messageID: entry.turn, callID: entry.call })
            continue
          }
          if (!confirmed.some((proof) => "otherSession" in proof &&
            proof.writeID === revision.writeID && proof.acceptedAt === revision.acceptedAt))
            confirmed.push({ ...revision, otherSession: true })
        }
      }
      return confirmed
    },
    resumeAcceptances(chat: string) {
      const accepted = [...entries.values()].filter((entry) => entry.chat === chat && entry.status === "resolved_by_user")
      const resets = latestResets()
      const current = accepted.filter((entry) =>
        (resets.get(chatScope(entry))?.time ?? 0) < (entry.settledAt ?? entry.createdAt) &&
        acceptedTargets(entry).some(({ path }) => acceptanceFor(entry.server, path)?.acceptance === entry.id),
      )

      return {
        savedFile: current.some((entry) => entry.effect === "save"),
        packageCopy: current.some((entry) => entry.effect === "package"),
      }
    },
    canReaccept(entry: WriteRecord) {
      const targets = acceptedTargets(entry)
      const paths = targets.map((target) => pathKey(target.path))
      return targets.some(({path}) => acceptanceFor(entry.server, path)?.acceptance === entry.id) &&
        ![...entries.values()].some((other) => other.id !== entry.id && other.server === entry.server &&
          !foreignUpload(other, entry.chat) && (active.has(other.id) || other.status === "unknown") && overlaps(other, paths))
    },
    accept(
      entry: WriteRecord,
      acceptedTargets: readonly (typeof AcceptedTarget.Type)[],
      acceptedPublication?: string,
      conflict?: typeof WriteCallRef.Type,
    ) {
      return put({
        ...entry,
        status: "resolved_by_user",
        step: writeStep("resolved_by_user"),
        acceptedTargets,
        acceptedPublication,
        settledAt: eventTime(),
        ...(conflict && { reacceptedCalls: [...entry.reacceptedCalls ?? [], conflict] }),
      })
    },
    // The user checked the package by hand. Only an unknown write that no check or write holds is cleared; it stays
    // resolved by the user without a file snapshot, so it no longer blocks admission and accepts no file contents.
    async clear(entry: WriteRecord) {
      if (entry.status !== "unknown" || active.has(entry.id) || entries.get(entry.id) !== entry) return false
      active.add(entry.id)
      try {
        await put({
          ...entry, status: "resolved_by_user", step: writeStep("resolved_by_user"), acceptedTargets: [],
          clearedByUser: true, settledAt: eventTime(),
        })
      } finally {
        active.delete(entry.id)
      }
      return true
    },
    reserveCheck(entry: WriteRecord) {
      if (active.has(entry.id) || entries.get(entry.id) !== entry) return false
      active.add(entry.id)
      return true
    },
    dispatch: (entry: WriteRecord) => put({ ...entry, status: "unknown", dispatchedAt: eventTime() }),
    release: (entry: WriteRecord) => { active.delete(entry.id) },
    finish(entry: WriteRecord, verdict: Exclude<typeof WriteVerdict.Type, "unknown" | "resolved_by_user">, step?: typeof Step.Type) {
      return put({
        ...entry, status: verdict, settledAt: eventTime(), ...(step ? { step } : {}),
        ...(entry.status === "unknown" && { dispatchedAt: entry.dispatchedAt ?? entry.createdAt }),
      })
    },
  }
}

import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join, posix } from "node:path"
import { Schema } from "effect"
import { packageCopyJournal, replacementCard, replacementFingerprint } from "../../loginom-runtime/src/package-copy-source.mjs"
import { extractPackageReferences } from "./package-docs/extract"
import { StoragePackagePath, type FolderListing } from "./package-folder"
import {
  referenceChecksExcluded,
  referencesNotChecked,
  type ReadReferences,
  type Reference,
  type ReferenceResult,
  type ReferencingPackage,
} from "./package-references-contract"

const CopyState = Schema.Struct({
  pending: Schema.optional(Schema.Unknown),
  versions: Schema.optional(Schema.Record(Schema.String, Schema.Struct({
    original: Schema.optional(StoragePackagePath),
    hash: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
    undone: Schema.optional(Schema.Boolean),
    replacement: Schema.optional(Schema.Unknown),
  }))),
  copy: Schema.optional(Schema.Struct({
    original: StoragePackagePath,
    path: StoragePackagePath,
    version: Schema.optional(StoragePackagePath),
    discarded: Schema.optional(Schema.Boolean),
    replacement: Schema.optional(Schema.Unknown),
  })),
})

export async function readReferenceTarget(
  root: string,
  { sessionID, sourcePath }: Pick<ReadReferences, "sessionID" | "sourcePath">,
  connection: Parameters<typeof packageCopyJournal>[1],
  signal?: AbortSignal,
) {
  const chat = createHash("sha256").update(sessionID).digest("hex")
  const file = packageCopyJournal(join(root, "runtime"), connection, chat)
  const content = await readFile(file, { encoding: "utf8", signal }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
  if (content === undefined) return undefined
  const state = Schema.decodeUnknownSync(CopyState)(JSON.parse(content))
  if (state.pending !== undefined) throw Error("LOGINOM_PACKAGE_FOLDER_UNAVAILABLE")
  const { copy } = state
  if (!copy) return undefined
  const card = replacementCard(state, sourcePath)
  if (!card || card.version?.replacement !== undefined) return undefined
  const active = sourcePath === (card.version ? copy.version : copy.path)
  if (active && copy.replacement !== undefined) return undefined
  return { originalPath: card.originalPath, copyPath: card.sourcePath,
    ...(card.version && { versionHash: card.version.hash }) }
}

type Storage = {
  list(folder: string, signal: AbortSignal): Promise<FolderListing>
  read(path: string, signal: AbortSignal): Promise<Uint8Array>
}

export async function scanPackageReferences(
  target: { originalPath: string; copyPath: string; homeFolder: string; versionHash?: string },
  withStorage: (work: (storage: Storage) => Promise<void>, signal: AbortSignal, deadline: number) => Promise<void>,
  signal: AbortSignal,
  timeoutMs = 60_000,
): Promise<ReferenceResult> {
  signal.throwIfAborted()
  if (target.originalPath === target.copyPath) return referencesNotChecked("no_copy")
  const deadline = Date.now() + timeoutMs
  const timer = AbortSignal.timeout(timeoutMs)
  const stop = AbortSignal.any([signal, timer])
  const packages: (typeof ReferencingPackage.Type)[] = []
  let packagesScanned = 0
  let foldersWithoutAccess = 0
  let complete = true
  let fingerprint: string | undefined
  let finished = false
  try {
    await withStorage(async (storage) => {
      const read = async (path: string) => extractPackageReferences(await storage.read(path, stop), stop)
      const originalBytes = await storage.read(target.originalPath, stop)
      const original = await extractPackageReferences(originalBytes, stop)
      const copyBytes = await storage.read(target.copyPath, stop)
      const copyHash = createHash("sha256").update(copyBytes).digest("hex")
      if (target.versionHash !== undefined && target.versionHash !== copyHash) throw Error("LOGINOM_PACKAGE_FOLDER_UNAVAILABLE")
      const copy = await extractPackageReferences(copyBytes, stop)
      stop.throwIfAborted()
      const targets = new Map(original.nodes.flatMap((node) => [node.guid, node.globalID].flatMap((guid) =>
        guid ? [[guid, node] as const] : [])))
      const inCopy = new Map(copy.nodes.map((node) => [node.guid, node]))
      fingerprint = replacementFingerprint({
        ...target,
        originalHash: createHash("sha256").update(originalBytes).digest("hex"),
        copyHash,
      })
      const alternateMatches = new Map<string, boolean>()
      const folders = new Set(["/"])
      for (const folder of folders) {
        stop.throwIfAborted()
        let listing: FolderListing
        try {
          listing = await storage.list(folder, stop)
          stop.throwIfAborted()
        } catch (error) {
          stop.throwIfAborted()
          complete = false
          if (error instanceof Error && error.message === "LOGINOM_PACKAGE_FOLDER_ACCESS_DENIED") foldersWithoutAccess++
          if (folder === "/") {
            folders.add(target.homeFolder)
            folders.add("/common")
          }
          continue
        }
        for (const entry of listing.entries) {
          stop.throwIfAborted()
          if (entry.kind === "folder") {
            folders.add(entry.path)
            continue
          }
          if (entry.path === target.originalPath || entry.path === target.copyPath) continue
          try {
            const candidate = await read(entry.path)
            stop.throwIfAborted()
            packagesScanned++
            const hints = new Set(candidate.dependencies.flatMap(({ guid, hint }) =>
              guid === original.guid ? [hint ? posix.resolve("/", hint.replaceAll("\\", "/")) : undefined] : []))
            let targetMatch: (typeof ReferencingPackage.Type)["targetMatch"] | undefined =
              hints.delete(target.originalPath) ? "path" : undefined
            if (hints.size) complete = false
            for (const path of hints) {
              if (targetMatch) break
              if (!Schema.is(StoragePackagePath)(path)) continue
              let sameBytes = alternateMatches.get(path)
              if (sameBytes === undefined) {
                try {
                  sameBytes = Buffer.compare(await storage.read(path, stop), originalBytes) === 0
                } catch {
                  stop.throwIfAborted()
                  sameBytes = false
                }
                stop.throwIfAborted()
                alternateMatches.set(path, sameBytes)
              }
              if (sameBytes) targetMatch = "same_bytes"
            }
            if (!targetMatch) continue
            const local = new Set(candidate.nodes.flatMap(({ guid, globalID }) => globalID ? [guid, globalID] : [guid]))
            const references = candidate.nodes.flatMap((node): (typeof Reference.Type)[] => {
              if (!node.targetGuid || local.has(node.targetGuid)) return []
              const source = targets.get(node.targetGuid)
              if (!source) return []
              const replacement = inCopy.get(source.guid)
              return [{ node: { guid: node.guid, label: node.label }, target: { guid: source.guid, label: source.label },
                copy: !replacement ? "node_missing" : !node.outputGuids.length ? "outputs_unknown" :
                  node.outputGuids.every((guid) => replacement.outputGuids.includes(guid)) ? "node_and_outputs_present" : "outputs_missing" }]
            })
            if (references.length) packages.push({ path: entry.path, name: entry.name, targetMatch, references })
          } catch {
            stop.throwIfAborted()
            complete = false
          }
        }
      }
      finished = true
    }, stop, deadline)
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof Error && error.message === "LOGINOM_RUNTIME_CLEANUP_FAILED") throw error
    complete = false
  }
  signal.throwIfAborted()
  if (!fingerprint) return referencesNotChecked(timer.aborted ? "time_limit" : "unavailable")
  const timedOut = timer.aborted && !finished
  return { status: "scanned", complete: complete && !timedOut, timedOut, packages,
    replacementSelection: { sourcePath: target.copyPath, fingerprint },
    packagesScanned, foldersWithoutAccess, notChecked: referenceChecksExcluded }
}

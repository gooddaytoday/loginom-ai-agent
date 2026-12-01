import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join, posix } from "node:path"
import { loginomAddress } from "./connection-check.mjs"

export function packageCopyScope({ url, username }) {
  const { origin, pathname } = new URL(loginomAddress(url))
  return createHash("sha256").update(JSON.stringify([origin, pathname, username])).digest("hex")
}

export function packageCopyJournal(stateDir, connection, chat) {
  return join(stateDir, "package-copies", packageCopyScope(connection), chat, "package-copy.json")
}

export async function readPackageCopyJournal(file) {
  return readFile(file, "utf8").then(JSON.parse, error => {
    if (error.code !== "ENOENT") throw error
    return { versions: {}, backups: {} }
  })
}

export function packageCopyPaths(state, request) {
  const { copy, pending } = state
  const paths = [...(pending?.paths ?? [])]
  switch (request.action) {
    case "begin":
      paths.push(request.originalPath, copy?.path, copy?.original)
      break
    case "discard":
      paths.push(copy?.path)
      break
    case "save-version":
    case "check-save":
      paths.push(copy?.path, copy?.original, copy?.version)
      break
    case "undo-save":
      paths.push(request.path)
      break
    case "replace-original": {
      const card = replacementCard(state, request.sourcePath)
      paths.push(card?.sourcePath, card?.originalPath, state.preparedBackups?.[card?.originalPath]?.path)
      break
    }
    case "restore-previous":
      paths.push(request.backupPath, state.backups?.[request.backupPath]?.original)
      break
  }
  return paths
}

export function replacementSource(copy) {
  return copy.version ?? (copy.discarded ? undefined : copy.path)
}

export function replacementCard(state, sourcePath = state.copy && replacementSource(state.copy)) {
  if (!sourcePath) return undefined
  const copy = state.copy
  const version = Object.hasOwn(state.versions ?? {}, sourcePath) ? state.versions[sourcePath] : undefined
  if (version) {
    const originalPath = version.original ?? (copy?.version === sourcePath ? copy.original : undefined)
    if (originalPath && !version.undone) return { originalPath, sourcePath, version }
    return undefined
  }
  if (copy && !copy.version && replacementSource(copy) === sourcePath)
    return { originalPath: copy.original, sourcePath }
}

export function replacementFingerprint({ originalPath, copyPath, originalHash, copyHash }) {
  return createHash("sha256").update(JSON.stringify([originalPath, copyPath, originalHash, copyHash])).digest("hex")
}

export function copyRecordID(path, record) {
  // An old journal has no operation ID. Use the immutable fields of that entry until it is superseded.
  return record.recordID ?? createHash("sha256").update(JSON.stringify([path, record.hash, record.review])).digest("hex")
}

export function legacyCopyTarget(state, request) {
  if (!request.recordID) return false
  const path = request.path ?? request.sourcePath ?? request.backupPath
  const records = request.action === "restore-previous" ? state.backups : state.versions
  const record = Object.hasOwn(records, path) && records[path]
  return !!record && !record.recordID && request.recordID === copyRecordID(path, record)
}

export function pendingReplacement(state) {
  const { pending } = state
  const sourcePath = pending.replacement?.sourcePath ?? pending.paths[0]
  const version = state.versions[sourcePath]
  const target = version ? { recordID: copyRecordID(sourcePath, version) } : {}
  if (pending.replacement) return { ...target, ...pending.replacement }
  // Older journals recorded the selection in the proposed settled state.
  const confirmation = pending.next?.versions?.[sourcePath]?.replacedFrom ?? pending.next?.copy?.replacedFrom
  if (confirmation && confirmation.path === sourcePath)
    return { sourcePath, fingerprint: pending.review ? confirmation.fingerprint : undefined, ...target }
}

export async function readPackageCopyStatus(file, { copyPath, revision }) {
  const state = await readFile(file, "utf8").then(JSON.parse, error => {
    if (error.code !== "ENOENT") throw error
  })
  if (!state) return { kind: "stale" }
  const { copy, pending } = state
  if (pending?.action === "undo-save") {
    const path = pending.paths[0]
    const version = state.versions[path]
    if (version?.review === revision) return { kind: "pending", action: "undo-save", path, recordID: copyRecordID(path, version) }
  }
  if (pending?.action === "restore-previous") {
    const backupPath = pending.nativeSave?.backupPath
    const backup = state.backups[backupPath]
    if (backup?.review === revision)
      return { kind: "pending", action: "restore-previous", backupPath, recordID: copyRecordID(backupPath, backup) }
  }
  if (pending && pending.action !== "undo-save" && pending.action !== "restore-previous" && pending.review === revision) {
    if (pending.action === "replace-original") {
      const selection = pendingReplacement(state)
      return selection?.fingerprint ? { kind: "pending", action: "replace-original", ...selection } : { kind: "unavailable" }
    }
    return { kind: "pending", action: pending.action }
  }
  const backup = Object.entries(state.backups).find(([, value]) => value.review === revision)
  if (backup) return backup[1].restored
    ? { kind: "restored", path: backup[1].original }
    : { kind: "replaced", path: backup[1].original, backupPath: backup[0], recordID: copyRecordID(...backup) }
  const version = Object.entries(state.versions).find(([, value]) => value.review === revision && !value.undone)
  if (version) return {
    kind: "saved", path: version[0], name: posix.basename(version[0]), fingerprint: version[1].fingerprint,
    recordID: copyRecordID(...version),
  }
  if (copy?.path !== copyPath || copy?.version || copy?.replacement || pending) return { kind: "stale" }
  if (copy?.discarded) return { kind: copy.discardedReview === revision ? "discarded" : "stale" }
  return { kind: "draft" }
}

import { createHash } from "node:crypto"
import { readFile, readdir } from "node:fs/promises"
import { join, posix } from "node:path"
import { loginomAddress } from "./connection-check.mjs"

const ZIP_END = 0x06054b50
const ZIP_END_SIZE = 22
const MAX_ZIP_COMMENT = 65535
const PUBLICATION_MARKER = /\nLoginom AI Agent publication ([a-f0-9]{64})$/

function zipCommentStart(data) {
  const first = Math.max(0, data.length - ZIP_END_SIZE - MAX_ZIP_COMMENT)
  for (let end = data.length - ZIP_END_SIZE; end >= first; end--) {
    if (data.readUInt32LE(end) !== ZIP_END) continue
    const commentStart = end + ZIP_END_SIZE
    const size = data.readUInt16LE(end + 20)
    if (commentStart + size === data.length && data.readUInt16LE(end + 4) === 0 &&
        data.readUInt16LE(end + 6) === 0 && data.readUInt16LE(end + 8) === data.readUInt16LE(end + 10)) return commentStart
  }
}

export function packagePublicationRecordID(data) {
  const start = zipCommentStart(data)
  if (start !== undefined) return PUBLICATION_MARKER.exec(data.toString("latin1", start))?.[1]
}

// Keep ZIP members unchanged. The archive comment follows the bytes when the
// publication is moved, so even identical edits produce different receipts.
export function packagePublication(data, recordID) {
  const start = zipCommentStart(data)
  if (start === undefined) return undefined
  const old = data.subarray(start)
  const marker = PUBLICATION_MARKER.exec(old.toString("latin1"))
  const prefix = marker ? old.subarray(0, marker.index) : old
  const receipt = Buffer.from("\nLoginom AI Agent publication " + recordID)
  if (prefix.length + receipt.length > MAX_ZIP_COMMENT) return undefined
  const bytes = Buffer.concat([data.subarray(0, start), prefix, receipt])
  bytes.writeUInt16LE(prefix.length + receipt.length, start - 2)
  return { bytes, hash: createHash("sha256").update(bytes).digest("hex") }
}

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

export async function readPackageViewRecords(stateDir, connection, path) {
  const scope = join(stateDir, "package-copies", packageCopyScope(connection))
  const chats = await readdir(scope, { withFileTypes: true }).catch(error => {
    if (error.code !== "ENOENT") throw error
    return []
  })
  const records = []
  for (const chat of chats) {
    if (!chat.isDirectory()) continue
    const state = await readPackageCopyJournal(packageCopyJournal(stateDir, connection, chat.name))
    if (state.pending?.paths?.includes(path)) throw Error("LOGINOM_PACKAGE_VIEW_FILE_CHANGED")
    if (!Object.hasOwn(state.versions ?? {}, path)) continue
    const record = state.versions[path]
    if (!record?.undone && /^[a-f0-9]{64}$/.test(record?.recordID) && /^[a-f0-9]{64}$/.test(record?.hash))
      records.push({ recordID: record.recordID, hash: record.hash })
  }
  return records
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

export function copyRecordID(path, record) {
  // Journals written before record IDs used the immutable fields of the current entry.
  return record.recordID ?? createHash("sha256").update(JSON.stringify([path, record.hash, record.review])).digest("hex")
}

export function copyRevision(copy) {
  return copy.revision ?? createHash("sha256").update(JSON.stringify([copy.original, copy.path])).digest("hex")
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

export function replacementFingerprint({ originalPath, copyPath, originalHash, copyHash, reviewID }) {
  const identity = [originalPath, copyPath, originalHash, copyHash]
  if (reviewID) identity.push(reviewID)
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex")
}

export function packageCopySaveKey({ revision, fingerprint }) {
  return createHash("sha256").update(JSON.stringify(["packageCopy", { action: "save-version", revision, fingerprint }])).digest("hex")
}

export function legacyPackageSaveFingerprint(state, { copyPath, revision }, versionPath) {
  const { copy, versions } = state
  const version = versions?.[versionPath]
  if (copy?.path !== copyPath || copy.review !== revision || !copy.baseline || !copy.reviewID ||
      version?.review !== revision || !version.sourceHash) return undefined
  return replacementFingerprint({ originalPath: copy.original, copyPath, originalHash: copy.baseline,
    copyHash: version.sourceHash, reviewID: copy.reviewID })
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
    if (version?.review === revision) return version.sourceHash
      ? { kind: "pending", action: "undo-save", path, recordID: copyRecordID(path, version) }
      : { kind: "unavailable" }
  }
  if (pending?.action === "restore-previous") {
    const backupPath = (pending.fileReplacement ?? pending.nativeSave)?.backupPath
    const backup = state.backups[backupPath]
    if (backup?.review === revision)
      return { kind: "pending", action: "restore-previous", backupPath, recordID: copyRecordID(backupPath, backup) }
  }
  if (pending && pending.action !== "undo-save" && pending.action !== "restore-previous" && pending.review === revision) {
    if (pending.action === "replace-original") {
      const selection = pendingReplacement(state)
      return selection?.fingerprint && (!selection.recordID || state.versions[selection.sourcePath]?.sourceHash)
        ? { kind: "pending", action: "replace-original", ...selection } : { kind: "unavailable" }
    }
    if (pending.action === "save-version" && pending.input?.fingerprint)
      return { kind: "pending", action: "save-version", fingerprint: pending.input.fingerprint }
    return { kind: "pending", action: pending.action }
  }
  const recovery = state.lastReplacementRecovery
  const recovered = !pending && recovery && recovery.review === revision && recovery.outcome === "rolled_back"
    ? { path: recovery.path } : undefined
  if (recovered && recovery.conflict) return { kind: "recovered", ...recovered }
  const notice = recovered && { recovered }
  const backup = Object.entries(state.backups).find(([, value]) => value.review === revision)
  if (backup) return backup[1].restored
    ? { kind: "restored", path: backup[1].original }
    : { kind: "replaced", path: backup[1].original, backupPath: backup[0], recordID: copyRecordID(...backup), ...notice }
  const version = Object.entries(state.versions).find(([, value]) => value.review === revision && !value.undone)
  if (version && !version[1].sourceHash) return { kind: "unavailable" }
  if (version) return {
    kind: "saved", path: version[0], name: posix.basename(version[0]),
    ...(version[1].fingerprint && { fingerprint: version[1].fingerprint }),
    recordID: copyRecordID(...version), ...notice,
  }
  if (copy?.path !== copyPath || copy?.version || copy?.replacement || pending) return { kind: "stale" }
  if (copy?.discarded) return { kind: copy.discardedReview === revision ? "discarded" : "stale" }
  if (copy.reviewID && copy.review !== revision) return { kind: "stale" }
  return { kind: "draft", ...notice }
}

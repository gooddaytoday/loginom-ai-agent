import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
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

export function replacementFingerprint({ originalPath, copyPath, originalHash, copyHash }) {
  return createHash("sha256").update(JSON.stringify([originalPath, copyPath, originalHash, copyHash])).digest("hex")
}

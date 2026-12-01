import { createHash } from "node:crypto"
import { join } from "node:path"
import { posix } from "node:path"
import { readFile } from "node:fs/promises"
import { loginomAddress } from "./connection-check.mjs"

export function packageCopyJournal(stateDir, { url, username }, chat) {
  const { origin, pathname } = new URL(loginomAddress(url))
  const scope = createHash("sha256").update(JSON.stringify([origin, pathname, username])).digest("hex")
  return join(stateDir, "package-copies", scope, chat, "package-copy.json")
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

export function pendingReplacement(pending) {
  if (pending.replacement) return pending.replacement
  // Older journals recorded the selection in the proposed settled state.
  const sourcePath = pending.paths[0]
  const confirmation = pending.next?.versions?.[sourcePath]?.replacedFrom ?? pending.next?.copy?.replacedFrom
  if (confirmation && confirmation.path === sourcePath)
    return { sourcePath, fingerprint: pending.review ? confirmation.fingerprint : undefined }
}

export async function readPackageCopyStatus(file, { copyPath, revision }) {
  const state = await readFile(file, "utf8").then(JSON.parse, error => {
    if (error.code !== "ENOENT") throw error
  })
  if (!state) return { kind: "stale" }
  const { copy, pending } = state
  if (pending?.action === "undo-save") {
    const path = pending.paths[0]
    if (state.versions[path]?.review === revision) return { kind: "pending", action: "undo-save", path }
  }
  if (pending?.action === "restore-previous") {
    const backupPath = pending.nativeSave?.backupPath
    if (backupPath && state.backups[backupPath]?.review === revision)
      return { kind: "pending", action: "restore-previous", backupPath }
  }
  if (pending && pending.action !== "undo-save" && pending.action !== "restore-previous" && pending.review === revision) {
    if (pending.action === "replace-original") {
      const selection = pendingReplacement(pending)
      return selection?.fingerprint ? { kind: "pending", action: "replace-original", ...selection } : { kind: "unavailable" }
    }
    return { kind: "pending", action: pending.action }
  }
  const backup = Object.entries(state.backups).find(([, value]) => value.review === revision)
  if (backup) return backup[1].restored
    ? { kind: "restored", path: backup[1].original }
    : { kind: "replaced", path: backup[1].original, backupPath: backup[0] }
  const version = Object.entries(state.versions).find(([, value]) => value.review === revision && !value.undone)
  if (version) return { kind: "saved", path: version[0], name: posix.basename(version[0]), fingerprint: version[1].fingerprint }
  if (copy?.path !== copyPath || copy?.version || copy?.replacement || pending) return { kind: "stale" }
  if (copy?.discarded) return { kind: copy.discardedReview === revision ? "discarded" : "stale" }
  return { kind: "draft" }
}

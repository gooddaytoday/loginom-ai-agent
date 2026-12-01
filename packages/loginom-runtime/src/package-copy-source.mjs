import { createHash } from "node:crypto"
import { join } from "node:path"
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

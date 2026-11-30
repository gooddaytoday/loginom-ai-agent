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

export function replacementFingerprint({ originalPath, copyPath, originalHash, copyHash }) {
  return createHash("sha256").update(JSON.stringify([originalPath, copyPath, originalHash, copyHash])).digest("hex")
}

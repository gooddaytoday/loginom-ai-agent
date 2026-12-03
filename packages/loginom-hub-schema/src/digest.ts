import { createHash } from "node:crypto"
import type { Item } from "./catalog"

export function sha256(bytes: Uint8Array | string) {
  return createHash("sha256").update(bytes).digest("hex")
}

export function treeDigest(files: Item["files"]) {
  const sorted = files.toSorted(([left], [right]) => Buffer.compare(Buffer.from(left), Buffer.from(right)))
  return sha256(JSON.stringify(sorted.map(([path, hash]) => [path, hash])))
}

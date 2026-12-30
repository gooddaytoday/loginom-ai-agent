import { createHash } from "node:crypto"
import { Schema } from "effect"

export const WriteOperationRef = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))

export function writeOperationRef(writeID: string) {
  return createHash("sha256").update(writeID).digest("hex")
}

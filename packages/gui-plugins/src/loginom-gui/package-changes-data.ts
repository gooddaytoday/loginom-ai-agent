import { Schema } from "effect"
import { PackageReview } from "@loginom-ai-agent/loginom-host/package-review"

const metadata = Schema.Struct({
  loginomPackageChanges: Schema.Struct({
    v: Schema.Literal(1),
    sessionID: Schema.NonEmptyString,
    turnID: Schema.NonEmptyString,
    ...PackageReview.fields,
  }),
})

export type PackageChanges = typeof metadata.Type.loginomPackageChanges
export const decodePackageChanges = Schema.decodeUnknownOption(metadata)

export function comparisonRows(comparison: PackageChanges["comparison"]) {
  if (!comparison) return
  const { original, copy } = comparison
  if (original.run.executionId === copy.run.executionId) return
  if (original.table.executionId !== original.run.executionId || copy.table.executionId !== copy.run.executionId) return
  return { original: original.table.rowCount, copy: copy.table.rowCount }
}

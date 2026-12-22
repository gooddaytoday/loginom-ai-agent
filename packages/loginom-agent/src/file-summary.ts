import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { isAbsolute, join } from "node:path"
import { loadProfile, profileFile } from "./file-profile-core"
import type { FileSummary } from "./file-summary-contract"

/**
 * The quick profile alone, within its own limits (8 MiB, about 5 seconds), and never the full scan. Its files go to a
 * scratch directory that is removed afterwards.
 */
export async function summarizeFile(path: string, root: string, signal?: AbortSignal): Promise<FileSummary> {
  if (!isAbsolute(path)) return { status: "unreadable" }
  await mkdir(root, { recursive: true, mode: 0o700 })
  const dir = await mkdtemp(join(root, "summary-"))
  try {
    const profile = await profileFile(path, dir, { signal })
    if (profile.format !== "csv" && profile.format !== "xlsx") return { status: "unreadable" }
    const stored = await loadProfile(profile.profile_id, dir)
    // A single line without a header is prose with commas, not a table.
    if (!stored.columns.length || (stored.format !== "xlsx" && !stored.first_line_as_title && stored.quick_records < 2))
      return { status: "unreadable" }
    // Only a wholly read file has a row count and a period.
    const whole =
      profile.format === "csv"
        ? profile.coverage.confirmed_bytes === profile.identity.size
        : profile.coverage.eof
    const columns = stored.columns.map((column) => {
      const values = column.observations - column.nulls
      const dates = column.days && column.days.count === values ? column.days : undefined
      return {
        name: column.label,
        dates,
        kind:
          column.type === "datetime" || dates
            ? ("date" as const)
            : column.type === "integer" || column.type === "real"
              ? ("number" as const)
              : ("text" as const),
      }
    })
    const period = columns.find((column) => column.dates)?.dates
    return {
      status: "table",
      ...(whole ? { rows: profile.coverage.observed_records } : {}),
      columns: columns.map(({ name, kind }) => ({ name, kind })),
      ...(whole && period ? { period: { from: period.from, to: period.to } } : {}),
    }
  } catch {
    signal?.throwIfAborted()
    return { status: "unreadable" }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

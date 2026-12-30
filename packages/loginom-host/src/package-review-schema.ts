import { posix } from "node:path"
import { Schema } from "effect"
import { PackagePath } from "./package-access"
import { savedPackageSchema } from "./package-schema"

type Workflow = Awaited<ReturnType<typeof savedPackageSchema>>["workflows"][number]
type Node = Workflow["nodes"][number]

type HistorySettings = {
  filter_conditions?: readonly NonNullable<Node["filter_conditions"]>[number][]
  grouping_fields?: readonly NonNullable<Node["grouping_fields"]>[number][]
  hidden_filter_changed?: boolean
  text_import?: Node["text_import"] & { hidden_source_changed?: boolean }
  expressions?: readonly NonNullable<Node["expressions"]>[number][]
  join_keys?: readonly NonNullable<Node["join_keys"]>[number][]
  sort_fields?: readonly NonNullable<Node["sort_fields"]>[number][]
  field_labels?: readonly NonNullable<Node["field_labels"]>[number][]
}

type HistoryWorkflow = Omit<Workflow, "nodes" | "submodels"> & {
  nodes: (Pick<Node, "guid" | "label" | "type" | "position" | "ports" | "boundary_role"> & HistorySettings)[]
  submodels: HistoryWorkflow[]
}

type Source = {
  path: string
  bytes: Uint8Array
  // `owner` is the submodel or module that holds the node: the scenario variables share one GUID in all of them.
  settings: (guid: string, owner: string) => HistorySettings | undefined
}

async function historySchema(source: Source, rowSettings: boolean) {
  const snapshot = await savedPackageSchema(posix.basename(source.path), source.bytes)

  const workflow = (entry: Workflow): HistoryWorkflow => ({
    ...entry,
    nodes: entry.nodes.map(({ guid, label, type, position, ports, boundary_role }) => {
      const settings = guid ? source.settings(guid, entry.key.at(-1)!) : undefined

      return {
        guid,
        label,
        type,
        position,
        ports,
        ...(boundary_role && { boundary_role }),
        ...(settings?.filter_conditions && { filter_conditions: settings.filter_conditions }),
        ...(settings?.hidden_filter_changed && { hidden_filter_changed: true }),
        ...(settings?.grouping_fields && { grouping_fields: settings.grouping_fields }),
        ...(settings?.text_import && { text_import: settings.text_import }),
        ...(rowSettings && settings?.expressions && { expressions: settings.expressions }),
        ...(rowSettings && settings?.join_keys && { join_keys: settings.join_keys }),
        ...(rowSettings && settings?.sort_fields && { sort_fields: settings.sort_fields }),
        ...(rowSettings && settings?.field_labels && { field_labels: settings.field_labels }),
      }
    }),
    submodels: entry.submodels.map(workflow),
  })

  return { ...snapshot, packagePath: source.path, workflows: snapshot.workflows.map(workflow) }
}

/** Project the two archives already verified by Save, using only settings redacted by the review producer. */
export async function projectVerifiedSavePair(input: { revision: string; original: Source; copy: Source }) {
  const { revision, original, copy } = input

  if (!/^[a-f0-9]{64}$/.test(revision) || original.path === copy.path) return
  if (!Schema.is(PackagePath)(original.path) || !Schema.is(PackagePath)(copy.path)) return

  // Formulas and keys are dropped before the diagram pair itself would not fit.
  for (const rowSettings of [true, false]) {
    const comparison = await Promise.all([
      historySchema(original, rowSettings),
      historySchema(copy, rowSettings),
    ]).catch(() => undefined)

    if (!comparison) return
    const [before, after] = comparison
    const pair = { revision, before, after }

    if (Buffer.byteLength(JSON.stringify(pair), "utf8") <= 1024 * 1024) return pair
  }
}

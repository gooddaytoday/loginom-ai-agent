import path from "node:path"
import { buildScenarioPackage } from "./scn-03-ui.mjs"
import { placeScenarioNodes } from "./scn-02-ui.mjs"
import { readCloneFixture } from "./scn-07-ui.mjs"

export function buildFilterCloneFixture(account, packagePath, sourceName, resources, onStep) {
  const csvPath = path.posix.join(path.posix.dirname(packagePath), sourceName)
  return buildScenarioPackage(account, packagePath, resources, onStep,
    context => seedClone({ ...context, csvPath }), readCloneFixture, true)
}

async function seedClone({ page, runtime, ref, onStep, csvPath }) {
  const apply = async (id, type, label, position, mode, parameters, source) => {
    onStep("prepare SCN-07 fixture node " + id)
    const result = await runtime.runNodeApply({
      ...ref, operation_id: "fixture-" + id, contract_revision: "1.0.0",
      target: { kind: "new", type, label, position },
      inputs: source ? [{ source, output: 0, input: 0 }] : [],
      mode, parameters, mappings: [], finish: "done",
      read: { ports: [], sample_rows: 0, require_exact_numbers: false },
      budgets: { configure_ms: 90000, execute_ms: 30000, total_ms: 100000 },
    })
    const node = result.output?.node
    if (result.status !== "SUCCEEDED" || !node?.node_id)
      throw Error("STUDIO_FILE_CLONE_FIXTURE_NODE_FAILED")
    return node
  }
  onStep("verify the SCN-07 source CSV in Studio")
  const source = await runtime.serverDownload({ operation_id: "fixture-source", path: csvPath }, "dock_storage_source")
  const sourceRef = source.output?.source?.server_source_ref
  if (source.status !== "SUCCEEDED" || !sourceRef) throw Error("STUDIO_FILE_CLONE_FIXTURE_SOURCE_FAILED")

  const field = { kind: "input_field", name: "Score" }
  const csv = await apply("import", "imports.text", "Импорт SCN-07", { x: 120, y: 120 }, "delimited", {
    source: { kind: "storage", server_source_ref: sourceRef },
    settings: {
      source: { source_path: csvPath, encoding: "UTF-8", rows_to_skip: 0, first_line_as_title: true },
      format: { delimiter: ";", decimal_separator: ".", null_marker: "NULL", text_qualifier: '"' },
      columns: [{ name: "Score", label: "Score", type: "integer", data_kind: "Дискретный", used: true },
        { name: "Batch", label: "Batch", type: "string", data_kind: "Дискретный", used: true }],
    },
  })
  const sort = await apply("sort", "transform.sorting", "Сортировка SCN-07", { x: 400, y: 120 }, "keys",
    { keys: [{ field, direction: "ASC" }] }, csv)
  await apply("filter", "transform.filter_data", "Фильтр строк SCN-07", { x: 680, y: 120 }, "conditions",
    { groups: [[{ field, operator: ">", type: "integer", value: 17 }]] }, sort)
  onStep("place an unrelated control node")
  await placeScenarioNodes(page, [["Группировка", 0.62, 0.59]])
}

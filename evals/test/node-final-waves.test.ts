import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { evalsRoot } from "../src/config"
import { nodeCaseChecks, validateNodeAttempt } from "../src/node-evals"
import { loadTasks } from "../src/task"

const tasksDir = path.join(evalsRoot, "tasks/node-evals")
const warehouse = "imports-warehouse-schema"
const finalCases = [
  "datamining-assnrules-basket", "datamining-clustering-kmeans", "datamining-logregression-fit", "research-factoranalysis-pca",
  "research-duplicates-detect", "transform-calculator-formula", "transform-grouping-agg", "transform-join-left",
  "preprocessing-missingvalues-impute", "transform-datetime-parts", "transform-rowfilter-range", "transform-union-stack",
  "transform-collapse-metrics", "transform-fieldparams-cast", "transform-replacement-map", "transform-sorting-multi",
  "exports-text-formatted", "imports-text-delimited", "integration-restrequest-local", warehouse,
]

async function attempt(id: string, exercise: (task: string, dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), "node-final-waves-"))
  try {
    await Bun.write(path.join(dir, "result.json"), JSON.stringify({
      task_id: id, attempt: 1, status: "completed", session_id: id === warehouse ? null : "offline", package_path: null,
      judge_status: "skipped", pass: null, score: null, environment_cleanup: { status: "confirmed" },
    }))
    await Bun.write(path.join(dir, "cleanup.json"), JSON.stringify({
      result: { status: "confirmed" }, processes: { status: "confirmed" },
      stages: ["processes", "diagnostics", "writer", "profile_history", "ready"].map(stage => ({ stage, status: "confirmed" })),
    }))
    await exercise(path.join(tasksDir, id), dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test("all 20 audited tasks load and route to the node validator", async () => {
  const tasks = await loadTasks(tasksDir)
  for (const id of finalCases) {
    expect(tasks.find(task => task.id === id)?.oracle).toBe("oracle.csv")
    expect(nodeCaseChecks(id)).toEqual(["graph", "result"])
  }
})

test.each(finalCases.filter(id => id !== warehouse))("%s rejects a CSV without a saved native package",
  id => attempt(id, async (task, dir) => {
    await Bun.write(path.join(dir, "artifact/results/copy.result.csv"), Bun.file(path.join(task, "oracle.csv")))
    expect(await validateNodeAttempt(task, dir)).toEqual({ errors: [], failures: ["missing artifact/package.lgp"] })
  }))

test("Warehouse validates the exact offline request and result without an LGP or session", () => attempt(warehouse, async (task, dir) => {
  const fixture = await Bun.file(path.join(task, "inputs/warehouse.json")).json()
  const request = {
    target: { kind: "new", type: "imports.warehouse" }, mode: "process", finish: "execute",
    read: { ports: [0] }, inputs: [], mappings: [],
    parameters: { warehouse: {
      connection_id: fixture.connection_id, object_id: fixture.object_id,
      fields: [{ field: "Item>SKU" }, { field: "Volume", aggregations: ["sum", "count"] }],
      output_columns: [
        { source_field: "Volume", aggregation: "count", name: "RecordCount", label: "Записей" },
        { source_field: "Item>SKU", name: "ItemSKU", label: "Код товара" },
        { source_field: "Volume", aggregation: "sum", name: "VolumeSum", label: "Объём" },
      ],
    } },
  }
  const csv = path.join(dir, "artifact/results", warehouse + ".result.csv")
  const oracle = await Bun.file(path.join(task, "oracle.csv")).text()
  const requestPath = path.join(dir, "artifact/results/warehouse-request.json")
  await Bun.write(csv, oracle)
  await Bun.write(requestPath, JSON.stringify(request))
  expect(await validateNodeAttempt(task, dir)).toEqual({ errors: [], failures: [] })

  for (const mutate of [
    (value: typeof request) => value.parameters.warehouse.output_columns.reverse(),
    (value: typeof request) => { value.parameters.warehouse.output_columns[1]!.label = "SKU" },
    (value: typeof request) => { value.parameters.warehouse.fields[0]!.field = "Supplier>SKU" },
    (value: typeof request) => { value.read.ports = [1] },
  ]) {
    const changed = structuredClone(request)
    mutate(changed)
    await Bun.write(requestPath, JSON.stringify(changed))
    expect((await validateNodeAttempt(task, dir)).failures).not.toEqual([])
  }
  await Bun.write(requestPath, JSON.stringify(request))
  for (const wrong of [oracle.replace("0003", "3"), oracle.replace("3,0012", "2,0012")]) {
    await Bun.write(csv, wrong)
    expect((await validateNodeAttempt(task, dir)).failures).not.toEqual([])
  }
}))

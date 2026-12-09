import assert from "node:assert/strict"
import { Schema } from "effect"
import { TestLLM } from "../../../ai/src/testing"
import { checkToolName, type ProposedBranch } from "../../../loginom-host/src/package-check-rpc"
import { salesCheckNodes as ids } from "../../../loginom-host/test/package-check.fixture"

export const checkPackageName = "Продажи.lgp"
export const cleanPackageName = "Контроль.lgp"
export const findings = [
  {
    observation: "Повторяющийся фильтр",
    suggestion: "Использовать один фильтр по дате до разветвления.",
    nodeGuids: [ids.regionFilter, ids.cityFilter],
  },
  {
    observation: "Неясное название",
    suggestion: "Назвать узел «Выручка по городам».",
    nodeGuids: [ids.city],
    edit: { mode: "rename_only", label: "Выручка по городам" },
  },
  {
    observation: "Нет явной проверки пустых значений",
    question: "Как учитывать записи без цены в итоговой выручке?",
    suggestion: "Проверять строки без цены или региона до расчёта.",
    nodeGuids: [ids.region, ids.city],
  },
]

export const reviewBranch = {
  mode: "branch",
  title: "Отдельный контроль числа продаж",
  steps: [
    {
      key: "count",
      label: "Подсчёт записей",
      nodeType: "variables.from_table",
      operation: "aggregate",
      parameters: { fields: [{ field: { kind: "input_field", name: "Price" }, aggregations: ["count"] }] },
      inputs: [{ kind: "existing", port: "data", ref: ids.source, output: 0, input: 0 }],
    },
    {
      key: "summary",
      label: "Контрольная строка",
      nodeType: "variables.to_table",
      operation: "columns",
      parameters: {},
      inputs: [{ kind: "step", port: "variables", ref: "count", output: 0, input: 0 }],
    },
  ],
  verify: { step: "summary", rows: 1, columns: ["Price"] },
} as const satisfies ProposedBranch

const read = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      workflows: Schema.Array(
        Schema.Struct({
          nodes: Schema.Array(
            Schema.Struct({
              guid: Schema.String,
              label: Schema.String,
              filter_conditions: Schema.optionalKey(
                Schema.Array(
                  Schema.Struct({
                    field: Schema.String,
                    value: Schema.NullOr(Schema.String),
                  }),
                ),
              ),
              grouping_fields: Schema.optionalKey(
                Schema.Array(
                  Schema.Struct({
                    field: Schema.String,
                    role: Schema.String,
                  }),
                ),
              ),
            }),
          ),
          links: Schema.Array(
            Schema.Struct({
              source: Schema.Struct({ node_guid: Schema.String }),
              target: Schema.Struct({ node_guid: Schema.String }),
            }),
          ),
        }),
      ),
    }),
  ),
)

export function checkModel(request: Parameters<Parameters<TestLLM.TestInterface["serve"]>[0]>[0], clean: boolean, branch = false, trial = false) {
  assert.deepEqual(
    request.tools.map((tool) => tool.name),
    [checkToolName],
  )
  assert(request.system.some((part) => part.text.includes("Проследи связи от источников") && part.text.includes("field_kind")))
  const user = request.messages.findLastIndex((message) => message.role === "user")
  const toolResults = request.messages.slice(user + 1).flatMap((message) =>
    message.role === "tool" ? message.content.filter((part) => part.name === checkToolName) : [],
  )
  const source = toolResults[0]?.result
  if (!source) return TestLLM.toolCall("read", checkToolName, { operation: "read" })
  assert.equal(source.type, "text")
  const [workflow] = read(source.value).workflows
  assert(workflow)
  assert.deepEqual(
    workflow.nodes.map((node) => node.guid),
    clean ? [ids.source] : Object.values(ids),
  )
  if (!clean) {
    for (const id of [ids.regionFilter, ids.cityFilter])
      assert.deepEqual(workflow.nodes.find((node) => node.guid === id)?.filter_conditions, [
        { field: "Дата", value: "2026-10-01" },
      ])
    const city = workflow.nodes.find((node) => node.guid === ids.city)
    assert.equal(city?.label, "Узел14")
    assert.deepEqual(city?.grouping_fields, [
      { field: "Город", role: "group" },
      { field: "Цена", role: "measure" },
    ])
    assert.deepEqual(workflow.nodes.find((node) => node.guid === ids.region)?.grouping_fields, [
      { field: "Регион", role: "group" },
      { field: "Цена", role: "measure" },
    ])
    assert.deepEqual(
      workflow.links.map(({ source, target }) => [source.node_guid, target.node_guid]),
      [
        [ids.source, ids.regionFilter],
        [ids.source, ids.cityFilter],
        [ids.regionFilter, ids.region],
        [ids.cityFilter, ids.city],
      ],
    )
    if (branch) {
      if (toolResults.length === 1)
        return TestLLM.toolCall("capability", checkToolName, { operation: "capability", nodeTypes: reviewBranch.steps.map((step) => step.nodeType) })

      assert.equal(toolResults[1]?.result.type, "text")
      const descriptions = String(toolResults[1].result.value)
      for (const step of reviewBranch.steps) assert(descriptions.includes(step.nodeType))

      if (trial) {
        const outcome = toolResults[2]?.result
        if (!outcome) return TestLLM.toolCall("diagnostic-read", checkToolName, { operation: "trial", nodeGuid: ids.source })

        assert.equal(outcome.type, "text")
        assert.partialDeepStrictEqual(Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown))(outcome.value), {
          status: "completed", nodeGuid: ids.source, rowCount: 4, columns: [{ name: "Price", type: "integer" }],
        })
      }

      if (toolResults.length === (trial ? 3 : 2))
        return TestLLM.toolCall("report", checkToolName, { operation: "report", findings: [
          {
            observation: "Число строк исходных продаж нужно проверять независимо от числа групп",
            suggestion: "Добавить один итоговый счётчик исходных строк.",
            nodeGuids: [ids.source, ids.region],
            edit: reviewBranch,
          },
          findings[1],
          findings[2],
        ] })

      assert.equal(toolResults.at(-1)?.result.type, "text")
      return TestLLM.text("Проверка завершена. Отчёт готов.", "done")
    }

    if (toolResults.length === 1)
      return TestLLM.toolCall("invalid", checkToolName, {
        operation: "report",
        findings: [{ ...findings[0], nodeGuids: ["11111111-2222-4333-a444-555555555555"] }],
      })
    assert.equal(toolResults[1]?.result.type, "error")
  }
  if (toolResults.length === (clean ? 1 : 2))
    return TestLLM.toolCall("report", checkToolName, { operation: "report", findings: clean ? [] : findings })

  assert.equal(toolResults.at(-1)?.result.type, "text")
  return TestLLM.text("Проверка завершена. Отчёт готов.", "done")
}

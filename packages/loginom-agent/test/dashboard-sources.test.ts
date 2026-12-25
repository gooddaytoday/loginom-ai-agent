// Sources of a dashboard page: the rows come from the runtime's own reply builders, through the plugin's tool result,
// as a conversation stores them. `server/test/loginom-dashboard-page.test.ts` reads them back from a real server.
import { expect, test } from "bun:test"
import { SessionMessage } from "@opencode/schema/session-message"
import { Schema } from "effect"
import { decodePortCell } from "../../loginom-runtime/client/lib/node-port-output.mjs"
import { nodeResultReply } from "../../loginom-runtime/client/lib/node-result-reply.mjs"
import { loginomFeedMetadata } from "../../loginom-runtime/client/lib/user-results.mjs"
import { renderDashboardPage } from "../src/dashboard-page"
import { dashboardSources } from "../src/dashboard-sources"
import { dockToolResult } from "../src/dock"

type Row = unknown[]
const schema = (types: Record<string, string>) =>
  Object.entries(types).map(([name, type], index) => ({ index, name, label: `Метка ${name}`, type }))
const tablePort = (types: Record<string, string>, rows: Row[], total = rows.length, port = 0) => ({
  port,
  port_guid: `port-${port}`,
  fresh: true,
  execution_id: "execution",
  freshness_basis: "completed_execution_port_source",
  schema: schema(types),
  row_count: total,
  sample: rows.map((row) => row.map((value, index) => decodePortCell(value, Object.values(types)[index]).cell)),
  sample_rows: rows.length,
  sample_complete: rows.length === total,
})
const variablePort = (values: Record<string, [type: string, value: unknown]>) => ({
  port: 0,
  kind: "variables",
  port_guid: "variables-0",
  fresh: true,
  execution_id: "execution",
  complete: true,
  count: Object.keys(values).length,
  variables: Object.entries(values).map(([name, [type, value]], index) => ({
    id: index,
    index,
    name,
    label: `${name}|сумма`,
    type,
    cell: decodePortCell(value, type).cell,
  })),
})

async function call(
  id: string,
  output: object | undefined,
  { tool = "dock_node_apply", label = "Итоги", notice = false, status = "SUCCEEDED" } = {},
) {
  const node = { document_id: "document", workflow_id: "workflow", node_id: "node" }
  const outcome = {
    status,
    action_key: "node.apply",
    operation_id: id,
    phase: "verified",
    effect_possible: false,
    cleanup_complete: true,
    error: null,
    output: { node, execution: { status: "completed", execution_id: "execution" }, output, warnings: [] },
  }
  const reply = nodeResultReply(
    { operation_id: id, attempt: 1, state: output ? "settled" : "running", outcome: output ? outcome : null },
    { userProfile: true, tool } as Parameters<typeof nodeResultReply>[1],
  )
  const facts = { node: { ref: node, label, type: "transform.group_data" } }
  const result = await dockToolResult(
    {
      ...reply,
      _meta: {
        loginom: loginomFeedMetadata(reply, { tool, facts, inputReceipt: undefined }),
        ...(notice && { loginomWindowRestarted: true }),
      },
    } as never,
    1,
  )
  return {
    type: "tool",
    id: crypto.randomUUID(),
    name: `loginom_${tool}`,
    time: { created: 1, completed: 1_766_669_000_000 },
    state: {
      status: "completed",
      input: { operation_id: id },
      content: Array.isArray(result.content) ? result.content : [{ type: "text", text: result.content }],
      metadata: result.metadata,
    },
  }
}
const message = (...content: object[]) =>
  Schema.decodeUnknownSync(SessionMessage.Assistant)({
    type: "assistant",
    id: SessionMessage.ID.create(),
    time: { created: 1 },
    agent: "build",
    model: { providerID: "test", id: "model" },
    // A conversation is stored as JSON.
    content: JSON.parse(JSON.stringify(content)),
  })
async function* history(...pages: ReturnType<typeof message>[][]) {
  yield* pages
}
const raws = (source: Awaited<ReturnType<typeof dashboardSources>>[number], table = 0) =>
  source.tables[table].rows.map((row) => row.map((cell) => cell.raw))

test("a table is read back cell by cell, exactly as Loginom gave it", async () => {
  const types = { Region: "string", Amount: "real", Orders: "integer", Day: "datetime", Paid: "boolean" }
  const output = {
    ports: [
      tablePort(types, [
        ["Урал", 0.1, 640, new Date(2025, 11, 31, 14, 5), true],
        [null, Number.NaN, null, null, false],
      ]),
    ],
  }
  const [source, ...rest] = await dashboardSources(history([message(await call("read", output, { notice: true }))]))
  expect(rest).toEqual([])
  expect(source).toMatchObject({ id: "read", node: "Итоги", at: 1_766_669_000_000 })
  expect(source.tables[0]).toMatchObject({ port: 0, total: 2, complete: true })
  expect(source.tables[0].columns[1]).toEqual({ name: "Amount", label: "Метка Amount", type: "real" })
  expect(raws(source)).toEqual([
    ["Урал", "0.1", "640", "2025-12-31T14:05:00.000", "true"],
    [null, "NaN", null, null, "false"],
  ])
})

test("variables of variables.from_table are main numbers", async () => {
  const output = { variable_ports: [variablePort({ Amount_Sum: ["real", 11821200.85], Orders: ["integer", 3049] })] }
  const sources = await dashboardSources(history([message(await call("totals", output))]))
  const { kpis } = renderDashboardPage(
    {
      title: "Итоги",
      kpis: [
        { label: "Выручка", source: "totals", column: "Amount_Sum", unit: "₽" },
        { label: "Заказы", source: "totals", column: "Orders|сумма" },
      ],
    },
    sources,
  )
  expect(kpis.map((kpi) => kpi.shown.replaceAll("\u00a0", " "))).toEqual(["11 821 200,85 ₽", "3 049"])
})

test("rows the reply budget dropped make the source partial", async () => {
  const types = Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`Колонка ${index}`, "real"]))
  const rows = Array.from({ length: 100 }, (_, row) => Object.keys(types).map((_, index) => row + index / 7))
  const [source] = await dashboardSources(history([message(await call("wide", { ports: [tablePort(types, rows)] }))]))
  expect(source.tables[0].total).toBe(100)
  expect(source.tables[0].rows.length).toBeLessThan(100)
  expect(source.tables[0].complete).toBe(false)
  // What is left is still exact.
  expect(source.tables[0].rows[1][1].raw).toBe(String(1 + 1 / 7))
})

test("the rows of an operation come from its last settled reply", async () => {
  const one = (value: number) => ({ ports: [tablePort({ N: "integer" }, [[value]])] })
  const sources = await dashboardSources(
    history(
      [message(await call("first", one(1)), await call("long", undefined))],
      [message(await call("long", one(2), { tool: "dock_node_wait" }))],
      [message(await call("first", one(3), { tool: "dock_node_status" }))],
    ),
  )
  expect(sources.map((source) => [source.id, raws(source)])).toEqual([
    ["long", [["2"]]],
    ["first", [["3"]]],
  ])
})

test("only a successful Loginom reply with a table is a source", async () => {
  const output = { ports: [tablePort({ N: "integer" }, [[1]])] }
  const good = await call("good", output)
  const text = (value: string) => ({ ...good, state: { ...good.state, content: [{ type: "text", text: value }] } })
  const sources = await dashboardSources(
    history([
      message(
        { ...good, name: "read" },
        { ...good, name: "loginom_dock_operation_inspect" },
        {
          ...good,
          state: {
            ...good.state,
            metadata: { loginom: { ...(good.state.metadata?.loginom as object), operationId: "other" } },
          },
        },
        { ...good, state: { status: "error", input: {}, error: { type: "unknown", message: "failed" } } },
        text("{not json"),
        text("Table data and verbose details were omitted by the backend response limit."),
        await call("saved", {}),
        await call("tree", {
          ports: [
            { port: 0, port_guid: "tree", port_kind: "tree", fresh: true, tree: { instances: [], complete: true } },
          ],
        }),
      ),
    ]),
  )
  expect(sources).toEqual([])
  expect(await dashboardSources(history([message(good)]))).toHaveLength(1)
})

test("a value Loginom hid stays hidden, and a variant column of numbers is numeric", async () => {
  const port = tablePort({ Token: "string", Mixed: "variant" }, [
    ["a", null],
    ["b", null],
  ])
  port.sample[0][0] = { type: "string", is_null: false, value: "[redacted]" } as never
  port.sample[0][1] = { type: "variant", cell_type: "real", is_null: false, value: "1.5", decimal: "1.5" } as never
  const [source] = await dashboardSources(history([message(await call("mixed", { ports: [port] }))]))
  expect(source.tables[0].rows[0][0]).toEqual({ type: "string", raw: "[redacted]", hidden: true })
  expect(source.tables[0].columns[1].type).toBe("real")
  expect(raws(source).map((row) => row[1])).toEqual(["1.5", null])
})

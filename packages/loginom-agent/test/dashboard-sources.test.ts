// Sources of a dashboard page: the rows come from the runtime's own reply builders, through the plugin's tool result,
// as a conversation stores them. `server/test/loginom-dashboard-page.test.ts` reads them back from a real server.
import { expect, test } from "bun:test"
import { SessionMessage } from "@opencode/schema/session-message"
import { Schema } from "effect"
import { adaptCell } from "../../loginom-runtime/client/lib/variant-native-values.mjs"
import { renderDashboardPage } from "../src/dashboard-page"
import { dashboardSources } from "../src/dashboard-sources"
import { dockToolResult } from "../src/dock"
import { nodeReply, tablePort, variablePort } from "./fixture/node-reply"

async function call(
  id: string,
  output: object | undefined,
  { notice = false, ...options }: Parameters<typeof nodeReply>[2] & { notice?: boolean } = {},
) {
  const reply = nodeReply(id, output, options)
  const result = await dockToolResult(
    { ...reply, _meta: { ...reply._meta, ...(notice && { loginomWindowRestarted: true }) } } as never,
    1,
  )
  return {
    type: "tool",
    id: crypto.randomUUID(),
    name: `loginom_${options.tool ?? "dock_node_apply"}`,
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
const withText = (tool: Awaited<ReturnType<typeof call>>, text: string) => ({
  ...tool,
  state: { ...tool.state, content: [...tool.state.content, { type: "text", text }] },
})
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

const one = (value: number) => ({ ports: [tablePort({ N: "integer" }, [[value]])] })
const at = <T extends { time: object }>(tool: T, completed: number) => ({ ...tool, time: { ...tool.time, completed } })

test("an operation keeps the place and the time of its first settled reply", async () => {
  const sources = await dashboardSources(
    history(
      [message(await call("first", one(1)), await call("long", undefined))],
      [message(at(await call("long", one(2), { tool: "dock_node_wait" }), 1_766_669_100_000))],
      [message(at(await call("first", one(1), { tool: "dock_node_status" }), 1_766_669_200_000))],
    ),
  )
  expect(sources.map((source) => [source.id, raws(source), source.at])).toEqual([
    ["first", [["1"]], 1_766_669_000_000],
    ["long", [["2"]], 1_766_669_100_000],
  ])
})

test("rows of a node that was calculated again are refused, with the newer operation named", async () => {
  const build = async (...calls: Awaited<ReturnType<typeof call>>[]) => {
    const sources = await dashboardSources(history([message(...calls)]))
    return (source: string) => {
      try {
        return renderDashboardPage({ title: "Итоги", table: { source } }, sources).sources[0].id
      } catch (error) {
        return (error as Error).message.split("\n")[1]
      }
    }
  }
  const same = { node: "totals" }
  const again = await build(
    await call("old", one(1), same),
    await call("other", one(5)),
    await call("new", one(2), same),
  )
  expect(again("old")).toBe(
    "- table.source: DASHBOARD_SOURCE_OUTDATED: узел «Итоги» с тех пор посчитан заново, его строки — в операции «new»",
  )
  expect(again("new")).toBe("new")
  expect(again("other")).toBe("other")

  // Reading the same run once more, in part or whole, changes nothing.
  const run = { ...same, execution: "document:1:7" }
  const part = { ports: [tablePort({ N: "integer" }, [[1]], 240)] }
  const read = await build(await call("run", one(1), run), await call("check", part, run))
  expect(read("run")).toBe("run")
  // Of the newer run, the operation with all its rows is named.
  const later = { ...same, execution: "document:1:9" }
  const whole = await build(
    await call("run", one(1), run),
    await call("full", one(2), later),
    await call("part", part, later),
  )
  expect(whole("run")).toContain("«full»")
})

const prepared = (path: string | null, workflow: string) => ({
  type: "tool",
  id: crypto.randomUUID(),
  name: "loginom_dock_prepare",
  time: { created: 1, completed: 2 },
  state: {
    status: "completed",
    input: {},
    content: [
      {
        type: "text",
        text: JSON.stringify({
          prepared: true,
          workspace: { package_ref: { path }, workflow_ref: { workflow_id: workflow } },
        }),
      },
    ],
    metadata: {},
  },
})

test("the same node in another package is another node, in the same package opened again it is not", async () => {
  const january = await call("january", one(1), { node: "totals", workflow: "w-1" })
  const february = await call("february", one(2), { node: "totals", workflow: "w-2" })
  const table = (source: string) => ({ title: "Итоги", table: { source } })
  const packages = await dashboardSources(
    history([message(prepared("/user/Январь.lgp", "w-1"), january, prepared("/user/Февраль.lgp", "w-2"), february)]),
  )
  expect(renderDashboardPage(table("january"), packages).sources[0].id).toBe("january")
  const reopened = await dashboardSources(
    history([message(prepared("/user/Январь.lgp", "w-1"), january, prepared("/user/Январь.lgp", "w-2"), february)]),
  )
  expect(() => renderDashboardPage(table("january"), reopened)).toThrow("DASHBOARD_SOURCE_OUTDATED")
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
  // Another block may stand on either side of the reply.
  expect(
    await dashboardSources(history([message(withText(good, "Returned to the original workflow tab."))])),
  ).toHaveLength(1)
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

// A full read (`read.coverage`) gives a date as the bytes Loginom stores, without a civil time.
const stored = (date: Date) => {
  const payload = new Uint8Array(10)
  const view = new DataView(payload.buffer)
  view.setInt16(0, 7, true)
  view.setFloat64(2, (date.getTime() - Date.UTC(1899, 11, 30)) / 86_400_000, true)
  return adaptCell({ tag: 7, payload: [...payload], frame_size: 60 }, { type: "datetime" }, {
    dateProfile: "loginom-7.4.2-native-oadate",
  } as Parameters<typeof adaptCell>[2])
}

test("a date that came as bytes is never shown, and the node has to be read in the ordinary way", async () => {
  const port = tablePort({ M: "datetime", V: "real" }, [
    [new Date(2025, 0, 1), 1.5],
    [new Date(2025, 1, 1), 2.5],
  ])
  port.sample[0][0] = stored(new Date(Date.UTC(2025, 0, 1))) as never
  port.sample[1][0] = stored(new Date(Date.UTC(2025, 1, 1))) as never
  const sources = await dashboardSources(history([message(await call("full", { ports: [port] }))]))
  const refused = (input: object) => {
    try {
      renderDashboardPage({ title: "Итоги", ...input }, sources)
    } catch (error) {
      return (error as Error).message
    }
    throw Error("the page was not refused")
  }
  const reason = "DASHBOARD_DATE_UNREADABLE: даты колонки «M» пришли без календарного вида"
  const line = { title: "По месяцам", kind: "line", source: "full", category: "M", values: ["V"] }
  expect(refused({ charts: [line] })).toContain(`- charts[0].category: ${reason}`)
  expect(refused({ charts: [line] })).toContain("без read.coverage")
  expect(refused({ table: { source: "full" } })).toContain(`- table.source: ${reason}`)
  expect(refused({ kpis: [{ label: "Дата", source: "full", column: "M", take: "last" }] })).toContain(
    `- kpis[0].column: ${reason}`,
  )
  expect(refused({ kpis: [{ label: "Итог", source: "full", column: "V", take: "last" }] })).toContain(
    `- kpis[0].take: ${reason}`,
  )
  expect(JSON.stringify(refused({ charts: [line], table: { source: "full" } }))).not.toMatch(/[0-9a-f]{16}/)
  // What does not need the dates is still shown.
  const page = renderDashboardPage(
    {
      title: "Итоги",
      kpis: [{ label: "Итог", source: "full", column: "V", take: "sum" }],
      table: { source: "full", columns: ["V"] },
    },
    sources,
  )
  expect(page.kpis[0].shown).toBe("4")
  expect(page.html).not.toMatch(/0{6}[0-9a-f]{10}/)
})

test("a whole number that is not whole is read as a fraction", async () => {
  const port = tablePort({ N: "integer" }, [[1], [2]])
  port.sample[1][0] = { type: "integer", is_null: false, value: "1.5" } as never
  const [source] = await dashboardSources(history([message(await call("odd", { ports: [port] }))]))
  expect(source.tables[0].columns[0].type).toBe("real")
  const { kpis } = renderDashboardPage(
    { title: "Итоги", kpis: [{ label: "Итог", source: "odd", column: "N", take: "sum" }] },
    [source],
  )
  expect(kpis[0].shown).toBe("2,5")
})

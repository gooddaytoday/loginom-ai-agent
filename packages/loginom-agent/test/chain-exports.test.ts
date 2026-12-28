import { expect, test } from "bun:test"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import { AbsolutePath } from "@opencode/schema/schema"
import { Agent } from "@opencode/schema/agent"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { Tool } from "@opencode/schema/tool"
import { dockTools } from "../src/dock"
import { settle } from "../src/permissions"

type Input = Parameters<typeof dockTools>[0]
type Lease = NonNullable<Awaited<ReturnType<Input["lease"]>>>
type Approved = Parameters<Lease["planReadExports"]>[4]
type Request = Parameters<Input["files"]["ask"]>[1]

const csv = { guid: "csv", label: "Выгрузка городов", type: "exports.text" }
const hidden = { guid: "sub", label: "Расчёт", type: "exports.hidden" }
const run = { operation_id: "run", finish: "execute", target: { kind: "existing", type: "transform.calculator", ref: { node_id: "calc" } } }

/** The Dock tools over a Host that answers with `plan`; what the person was asked and what the Host was told is kept. */
async function dock(plan: () => Approved, answer: () => Promise<void> = async () => {}) {
  const asked: Request[] = []
  const planned: { name: string; approved: Approved }[] = []
  const calls: { name: string; approved: Approved | undefined }[] = []
  const lease = {
    generation: 1,
    scope: async () => undefined,
    tools: async () => ({ tools: ["dock_node_read", "dock_node_apply"].map((name) => ({ name, inputSchema: { type: "object" } })) }),
    planReadExports: async (name: string, _args: unknown, _task: string, _signal: AbortSignal, approved: Approved) => {
      planned.push({ name, approved })
      return plan().filter(({ guid }) => !approved.some((item) => item.guid === guid))
    },
    call: async (name: string, ...rest: unknown[]) => {
      calls.push({ name, approved: rest[8] as Approved | undefined })
      return { content: [{ type: "text", text: JSON.stringify({ status: "SUCCEEDED" }) }] }
    },
  } as unknown as Lease
  const captured: { transform?: Parameters<Input["plugin"]["tool"]["transform"]>[0] } = {}
  const tools = await dockTools({
    plugin: {
      location: { directory: AbsolutePath.make("/tmp") },
      tool: {
        transform: async (transform) => {
          captured.transform = transform
          return { dispose: async () => undefined }
        },
        reload: async () => undefined,
      },
      model: { list: async () => { throw Error("No model access in fixture") } },
      session: { context: async () => [], get: async () => { throw Error("Unexpected session lookup") } },
      storage: { set: async () => undefined },
    },
    files: {
      ask: async (_call, request) => {
        if (!request.metadata || !("loginomExports" in request.metadata)) return
        asked.push(request)
        await answer()
      },
      snapshot: async () => { throw Error("Unexpected file snapshot") },
      uploadConsented: async () => false,
    },
    profiles: "/tmp",
    ready: () => true,
    lease: async () => lease,
    task: async () => "msg_task",
    recordExport: () => undefined,
    refusal: () => undefined,
    savesFreely: async () => false,
    agentSaves: async () => new Map(),
    decisionsNote: async () => undefined,
    wrap: (tool) => tool,
  })
  const sessionID = Session.ID.create()
  await tools.refresh(sessionID, "loginom-automation")
  const execute = (name: string, input: Record<string, unknown>, session = sessionID) => {
    let result: Promise<unknown> | undefined
    const context: ToolContext = {
      id: Tool.CallID.make(crypto.randomUUID()), agent: Agent.ID.make("build"), sessionID: session,
      messageID: SessionMessage.ID.create(), signal: new AbortController().signal, progress: async () => {},
    }
    captured.transform?.({
      add: (tool) => { if (tool.name === `loginom_${name}`) result = Promise.resolve(tool.execute(input as never, context)) },
      list: () => [], get: () => undefined, namespace: () => undefined, update: () => undefined, remove: () => undefined,
    })
    if (!result) throw Error(name + " is not registered")
    return result
  }
  return { execute, asked, planned, calls }
}

test("a run that sets off an export is asked about before it is sent, for a read and for an applied step alike", async () => {
  for (const [name, input] of [["dock_node_read", { operation_id: "run", execution: "execute" }], ["dock_node_apply", run]] as const) {
    const { execute, asked, calls } = await dock(() => [csv])
    await execute(name, input)
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatchObject({ action: "loginom_dock_node_apply", resources: ["exports.text"], save: [], metadata: { loginomExports: ["Выгрузка городов"] } })
    expect(calls).toEqual([{ name, approved: [csv] }])
  }
})

test("a run without exports asks nothing, and a step that runs nothing is not even looked at", async () => {
  const quiet = await dock(() => [])
  await quiet.execute("dock_node_apply", run)
  expect(quiet.asked).toEqual([])
  expect(quiet.calls).toEqual([{ name: "dock_node_apply", approved: [] }])
  const idle = await dock(() => [csv])
  await idle.execute("dock_node_apply", { ...run, finish: "done" })
  await idle.execute("dock_node_read", { operation_id: "read", execution: "existing" })
  expect(idle.planned).toEqual([])
  expect(idle.asked).toEqual([])
})

test("the person agrees to an export once in a conversation, and only a new one is asked about", async () => {
  let plan = [csv]
  const { execute, asked, calls } = await dock(() => plan)
  await execute("dock_node_apply", run)
  await execute("dock_node_read", { operation_id: "again", execution: "execute" })
  expect(asked).toHaveLength(1)
  plan = [csv, hidden]
  await execute("dock_node_apply", run)
  expect(asked.map((request) => request.resources)).toEqual([["exports.text"], ["exports.hidden"]])
  expect(calls.at(-1)?.approved).toEqual([csv, hidden])
  await execute("dock_node_apply", run, Session.ID.create())
  expect(asked).toHaveLength(3)
})

test("a step on the export itself is no consent to a later run: a setting may have allowed it", async () => {
  const { execute, asked } = await dock(() => [csv])
  await execute("dock_node_apply", { ...run, finish: "done", target: { kind: "existing", type: "exports.text", ref: { node_id: "csv" } } })
  await execute("dock_node_apply", run)
  expect(asked).toHaveLength(1)
})

test("consent to the input of a submodel holds for that run only", async () => {
  const input = { guid: "in", label: "Входной узел", type: "exports.hidden", once: true as const }
  const { execute, asked, calls } = await dock(() => [input])
  await execute("dock_node_apply", run)
  await execute("dock_node_apply", run)
  expect(asked).toHaveLength(2)
  expect(calls.map(({ approved }) => approved)).toEqual([[input], [input]])
})

test("a refused question sends nothing and is not remembered as consent", async () => {
  const { execute, asked, calls } = await dock(() => [csv], async () => { throw Error("Declined") })
  await expect(execute("dock_node_apply", run)).rejects.toThrow("Declined")
  await expect(execute("dock_node_apply", run)).rejects.toThrow("Declined")
  expect(asked).toHaveLength(2)
  expect(calls).toEqual([])
})

test("a node that could not be looked into is asked about as such, not as an export", async () => {
  const { execute, asked } = await dock(() => [hidden])
  await execute("dock_node_apply", run)
  const [request] = asked
  expect(request.metadata).toEqual({
    loginomQuestion: "Запустить сценарий? Не удалось увидеть, что выполнится внутри этих узлов: там может быть выгрузка.",
    // Earlier versions of the application show a list of strings and nothing else.
    loginomExports: ["Расчёт"],
    requireUserDecision: true,
  })
  // The permission knows this kind: it asks even when exports are allowed, and a rule that forbids exports still does.
  const settled = (effect: "allow" | "ask" | "deny") => settle({ action: request.action, resources: request.resources, metadata: request.metadata, effect }, false, new Set(["export"]))
  expect([settled("allow"), settled("ask"), settled("deny")]).toEqual([{ effect: "ask" }, { effect: "ask" }, { effect: "deny" }])

  const both = await dock(() => [csv, hidden])
  await both.execute("dock_node_apply", run)
  expect(both.asked[0].metadata).toMatchObject({
    loginomQuestion: "Запускать сценарии с выгрузками?",
    loginomExports: ["Выгрузка городов", "Расчёт — не удалось увидеть, что внутри; там может быть выгрузка"],
  })
})

import { expect, test } from "bun:test"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import { AbsolutePath } from "@opencode/schema/schema"
import { Agent } from "@opencode/schema/agent"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { Tool } from "@opencode/schema/tool"
import { dockTools } from "../src/dock"

type Input = Parameters<typeof dockTools>[0]
type Lease = NonNullable<Awaited<ReturnType<Input["lease"]>>>
type Json = Record<string, any>
type Reply = Json | Error

const saved = (path: string): Json => ({
  status: "SUCCEEDED", effect_possible: true, cleanup_complete: true, error: null,
  output: { package_ref: { kind: "package", path, active_identity: path }, reopened: false, workflow_preserved: true },
})
const conflict: Json = {
  status: "NOT_APPLIED", effect_possible: true, cleanup_complete: true, output: { conflict: true },
}
const refused: Json = {
  status: "FAILED", effect_possible: false, cleanup_complete: true, output: {}, error: { code: "CAPABILITY_ERROR", message: "No verified package identity" },
}
const uncertain: Json = {
  status: "AMBIGUOUS", effect_possible: true, cleanup_complete: false, output: {}, error: { code: "SAVE_UNCONFIRMED", message: "?" },
}

/** The Dock tools over a Host whose saves answer with `save`; every call that reached the Host is kept. */
async function build(options: {
  save?: (args: Json, index: number) => Reply
  inspect?: (args: Json) => Reply
  allowed?: boolean
  title?: string
} = {}) {
  const calls: { name: string; args: Json }[] = []
  const state = { document: "doc-1", package: { path: null, persisted: false, read_only: false } as Json, copy: undefined as Json | undefined, asked: 0 }
  const answer = (name: string, args: Json): Reply => {
    if (name === "dock_prepare")
      return {
        prepared: true, workspace: { document_id: state.document, package_ref: state.package },
        storage_directories: { packages: "/lab" }, ...(state.copy && { agent_copy: state.copy }),
      }
    if (name === "dock_action_run") {
      const index = calls.filter((call) => call.name === name).length - 1
      return { action_key: args.action_key, operation_id: args.operation_id, ...(options.save?.(args, index) ?? saved(args.parameters.path)) }
    }
    if (name === "dock_operation_inspect") return options.inspect?.(args) ?? { status: "AMBIGUOUS", output: { state: "pending" } }
    const { result = {}, ...rest } = args.reply ?? {}
    return {
      operation_id: args.operation_id, action_key: "node.apply", state: "settled", status: "SUCCEEDED", cleanup_complete: true,
      node: { document_id: state.document, workflow_id: "wf-1", node_id: args.operation_id }, ...rest, ...result,
    }
  }
  const lease = {
    generation: 1,
    scope: async () => undefined,
    tools: async () => ({
      tools: ["dock_prepare", "dock_node_apply", "dock_node_wait", "dock_action_run"].map((name) => ({ name, inputSchema: { type: "object" } })),
    }),
    planReadExports: async () => [],
    call: async (name: string, args: Json) => {
      calls.push({ name, args })
      const body = answer(name, args)
      if (body instanceof Error) throw body
      return { content: [{ type: "text", text: JSON.stringify(body) }], isError: ["FAILED", "AMBIGUOUS"].includes(body.status) }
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
      session: { context: async () => [], get: async () => ({ title: options.title ?? "Опоздания перевозчиков" }) as never },
      storage: { set: async () => undefined },
    },
    files: {
      ask: async () => { state.asked++ },
      snapshot: async () => { throw Error("Unexpected file snapshot") },
      uploadConsented: async () => false,
    },
    profiles: "/tmp",
    ready: () => true,
    lease: async () => lease,
    task: async () => "msg_task",
    recordExport: () => undefined,
    refusal: () => undefined,
    savesFreely: async () => options.allowed ?? true,
    wrap: (tool) => tool,
  })
  const sessionID = Session.ID.create()
  await tools.refresh(sessionID, "loginom-automation")
  const execute = async (name: string, input: Json) => {
    let result: Promise<Tool.Result> | undefined
    const context: ToolContext = {
      id: Tool.CallID.make(crypto.randomUUID()), agent: Agent.ID.make("build"), sessionID,
      messageID: SessionMessage.ID.create(), signal: new AbortController().signal, progress: async () => {},
    }
    captured.transform?.({
      add: (tool) => { if (tool.name === `loginom_${name}`) result = Promise.resolve(tool.execute(input as never, context)) as Promise<Tool.Result> },
      list: () => [], get: () => undefined, namespace: () => undefined, update: () => undefined, remove: () => undefined,
    })
    if (!result) throw Error(name + " is not registered")
    return String((await result).content)
  }
  const saves = () => calls.filter(({ name }) => name === "dock_action_run").map(({ args }) => args.parameters)
  /** Steps that Loginom confirmed, each on a node of its own unless named. */
  const nodes = async (...names: string[]) => {
    const said: string[] = []
    for (const operation_id of names) said.push(await execute("dock_node_apply", { operation_id, target: { kind: "new", type: "transform.calculator" } }))
    return said
  }
  const open = (intent: string, more: Json = {}) => execute("dock_prepare", { intent, operation_id: crypto.randomUUID(), ...more })
  return { execute, nodes, open, saves, calls, state }
}

const draft = (name: string) => ({ path: `/lab/${name}.lgp`, conflict_policy: "fail" })

test("a long build saves its draft at the third node and again as it grows", async () => {
  const app = await build()
  await app.open("new_draft")
  const early = await app.nodes("n1", "n2")
  expect(app.saves()).toEqual([])
  expect(early.join()).not.toContain("черновик")
  const [third] = await app.nodes("n3")
  expect(app.saves()).toEqual([draft("Опоздания перевозчиков черновик")])
  expect(JSON.parse(third.split("\n\n")[0])).toMatchObject({ operation_id: "n3", status: "SUCCEEDED" })
  expect(third).toContain("/lab/Опоздания перевозчиков черновик.lgp")
  await app.nodes("n4", "n5", "n6", "n7", "n8")
  expect(app.saves()).toHaveLength(1)
  await app.nodes("n9")
  expect(app.saves()[1]).toEqual({ path: "/lab/Опоздания перевозчиков черновик.lgp", conflict_policy: "replace" })
})

test("one or two nodes leave no draft, however often they are corrected", async () => {
  const app = await build()
  await app.open("new_draft")
  await app.nodes("n1", "n2", "n1", "n2", "n1")
  await app.open("existing_workflow")
  await app.nodes("n2")
  expect(app.saves()).toEqual([])
})

test("only steps that Loginom confirmed count", async () => {
  const app = await build()
  await app.open("new_draft")
  await app.nodes("n1", "n2")
  for (const reply of [{ status: undefined, state: "running" }, { status: "SUCCEEDED", cleanup_complete: false }, { status: "SUCCEEDED", action_key: "node.read" }])
    await app.execute("dock_node_apply", { operation_id: "open", reply })
  await expect(app.execute("dock_node_apply", { operation_id: "failed", reply: { status: "AMBIGUOUS" } })).rejects.toThrow("AMBIGUOUS")
  expect(app.saves()).toEqual([])
  await app.execute("dock_node_wait", { operation_id: "n3" })
  expect(app.saves()).toHaveLength(1)
})

test("an occupied name is left alone and the next free one is taken", async () => {
  const app = await build({ save: ({ parameters }, index) => (index < 2 ? conflict : saved(parameters.path)) })
  await app.open("new_draft")
  const said = await app.nodes("n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8", "n9")
  const name = "Опоздания перевозчиков черновик"
  expect(app.saves()).toEqual([draft(name), draft(name + " 2"), draft(name + " 3"), { path: `/lab/${name} 3.lgp`, conflict_policy: "replace" }])
  expect(said[2]).toContain(`/lab/${name} 3.lgp`)
})

test("the name comes from the conversation, without what a file name cannot hold", async () => {
  for (const [title, name] of [
    ["План/факт: «октябрь» 2026?", "План факт октябрь 2026 черновик"],
    ["Кадры черновик", "Кадры черновик"],
    ["New session - 2026-12-27T14:26:04.227Z", "Сценарий черновик"],
    ["...", "Сценарий черновик"],
  ]) {
    const app = await build({ title })
    await app.open("new_draft")
    await app.nodes("n1", "n2", "n3")
    expect(app.saves()).toEqual([draft(name)])
  }
})

test("the file the person named is saved only when the agent is told to", async () => {
  const app = await build()
  await app.open("new_draft")
  await app.nodes("n1", "n2", "n3")
  await app.execute("dock_action_run", { action_key: "package.save_checkpoint", operation_id: "result", parameters: { path: "/lab/Итог.lgp", conflict_policy: "fail" } })
  await app.nodes(..."abcdefghijkl")
  await app.execute("dock_action_run", { action_key: "package.save_checkpoint", operation_id: "again", parameters: { path: "/lab/Итог.lgp", conflict_policy: "replace" } })
  await app.nodes(..."abcdefghijkl")
  expect(app.saves().map(({ path }) => path)).toEqual(["/lab/Опоздания перевозчиков черновик.lgp", "/lab/Итог.lgp", "/lab/Итог.lgp"])
})

test("a draft the agent saved itself is kept up to date under its name", async () => {
  const app = await build()
  await app.open("new_draft")
  await app.nodes("n1", "n2")
  await app.execute("dock_action_run", { action_key: "package.save_checkpoint", operation_id: "own", parameters: { path: "/lab/Склад черновик.lgp", conflict_policy: "fail" } })
  await app.nodes(..."abcdef")
  expect(app.saves()[1]).toEqual({ path: "/lab/Склад черновик.lgp", conflict_policy: "replace" })
  expect(app.saves()).toHaveLength(2)
})

test("the agent copy of an opened package is saved in place, the original never", async () => {
  const copy = "/lab/Отчёт — правка агента.lgp"
  const app = await build()
  app.state.package = { path: copy, persisted: true, read_only: false }
  app.state.copy = { path: copy, originalPath: "/lab/Отчёт.lgp" }
  await app.open("open_package", { package_path: "/lab/Отчёт.lgp", copy_for_edit: true })
  const said = await app.nodes(..."abcdef")
  expect(app.saves()).toEqual([{ path: copy, conflict_policy: "replace" }])
  expect(said.join()).not.toContain("черновик")

  app.state.copy = undefined
  for (const path of ["/lab/Отчёт.lgp", "/lab/Чужой черновик.lgp"]) {
    app.state.document = path
    app.state.package = { path, persisted: true, read_only: false }
    await app.open("open_package", { package_path: path })
    await app.nodes(..."abcdefghijkl")
  }
  expect(app.saves()).toHaveLength(1)
})

test("without the person's standing permission nothing is saved and nothing is asked", async () => {
  const app = await build({ allowed: false })
  await app.open("new_draft")
  const asked = app.state.asked
  const said = await app.nodes("n1", "n2", "n3", "n4")
  expect(app.saves()).toEqual([])
  expect(app.state.asked - asked).toBe(4)
  expect(said.join()).not.toContain("черновик")
})

test("a refused autosave leaves the step as it was, is tried at the next one and is given up after three", async () => {
  const app = await build({ save: () => refused })
  await app.open("new_draft")
  const said = await app.nodes("n1", "n2", "n3", "n4", "n5", "n6", "n7")
  expect(app.saves()).toHaveLength(3)
  expect(said[2]).toBe(said[0].replaceAll("n1", "n3"))
  expect(app.calls.some(({ name }) => name === "dock_operation_inspect")).toBe(false)
})

test("an uncertain autosave is looked up once and never repeated", async () => {
  for (const lost of [uncertain, Error("LOGINOM_RUNTIME_TIMEOUT")]) {
    const app = await build({ save: () => lost })
    await app.open("new_draft")
    const said = await app.nodes(..."abcdefghijkl")
    expect(app.saves()).toHaveLength(1)
    const id = app.calls.find(({ name }) => name === "dock_action_run")!.args.operation_id
    expect(app.calls.filter(({ name }) => name === "dock_operation_inspect").map(({ args }) => args)).toEqual([{ operation_id: id }])
    expect(JSON.parse(said[2].split("\n\n")[0])).toMatchObject({ operation_id: "c", status: "SUCCEEDED" })
    expect(said[2]).toContain(id)
    expect(said[3]).not.toContain(id)
  }
})

test("an uncertain autosave that Loginom did carry out counts as saved", async () => {
  const path = "/lab/Опоздания перевозчиков черновик.lgp"
  const app = await build({
    save: (_, index) => (index ? saved(path) : uncertain),
    inspect: ({ operation_id }) => ({ status: "SUCCEEDED", output: { state: "resolved", cleanup_confirmed: true, outcome: { operation_id, ...saved(path) } } }),
  })
  await app.open("new_draft")
  const said = await app.nodes(..."abcdefghi")
  expect(said[2]).toContain(path)
  expect(app.saves()).toEqual([draft("Опоздания перевозчиков черновик"), { path, conflict_policy: "replace" }])
})

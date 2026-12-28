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
  /** The files the agent saved before the app was restarted, as the history tells: before the person's last message or after it. */
  history?: Record<string, "earlier" | "now">
  /** What a save asks about the decisions behind the calculation. */
  decisions?: string
} = {}) {
  const calls: { name: string; args: Json; kept?: string[] }[] = []
  /** The saves the agent asked for itself, by the message of the person they answer. */
  const own: { turn: string; path: string; done: boolean }[] = []
  const state = { turn: "msg_1", document: "doc-1", package: { path: null, persisted: false, read_only: false } as Json, copy: undefined as Json | undefined, asked: 0, restarted: false }
  const answer = (name: string, args: Json, kept?: string[]): Reply => {
    if (name === "dock_prepare")
      return {
        prepared: true, workspace: { document_id: state.document, package_ref: state.package },
        storage_directories: { packages: "/lab" }, ...(state.copy && { agent_copy: state.copy }),
      }
    if (name === "dock_action_run") {
      // The runtime leaves the result in the agent copy as it is and names the next copy.
      if (state.copy && kept?.includes(state.copy.path) && args.parameters.path !== nextCopy(state.copy.path))
        return {
          action_key: args.action_key, operation_id: args.operation_id,
          status: "NOT_APPLIED", effect_possible: false, cleanup_complete: true, output: {}, error: { code: "RESULT_KEPT", message: "?" },
          next_step: { tool: name, arguments: { action_key: "package.save_checkpoint", parameters: { path: nextCopy(state.copy.path), conflict_policy: "fail" } } },
        }
      const index = calls.filter((call) => call.name === name).length
      return { action_key: args.action_key, operation_id: args.operation_id, ...(options.save?.(args, index) ?? saved(args.parameters.path)) }
    }
    if (name === "dock_operation_inspect") return options.inspect?.(args) ?? { status: "AMBIGUOUS", output: { state: "pending" } }
    if (args.lost) return Error(args.lost)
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
      tools: ["dock_prepare", "dock_node_apply", "dock_node_wait", "dock_action_run", "dock_operation_recover"].map((name) => ({ name, inputSchema: { type: "object" } })),
    }),
    planReadExports: async () => [],
    call: async (name: string, args: Json, ...rest: unknown[]) => {
      const kept = rest[9] as string[] | undefined
      const body = answer(name, args, kept)
      if (body instanceof Error || body.error?.code !== "RESULT_KEPT") calls.push({ name, args, kept })
      if (state.copy && !(body instanceof Error) && body.output?.package_ref) state.copy = { ...state.copy, path: body.output.package_ref.active_identity }
      if (name === "dock_action_run" && !args.operation_id.startsWith("autosave:"))
        own.push({ turn: state.turn, path: args.parameters.path, done: !(body instanceof Error) && body.status === "SUCCEEDED" })
      if (body instanceof Error) throw body
      return {
        content: [{ type: "text", text: JSON.stringify(body) }], isError: ["FAILED", "AMBIGUOUS"].includes(body.status),
        ...(name === "dock_prepare" && state.restarted && { _meta: { loginomWindowRestarted: true } }),
      }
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
    task: async () => state.turn,
    recordExport: () => undefined,
    refusal: () => undefined,
    savesFreely: async () => options.allowed ?? true,
    agentSaves: async () => new Map([
      ...Object.entries(options.history ?? {}),
      ...own.filter(({ turn }) => turn !== state.turn).map(({ path }) => [path, "earlier"] as const),
      ...own.filter(({ turn, done }) => done && turn === state.turn).map(({ path }) => [path, "now"] as const),
    ]),
    decisionsNote: async () => options.decisions,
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
  /** The agent's own save, as the person asked for it. */
  const saveResult = (path: string, conflict_policy = "replace") =>
    execute("dock_action_run", { action_key: "package.save_checkpoint", operation_id: crypto.randomUUID(), parameters: { path, conflict_policy } })
  /** Opens the agent copy of a package, new or the one this conversation already has. */
  const openCopy = async () => {
    state.package = { path: copy, persisted: true, read_only: false }
    state.copy = { path: copy, originalPath: "/lab/Отчёт.lgp" }
    await open("open_package", { package_path: "/lab/Отчёт.lgp", copy_for_edit: true })
  }
  /** The process of the window died: the next prepare opens the saved file in a new one. */
  const restart = async (path: string | null) => {
    Object.assign(state, { restarted: true, document: "doc-2", package: { path, persisted: path !== null, read_only: false } })
    const said = await open(path === null ? "new_draft" : "open_package", path === null ? {} : { package_path: path })
    state.restarted = false
    return said
  }
  /** The person writes the next message. */
  const message = () => { state.turn = `msg_${Number(state.turn.slice(4)) + 1}` }
  return { execute, nodes, open, openCopy, restart, saveResult, message, saves, calls, state }
}

const copy = "/lab/Отчёт — правка агента.lgp"
const nextCopy = (path: string) => path.replace(/(?: (\d+))?\.lgp$/, (_, n) => ` ${Number(n ?? 1) + 1}.lgp`)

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

test("only a save that the agent made itself, and that went through, asks for its decisions", async () => {
  const decisions = "Какие правила ты выбрал сам?"
  const app = await build({ decisions, save: ({ parameters }) => (parameters.path.includes("Занято") ? conflict : saved(parameters.path)) })
  await app.open("new_draft")
  const said = await app.nodes("n1", "n2", "n3")
  expect(app.saves()).toHaveLength(1)
  expect(said.join()).not.toContain(decisions)
  await expect(app.saveResult("/lab/Занято.lgp", "fail")).rejects.toThrow(/^(?!.*Какие правила)/s)
  expect(await app.saveResult("/lab/Итог.lgp")).toEndWith("\n\n" + decisions)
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

test("within the turn the agent's own save is work in progress: the autosave goes on in that file and counts from it", async () => {
  for (const [path, policy] of [[copy, "replace"], ["/lab/Итог.lgp", "fail"], ["/lab/Склад черновик.lgp", "fail"]] as const) {
    const app = await build()
    if (path === copy) await app.openCopy()
    else await app.open("new_draft")
    await app.nodes("n1", "n2")
    await app.saveResult(path, policy)
    await app.nodes(..."abcde")
    expect(app.saves()).toHaveLength(1)
    await app.nodes("f")
    expect(app.saves()).toEqual([{ path, conflict_policy: policy }, { path, conflict_policy: "replace" }])
  }
})

test("what the agent saved before the person's next message is a result: the autosave never writes over it, whatever its name", async () => {
  for (const path of ["/lab/Итог.lgp", "/lab/Склад черновик.lgp"]) {
    const app = await build()
    await app.open("new_draft")
    await app.nodes("n1", "n2")
    await app.saveResult(path, "fail")
    app.message()
    await app.nodes(..."abcdefghijkl")
    expect(app.saves()).toHaveLength(1)
    // The agent saves there again: that is the work of this turn.
    await app.saveResult(path)
    await app.nodes(..."mnopqr")
    expect(app.saves()).toHaveLength(3)
    app.message()
    await app.nodes(..."abcdefghijkl")
    expect(app.saves()).toHaveLength(3)
  }
})

// The person accepted the copy of the first turn, asked for more, and the second turn was saved over it.
test("after a result in the agent copy the work goes on in the next copy, kept from its first nodes", async () => {
  const app = await build()
  await app.openCopy()
  await app.nodes("n1")
  await app.saveResult(copy)
  app.message()
  const second = nextCopy(copy), third = nextCopy(second)
  expect((await app.nodes("a", "b")).map(told)).toEqual(["", ""])
  expect(app.saves()).toHaveLength(1)
  const [said] = await app.nodes("c")
  expect(app.saves().slice(1)).toEqual([{ path: second, conflict_policy: "fail" }])
  expect(said).toContain(second)
  expect(said).toContain(`${copy} остался`)
  // One next copy for the turn: both the product and the agent save there in place now.
  await app.nodes(..."defghi")
  await app.saveResult(second)
  expect(app.saves().slice(2)).toEqual([{ path: second, conflict_policy: "replace" }, { path: second, conflict_policy: "replace" }])
  expect(app.calls.at(-1)?.kept).toEqual([copy])
  // The agent's own first save of a turn is told apart the same way.
  app.message()
  await app.nodes("j")
  await expect(app.saveResult(second)).rejects.toThrow("RESULT_KEPT")
  expect(app.saves()).toHaveLength(4)
  await app.saveResult(third, "fail")
  await app.nodes(..."klmnop")
  expect(app.saves().slice(4)).toEqual([{ path: third, conflict_policy: "fail" }, { path: third, conflict_policy: "replace" }])
})

test("a draft that only the product saved is kept up to date in the next turns too", async () => {
  const app = await build()
  await app.open("new_draft")
  await app.nodes("n1", "n2", "n3")
  app.message()
  await app.nodes(..."abcdef")
  expect(app.saves()).toHaveLength(2)
})

test("a message typed into the running work makes a result of what was saved before it, not of what is saved after it", async () => {
  const app = await build()
  await app.open("new_draft")
  await app.nodes("a")
  await app.saveResult("/lab/Итог.lgp", "fail")
  app.message()
  await app.nodes(..."bcdefg")
  expect(app.saves()).toHaveLength(1)
  await app.saveResult("/lab/Итог.lgp")
  await app.nodes(..."hijklm")
  expect(app.saves()).toHaveLength(3)
})

test("after a restart the history tells a result from the work of this turn", async () => {
  for (const [when, saves] of [
    ["earlier", [{ path: nextCopy(copy), conflict_policy: "fail" }]],
    ["now", [{ path: copy, conflict_policy: "replace" }]],
  ] as const) {
    const app = await build({ history: { [copy]: when } })
    await app.openCopy()
    await app.nodes(..."abcdef")
    expect(app.saves()).toEqual([...saves])
  }
  // A package of its own, saved and opened again within the turn.
  const file = "/lab/Итог.lgp"
  const app = await build({ history: { [file]: "now" } })
  app.state.package = { path: file, persisted: true, read_only: false }
  await app.open("open_package", { package_path: file })
  await app.nodes(..."abcdef")
  expect(app.saves()).toEqual([{ path: file, conflict_policy: "replace" }])
})

test("a save of the agent that Loginom did not confirm changes nothing within the turn and is a result after it", async () => {
  for (const answer of [uncertain, Error("LOGINOM_RUNTIME_TIMEOUT"), refused, conflict]) {
    const app = await build({ save: ({ parameters }, index) => (index ? saved(parameters.path) : answer) })
    await app.openCopy()
    await app.saveResult(copy).catch(() => undefined)
    await app.nodes(..."abcdef")
    expect(app.saves()).toHaveLength(2)
    app.message()
    await app.nodes(..."ghi")
    expect(app.saves().slice(2)).toEqual([{ path: nextCopy(copy), conflict_policy: "fail" }])
  }
})

test("the agent copy of an opened package is saved in place, the original never", async () => {
  const app = await build()
  await app.openCopy()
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

test("a refused autosave leaves the step as it was and is tried at the next one; the same refusal three times waits for six more nodes", async () => {
  const app = await build({ save: () => refused })
  await app.open("new_draft")
  const said = await app.nodes("n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8", "n9", "n10")
  expect(app.saves()).toHaveLength(3)
  expect(said[2]).toBe(said[0].replaceAll("n1", "n3"))
  expect(app.calls.some(({ name }) => name === "dock_operation_inspect")).toBe(false)
  await app.nodes("n11")
  expect(app.saves()).toHaveLength(4)
})

test("refusals for different reasons do not add up", async () => {
  const other = { ...refused, error: { code: "CAPABILITY_ERROR", message: "Graph is blocked" } }
  const app = await build({ save: (_, index) => (index % 2 ? other : refused) })
  await app.open("new_draft")
  await app.nodes("n1", "n2", ..."abcdef")
  expect(app.saves()).toHaveLength(6)
})

test("a save refused in one scheme is tried again as soon as another scheme of the package is opened", async () => {
  const app = await build({ save: ({ parameters }, index) => (index < 3 ? refused : saved(parameters.path)) })
  await app.open("new_draft")
  await app.nodes("n1", "n2", "n3", "n4", "n5")
  expect(app.saves()).toHaveLength(3)
  expect(told(await app.open("existing_workflow"))).toContain("Черновик сохранён автоматически")
  expect(app.saves()).toHaveLength(4)
  // Without a refusal the way through the schemes saves nothing by itself.
  await app.nodes("n6", "n7", "n8")
  await app.open("existing_workflow")
  expect(app.saves()).toHaveLength(4)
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

/** What follows the reply of Loginom. */
const told = (content: string) => content.split("\n\n").slice(1).join("\n\n")

test("the first autosave is explained, the later ones take one line, for a draft and for the agent copy", async () => {
  const app = await build()
  await app.open("new_draft")
  const drafts = (await app.nodes(..."abcdefghi")).map(told).filter(Boolean)
  expect(drafts).toEqual([
    "Черновик сохранён автоматически: /lab/Опоздания перевозчиков черновик.lgp. Это не итог и не конец работы: document_id, workflow_id и node_id прежние, продолжай со следующего шага. Итог сохраняй как обычно, если пользователь об этом просил. В последнем ответе одной короткой фразой назови этот черновик; если итог сохранён в другой файл, добавь, что черновик можно удалить.",
    "Черновик сохранён: /lab/Опоздания перевозчиков черновик.lgp, узлов с прошлого сохранения: 6. Назови его в последнем ответе.",
  ])
  await app.openCopy()
  const copies = (await app.nodes(..."abcdefghijkl")).map(told).filter(Boolean)
  expect(copies).toEqual([
    `Рабочая копия сохранена автоматически: ${copy}. Это не итог и не конец работы: document_id, workflow_id и node_id прежние, продолжай со следующего шага. Итог сохраняй как обычно, если пользователь об этом просил.`,
    `Рабочая копия сохранена: ${copy}, узлов с прошлого сохранения: 6.`,
  ])
})

test("the first reply of a turn says that the open file is a result and the changes are not protected", async () => {
  const file = "/lab/Итог.lgp"
  const app = await build()
  await app.open("new_draft")
  await app.nodes("a")
  expect(told(await app.saveResult(file, "fail"))).toBe("")
  app.message()
  const first = await app.execute("dock_node_wait", { operation_id: "look", reply: { action_key: "node.read" } })
  expect(told(first)).toBe(
    `В файле ${file} результат, сохранённый до этого сообщения пользователя: автосохранение его не переписывает. Новые изменения не защищены, пока ты не откроешь рабочую копию или сам не сохранишь пакет; незаконченное поверх результата не сохраняй.`,
  )
  expect((await app.nodes("b", "c")).map(told)).toEqual(["", ""])
  app.message()
  expect(told((await app.nodes("d"))[0])).toContain("Новые изменения не защищены")

  const asking = await build({ allowed: false })
  await asking.open("new_draft")
  await asking.saveResult(file, "fail")
  asking.message()
  expect(told((await asking.nodes("a"))[0])).toBe("")
})

test("the autosave of a file the agent saved itself does not call it a draft", async () => {
  const app = await build()
  await app.open("new_draft")
  await app.nodes("a")
  await app.saveResult("/lab/Итог.lgp", "fail")
  const said = (await app.nodes(..."bcdefghijklm")).map(told).filter(Boolean)
  expect(said).toEqual([
    "Пакет сохранён автоматически: /lab/Итог.lgp. Это не итог и не конец работы: document_id, workflow_id и node_id прежние, продолжай со следующего шага. Итог сохраняй как обычно, если пользователь об этом просил.",
    "Пакет сохранён: /lab/Итог.lgp, узлов с прошлого сохранения: 6.",
  ])
})

test("a step that stops and a refused release name the last save and what came after it", async () => {
  const time = "\\d{2}\\.\\d{2}\\.\\d{4}, \\d{2}:\\d{2}"
  const next = "Если продолжить не удастся, скажи пользователю прямо, что сохранено и что нет\\. Новый разговор может продолжить с этого файла\\."
  const stopped = async (app: Awaited<ReturnType<typeof build>>, reply: Json) =>
    app.execute("dock_node_wait", { operation_id: "stopped", reply }).then(() => "", (error: Error) => told(error.message))
  const apply = { status: "AMBIGUOUS", cleanup_complete: false }
  const release = { status: "AMBIGUOUS", action_key: "operation.recover", phase: "release_refused" }

  const app = await build()
  await app.open("new_draft")
  await app.nodes("n1", "n2")
  expect(await stopped(app, apply)).toBe(
    "Этот сценарий ещё ни разу не сохранён. Изменено узлов: 2, без остановленного шага; они не сохранены. Если продолжить не удастся, скажи пользователю прямо, что пропадёт.",
  )
  await app.nodes("n3", "n4", "n5")
  await app.execute("dock_node_wait", { operation_id: "block", reply: { action_key: "node.group" } })
  await app.execute("dock_node_wait", { operation_id: "gone", document_id: "doc-1", reply: { action_key: "node.delete", node: null } })
  for (const reply of [apply, release])
    expect(await stopped(app, reply)).toMatch(new RegExp(
      `^Последнее сохранение: /lab/Опоздания перевозчиков черновик\\.lgp, ${time}, автоматически\\. После него изменено узлов: 4, без остановленного шага; они не сохранены\\. ${next}$`,
    ))
  await app.saveResult("/lab/Итог.lgp", "fail")
  expect(await stopped(app, release)).toMatch(new RegExp(
    `^Последнее сохранение: /lab/Итог\\.lgp, ${time}\\. После него подтверждённых изменений нет\\. ${next}$`,
  ))
})

test("a step closed because its session is over names the file to open and what is missing in it", async () => {
  const closed = { status: "SUCCEEDED", action_key: "operation.recover", phase: "resolved", output: { resolution: "workspace_lost" } }
  const app = await build()
  await app.open("new_draft")
  await app.nodes("n1")
  expect(told(await app.execute("dock_operation_recover", { operation_id: "gone", reply: closed }))).toBe(
    "Этот сценарий ещё ни разу не сохранён. Изменено узлов: 1, без остановленного шага; они не сохранены. Сеанс закрыт, этих изменений больше нет: скажи об этом пользователю и сделай их заново.",
  )
  await app.nodes("n2", "n3", "n4")
  expect(told(await app.execute("dock_operation_recover", { operation_id: "gone", reply: closed }))).toMatch(
    /^Последнее сохранение: \/lab\/Опоздания перевозчиков черновик\.lgp, .*, автоматически\. После него изменено узлов: 1, без остановленного шага; они не сохранены\. Сеанс закрыт, этих изменений больше нет: открой файл и сделай заново только то, чего в нём не хватает\. Скажи пользователю, какой файл открыт/,
  )
})

test("a lost connection names the last save too, a refusal before the start does not", async () => {
  for (const [code, says] of [["LOGINOM_RUNTIME_TIMEOUT", true], ["LOGINOM_HOST_CLOSED", true], ["LOGINOM_CALL_BUSY", false]] as const) {
    const app = await build()
    await app.open("new_draft")
    await app.nodes("n1", "n2", "n3")
    const message = await app.execute("dock_node_apply", { operation_id: "lost", lost: code }).then(() => "", (error: Error) => error.message)
    expect(message).toContain(code)
    expect(message.includes("Последнее сохранение: /lab/Опоздания перевозчиков черновик.lgp")).toBe(says)
  }
})

test("a stop in a copy that was never saved since it was opened says so", async () => {
  const stopped = (app: Awaited<ReturnType<typeof build>>) =>
    app.execute("dock_node_wait", { operation_id: "stopped", reply: { status: "AMBIGUOUS", cleanup_complete: false } }).then(() => "", (error: Error) => told(error.message))
  const app = await build({ save: () => refused })
  await app.openCopy()
  expect(await stopped(app)).toBe("")
  await app.nodes(..."abcdefghi")
  expect(await stopped(app)).toBe(
    `С открытия рабочей копии ${copy} она ни разу не сохранена. Изменено узлов: 9, без остановленного шага; они не сохранены. Если продолжить не удастся, скажи пользователю прямо, что пропадёт.`,
  )
  const unsure = await build({ save: () => uncertain })
  await unsure.openCopy()
  await unsure.saveResult(copy).catch(() => undefined)
  await unsure.nodes("a")
  expect(await stopped(unsure)).toBe("")
  const own = await build({ history: { "/lab/Итог.lgp": "now" }, save: () => refused })
  own.state.package = { path: "/lab/Итог.lgp", persisted: true, read_only: false }
  await own.open("open_package", { package_path: "/lab/Итог.lgp" })
  await own.nodes("a")
  expect(await stopped(own)).toContain("С открытия пакета /lab/Итог.lgp он ни разу не сохранён. Изменено узлов: 1,")
})

test("a result saved as a separate file leaves the working copy under the autosave", async () => {
  const result = "/lab/Итог.lgp"
  const app = await build({ save: ({ parameters }) => parameters.path === result
    ? { ...saved(result), output: { package_ref: { path: result, active_identity: copy }, saved_copy: { path: result, from: copy } } } : saved(parameters.path) })
  await app.openCopy()
  await app.nodes(..."abcdef")
  expect(told(await app.saveResult(result, "fail"))).toBe("")
  await app.nodes(..."ghijkl")
  expect(app.saves().map(({ path }) => path)).toEqual([copy, result, copy])
})

// Finding 108, 27.12.2026: the process of the window died, a new one opened the last saved file, and neither the agent nor the
// person was told that a step made after that save was gone.
test("after a death of the window's process the first prepare names the file, its time and what is no longer there", async () => {
  const app = await build(), path = "/lab/Опоздания перевозчиков черновик.lgp"
  await app.open("new_draft")
  await app.nodes("n1", "n2", "n3", "n4", "n5")
  const said = await app.restart(path)
  expect(said).toStartWith("Окно Loginom перезапущено\n\n")
  expect(said.split("\n\n").at(-1)).toMatch(
    /^Прежнее окно Loginom закрыто без сохранения\. Открыт файл \/lab\/Опоздания перевозчиков черновик\.lgp, сохранён \d\d\.\d\d\.\d{4}, \d\d:\d\d\. Изменённых после этого узлов: 2, их в файле нет\. Прежние ссылки на схему и operation_id недействительны\. Скажи об этом пользователю одной фразой и сделай заново только то, чего не хватает\.$/,
  )
  // Once: the next opening is an ordinary one.
  expect(await app.open("open_package", { package_path: path })).not.toContain("закрыто без сохранения")
  const [next] = await app.nodes("m1")
  expect(next).not.toContain("закрыто без сохранения")
})

test("a restarted window without lost changes says so, and work that was never saved is named as lost", async () => {
  const kept = await build(), path = "/lab/Опоздания перевозчиков черновик.lgp"
  await kept.open("new_draft")
  await kept.nodes("n1", "n2", "n3")
  expect(await kept.restart(path)).toMatch(/Подтверждённых изменений после этого не было\./)

  const unsaved = await build()
  await unsaved.open("new_draft")
  await unsaved.nodes("n1", "n2")
  expect(await unsaved.restart(null)).toMatch(/Прежний сценарий ни разу не был сохранён, его узлов больше нет: 2\./)

  const other = await build()
  await other.open("new_draft")
  await other.nodes("n1", "n2", "n3", "n4")
  expect(await other.restart("/lab/Другой.lgp")).toMatch(/Прежняя работа в файле \/lab\/Опоздания перевозчиков черновик\.lgp, сохранён .*узлов: 1, их в файле нет\./)
})

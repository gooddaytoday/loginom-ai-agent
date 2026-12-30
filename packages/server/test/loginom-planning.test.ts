import fs from "node:fs/promises"
import path from "node:path"
import { describe, expect } from "bun:test"
import { Agent } from "@opencode/core/agent"
import { llmClient } from "@opencode/core/effect/app-node-platform"
import { SdkPlugins } from "@opencode/core/plugin/sdk"
import { Session } from "@opencode/core/session"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { define } from "@opencode/plugin/effect/plugin"
import { Location } from "@opencode/schema/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { Global } from "@opencode/util/global"
import { Context, Effect, Layer, Schema } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { LanguageModel, LLMClient, LLMEvent, type LLMRequest } from "../../ai/src/effect"
import { OpenAIChat } from "../../ai/src/protocols/openai-chat"
import { TestLLM } from "../../ai/src/testing"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { ServiceHost } from "../../loginom-agent/src/host"
import { resourceInventory } from "../../loginom-runtime/src/resource-inventory.mjs"
import { createEmbeddedRoutes } from "../src/routes"
import { scriptedHost } from "./fixture/loginom-dock-host"

// Planning (the `plan` agent) in the product: the real tool registry with a scripted Loginom Host and a scripted model.
// Every session here allows everything, as a person who opened all of «Разрешения», so only planning itself can refuse.
// A user message carries its script as `SCRIPT<json>SCRIPT`: one entry per model step.

type Step = { tool: string; input?: unknown } | { text: string }
const script = (...steps: Step[]) => `SCRIPT<${JSON.stringify(steps)}>SCRIPT`
const timeout = 30_000
const refused = "Идёт планирование: пакет не меняется"

// The Dock operations of the runtime's catalog, by what they do to Loginom.
const dockReads = [
  "dock_action_describe",
  "dock_workspace_observe",
  "dock_operation_inspect",
  "dock_node_status",
  "dock_node_wait",
  "dock_storage_list",
  "dock_artifact_delivery_status",
  "dock_diagnostics",
]
const dockChanges = [
  "dock_node_apply",
  "dock_node_resume",
  "dock_node_cancel",
  "dock_node_stop",
  "dock_node_delete",
  "dock_node_group",
  "dock_node_ungroup",
  "dock_action_run",
  "dock_operation_recover",
  "dock_clipboard_transfer",
  "dock_artifact_deliver",
  "dock_artifact_delivery_cancel",
  "dock_artifact_delivery_resume",
  "dock_storage_download_start",
  "dock_browser_recovery",
]
const catalog = [...dockReads, ...dockChanges, "dock_prepare", "dock_node_read", "find"].map((name) => ({
  name,
  description: `${name} tool`,
  inputSchema: { type: "object", properties: {} },
}))

// The same table as sales.csv, on the sheet Sales.
const workbook =
  "UEsDBBQACAgIAAE0mV0AAAAAAAAAAAAAAAALAAAAX3JlbHMvLnJlbHOzCUrNSSzJzM8rzsgsKLazQeYqeKbYKpUrKYRUFqTaKlXo56elZSanuuQn" +
  "l+am5pUoKYQkFqWnltgqVeTol+cXZSfl52frVeTmKOnb2eijGgsAEyYgRFIAAABmAAAAUEsDBBQACAgIAAE0mV0AAAAAAAAAAAAAAAAaAAAAeGwv" +
  "X3JlbHMvd29ya2Jvb2sueG1sLnJlbHOzCUrNSSzJzM8rzsgsKLazQeYqeKbYKiUqKYRUFqTaKlXol+cXZRdnpKaWKCmEJBalp5bYKsGFivUT9Spy" +
  "c5T07Wz0UY0EAIjhm/NHAAAAYgAAAFBLAwQUAAgICAABNJldAAAAAAAAAAAAAAAADwAAAHhsL3dvcmtib29rLnhtbLMpzy/KTsrPz1aoyM3JK7Yq" +
  "slWqULKzKc5ITS0phtIKeYm5qbZKwYk5qcVKCkVWmSm2SolK+nY2+jBl+jBT7ABufjJ5QAAAAFAAAABQSwMEFAAICAgAATSZXQAAAAAAAAAAAAAA" +
  "ABMAAAB4bC93b3Jrc2hlZXRzL2EueG1sdZBLCsMwDESvEnwB1c5WEaR03UVzghBMY9pa4Cj29YtLcT/YKw2C9wYGE4fbtlorhK9zmmUmDJy6MCit" +
  "CJccRq06GZTzd+ftJEERuo1Q6GKvjj2CEEL+wPImji1ifPDu5ZeAwKmUmlJqGoozB1lrnRmNpA8IsSLui7hviCfe6+KMRjL/YviaDD5LPgHiVAl8" +
  "jAAAAFUBAABQSwECAAMUAAgICAABNJldEyYgRFIAAABmAAAACwAAAAAAAAAAAAAApAEAAAAAX3JlbHMvLnJlbHNQSwECAAMUAAgICAABNJldiOGb" +
  "80cAAABiAAAAGgAAAAAAAAAAAAAApAGHAAAAeGwvX3JlbHMvd29ya2Jvb2sueG1sLnJlbHNQSwECAAMUAAgICAABNJldbn4yeUAAAABQAAAADwAA" +
  "AAAAAAAAAAAApAESAQAAeGwvd29ya2Jvb2sueG1sUEsBAgADFAAICAgAATSZXeJUCXyMAAAAVQEAABMAAAAAAAAAAAAAAKQBiwEAAHhsL3dvcmtz" +
  "aGVldHMvYS54bWxQSwUGAAAAAAQABAD/AAAAVAIAAAAA"

const start = (listed: () => typeof catalog) => Effect.gen(function* () {
  const dir = (yield* tmpdirScoped("loginom-planning-")).path
  const global = path.join(dir, "global")
  const resources = path.join(dir, "resources")
  const project = path.join(dir, "project")
  const location = Location.Ref.make({ directory: AbsolutePath.make(project) })
  yield* Effect.promise(async () => {
    await fs.mkdir(project, { recursive: true })
    await fs.writeFile(path.join(project, "sales.csv"), "Region,Amount\nNorth,10\nSouth,20\n")
    await fs.writeFile(path.join(project, "sales.xlsx"), Buffer.from(workbook, "base64"))
    for (const name of ["loginom-automation", "loginom-dashboard", "package-review", "workflow-refactor"]) {
      await fs.mkdir(path.join(resources, "skills", name), { recursive: true })
      await fs.writeFile(
        path.join(resources, "skills", name, "SKILL.md"),
        `---\nname: ${name}\ndescription: Bundled ${name}.\n---\n\nBUNDLED ${name}\n`,
      )
    }
    const files = await resourceInventory(resources)
    await Bun.write(path.join(resources, "resource-manifest.json"), JSON.stringify({ protocol: 1, files }))
  })
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const previous = process.env.LOGINOM_AI_AGENT_RESOURCES
      process.env.LOGINOM_AI_AGENT_RESOURCES = resources
      return previous
    }),
    (previous) =>
      Effect.sync(() => {
        if (previous === undefined) delete process.env.LOGINOM_AI_AGENT_RESOURCES
        else process.env.LOGINOM_AI_AGENT_RESOURCES = previous
      }),
  )
  const host = scriptedHost({
    prepared: true,
    catalog: listed,
    artifactUploadTarget: { name: "sales.csv", destination: "/user/sales.csv" },
  })
  yield* Effect.acquireRelease(
    Effect.promise(() => ServiceHost.start({ data: path.join(dir, "data"), connect: host.connect })),
    () => Effect.promise(() => ServiceHost.close()),
  )
  const llm = yield* TestLLM.Test.pipe(Effect.provide(TestLLM.testLayer()))
  yield* llm.serve(respond)
  const model = SessionRunnerModel.resolved(
    LanguageModel.make({ id: "loginom-planning-model", provider: "test", route: OpenAIChat.route }),
    {
      capabilities: { tools: true, input: ["text"], output: ["text"] },
      cost: [],
      limit: { context: 200_000, output: 8_192 },
    },
  )
  const context = yield* Layer.build(
    createEmbeddedRoutes(
      {
        app: { channel: "dev", version: "test" },
        database: { path: ":memory:" },
        config: { project: false, claude: false },
        models: { fetch: false, snapshot: false },
        fs: { filewatcher: false, fff: false },
      },
      [
        Global.node.replace(
          Global.layerWith(
            Object.fromEntries(
              ["home", "config", "data", "cache", "state", "tmp", "bin", "log", "repos"].map((name) => [
                name,
                path.join(global, name),
              ]),
            ) as Parameters<typeof Global.layerWith>[0],
          ),
        ),
        llmClient.replace(Layer.succeed(LLMClient.Service, llm)),
        SessionRunnerModel.node.replace(
          Layer.succeed(SessionRunnerModel.Service, { resolve: () => Effect.succeed(model) }),
        ),
      ],
    ).pipe(Layer.provide(HttpServer.layerServices)),
  )
  yield* until(() => Effect.succeed(ServiceHost.connected() || undefined))
  const probes: string[] = []
  yield* Context.get(context, SdkPlugins.Service).register(
    define({
      id: "test.loginom-planning",
      effect: Effect.fnUntraced(function* (ctx) {
        yield* ctx.tool.transform((editor) =>
          editor.add({
            name: "future_tool",
            description: "A tool the product does not know",
            input: Schema.Struct({}),
            output: Schema.String,
            options: { codemode: false },
            execute: (_input, call) =>
              Effect.sync(() => probes.push(call.sessionID)).pipe(Effect.as({ output: "ran", content: "ran" })),
          }),
        )
      }),
    }),
  )
  const sessions = Context.get(context, Session.Service)
  const handler = Context.get(context, HttpRouter.HttpRouter).asHttpEffect().pipe(HttpEffect.toWebHandlerWith(context))
  // The person says yes to every question, a terminal command's included: it asks whatever the rules allow.
  const at = `location[directory]=${encodeURIComponent(project)}`
  const call = (route: string, body?: unknown) =>
    Effect.promise(async () => {
      const response = await handler(
        new Request(`http://opencode.local${route}?${at}`, {
          method: body === undefined ? "GET" : "POST",
          headers: { "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      )
      const text = await response.text()
      return { status: response.status, body: text ? JSON.parse(text) : undefined }
    })
  yield* sessions.list().pipe(
    Effect.flatMap(({ data }) =>
      Effect.forEach(data, (session) =>
        call(`/api/session/${session.id}/permission`).pipe(
          Effect.flatMap(({ body }) =>
            Effect.forEach((body?.data ?? []) as { id: string }[], ({ id }) =>
              call(`/api/session/${session.id}/permission/${id}/reply`, { decision: "once" }),
            ),
          ),
        ),
      ),
    ),
    Effect.ignore,
    Effect.andThen(Effect.sleep("50 millis")),
    Effect.forever,
    Effect.forkScoped,
  )
  const create = (agent: string) =>
    sessions.create({ title: agent, agent: Agent.ID.make(agent), model: model.ref, location }).pipe(
      Effect.tap((session) =>
        sessions.setPermissions({
          sessionID: session.id,
          permissions: [{ action: "*", resource: "*", effect: "allow" }],
        }),
      ),
      Effect.map((session) => session.id),
    )
  const prompt = (sessionID: Session.ID, text: string) =>
    sessions.prompt({ sessionID, text }).pipe(Effect.andThen(sessions.wait(sessionID)))
  // The wizard's RPC grants one prompt the automation profile, as an activated skill does.
  const work = (sessionID: Session.ID, text: string) =>
    until(() =>
      call("/api/rpc/loginom.runner/start", { input: { sessionID, profile: "loginom-automation", text } }).pipe(
        Effect.map((response) => (response.status === 200 ? true : undefined)),
      ),
    ).pipe(Effect.andThen(sessions.wait(sessionID)))
  const requests = (sessionID: Session.ID) =>
    llm
      .requests()
      .pipe(
        Effect.map((all) =>
          all.filter(
            (request) => request.headers?.["x-opencode-session-id"] === sessionID && request.tools.length > 0,
          ),
        ),
      )
  const calls = (sessionID: Session.ID) =>
    sessions
      .messages({ sessionID })
      .pipe(
        Effect.map((messages) =>
          messages
            .toSorted((a, b) => a.id.localeCompare(b.id))
            .flatMap((message) =>
              message.type === "assistant"
                ? message.content.flatMap((part) => (part.type === "tool" ? [part] : []))
                : [],
            ),
        ),
      )
  // The Loginom operations that reached the Host.
  const reached = () =>
    host.log
      .filter((request) => ["call", "admit", "packageUploadTarget"].includes(request.method))
      .map((request) => (request.method === "call" ? String(request.input.name) : request.method))
  return { dir, project, sessions, create, prompt, work, requests, calls, reached, probes, host }
})
const boot = start(() => catalog)

describe("planning changes nothing", () => {
  it.live(
    "in Loginom, whatever the person allowed",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const session = yield* app.create("plan")
        const attempts: { tool: string; input?: unknown }[] = [
          ...dockChanges.map((name) => ({
            tool: `loginom_${name}`,
            input: { operation_id: `op-${name}`, artifact_id: "artifact-1", upload_grant_id: "grant-1" },
          })),
          { tool: "loginom_dock_prepare", input: { intent: "new_draft" } },
          { tool: "loginom_dock_prepare", input: { intent: "open_package", package_path: "/user/a.lgp" } },
          { tool: "loginom_dock_prepare", input: { intent: "existing_workflow", graph_navigation: { direction: "leave" } } },
          { tool: "loginom_dock_node_read", input: { operation_id: "op-read", execution: "execute" } },
          { tool: "loginom_file_admit", input: { path: "sales.csv" } },
        ]
        yield* app.work(session, script(...attempts, { text: "end" }))
        const calls = yield* app.calls(session)
        expect(calls.map((call) => call.name)).toEqual(attempts.map((attempt) => attempt.tool))
        expect(app.reached()).toEqual([])
        for (const call of calls)
          expect(call.state).toMatchObject({ status: "error", error: { message: expect.stringContaining(refused) } })
      }),
    timeout,
  )

  it.live(
    "on this computer, outside it, through a helper or a tool nobody has listed",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const session = yield* app.create("plan")
        const target = path.join(app.project, "report.md")
        const planFile = path.join(app.dir, "global", "home", ".loginom-ai-agent", "plan", "plan.md")
        yield* app.prompt(
          session,
          script(
            { tool: "write", input: { path: target, content: "x" } },
            { tool: "write", input: { path: planFile, content: "x" } },
            { tool: "edit", input: { path: path.join(app.project, "sales.csv"), oldString: "10", newString: "11" } },
            { tool: "shell", input: { command: `echo x > ${target}`, description: "write" } },
            { tool: "execute", input: { code: "return 1" } },
            { tool: "future_tool" },
            { tool: "subagent", input: { agent: "general", description: "help", prompt: script(
              { tool: "write", input: { path: target, content: "x" } },
              { tool: "future_tool" },
              { text: "helper done" },
            ) } },
            { text: "end" },
          ),
        )
        const calls = yield* app.calls(session)
        const helper = yield* until(() =>
          app.sessions.list({ parentID: session }).pipe(Effect.map((page) => page.data[0]?.id)),
        )
        yield* app.sessions.wait(helper)
        const helped = yield* until(() =>
          app.calls(helper).pipe(Effect.map((all) => (all.length === 2 ? all : undefined))),
        )
        expect(app.probes).toEqual([])
        expect((yield* Effect.promise(() => fs.readdir(app.project))).toSorted()).toEqual(["sales.csv", "sales.xlsx"])
        expect(yield* Effect.promise(() => fs.readFile(path.join(app.project, "sales.csv"), "utf8"))).toContain("North,10")
        expect(yield* Effect.promise(() => Bun.file(planFile).exists())).toBe(false)
        for (const call of [...calls.filter((call) => call.name !== "subagent"), ...helped])
          expect(call.state).toMatchObject({ status: "error", error: { message: expect.stringContaining(refused) } })
      }),
    timeout,
  )
})

it.live(
  "a new task reads a data file before any package is open, planned or built at once",
  () =>
    Effect.gen(function* () {
      // Until a package is prepared the Host lists no Dock actions, and planning may not prepare one.
      const app = yield* start(() => catalog.filter((tool) => ["dock_prepare", "find"].includes(tool.name)))
      const session = yield* app.create("plan")
      const files = ["sales.csv", "sales.xlsx"]
      const profiled = files.map((path) => ({ tool: "loginom_file_profile", input: { path } }))
      yield* app.work(session, script(...profiled, { text: "end" }))
      const [first] = yield* app.requests(session)
      const offered = first.tools.map((tool) => tool.name)
      expect(offered).toEqual(expect.arrayContaining(["loginom_file_profile", "loginom_file_scan"]))
      expect(offered).not.toContain("loginom_file_admit")
      const calls = yield* app.calls(session)
      expect(calls).toHaveLength(files.length)
      for (const call of calls) {
        expect(call.state).toMatchObject({ status: "completed" })
        expect(JSON.stringify(call.state)).toContain("Region")
      }

      // So does a build. Without them the model opened the terminal (live 26.12).
      const build = yield* app.create("build")
      yield* app.work(build, script(profiled[0], { text: "end" }))
      const tools = (yield* app.requests(build))[0].tools.map((tool) => tool.name)
      expect(tools).toEqual(expect.arrayContaining(["loginom_file_profile", "loginom_file_scan"]))
      expect(tools).not.toContain("loginom_file_admit")
      expect((yield* app.calls(build)).at(-1)?.state).toMatchObject({ status: "completed" })
    }),
  timeout,
)

it.live(
  "planning reads data, the package, node descriptions and help",
  () =>
    Effect.gen(function* () {
      const app = yield* boot
      const session = yield* app.create("plan")
      const reads: { tool: string; input?: unknown }[] = [
        ...dockReads.map((name) => ({ tool: `loginom_${name}`, input: {} })),
        { tool: "loginom_dock_node_read", input: { operation_id: "op-1", source_operation_id: "op-0" } },
        { tool: "loginom_dock_prepare", input: { intent: "existing_workflow" } },
        { tool: "loginom_find", input: {} },
      ]
      yield* app.work(
        session,
        script(
          ...reads,
          { tool: "loginom_file_profile", input: { path: "sales.csv" } },
          { tool: "read", input: { path: path.join(app.project, "sales.csv") } },
          { tool: "todowrite", input: { todos: [{ content: "Импорт", status: "pending" }] } },
          { text: "end" },
        ),
      )
      expect(app.reached()).toEqual(reads.map(({ tool }) => tool.slice("loginom_".length)))
      expect((yield* app.calls(session)).filter((call) => call.state.status !== "completed")).toEqual([])
      const [first] = yield* app.requests(session)
      const offered = first.tools.map((tool) => tool.name)
      expect(offered).toEqual(expect.arrayContaining(["question", "todowrite", "skill", "loginom_package_inspect", "loginom_package_find"]))
      expect(offered.filter((name) => ["write", "edit", "shell", "execute", "future_tool"].includes(name))).toEqual([])
      expect(offered.filter((name) => dockChanges.includes(name.slice("loginom_".length)))).toEqual([])
    }),
  timeout,
)

const steps = ["Загрузить продажи.", "Отобрать строки."]
const plan = `## План: продажи\n\n### На входе\n- sales.csv, 2 строки.\n\n### Шаги сценария\n1. ${steps[0]}\n2. ${steps[1]}`

it.live(
  "planning is told how to plan Loginom work, and the work follows once it ends",
  () =>
    Effect.gen(function* () {
      const app = yield* boot
      const session = yield* app.create("plan")
      yield* app.prompt(session, script({ text: plan }))
      const [first] = yield* app.requests(session)
      expect(said(first)).toContain("Идёт планирование. Итог этого режима — план работы")
      expect(said(first)).not.toContain("Plan mode")

      yield* app.sessions.switchAgent({ sessionID: session, agent: Agent.ID.make("build") })
      yield* app.work(session, script({ tool: "loginom_dock_node_apply", input: { operation_id: "op-1" } }, { text: "built" }))
      const last = (yield* app.requests(session)).at(-1)!
      expect(said(last)).toContain("Планирование закончено, его ограничения сняты")
      expect(said(last)).not.toContain("Plan mode")
      expect(last.messages.some((message) => message.role === "assistant" && text(message) === plan)).toBe(true)
      expect(app.reached()).toEqual(["dock_node_apply"])
    }),
  timeout,
)

it.live(
  "a plan made in a package review is carried out without the review's limits",
  () =>
    Effect.gen(function* () {
      const app = yield* boot
      const session = yield* app.create("build")
      yield* app.prompt(session, script({ tool: "skill", input: { id: "package-review" } }, { text: "Две ошибки." }))
      yield* app.sessions.switchAgent({ sessionID: session, agent: Agent.ID.make("plan") })
      yield* app.prompt(session, script({ text: plan }))
      yield* app.prompt(session, script({ text: plan }))
      // A correction of the plan still reads the package.
      expect((yield* app.requests(session)).at(-1)!.tools.map((tool) => tool.name)).toContain("loginom_package_inspect")

      yield* app.sessions.switchAgent({ sessionID: session, agent: Agent.ID.make("build") })
      const report = path.join(app.project, "report.md")
      yield* app.prompt(
        session,
        script(
          { tool: "write", input: { path: report, content: "Разбор" } },
          { tool: "skill", input: { id: "loginom-automation" } },
          { tool: "loginom_dock_node_apply", input: { operation_id: "op-1" } },
          { text: "built" },
        ),
      )
      expect(yield* Effect.promise(() => Bun.file(report).exists())).toBe(true)
      expect(app.reached()).toEqual(["dock_node_apply"])
    }),
  timeout,
)

it.live(
  "the agreed plan outlives a compaction until it is carried out",
  () =>
    Effect.gen(function* () {
      const app = yield* boot
      const session = yield* app.create("plan")
      yield* app.prompt(session, script({ text: plan }))
      const system = () =>
        app.requests(session).pipe(Effect.map((all) => all.at(-1)!.system.map((part) => part.text).join("\n")))
      expect(yield* system()).not.toContain(plan)
      yield* app.sessions.switchAgent({ sessionID: session, agent: Agent.ID.make("build") })
      yield* app.sessions.compact({ sessionID: session })
      yield* app.sessions.wait(session)

      const done = steps.map((content) => ({ content, status: "completed" }))
      yield* app.prompt(session, script({ tool: "todowrite", input: { todos: done } }, { text: "built" }))
      const [before, after] = (yield* app.requests(session)).slice(-2)
      expect(before.messages.some((message) => text(message).includes(plan))).toBe(false)
      expect(before.system.map((part) => part.text).join("\n")).toContain(plan)
      expect(after.system.map((part) => part.text).join("\n")).not.toContain(plan)
    }),
  timeout,
)

it.live(
  "a plan the person took back, or that a fork begins before, is not given to the model",
  () =>
    Effect.gen(function* () {
      const app = yield* boot
      const session = yield* app.create("plan")
      yield* app.prompt(session, script({ text: "Читаю." }))
      yield* app.prompt(session, script({ text: plan }))
      yield* app.prompt(session, script({ text: "Жду решения." }))
      const asked = (yield* app.sessions.messages({ sessionID: session })).find(
        (message) => message.type === "user" && message.text.includes("План:"),
      )!
      const given = (sessionID: Session.ID) =>
        app
          .prompt(sessionID, script({ text: "Хорошо." }))
          .pipe(
            Effect.andThen(app.requests(sessionID)),
            Effect.map((all) => all.at(-1)!.system.map((part) => part.text).join("\n").includes(plan)),
          )
      const fork = yield* app.sessions.fork({ sessionID: session, before: asked.id })
      expect(yield* given(fork.id)).toBe(false)
      yield* app.sessions.revert.stage({ sessionID: session, messageID: asked.id })
      expect(yield* given(session)).toBe(false)
    }),
  timeout,
)

// Every text the model reads from the user's side, the reminders included.
function said(request: LLMRequest) {
  return request.messages.flatMap((message) => (message.role === "user" ? [text(message)] : [])).join("\n")
}

function respond(request: LLMRequest) {
  if (request.messages.some((message) => text(message).includes("Do not continue the task or call tools.")))
    return TestLLM.text("## Objective\n- Summary without the plan.", "text_summary")
  const user = request.messages.findLastIndex((message) => message.role === "user" && text(message).includes("SCRIPT<"))
  if (user < 0 || request.tools.length === 0) return TestLLM.text("ok", "text_ok")
  const body = text(request.messages[user])
  const steps: Step[] = JSON.parse(body.slice(body.indexOf("SCRIPT<") + 7, body.lastIndexOf(">SCRIPT")))
  const step = steps[request.messages.slice(user + 1).filter((message) => message.role === "assistant").length]
  if (!step) return TestLLM.text("done", "text_done")
  if ("text" in step) return TestLLM.text(step.text, `text_${crypto.randomUUID()}`)
  return TestLLM.toolCalls(
    LLMEvent.toolCall({ id: `call_${crypto.randomUUID()}`, name: step.tool, input: step.input ?? {} }),
  )
}

function text(message: LLMRequest["messages"][number]) {
  return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")
}

function until<A, E, R>(read: () => Effect.Effect<A | undefined, E, R>, timeout = 20_000) {
  const deadline = Date.now() + timeout
  const loop: Effect.Effect<A, E | Error, R> = Effect.suspend(read).pipe(
    Effect.flatMap((value) => {
      if (value !== undefined) return Effect.succeed(value)
      if (Date.now() >= deadline) return Effect.fail(new Error("Timed out waiting for condition"))
      return Effect.sleep("50 millis").pipe(Effect.andThen(Effect.suspend(() => loop)))
    }),
  )
  return loop
}

const todos = (...statuses: string[]) => ({
  tool: "todowrite",
  input: { todos: statuses.map((status, index) => ({ content: `Шаг ${index + 1}`, status })) },
})
const apply = (id: string) => ({ tool: "loginom_dock_node_apply", input: { operation_id: id } })
const reminders = (messages: readonly { type: string; text?: string }[]) =>
  messages.filter((message) => message.type === "synthetic" && /Работа не закончена|Ты отменил шаги/.test(message.text ?? ""))

describe("a build that ends before its own to-do list does", () => {
  for (const [name, steps, wanted] of [
    ["goes on to the end", [todos("in_progress", "pending"), apply("a"), { text: "Сохранил черновик." }, apply("b"),
      todos("completed", "completed"), { text: "Готово." }], { calls: 2, reminders: 1 }],
    ["ends when it was sent back and did nothing more", [todos("in_progress", "pending"), apply("a"),
      { text: "Сохранил черновик." }, { text: "Дальше не могу." }, apply("never")], { calls: 1, reminders: 1 }],
    ["may ask the person", [todos("in_progress"), apply("a"), { text: "Какой порог взять?" }, apply("never")],
      { calls: 1, reminders: 0 }],
    ["may leave a step it called off, once asked about it", [apply("a"), todos("completed", "cancelled"), { text: "Готово." },
      { text: "Шаг невозможен." }, apply("never")], { calls: 1, reminders: 1 }],
    ["takes up a step it called off for want of a check", [apply("a"), todos("completed", "cancelled"), { text: "Готово." },
      todos("completed", "in_progress"), apply("b"), todos("completed", "completed"), { text: "Проверил." }],
      { calls: 2, reminders: 1 }],
    ["is not a build when nothing was changed", [todos("in_progress"), { tool: "loginom_dock_workspace_observe", input: {} },
      { text: "Вот что в схеме." }, apply("never")], { calls: 0, reminders: 0 }],
  ] as [string, Step[], { calls: number; reminders: number }][])
    it.live(
      name,
      () =>
        Effect.gen(function* () {
          const app = yield* boot
          const session = yield* app.create("build")
          yield* app.work(session, script(...steps))
          expect(app.reached().filter((call) => call === "dock_node_apply")).toHaveLength(wanted.calls)
          expect(reminders(yield* app.sessions.messages({ sessionID: session }))).toHaveLength(wanted.reminders)
        }),
      timeout,
    )
})

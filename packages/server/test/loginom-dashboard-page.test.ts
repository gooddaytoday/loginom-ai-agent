import fs from "node:fs/promises"
import path from "node:path"
import { describe, expect } from "bun:test"
import { Agent } from "@opencode/core/agent"
import { Config } from "@opencode/core/config"
import { llmClient } from "@opencode/core/effect/app-node-platform"
import { Session } from "@opencode/core/session"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import type { Permission } from "@opencode/schema/permission"
import { Location } from "@opencode/schema/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { Global } from "@opencode/util/global"
import { Context, Effect, Layer } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { LanguageModel, LLMClient, LLMEvent, type LLMRequest } from "../../ai/src/effect"
import { OpenAIChat } from "../../ai/src/protocols/openai-chat"
import { TestLLM } from "../../ai/src/testing"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { readDashboardPage } from "../../loginom-agent/src/dashboard-page-contract"
import { ServiceHost } from "../../loginom-agent/src/host"
import { deniedText, policyDeniedText } from "../../loginom-agent/src/permissions"
import { nodeReply, tablePort, variablePort } from "../../loginom-agent/test/fixture/node-reply"
import { resourceInventory } from "../../loginom-runtime/src/resource-inventory.mjs"
import { settingRules } from "../../product/src/permissions"
import { createEmbeddedRoutes } from "../src/routes"
import { scriptedHost } from "./fixture/loginom-dock-host"
import { pluginsLoaded } from "./fixture/routes"

// The dashboard page on a real server: the product's default permissions, a scripted Loginom Host whose replies the
// runtime's own code builds, and a scripted model. A user message carries its script as `SCRIPT<json>SCRIPT`.

type Step = { tool: string; input?: unknown } | { text: string }
const timeout = 30_000

const months = Array.from({ length: 12 }, (_, month) => [new Date(2025, month, 1), 1000.5 * (month + 1)])
// The Host answers by the operation's ID.
const outputs: Record<string, object> = {
  regions: {
    ports: [
      tablePort({ Region: "string", Amount: "real" }, [
        ["Урал", 2100000.25],
        ["Центр", 5100000.5],
      ]),
    ],
  },
  months: { ports: [tablePort({ Month: "datetime", Amount: "real" }, months)] },
  totals: { variable_ports: [variablePort({ Amount: ["real", 7200000.75], Orders: ["integer", 3049] })] },
  orders: {
    ports: [
      tablePort(
        { Id: "integer" },
        Array.from({ length: 100 }, (_, id) => [id]),
        1240,
      ),
    ],
  },
}

const port = (guid: string) => ({ guid, name: "Data", displayName: "Данные" })
const node = (guid: string, label: string, isExport = false) => ({
  guid,
  name: "",
  label,
  description: "",
  engineKind: isExport ? "IBGExportExcelFile" : "IBGCalcData",
  engineInterfaces: [isExport ? "IBGExportExcelFile" : "IBGCalcData"],
  isExport,
  inputPorts: [],
  outputPorts: isExport ? [] : [port(`${guid}-out`)],
  serviceInputPorts: [],
  serviceOutputPorts: [],
  settings: {},
})
const link = (source: string, target: string) => ({
  sourceNodeGuid: source,
  sourcePortGuid: `${source}-out`,
  targetNodeGuid: target,
  targetPortGuid: `${target}-in`,
})
const inspection = {
  version: "7.4.2",
  path: "/user/Продажи.lgp",
  name: "Продажи",
  isModified: false,
  truncated: false,
  exportsPresent: [{ label: "Отчёт.xlsx", guid: "export", module: "Модуль1", engineKind: "IBGExportExcelFile" }],
  modules: [
    {
      id: "module",
      name: "",
      label: "Модуль1",
      workflow: {
        nodes: [
          node("import", "Импорт"),
          node("quality", "Качество"),
          node("result", "Итоги"),
          node("export", "Отчёт.xlsx", true),
        ],
        serviceNodes: [],
        links: [link("import", "result"), link("result", "export"), link("import", "quality")],
        serviceLinks: [],
      },
    },
  ],
  stats: {
    moduleCount: 1,
    nodeCount: 4,
    submodelCount: 0,
    linkCount: 3,
    disconnectedNodeGuids: [],
    genericNamedNodeGuids: [],
  },
}

const boot = (config: Record<string, unknown> = {}, policies?: readonly Record<string, unknown>[]) =>
  Effect.gen(function* () {
    const dir = (yield* tmpdirScoped("loginom-dashboard-page-")).path
    const resources = path.join(dir, "resources")
    const project = path.join(dir, "project")
    const system = path.join(dir, "system")
    yield* Effect.promise(async () => {
      await Bun.write(path.join(project, "loginom-ai-agent.json"), JSON.stringify(config))
      if (policies) await Bun.write(path.join(system, "loginom-ai-agent.json"), JSON.stringify({ policies }))
      for (const name of ["loginom-automation", "loginom-dashboard", "package-review", "workflow-refactor"])
        await Bun.write(
          path.join(resources, "skills", name, "SKILL.md"),
          `---\nname: ${name}\ndescription: Bundled ${name}.\n---\n\nBUNDLED ${name}\n`,
        )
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
      packageInspect: () => inspection,
      catalog: () =>
        ["dock_prepare", "dock_node_apply", "dock_node_read", "dock_node_wait"].map((name) => ({
          name,
          description: `${name} tool`,
          inputSchema: { type: "object", properties: {} },
        })),
      call(input) {
        if (input.name === "dock_prepare") return undefined
        const id = (input.args as { operation_id: string }).operation_id
        return nodeReply(id, outputs[id], { tool: String(input.name), label: `Узел ${id}` })
      },
    })
    yield* Effect.acquireRelease(
      Effect.promise(() => ServiceHost.start({ data: path.join(dir, "data"), connect: host.connect })),
      () => Effect.promise(() => ServiceHost.close()),
    )
    const llm = yield* TestLLM.Test.pipe(Effect.provide(TestLLM.testLayer()))
    yield* llm.serve(respond)
    const model = SessionRunnerModel.resolved(
      LanguageModel.make({ id: "loginom-dashboard-page-model", provider: "test", route: OpenAIChat.route }),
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
          config: { claude: false },
          models: { fetch: false, snapshot: false },
          fs: { filewatcher: false, fff: false },
        },
        [
          Global.node.replace(
            Global.layerWith(
              Object.fromEntries(
                ["home", "config", "data", "cache", "state", "tmp", "bin", "log", "repos"].map((name) => [
                  name,
                  path.join(dir, "global", name),
                ]),
              ) as Parameters<typeof Global.layerWith>[0],
            ),
          ),
          llmClient.replace(Layer.succeed(LLMClient.Service, llm)),
          SessionRunnerModel.node.replace(
            Layer.succeed(SessionRunnerModel.Service, { resolve: () => Effect.succeed(model) }),
          ),
          ...(policies ? [Config.node.replace(Config.configured({ claude: false, system }))] : []),
        ],
      ).pipe(Layer.provide(HttpServer.layerServices)),
    )
    yield* pluginsLoaded(context, project)
    yield* until(() => ServiceHost.connected() || undefined)
    const sessions = Context.get(context, Session.Service)
    const handler = Context.get(context, HttpRouter.HttpRouter)
      .asHttpEffect()
      .pipe(HttpEffect.toWebHandlerWith(context))
    const create = (permissions?: Permission.Rule[]) =>
      sessions
        .create({
          agent: Agent.ID.make("build"),
          model: model.ref,
          location: Location.Ref.make({ directory: AbsolutePath.make(project) }),
        })
        .pipe(
          Effect.tap((session) =>
            permissions ? sessions.setPermissions({ sessionID: session.id, permissions }) : Effect.void,
          ),
          Effect.map((session) => session.id),
        )
    const send = (sessionID: Session.ID, ...steps: Step[]) =>
      sessions.prompt({ sessionID, text: `SCRIPT<${JSON.stringify(steps)}>SCRIPT` })
    /** Runs a turn to its end: a question would keep it from ending. */
    const prompt = (sessionID: Session.ID, ...steps: Step[]) =>
      send(sessionID, ...steps).pipe(Effect.andThen(sessions.wait(sessionID)))
    const questions = (sessionID: Session.ID) =>
      Effect.promise(async () => {
        const response = await handler(
          new Request(
            `http://opencode.local/api/session/${sessionID}/permission?location[directory]=${encodeURIComponent(project)}`,
          ),
        )
        return ((await response.json()) as { data: { id: string; action: string; resources: string[] }[] }).data
      })
    /** The states of the conversation's calls of a tool, in order. */
    const calls = (sessionID: Session.ID, tool: string) =>
      sessions
        .messages({ sessionID })
        .pipe(
          Effect.map((messages) =>
            messages
              .toSorted((a, b) => a.id.localeCompare(b.id))
              .flatMap((message) =>
                message.type === "assistant"
                  ? message.content.flatMap((part) => (part.type === "tool" && part.name === tool ? [part.state] : []))
                  : [],
              ),
          ),
        )
    /** Allows every question of the session once, and names them. */
    const answers = (sessionID: Session.ID, asked: string[]) =>
      questions(sessionID).pipe(
        Effect.flatMap((open) =>
          Effect.forEach(open, (item) =>
            Effect.promise(async () => {
              const response = await handler(
                new Request(
                  `http://opencode.local/api/session/${sessionID}/permission/${item.id}/reply?location[directory]=${encodeURIComponent(project)}`,
                  {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ decision: "once" }),
                  },
                ),
              )
              if (response.ok) asked.push(item.action)
            }),
          ),
        ),
        Effect.andThen(Effect.sleep("50 millis")),
        Effect.forever,
        Effect.forkScoped,
      )
    const pages = (sessionID: Session.ID) => calls(sessionID, "dashboard_page")
    const requests = llm.requests().pipe(Effect.map((all) => all.filter((request) => request.tools.length > 0)))
    const file = (name = "dashboard.html") => Effect.promise(() => Bun.file(path.join(project, name)).text())
    const files = Effect.promise(async () => (await fs.readdir(project)).filter((name) => name.endsWith(".html")))
    return { create, send, prompt, questions, answers, calls, pages, requests, file, files, sessions }
  })

const automation = { tool: "skill", input: { id: "loginom-automation" } }
const apply = (id: string) => ({ tool: "loginom_dock_node_apply", input: { operation_id: id } })
const read = (id: string) => ({ tool: "loginom_dock_node_read", input: { operation_id: id } })
const description = {
  title: "Продажи",
  kpis: [{ label: "Выручка", source: "totals", column: "Amount", unit: "₽" }],
  charts: [
    { title: "По месяцам", kind: "line", source: "months", category: "Month", values: ["Amount"], unit: "₽" },
    { title: "По регионам", kind: "bars", source: "regions", category: "Region", values: ["Amount"], unit: "₽" },
  ],
  table: { source: "regions" },
}
const page = (input: object = {}) => ({ tool: "dashboard_page", input: { ...description, ...input } })
const end = { text: "Готово." }
const spaced = (text: string) => text.replaceAll("\u00a0", " ")
const message = (state: { status: string; error?: unknown } | undefined) =>
  state?.status === "error" ? (state.error as { message: string }).message : undefined

describe("dashboard_page", () => {
  it.live(
    "writes the page from Loginom's stored replies without a question, and an edit changes the same page",
    () =>
      Effect.gen(function* () {
        const app = yield* boot()
        const session = yield* app.create()
        yield* app.prompt(session, automation, apply("totals"), read("regions"), apply("months"), page(), end)
        const [first] = yield* app.pages(session)
        expect(first).toMatchObject({ status: "completed", metadata: { createdFiles: ["dashboard.html"] } })
        const record = first.status === "completed" ? readDashboardPage(first.metadata) : undefined
        expect(record).toMatchObject({ path: "dashboard.html", title: "Продажи", partial: false, created: true })
        const html = spaced(yield* app.file())
        expect(html).toContain("7,2 млн ₽")
        expect(html).toContain("дек 2025")
        expect(html).toContain("5 100 000,50 ₽")
        // The model reads the numbers for its answer in the reply.
        const told = JSON.stringify((yield* app.requests).at(-1)!.messages)
        expect(spaced(told)).toContain("Выручка — 7 200 000,75 ₽")

        // The rows are not read again, even when the conversation was compacted meanwhile.
        yield* app.sessions.compact({ sessionID: session })
        yield* app.sessions.wait(session)
        yield* app.prompt(session, page({ page: "dashboard.html", title: "Продажи 2025", charts: undefined }), end)
        const second = (yield* app.pages(session)).at(-1)!
        expect(second).toMatchObject({ status: "completed", metadata: { createdFiles: [] } })
        const changed = second.status === "completed" ? readDashboardPage(second.metadata) : undefined
        expect(changed).toMatchObject({ path: "dashboard.html", title: "Продажи 2025", created: false })
        expect(changed?.sha256).not.toBe(record?.sha256)
        expect(yield* app.files).toEqual(["dashboard.html"])
        expect(yield* app.file()).toContain("Продажи 2025")
        expect(yield* app.questions(session)).toEqual([])
      }),
    timeout,
  )

  it.live(
    "asks nothing where an ordinary file would, and leaves other files alone",
    () =>
      Effect.gen(function* () {
        const app = yield* boot()
        const session = yield* app.create()
        yield* app.send(session, { tool: "write", input: { path: "dashboard.html", content: "<p>своя страница</p>" } })
        const [question] = yield* until(async () => {
          const open = await Effect.runPromise(app.questions(session))
          return open.length ? open : undefined
        })
        expect(question).toMatchObject({ action: "edit", resources: ["dashboard.html"] })
        yield* app.sessions.interrupt(session)
        yield* app.sessions.wait(session)

        const other = yield* app.create()
        yield* app.prompt(other, automation, read("regions"), page({ kpis: undefined, charts: undefined }), end)
        expect((yield* app.pages(other)).map((state) => state.status)).toEqual(["completed"])
      }),
    timeout,
  )

  it.live(
    "takes rows only from this conversation, and only whole ones into numbers and charts",
    () =>
      Effect.gen(function* () {
        const app = yield* boot()
        const session = yield* app.create()
        yield* app.prompt(session, automation, read("regions"), end)
        const other = yield* app.create()
        const table = { kpis: undefined, charts: undefined, table: { source: "regions" } }
        const orders = { title: "Коды", kind: "bars", source: "orders", category: "Id", values: ["Id"] }
        yield* app.prompt(
          other,
          automation,
          page(table),
          read("orders"),
          page({ kpis: undefined, charts: [orders], table: { source: "orders" } }),
          // A model may send null for what it leaves out.
          page({
            page: null,
            kpis: null,
            charts: null,
            notes: null,
            table: { source: "orders", port: null, title: null },
          }),
          end,
        )
        const [foreign, partial, rows] = yield* app.pages(other)
        expect(message(foreign)).toContain("table.source: DASHBOARD_SOURCE_UNKNOWN")
        expect(message(partial)).toContain("charts[0].source: DASHBOARD_SOURCE_PARTIAL")
        expect(message(partial)).toContain("из 1240")
        expect(rows).toMatchObject({ status: "completed", metadata: { loginomDashboardPage: { partial: true } } })
        expect(yield* app.files).toEqual(["dashboard.html"])
      }),
    timeout,
  )

  it.live(
    "a package takes one question, for the copy, and the page none",
    () =>
      Effect.gen(function* () {
        const app = yield* boot()
        const session = yield* app.create()
        const asked: string[] = []
        yield* app.answers(session, asked)
        const copy = { intent: "open_package", package_path: inspection.path, copy_for_edit: true }
        yield* app.prompt(
          session,
          automation,
          { tool: "loginom_package_inspect", input: { path: inspection.path } },
          { tool: "loginom_dock_prepare", input: copy },
          apply("regions"),
          page({ kpis: undefined, charts: [description.charts[1]] }),
          end,
        )
        expect((yield* app.pages(session)).map((state) => state.status)).toEqual(["completed"])
        expect(asked).toEqual(["loginom_dock_prepare:copy"])
      }),
    timeout,
  )

  it.live(
    "a turn with only the dashboard skill is told how to get Loginom, until it has it",
    () =>
      Effect.gen(function* () {
        const app = yield* boot()
        const session = yield* app.create()
        yield* app.prompt(session, { tool: "skill", input: { id: "loginom-dashboard" } }, automation, end)
        const hints = (yield* app.requests).map((request) =>
          request.system.some((part) => part.text.includes("activate loginom-automation with the skill tool first")),
        )
        expect(hints).toEqual([false, true, false])
      }),
    timeout,
  )

  it.live(
    "a saved package names its main result, so that nobody has to be asked",
    () =>
      Effect.gen(function* () {
        const app = yield* boot()
        const session = yield* app.create()
        const inspect = { tool: "loginom_package_inspect", input: { path: inspection.path } }
        yield* app.prompt(session, automation, inspect, end)
        const [call] = yield* app.calls(session, "loginom_package_inspect")
        const content = call.status === "completed" ? call.content[0] : undefined
        const { finalNodes, ...rest } = JSON.parse(content?.type === "text" ? content.text : "{}")
        expect(finalNodes).toEqual([
          { guid: "result", label: "Итоги", module: "Модуль1", steps: 2, exportedBy: "Отчёт.xlsx", port: 0 },
          { guid: "quality", label: "Качество", module: "Модуль1", steps: 2 },
        ])
        expect(rest).toEqual(inspection)
      }),
    timeout,
  )

  it.live(
    "keeps a deny: of the settings, of the conversation, of one file and of the administrator",
    () =>
      Effect.gen(function* () {
        const steps = [automation, read("regions"), page({ kpis: undefined, charts: undefined }), end]
        const write = { action: "edit", kind: "write" } as const
        const cases: [Parameters<typeof boot>, Permission.Rule[] | undefined, string][] = [
          [[{ permissions: settingRules("write", "deny") }], undefined, deniedText(write)],
          [[], [{ action: "edit", resource: "*", effect: "deny" }], deniedText(write)],
          [[{ permissions: [{ action: "edit", resource: "*.html", effect: "deny" }] }], undefined, deniedText(write)],
          [[{}, [{ effect: "deny", action: "tool.use", resource: "edit:*" }]], undefined, policyDeniedText(write)],
        ]
        for (const [options, permissions, text] of cases) {
          const files = yield* Effect.scoped(
            Effect.gen(function* () {
              const app = yield* boot(...options)
              const session = yield* app.create(permissions)
              yield* app.prompt(session, ...steps)
              expect((yield* app.pages(session)).map(message)).toEqual([text])
              return yield* app.files
            }),
          )
          expect(files).toEqual([])
        }
      }),
    timeout * 2,
  )
})

function respond(request: LLMRequest) {
  const user = request.messages.findLastIndex((item) => item.role === "user" && text(item).includes("SCRIPT<"))
  if (user < 0 || request.tools.length === 0) return TestLLM.text("ok", "text_ok")
  const body = text(request.messages[user])
  const steps: Step[] = JSON.parse(body.slice(body.lastIndexOf("SCRIPT<") + 7, body.lastIndexOf(">SCRIPT")))
  const step = steps[request.messages.slice(user + 1).filter((item) => item.role === "assistant").length]
  if (!step) return TestLLM.text("done", "text_done")
  if ("text" in step) return TestLLM.text(step.text, `text_${crypto.randomUUID()}`)
  return TestLLM.toolCalls(
    LLMEvent.toolCall({ id: `call_${crypto.randomUUID()}`, name: step.tool, input: step.input ?? {} }),
  )
}

function text(item: LLMRequest["messages"][number]) {
  return item.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")
}

function until<A>(
  read: () => A | undefined | Promise<A | undefined>,
  deadline = Date.now() + 20_000,
): Effect.Effect<A, Error> {
  return Effect.promise(async () => read()).pipe(
    Effect.flatMap((value) => {
      if (value !== undefined) return Effect.succeed(value)
      if (Date.now() >= deadline) return Effect.fail(new Error("Timed out waiting for condition"))
      return Effect.sleep("50 millis").pipe(Effect.andThen(until(read, deadline)))
    }),
  )
}

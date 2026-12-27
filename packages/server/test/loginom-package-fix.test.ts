import fs from "node:fs/promises"
import path from "node:path"
import { describe, expect } from "bun:test"
import { Agent } from "@opencode/core/agent"
import { llmClient } from "@opencode/core/effect/app-node-platform"
import { Session } from "@opencode/core/session"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { Location } from "@opencode/schema/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { Global } from "@opencode/util/global"
import { Context, Effect, Layer } from "effect"
import { HttpServer } from "effect/http"
import { LanguageModel, LLMClient, LLMEvent, type LLMRequest } from "../../ai/src/effect"
import { OpenAIChat } from "../../ai/src/protocols/openai-chat"
import { TestLLM } from "../../ai/src/testing"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { ServiceHost } from "../../loginom-agent/src/host"
import { resourceInventory } from "../../loginom-runtime/src/resource-inventory.mjs"
import { createEmbeddedRoutes } from "../src/routes"
import { scriptedHost } from "./fixture/loginom-dock-host"

// The end of a fix that the review card started: the real tool registry with a scripted Loginom Host and a scripted
// model. A user message carries its script as `SCRIPT<json>SCRIPT`: one entry per model step.

type Step = { tool: string; input?: unknown } | { text: string }
const timeout = 30_000
const tool = "loginom_package_fix_report"

// The Host answers by the operation's name: `failed…` fails, `started…` runs until it is waited for.
const receipt = (name: string, id: string) =>
  id.startsWith("started") && name !== "dock_node_wait"
    ? { state: "running" }
    : { state: "settled", status: id.startsWith("failed") ? "FAILED" : "SUCCEEDED" }

const boot = Effect.gen(function* () {
  const dir = (yield* tmpdirScoped("loginom-package-fix-")).path
  const resources = path.join(dir, "resources")
  const project = path.join(dir, "project")
  yield* Effect.promise(async () => {
    await fs.mkdir(project, { recursive: true })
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
    catalog: () =>
      ["dock_prepare", "dock_node_apply", "dock_node_group", "dock_node_read", "dock_node_wait", "dock_operation_inspect"].map((name) => ({
        name,
        description: `${name} tool`,
        inputSchema: { type: "object", properties: {} },
      })),
    call(input) {
      const id = (input.args as { operation_id: string }).operation_id
      // A new node is known by the step that made it.
      const made = input.name === "dock_node_apply" && "target" in (input.args as object)
      const stepNode = { document_id: "doc", workflow_id: "workflow", node_id: id }
      const value = { ...receipt(String(input.name), id), ...(made && { stepNode }) }
      return {
        content: [{ type: "text", text: JSON.stringify({ operation_id: id, ...value }) }],
        _meta: { loginom: { v: 1, operationId: id, ...value } },
      }
    },
  })
  yield* Effect.acquireRelease(
    Effect.promise(() => ServiceHost.start({ data: path.join(dir, "data"), connect: host.connect })),
    () => Effect.promise(() => ServiceHost.close()),
  )
  const llm = yield* TestLLM.Test.pipe(Effect.provide(TestLLM.testLayer()))
  yield* llm.serve(respond)
  const model = SessionRunnerModel.resolved(
    LanguageModel.make({ id: "loginom-package-fix-model", provider: "test", route: OpenAIChat.route }),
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
                path.join(dir, "global", name),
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
  yield* until(() => ServiceHost.connected() || undefined)
  const sessions = Context.get(context, Session.Service)
  const create = (agent = "build") =>
    sessions
      .create({
        title: agent,
        agent: Agent.ID.make(agent),
        model: model.ref,
        location: Location.Ref.make({ directory: AbsolutePath.make(project) }),
      })
      .pipe(
        Effect.tap((session) =>
          sessions.setPermissions({
            sessionID: session.id,
            permissions: [{ action: "*", resource: "*", effect: "allow" }],
          }),
        ),
        Effect.map((session) => session.id),
      )
  // With `plan` as its metadata the prompt is what the card sends for the chosen findings.
  const prompt = (sessionID: Session.ID, steps: Step[], metadata?: Record<string, unknown>) =>
    sessions
      .prompt({ sessionID, text: `SCRIPT<${JSON.stringify(steps)}>SCRIPT`, metadata })
      .pipe(Effect.andThen(sessions.wait(sessionID)))
  const history = (sessionID: Session.ID) =>
    sessions
      .messages({ sessionID })
      .pipe(Effect.map((messages) => messages.toSorted((a, b) => a.id.localeCompare(b.id))))
  const calls = (sessionID: Session.ID, name: string) =>
    history(sessionID).pipe(
      Effect.map((messages) =>
        messages.flatMap((message) =>
          message.type === "assistant"
            ? message.content.flatMap((part) => (part.type === "tool" && part.name === name ? [part.state] : []))
            : [],
        ),
      ),
    )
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
  const reminders = (sessionID: Session.ID) =>
    history(sessionID).pipe(
      Effect.map((messages) =>
        messages.flatMap((message) => (message.type === "synthetic" ? [message.metadata?.source] : [])),
      ),
    )
  return { create, prompt, calls, requests, reminders }
})

const plan = {
  loginomPackageReviewPlan: {
    version: 1,
    reviewTurnID: "msg_review",
    packagePath: "/user/Заказы.lgp",
    packageName: "Заказы",
    mode: "batch",
    selected: [
      { findingId: "period", title: "Отчёт берёт только прошлый месяц" },
      { findingId: "naming", title: "Узлы названы одинаково" },
    ],
    customItems: [],
  },
}
const skill = (id = "workflow-refactor") => ({ tool: "skill", input: { id } })
const apply = (id: string) => ({ tool: "loginom_dock_node_apply", input: { operation_id: id } })
const read = (id: string) => ({ tool: "loginom_dock_node_read", input: { operation_id: id } })
const fixed = (checkedBy: string) => ({ findingId: "period", status: "fixed", text: "12 месяцев вместо одного", checkedBy })
// An edit is reported as failed only with the step that Loginom refused.
const refusedName = read("failed-name")
const failed = { findingId: "naming", status: "failed", text: "Loginom не принял название", checkedBy: "failed-name" }
const report = (...items: unknown[]) => ({ tool, input: { version: 1, items } })
const todos = (...statuses: string[]) => ({
  tool: "todowrite",
  input: { todos: statuses.map((status, index) => ({ content: `Шаг ${index + 1}`, status })) },
})
const offered = (request: LLMRequest) => request.tools.some((item) => item.name === tool)

describe("the report of a fix", () => {
  it.live(
    "is stored with its call, and the task is offered it once it works in Loginom",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const session = yield* app.create()
        const items = [fixed("check"), failed]
        yield* app.prompt(session, [skill(), refusedName, apply("edit"), read("check"), report(...items), { text: "Готово." }], plan)
        expect(yield* app.calls(session, tool)).toMatchObject([
          {
            status: "completed",
            metadata: {
              loginomPackageFix: { version: 1, reviewTurnID: "msg_review", packagePath: "/user/Заказы.lgp", items },
            },
          },
        ])
        const requests = yield* app.requests(session)
        expect(requests.map(offered)).toEqual([false, true, true, true, true, true])
        // The card's prompt names the findings only by their titles.
        const system = requests[1].system.map((part) => part.text).join("\n")
        expect(system).toContain("period — Отчёт берёт только прошлый месяц")
        expect(system).toContain("naming — Узлы названы одинаково")
        expect(yield* app.reminders(session)).toEqual([])
      }),
    timeout,
  )

  it.live(
    "is refused without a finding, or when no successful step of this turn showed what it calls fixed",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const session = yield* app.create()
        const check = { tool: "loginom_dock_operation_inspect", input: { operation_id: "check" } }
        yield* app.prompt(session, [skill(), refusedName, read("check"), report(fixed("check"), failed), { text: "Готово." }], plan)
        yield* app.prompt(
          session,
          [
            refusedName,
            read("failed"),
            read("started"),
            check,
            report(fixed("check")),
            ...["never", "failed", "started", "check"].map((id) => report(fixed(id), failed)),
            { tool: "loginom_dock_node_wait", input: { operation_id: "started" } },
            report(fixed("started"), failed),
            { text: "Готово." },
          ],
          plan,
        )
        // What the refusals rest on: these steps did answer, each with its own receipt.
        expect((yield* app.calls(session, "loginom_dock_node_read")).slice(3)).toMatchObject([
          { status: "error", metadata: { loginom: { operationId: "failed", status: "FAILED" } } },
          { status: "completed", metadata: { loginom: { operationId: "started", state: "running" } } },
        ])
        expect(yield* app.calls(session, "loginom_dock_operation_inspect")).toMatchObject([
          { status: "completed", metadata: { loginom: { operationId: "check", status: "SUCCEEDED" } } },
        ])
        const unproven = { status: "error", error: { message: expect.stringContaining('the status is "unchecked"') } }
        expect((yield* app.calls(session, tool)).slice(1)).toMatchObject([
          { status: "error", error: { message: expect.stringContaining("no item for: naming") } },
          unproven,
          unproven,
          unproven,
          unproven,
          { status: "completed" },
        ])
      }),
    timeout,
  )

  it.live(
    "goes back with an edit nobody checked, and in the end is taken as it is",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const session = yield* app.create()
        const unchecked = { findingId: "naming", status: "unchecked", text: "Итог после правки не прочитан" }
        yield* app.prompt(
          session,
          [
            skill(),
            apply("edit"),
            read("check"),
            report(fixed("check"), unchecked),
            read("rows"),
            report(fixed("check"), unchecked),
            report(fixed("check"), unchecked),
            { text: "Готово." },
          ],
          plan,
        )
        const back = { status: "error", error: { message: expect.stringMatching(/^Not finished yet: naming\./) } }
        expect(yield* app.calls(session, tool)).toMatchObject([
          back,
          back,
          { status: "completed", metadata: { loginomPackageFix: { items: [fixed("check"), unchecked] } } },
        ])
        expect(yield* app.reminders(session)).toEqual([])
        // Loginom refused the check itself: there is nothing to go back for.
        const refused = yield* app.create()
        const proven = { ...unchecked, checkedBy: "failed-name" }
        yield* app.prompt(refused, [skill(), refusedName, read("check"), report(fixed("check"), proven), { text: "Готово." }], plan)
        expect(yield* app.calls(refused, tool)).toMatchObject([{ status: "completed" }])
      }),
    timeout,
  )

  it.live(
    "goes back with an edit called failed that no step tried, and the work goes on to it",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const session = yield* app.create()
        const waved = { findingId: "naming", status: "failed", text: "Правка в копию не внесена" }
        const done = { findingId: "naming", status: "fixed", text: "Все узлы названы", checkedBy: "names" }
        const start = [skill(), todos("in_progress", "pending"), apply("edit"), read("check"), report(fixed("check"), waved)]
        yield* app.prompt(
          session,
          [...start, apply("second"), read("names"), report(fixed("check"), done), { text: "Готово." }],
          plan,
        )
        const back = { status: "error", error: { message: expect.stringMatching(/^Not finished yet: .*naming/) } }
        expect(yield* app.calls(session, tool)).toMatchObject([
          back,
          { status: "completed", metadata: { loginomPackageFix: { items: [fixed("check"), done] } } },
        ])
        // The card must not stay without a result when the model insists.
        const again = yield* app.create()
        yield* app.prompt(again, [...start, ...[1, 2].map(() => report(fixed("check"), waved)), { text: "Готово." }], plan)
        expect(yield* app.calls(again, tool)).toMatchObject([back, back, { status: "completed" }])
      }),
    timeout,
  )

  it.live(
    "goes back with everything still open at once, however often the turn tries to end",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const session = yield* app.create()
        // Seen with a model at a low effort: one edit without a check, one finding never tried, and then only words.
        const waved = { findingId: "naming", status: "failed", text: "Штатный разбор недоступен" }
        const unchecked = { findingId: "period", status: "unchecked", text: "В данных нет такого случая" }
        const named = { findingId: "naming", status: "fixed", text: "Все узлы названы", checkedBy: "names" }
        const off = todos("completed", "cancelled")
        const giveUp = { text: "Исправил 0 из 2, ваш пакет не тронут." }
        yield* app.prompt(
          session,
          [
            skill(),
            todos("in_progress", "pending"),
            apply("edit"),
            report(waved, unchecked),
            report(unchecked),
            giveUp,
            off,
            giveUp,
            giveUp,
            report(waved, unchecked),
            read("rows"),
            report(waved, fixed("rows")),
            apply("second"),
            read("names"),
            report(named, fixed("rows")),
            { text: "Готово." },
          ],
          plan,
        )
        const back = (...ids: string[]) => ({
          status: "error",
          error: { message: expect.stringMatching(new RegExp(`^Not finished yet: ${ids.join(", ")}\\.`)) },
        })
        expect(yield* app.calls(session, tool)).toMatchObject([
          back("naming", "period"),
          { status: "error", error: { message: expect.stringContaining("no item for: naming") } },
          back("naming", "period"),
          back("naming"),
          { status: "completed", metadata: { loginomPackageFix: { items: [named, fixed("rows")] } } },
        ])
        expect(yield* app.reminders(session)).toEqual(["loginom.unfinished", "loginom.called-off", "loginom.fix-report"])
      }),
    timeout,
  )

  it.live(
    "does not take an unchecked edit for fixed by a step from before it was sent back",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const session = yield* app.create()
        const unchecked = { findingId: "period", status: "unchecked", text: "Итог после правки не прочитан" }
        yield* app.prompt(
          session,
          [
            skill(),
            refusedName,
            read("before"),
            report(unchecked, failed),
            report(fixed("before"), failed),
            read("after"),
            report(fixed("after"), failed),
            { text: "Готово." },
          ],
          plan,
        )
        expect(yield* app.calls(session, tool)).toMatchObject([
          { status: "error", error: { message: expect.stringContaining("Not finished yet: period.") } },
          { status: "error", error: { message: expect.stringContaining("needs checkedBy of a step you began after it") } },
          { status: "completed", metadata: { loginomPackageFix: { items: [fixed("after"), failed] } } },
        ])
      }),
    timeout,
  )

  for (const [name, agent, activated, metadata, refusal] of [
    ["an ordinary turn", "build", "workflow-refactor", undefined, "Tool is not available for this request"],
    ["a review", "build", "package-review", plan, "LOGINOM_SCOPE_DENIED"],
    ["planning", "plan", "workflow-refactor", plan, "Идёт планирование"],
  ] as const)
    it.live(
      `is neither offered nor accepted in ${name}`,
      () =>
        Effect.gen(function* () {
          const app = yield* boot
          const session = yield* app.create(agent)
          yield* app.prompt(
            session,
            [skill(activated), apply("edit"), report(fixed("edit"), failed), { text: "Готово." }],
            metadata,
          )
          expect((yield* app.requests(session)).filter(offered)).toEqual([])
          expect(yield* app.calls(session, tool)).toMatchObject([
            { status: "error", error: { message: expect.stringContaining(refusal) } },
          ])
          expect(yield* app.reminders(session)).toEqual([])
        }),
      timeout,
    )
})

describe("a fix that ends", () => {
  const asked = "loginom.fix-report"
  for (const [name, steps, wanted] of [
    ["silently is sent back once", [apply("a"), { text: "Готово." }, { text: "Всё сделано." }, apply("never")],
      { applied: 1, reminders: [asked] }],
    ["silently may report then", [refusedName, apply("a"), { text: "Готово." }, report(fixed("a"), failed), { text: "Готово." }],
      { applied: 1, reminders: [asked] }],
    // A refused report is asked for again, so the card is not left without any result.
    ["silently is reminded again while its report is refused", [refusedName, apply("a"), { text: "Готово." },
      ...[1, 2, 3].flatMap(() => [
        report({ findingId: "period", status: "unchecked", text: "Итог не прочитан" }, failed), { text: "Готово." }])],
      { applied: 1, reminders: [asked, asked, asked], reported: ["error", "error", "completed"] }],
    ["with its report leaves open steps", [todos("in_progress", "pending"), refusedName, apply("a"), report(fixed("a"), failed),
      { text: "Готово." }, apply("never")], { applied: 1, reminders: [] }],
    ["before its open steps goes on with them first", [todos("in_progress"), refusedName, apply("a"), { text: "Черновик." }, apply("b"),
      todos("completed"), { text: "Готово." }, report(fixed("b"), failed), { text: "Готово." }],
      { applied: 2, reminders: ["loginom.unfinished", asked] }],
    ["with a question before any work is left alone", [{ text: "Какой порог взять?" }, apply("never")],
      { applied: 0, reminders: [] }],
    // Seen with a small model: it never activated the skill, found no tools, said «Исправил 0 из 3» and stopped.
    ["before it began is started, and no more than twice", [{ text: "Исправил 0 из 2." }, { text: "Инструментов нет." },
      { text: "Инструментов нет." }, apply("never")], { applied: 0, reminders: ["loginom.fix-start", "loginom.fix-start"] }],
    ["before it began goes on after the reminder", [{ text: "Исправил 0 из 2." }, skill(), refusedName, apply("a"),
      report(fixed("a"), failed), { text: "Готово." }], { applied: 1, reminders: ["loginom.fix-start"], reported: ["completed"] }],
  ] as [string, Step[], { applied: number; reminders: string[]; reported?: ("completed" | "error")[] }][])
    it.live(
      name,
      () =>
        Effect.gen(function* () {
          const app = yield* boot
          const session = yield* app.create()
          yield* app.prompt(session, [skill(), ...steps], plan)
          expect(yield* app.calls(session, "loginom_dock_node_apply")).toHaveLength(wanted.applied)
          expect(yield* app.reminders(session)).toEqual(wanted.reminders)
          if (wanted.reported)
            expect((yield* app.calls(session, tool)).map((call) => call.status)).toEqual(wanted.reported)
        }),
      timeout,
    )
})

describe("a scenario built from nothing", () => {
  const node = (id: string, type: string, source?: string) => ({
    tool: "loginom_dock_node_apply",
    input: { operation_id: id, target: { kind: "new", type, label: id }, inputs: source ? [{ source: { node_id: source }, output: 0, input: 0 }] : [] },
  })
  const build = [
    skill("loginom-automation"),
    { tool: "loginom_dock_prepare", input: { operation_id: "draft", intent: "new_draft" } },
    node("sales", "imports.text"),
    node("paid", "transform.filter_data", "sales"),
    node("price", "transform.calculator", "paid"),
    node("total", "transform.group_data", "price"),
  ]
  const group = { tool: "loginom_dock_node_group", input: { operation_id: "block", label: "Подготовка продаж" } }
  const done = { text: "Готово." }

  it.live(
    "goes back once for its logical blocks when the model ends without them",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const session = yield* app.create()
        yield* app.prompt(session, [...build, done, group, done])
        expect(yield* app.reminders(session)).toEqual(["loginom.blocks"])
        expect(yield* app.calls(session, "loginom_dock_node_group")).toMatchObject([{ status: "completed" }])
        const told = (yield* app.requests(session)).at(-1)!.messages.map(text).join("\n")
        expect(told).toContain("- «paid» paid; «price» price")

        // Whether anything there makes a block is for the model to say, and it is not asked twice.
        const plain = yield* app.create()
        yield* app.prompt(plain, [...build, done, done])
        expect(yield* app.reminders(plain)).toEqual(["loginom.blocks"])
        const gathered = yield* app.create()
        yield* app.prompt(gathered, [...build, group, done])
        expect(yield* app.reminders(gathered)).toEqual([])
      }),
    timeout,
  )

  const names = Array.from({ length: 12 }, (_, index) => `s${index + 1}`)
  const long = [...build.slice(0, 3), ...names.map((name, index) => node(name, "transform.calculator", names[index - 1] ?? "sales")), node("total", "transform.group_data", "s12")]
  const gather = (id: string, from: number, to: number) => ({
    tool: "loginom_dock_node_group",
    input: { operation_id: id, label: id, nodes: names.slice(from - 1, to).map((node_id) => ({ node_id })) },
  })

  it.live(
    "goes back once more for the steps that its first blocks left outside",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const session = yield* app.create()
        yield* app.prompt(session, [...long, done, gather("a", 1, 3), done, gather("b", 4, 5), done, gather("never", 6, 7)])
        expect(yield* app.reminders(session)).toEqual(["loginom.blocks", "loginom.blocks-left"])
        expect(yield* app.calls(session, "loginom_dock_node_group")).toHaveLength(2)
        const told = (yield* app.requests(session)).at(-1)!.messages.map(text).join("\n")
        expect(told).toContain("шагов в подмоделях — 3, связанных шагов снаружи — 9")
        expect(told).toContain("- «s4» s4; «s5» s5; «s6» s6")

        const whole = yield* app.create()
        yield* app.prompt(whole, [...long, gather("a", 1, 4), gather("b", 5, 9), done, gather("never", 10, 11)])
        expect(yield* app.reminders(whole)).toEqual([])
      }),
    timeout,
  )

  it.live(
    "is left to the card when a fix built it: the person chose there what to gather",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const session = yield* app.create()
        yield* app.prompt(session, [skill(), ...long.slice(1), gather("a", 1, 3), done, done], plan)
        expect(yield* app.reminders(session)).toEqual(["loginom.fix-report"])
      }),
    timeout,
  )
})

function respond(request: LLMRequest) {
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

function until<A>(read: () => A | undefined, deadline = Date.now() + 20_000): Effect.Effect<A, Error> {
  return Effect.suspend(() => {
    const value = read()
    if (value !== undefined) return Effect.succeed(value)
    if (Date.now() >= deadline) return Effect.fail(new Error("Timed out waiting for condition"))
    return Effect.sleep("50 millis").pipe(Effect.andThen(until(read, deadline)))
  })
}

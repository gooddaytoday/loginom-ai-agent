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

// How a turn that worked in Loginom ends: the report of a fix that the review card started, logical blocks, and the
// decisions behind a calculation. The real tool registry with a scripted Loginom Host and a scripted model. A user
// message carries its script as `SCRIPT<json>SCRIPT`: one entry per model step.

type Step = { tool: string; input?: unknown } | { text: string }
const timeout = 30_000
const tool = "loginom_package_fix_report"

// The Host answers by the operation's name: `failed…` fails, `refused…` does nothing, `started…` runs until it is waited for.
const receipt = (name: string, id: string) =>
  id.startsWith("started") && name !== "dock_node_wait"
    ? { state: "running" }
    : id.startsWith("refused")
    ? { state: "settled", status: "NOT_APPLIED", step: { outcome: "not_applied", retryAvailable: true, persistence: "step_unsaved", save: null } }
    : { state: "settled", status: id.startsWith("failed") ? "FAILED" : "SUCCEEDED" }

/** What the Host found in a saved copy whose calculator «sum» was changed. */
const comparison = {
  packageName: "Заказы.lgp", originalPath: "/ivan/Заказы.lgp", copyPath: "/ivan/Заказы — правка агента.lgp", revision: "a".repeat(64),
  edits: [{ kind: "node_configured", guid: "sum", label: "Сводка" }],
}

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
      ["dock_prepare", "dock_action_run", "dock_node_apply", "dock_node_group", "dock_node_read", "dock_node_wait", "dock_operation_inspect"].map((name) => ({
        name,
        description: `${name} tool`,
        inputSchema: { type: "object", properties: {} },
      })),
    call(input) {
      const id = (input.args as { operation_id: string }).operation_id
      // A new node is known by the step that made it.
      const made = input.name === "dock_node_apply" && "target" in (input.args as object)
      const stepNode = { document_id: "doc", workflow_id: "workflow", node_id: id }
      // A step named `sum-…` shows the rows of the result.
      const result = { node: { guid: "sum", label: "Сводка", type: "TBGGroupDataEngine" }, ports: [{ index: 0, guid: "port", rowCount: 3, columnCount: 2 }] }
      const value = { ...receipt(String(input.name), id), ...(made && { stepNode }), ...(id.startsWith("sum-") && result), ...(id.startsWith("failed-sum") && { node: result.node }) }
      const path = (input.args as { package_path?: string }).package_path?.replace(/^\/user/, "/ivan")
      const copy = path?.replace(".lgp", " — правка агента.lgp")
      const workspace = { document_id: "doc", workflow_ref: { workflow_id: "workflow" }, package_ref: { path: copy ?? null, persisted: !!copy } }
      return {
        content: [{ type: "text", text: JSON.stringify({ operation_id: id, ...value, ...(input.name === "dock_prepare" && { prepared: true, workspace }) }) }],
        _meta: {
          loginom: { v: 1, operationId: id, ...value },
          ...(copy && { loginomFields: { agentCopy: { originalPath: path, path: copy } } }),
          ...(id.startsWith("compared") && { packageCopyReview: comparison }),
        },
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
  const create = (agent = "build", parentID?: Session.ID) =>
    sessions
      .create({
        title: agent,
        agent: Agent.ID.make(agent),
        model: model.ref,
        ...(parentID ? { parentID } : { location: Location.Ref.make({ directory: AbsolutePath.make(project) }) }),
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
  return { project, create, prompt, calls, requests, reminders }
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
// What the package did and what the copy does, in the words of a person: a change is not reported without them.
const words = { before: "за прошлый месяц", after: "за весь год" }
const fixed = (checkedBy: string) => ({ findingId: "period", status: "fixed", text: "12 месяцев вместо одного", ...words, checkedBy })
// An edit is reported as failed only with the step that Loginom refused.
const refusedName = read("failed-name")
const failed = { findingId: "naming", status: "failed", text: "Loginom не принял название", checkedBy: "failed-name" }
const numbered = <Numbers extends object>(numbers: Numbers, ...items: unknown[]) => ({ tool, input: { version: 1, items, ...numbers } })
const report = (...items: unknown[]) => numbered({ totalsMissing: "Итог в этой проверке не считали" }, ...items)
/** A change of the calculation: a step without a target is none. */
const change = (id: string) => ({
  tool: "loginom_dock_node_apply",
  input: { operation_id: id, target: { kind: "existing", type: "transform.calculator", ref: { node_id: "sum" } }, parameters: { formula: id } },
})
const totals = (beforeBy: string, afterBy: string) => ({ totals: [{ name: "Выручка", before: "4 118", after: "12 640", beforeBy, afterBy }] })
const todos = (...statuses: string[]) => ({
  tool: "todowrite",
  input: { todos: statuses.map((status, index) => ({ content: `Шаг ${index + 1}`, status })) },
})
const decisions = {
  version: 1,
  request: [{ text: "Потери по участкам за третий квартал", status: "done" }],
  decisions: [{ text: "Акты без решения комиссии браком не считал", effect: "result" }],
  data: [],
  totals: [{ name: "Потери, руб.", value: "4 351 855,15" }],
}
const decide = (change: object = {}) => ({ tool: "loginom_decisions_report", input: { ...decisions, ...change } })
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
        // Asked for before the first edit: after it the model may no longer know how the package calculated.
        expect(system).toMatch(/Before the first edit, note in plain words how the original package calculates each of them/)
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
    "goes back once with every change not told in words, and keeps the words with the record",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const session = yield* app.create()
        const bare = (item: object) => ({ ...item, before: undefined, after: undefined })
        const unchecked = { findingId: "naming", status: "unchecked", text: "Итог не прочитан", ...words, checkedBy: "failed-name" }
        yield* app.prompt(
          session,
          [
            skill(),
            refusedName,
            apply("edit"),
            read("check"),
            report(bare(fixed("check")), bare(unchecked)),
            report(fixed("check"), unchecked),
            { text: "Готово." },
          ],
          plan,
        )
        expect(yield* app.calls(session, tool)).toMatchObject([
          { status: "error", error: { message: expect.stringContaining("without before or after: period, naming.") } },
          { status: "completed", metadata: { loginomPackageFix: { items: [fixed("check"), unchecked] } } },
        ])
        expect(yield* app.reminders(session)).toEqual([])
      }),
    timeout,
  )

  it.live(
    "asks for the numbers of the original in the first request, and takes those that the usual checks have read",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const session = yield* app.create()
        // The check before the edit and the one after it are the skill's own: nothing here runs for the numbers alone.
        yield* app.prompt(
          session,
          [skill(), refusedName, read("base"), change("edit"), read("check"), numbered(totals("base", "check"), fixed("check"), failed), { text: "Готово." }],
          plan,
        )
        const [first] = yield* app.requests(session)
        const system = first.system.map((part) => part.text).join("\n")
        expect(system).toContain("period — Отчёт берёт только прошлый месяц")
        expect(system).toMatch(/Before the first edit[^]*main numbers of the result[^]*run the copy once for them/)
        expect(yield* app.calls(session, tool)).toMatchObject([
          { status: "completed", metadata: { loginomPackageFix: { items: [fixed("check"), failed], ...totals("base", "check") } } },
        ])
        expect(yield* app.reminders(session)).toEqual([])
      }),
    timeout,
  )

  it.live(
    "goes back without its numbers or with those of an edited copy for the original, and is taken with the reason",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const session = yield* app.create()
        const missing = { totalsMissing: "Сервис курсов не ответил, прежний итог не посчитан" }
        yield* app.prompt(
          session,
          [
            skill(),
            refusedName,
            change("edit"),
            // An open finding and a missing part come back in one refusal.
            numbered({}, { findingId: "period", status: "unchecked", text: "Итог не прочитан", ...words }, failed),
            read("late"),
            numbered(totals("late", "late"), fixed("late"), failed),
            numbered(missing, fixed("late"), failed),
            { text: "Готово." },
          ],
          plan,
        )
        expect(yield* app.calls(session, tool)).toMatchObject([
          { status: "error", error: { message: expect.stringMatching(/^Not finished yet: period\.[^]*totals is missing/) } },
          { status: "error", error: { message: expect.stringMatching(/not before the first change[^]*totalsMissing[^]*«Выручка» \(late\)/) } },
          { status: "completed", metadata: { loginomPackageFix: missing } },
        ])
        expect(yield* app.reminders(session)).toEqual([])
      }),
    timeout,
  )

  it.live(
    "shows the numbers of the saved copy when the work after it broke off, and not a reason that the steps disprove",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const session = yield* app.create()
        const save = (id: string) => ({ tool: "loginom_dock_action_run", input: { action_key: "package.save_checkpoint", operation_id: id } })
        const on = (id: string, target: object, parameters: object) => ({ tool: "loginom_dock_node_apply", input: { operation_id: id, target, parameters } })
        const told = totals("sum-base", "sum-check")
        const waved = { findingId: "naming", status: "failed", text: "Не успел", checkedBy: "never" }
        yield* app.prompt(
          session,
          [
            skill(),
            read("sum-base"), change("edit"), read("sum-check"), save("compared-1"),
            // The numbers are right, and the report goes back for another finding.
            numbered(told, fixed("sum-check"), waved),
            // The settings that the node had already, then a node that is never saved.
            on("same", { kind: "existing", type: "transform.enrich_data", ref: { node_id: "joined" } }, { keys: "id" }), save("compared-2"),
            on("unsaved", { kind: "new", type: "transform.group_data", label: "Группы" }, { groups: ["id"] }),
            refusedName,
            numbered({ totalsMissing: "До исправления не прочитаны результаты исходного пакета" }, fixed("sum-check"), failed),
            numbered(told, fixed("sum-check"), failed),
            { text: "Готово." },
          ],
          plan,
        )
        expect(yield* app.calls(session, tool)).toMatchObject([
          { status: "error", error: { message: expect.stringMatching(/^Not finished yet: naming\./) } },
          { status: "error", error: { message: expect.stringContaining("«Сводка» (beforeBy sum-base, afterBy sum-check)") } },
          { status: "completed", metadata: { loginomPackageFix: told } },
        ])
      }),
    timeout,
  )

  it.live(
    "keeps the agent's reason beside what its steps have read, unless they disprove it, and says first how to read the numbers",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const save = (id: string) => ({ tool: "loginom_dock_action_run", input: { action_key: "package.save_checkpoint", operation_id: id } })
        const start = [skill(), refusedName, read("sum-base"), change("edit"), read("sum-1"), save("save-1"), change("more"), save("save-2")]
        const untrue = numbered({ totalsMissing: "Числа до правок недоступны: рабочая копия уже содержала изменения." }, fixed("sum-1"), failed)
        const asked = { status: "error", error: { message: expect.stringMatching(/read the same numbers of the copy now[^]*«Сводка» \(node_id sum, beforeBy sum-base\)/) } }

        const recorded = (session: Parameters<typeof app.calls>[0]) =>
          app.calls(session, tool).pipe(Effect.map((calls) => calls.at(-1)))
        const kept = { version: 1, reviewTurnID: "msg_review", packagePath: "/user/Заказы.lgp", items: [fixed("sum-1"), failed], totalsRead: { nodes: ["Сводка"], after: false } }

        // Seen on 28.12: the agent repeats the same phrase. The application cannot tell whether this node has the main numbers.
        const session = yield* app.create()
        yield* app.prompt(session, [...start, untrue, untrue, { text: "Готово." }], plan)
        expect(yield* app.calls(session, tool)).toMatchObject([asked, { status: "completed" }])
        expect(yield* recorded(session)).toHaveProperty("metadata.loginomPackageFix", { ...kept, totalsMissing: untrue.input.totalsMissing })

        // Here the agent itself has given that read as the main number before the changes.
        const named = yield* app.create()
        yield* app.prompt(named, [...start, numbered(totals("sum-base", "sum-1"), fixed("sum-1"), failed), untrue, untrue, { text: "Готово." }], plan)
        expect(yield* recorded(named)).toHaveProperty("metadata.loginomPackageFix", kept)

        // Loginom refused the save, so the numbers after the change are of no file, and another run would not help.
        const unsaved = numbered({ totalsMissing: "Loginom не дал сохранить копию" }, fixed("sum-1"), failed)
        const refused = yield* app.create()
        yield* app.prompt(refused, [skill(), refusedName, read("sum-base"), change("edit"), read("sum-1"), save("refused-save"), numbered(totals("sum-base", "sum-1"), fixed("sum-1"), failed), unsaved, { text: "Готово." }], plan)
        expect(yield* app.calls(refused, tool)).toMatchObject([
          { status: "error", error: { message: expect.stringContaining("afterBy read a change that is not in the file yet") } },
          { status: "completed", metadata: { loginomPackageFix: { ...kept, totalsMissing: unsaved.input.totalsMissing } } },
        ])

        // The run that would show the numbers after the change has failed already: it may call a paid service, so it is not asked for again.
        const honest = numbered({ totalsMissing: "Сервис курсов не ответил на расчёт после правки" }, fixed("sum-1"), failed)
        const tried = yield* app.create()
        yield* app.prompt(tried, [...start, read("failed-sum-2"), honest, { text: "Готово." }], plan)
        expect(yield* app.calls(tried, tool)).toMatchObject([{ status: "completed", metadata: { loginomPackageFix: { ...kept, totalsMissing: honest.input.totalsMissing } } }])

        const again = yield* app.create()
        yield* app.prompt(again, [...start, untrue, read("sum-2"), numbered(totals("sum-base", "sum-2"), fixed("sum-2"), failed), { text: "Готово." }], plan)
        expect(yield* app.calls(again, tool)).toMatchObject([asked, { status: "completed", metadata: { loginomPackageFix: totals("sum-base", "sum-2") } }])

        // The rest of that turn: an input moved to another node and back leaves the copy as the last read saw it.
        const input = (id: string, node_id: string) => ({
          tool: "loginom_dock_node_apply",
          input: { operation_id: id, target: { kind: "existing", type: "control.supernode", ref: { node_id: "block" } }, inputs: [{ source: { node_id }, output: 0, input: 0 }] },
        })
        const whole = yield* app.create()
        yield* app.prompt(whole, [skill(), refusedName, read("sum-base"), change("edit"), input("link", "extra"), input("unlink", "orders"), read("sum-1"), save("compared-1"),
          input("again", "extra"), input("restored", "orders"), save("compared-2"), untrue, numbered(totals("sum-base", "sum-1"), fixed("sum-1"), failed), { text: "Готово." }], plan)
        expect(yield* app.calls(whole, tool)).toMatchObject([
          { status: "error", error: { message: expect.stringContaining("«Сводка» (beforeBy sum-base, afterBy sum-1)") } },
          { status: "completed", metadata: { loginomPackageFix: totals("sum-base", "sum-1") } },
        ])
      }),
    timeout,
  )

  it.live(
    "gives the numbers of a copy with every change the report calls done, also when the copy is saved again after it",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const save = (id: string) => ({ tool: "loginom_dock_action_run", input: { action_key: "package.save_checkpoint", operation_id: id } })
        const start = [skill(), refusedName, read("sum-base"), change("edit"), read("sum-1"), save("save-1")]
        const told = (afterBy: string, ...items: unknown[]) => numbered(totals("sum-base", afterBy), ...items)
        const second = { findingId: "naming", status: "fixed", text: "Вторая правка", ...words, checkedBy: "more" }

        // The second change is not in the file yet, and the next save would put it there under the numbers of the first.
        const session = yield* app.create()
        yield* app.prompt(session, [...start, change("more"), told("sum-1", fixed("sum-1"), second), save("save-2"), read("sum-2"),
          told("sum-2", fixed("sum-2"), second), { text: "Готово." }], plan)
        expect(yield* app.calls(session, tool)).toMatchObject([
          { status: "error", error: { message: expect.stringMatching(/the file does not have yet, save the copy[^]*«Выручка» \(sum-1\)/) } },
          { status: "completed", metadata: { loginomPackageFix: totals("sum-base", "sum-2") } },
        ])
        expect(yield* app.reminders(session)).toEqual([])

        // Saved with one more change after the report was taken: the card would keep the numbers of the copy before it.
        const again = yield* app.create()
        yield* app.prompt(again, [...start, told("sum-1", fixed("sum-1"), failed), change("more"), save("save-2"), { text: "Готово." },
          read("sum-2"), told("sum-2", fixed("sum-2"), failed), { text: "Готово." }], plan)
        expect(yield* app.calls(again, tool)).toMatchObject([
          { status: "completed", metadata: { loginomPackageFix: totals("sum-base", "sum-1") } },
          { status: "completed", metadata: { loginomPackageFix: totals("sum-base", "sum-2") } },
        ])
        expect(yield* app.reminders(again)).toEqual(["loginom.fix-numbers"])
      }),
    timeout,
  )

  it.live(
    "takes the numbers of the original after work on another package, and not after an edit of this one",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const open = (id: string, package_path: string) => ({
          tool: "loginom_dock_prepare",
          input: { operation_id: id, intent: "open_package", package_path, copy_for_edit: true },
        })
        const fixing = [skill(), refusedName, open("fix", "/user/Заказы.lgp"), read("base"), change("edit"), read("check")]
        const told = numbered(totals("base", "check"), fixed("check"), failed)
        for (const [path, outcome] of [
          ["/user/Склад.lgp", { status: "completed", metadata: { loginomPackageFix: totals("base", "check") } }],
          ["/user/Заказы.lgp", { status: "error", error: { message: expect.stringContaining("not before the first change") } }],
        ] as const) {
          const session = yield* app.create()
          yield* app.prompt(session, [skill("loginom-automation"), open("chat", path), change("chat-edit"), decide(), { text: "Готово." }])
          yield* app.prompt(session, [...fixing, told, { text: "Готово." }], plan)
          expect((yield* app.calls(session, "loginom_dock_prepare")).map((call) => call.status)).toEqual(["completed", "completed"])
          expect((yield* app.calls(session, tool))[0]).toMatchObject(outcome)
        }
      }),
    timeout,
  )

  it.live(
    "is taken without its words and numbers when they stay wrong, and never with a fix that no step showed",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const same = (checkedBy: string) => ({ ...fixed(checkedBy), after: words.before })
        const start = [skill(), refusedName, read("base"), change("edit"), read("check")]
        const wrong = numbered(totals("check", "base"), same("check"), failed)
        const session = yield* app.create()
        yield* app.prompt(session, [...start, wrong, wrong, wrong, { text: "Готово." }], plan)
        const refused = { status: "error", error: { message: expect.stringMatching(/say the same: period[^]*not before the first change/) } }
        const calls = yield* app.calls(session, tool)
        expect(calls).toMatchObject([refused, refused, { status: "completed", content: [{ text: expect.stringContaining("is left out") }] }])
        const { before: _before, after: _after, ...plain } = fixed("check")
        // What came of each finding stays, and nothing unproved goes with it.
        expect(calls.at(-1)).toHaveProperty("metadata.loginomPackageFix", {
          version: 1, reviewTurnID: "msg_review", packagePath: "/user/Заказы.lgp", items: [plain, failed],
        })

        const again = yield* app.create()
        const unproved = numbered(totals("check", "base"), same("never"), failed)
        yield* app.prompt(again, [...start, ...Array.from({ length: 6 }, () => unproved), { text: "Готово." }], plan)
        const left = yield* app.calls(again, tool)
        expect(left).toHaveLength(6)
        for (const call of left) expect(call).toMatchObject({ status: "error", error: { message: expect.stringContaining('"fixed" needs checkedBy') } })
      }),
    timeout,
  )

  it.live(
    "keeps the words and the numbers of the original for a further round, whose copy no longer has them",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const session = yield* app.create()
        const half = { findingId: "period", status: "unchecked", text: "Итог не прочитан", ...words, checkedBy: "failed-name" }
        yield* app.prompt(
          session,
          [skill(), refusedName, read("base"), change("edit"), read("check"), numbered(totals("base", "check"), half, failed), { text: "Готово." }],
          plan,
        )
        const before = (yield* app.requests(session)).length
        yield* app.prompt(
          session,
          [
            refusedName,
            read("late"),
            change("more"),
            read("again"),
            numbered(totals("late", "again"), fixed("again"), failed),
            numbered(totals("base", "again"), fixed("again"), failed),
            { text: "Готово." },
          ],
          plan,
        )
        const system = (yield* app.requests(session))[before].system.map((part) => part.text).join("\n")
        expect(system).toContain("before, as reported earlier: «за прошлый месяц»")
        expect(system).toContain("«Выручка» — 4 118 (beforeBy base)")
        expect((yield* app.calls(session, tool)).slice(1)).toMatchObject([
          { status: "error", error: { message: expect.stringContaining("«Выручка» (late)") } },
          { status: "completed", metadata: { loginomPackageFix: totals("base", "again") } },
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
        const unchecked = { findingId: "naming", status: "unchecked", text: "Итог после правки не прочитан", ...words }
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
        const done = { findingId: "naming", status: "fixed", text: "Все узлы названы", ...words, checkedBy: "names" }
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
        const unchecked = { findingId: "period", status: "unchecked", text: "В данных нет такого случая", ...words }
        const named = { findingId: "naming", status: "fixed", text: "Все узлы названы", ...words, checkedBy: "names" }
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
        const unchecked = { findingId: "period", status: "unchecked", text: "Итог после правки не прочитан", ...words }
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
          const requests = yield* app.requests(session)
          expect(requests.filter(offered)).toEqual([])
          // Planning changes nothing, so it has nothing to compare.
          const asked = requests.some((request) => request.system.some((part) => part.text.includes("main numbers of the result")))
          expect(asked && agent === "plan").toBe(false)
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
        report({ findingId: "period", status: "unchecked", text: "Итог не прочитан", ...words }, failed), { text: "Готово." }])],
      { applied: 1, reminders: [asked, asked, asked], reported: ["error", "error", "completed"] }],
    // The same when only its words stay wrong: the last reminder still brings the card its result.
    ["silently is reminded until its report is taken without the wrong words", [refusedName, apply("a"), { text: "Готово." },
      ...[1, 2, 3].flatMap(() => [report({ ...fixed("a"), after: words.before }, failed), { text: "Готово." }])],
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
    decide(),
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
  const long = [...build.slice(0, 3), ...names.map((name, index) => node(name, "transform.calculator", names[index - 1] ?? "sales")), node("total", "transform.group_data", "s12"), decide()]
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

describe("the decisions behind a calculation", () => {
  const name = "loginom_decisions_report"
  const asked = "loginom.decisions"
  const rule = (id: string) => ({
    tool: "loginom_dock_node_apply",
    input: { operation_id: id, target: { kind: "new", type: "transform.calculator", label: id }, inputs: [] },
  })
  const save = (id: string) => ({
    tool: "loginom_dock_action_run",
    input: { operation_id: id, action_key: "package.save_checkpoint", parameters: { path: "/user/Потери.lgp" } },
  })
  const work = skill("loginom-automation")
  const answer = { text: "Потери — 4 351 855,15 ₽." }
  /** What the model has read by this request in the replies to its saves. */
  const replies = (request: LLMRequest) =>
    request.messages.flatMap((message) =>
      message.content.flatMap((part) =>
        part.type === "tool-result" && part.name === "loginom_dock_action_run" ? [JSON.stringify(part.result)] : [],
      ),
    )
  const offers = (request: LLMRequest) => request.tools.some((item) => item.name === name)

  it.live(
    "are asked for in the reply to the save before the answer, not to a draft on the way, and are stored with their call",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const session = yield* app.create()
        yield* app.prompt(session, [
          work, todos("in_progress", "pending", "pending"), rule("sum"), save("draft"), rule("share"), save("draft-2"),
          todos("completed", "completed", "in_progress"), save("saved"), decide(), save("again"),
          todos("completed", "completed", "completed"), answer,
        ])
        const requests = yield* app.requests(session)
        expect(requests.map(offers)).toEqual([false, ...requests.slice(1).map(() => true)])
        // The request right after the third save: the model reads the note before it answers.
        const read = replies(requests[8])
        expect(read.map((reply) => reply.includes(`Вызови ${name} прямо сейчас`))).toEqual([false, false, true])
        // Nothing was calculated since the report.
        expect(replies(requests.at(-1)!)[3]).not.toContain(name)
        expect(yield* app.calls(session, name)).toEqual([
          expect.objectContaining({ status: "completed", metadata: expect.objectContaining({ loginomDecisions: decisions }) }),
        ])
        expect(yield* app.reminders(session)).toEqual([])
      }),
    timeout,
  )

  it.live(
    "are asked for once more at the end when the turn has no report, and the whole answer after it",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const session = yield* app.create()
        yield* app.prompt(session, [
          work, rule("sum"), save("saved"), answer, decide({ request: [] }), decide(), answer, rule("never"),
        ])
        expect(yield* app.reminders(session)).toEqual([asked])
        expect(yield* app.calls(session, name)).toMatchObject([
          { status: "error", error: { message: expect.stringContaining("request is empty") } },
          { status: "completed" },
        ])
        expect(yield* app.calls(session, "loginom_dock_node_apply")).toHaveLength(1)
        const told = (yield* app.requests(session)).at(-1)!.messages.map(text).join("\n")
        expect(told).toContain(`Вызови ${name} прямо сейчас, ничего не спрашивая`)
        expect(told).toContain("Последним сообщением дай прежний итог целиком")

        const silent = yield* app.create()
        yield* app.prompt(silent, [work, rule("a"), rule("b"), rule("c"), answer, answer, rule("never")])
        expect(yield* app.reminders(silent)).toEqual([asked])

        // The person looks at each step of a build that goes step by step.
        const stepwise = yield* app.create()
        yield* app.prompt(stepwise, [work, rule("a"), rule("b"), answer, rule("never")])
        expect(yield* app.reminders(stepwise)).toEqual([])
      }),
    timeout,
  )

  it.live(
    "are not asked for after a question, or when nothing was calculated",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const session = yield* app.create()
        yield* app.prompt(session, [work, rule("sum"), { text: "Какой порог взять?" }])
        yield* app.prompt(session, [read("rows"), save("saved"), answer])
        expect(yield* app.reminders(session)).toEqual([])
        expect(replies((yield* app.requests(session)).at(-1)!)[0]).not.toContain(name)
      }),
    timeout,
  )

  it.live(
    "come after the open steps and the blocks",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const session = yield* app.create()
        const built = ["paid", "price", "total"].map((id, index, all) => ({
          tool: "loginom_dock_node_apply",
          input: {
            operation_id: id,
            target: { kind: "new", type: "transform.calculator", label: id },
            inputs: index ? [{ source: { node_id: all[index - 1] }, output: 0, input: 0 }] : [],
          },
        }))
        const scenario = { tool: "loginom_dock_prepare", input: { operation_id: "draft", intent: "new_draft" } }
        yield* app.prompt(session, [
          work, scenario, todos("in_progress"), ...built, answer, todos("completed"), answer, answer, decide(), answer,
        ])
        expect(yield* app.reminders(session)).toEqual(["loginom.unfinished", "loginom.blocks", asked])
      }),
    timeout,
  )

  it.live(
    "answer once for a fact about the data: a later turn is not asked for it, but may say more",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const session = yield* app.create()
        const rows = Array.from({ length: 40 }, (_, index) => `А-${100 + index};${index < 2 ? "" : index + 7}`)
        yield* Effect.promise(() => Bun.write(path.join(app.project, "acts.csv"), ["Номер акта;Цена", ...rows, ""].join("\n")))
        const fact = "acts:Цена:empty"
        const data = [{ fact, text: "Акты без цены в потери не вошли", effect: "result" }]
        const question = "Считать акты без цены по средней цене?"
        const profile = { tool: "loginom_file_profile", input: { path: path.join(app.project, "acts.csv") } }
        yield* app.prompt(session, [work, profile, rule("sum"), save("first"), decide(), decide({ data }), decide({ data, question }), answer])
        yield* app.prompt(session, [rule("fix"), save("second"), decide(), rule("fix-2"), decide({ data }), answer])
        const read = replies((yield* app.requests(session)).at(-1)!)
        expect(read.map((reply) => reply.includes(name))).toEqual([true, true])
        expect(read.map((reply) => reply.includes(fact))).toEqual([true, false])
        expect(yield* app.calls(session, name)).toMatchObject([
          { status: "error", error: { message: expect.stringContaining(`data has no item for: ${fact}`) } },
          { status: "error", error: { message: expect.stringContaining("question is missing") } },
          { status: "completed", metadata: { loginomDecisions: { data, question } } },
          { status: "completed", metadata: { loginomDecisions: { data: [] } } },
          // The user has read about it already, so it takes no line from what is new.
          { status: "completed", metadata: { loginomDecisions: { data: [{ ...data[0], effect: "none" }] } } },
        ])
      }),
    timeout,
  )

  it.live(
    "are no way out of unfinished work: with steps still open the report comes back",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const session = yield* app.create()
        yield* app.prompt(session, [
          work, todos("completed", "in_progress", "pending"), rule("sum"), save("draft"), decide(),
          todos("completed", "completed", "in_progress"), decide(), todos("completed", "completed", "completed"), answer,
        ])
        expect(yield* app.calls(session, name)).toMatchObject([
          { status: "error", error: { message: expect.stringContaining("«Шаг 2», «Шаг 3»") } },
          { status: "completed", metadata: { loginomDecisions: { version: 1 } } },
        ])
      }),
    timeout,
  )

  it.live(
    "stay as they were reported when the model reports the same calculation again",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const session = yield* app.create()
        const again = decide({ request: [{ text: "Собрать шаги в блоки", status: "done" }], decisions: [] })
        yield* app.prompt(session, [work, rule("sum"), save("first"), decide(), save("second"), again, answer])
        // A change of the calculation makes room for a new report.
        yield* app.prompt(session, [rule("fix"), save("third"), decide(), rule("fix-2"), decide(), answer])
        const calls = yield* app.calls(session, name)
        expect(calls.map((call) => call.status)).toEqual(["completed", "completed", "completed", "completed"])
        expect(calls.map((call) => JSON.stringify(call).includes('"loginomDecisions"'))).toEqual([true, false, true, true])
      }),
    timeout,
  )

  it.live(
    "are compared with the totals of the earlier turn, which the model is told again",
    () =>
      Effect.gen(function* () {
        const app = yield* boot
        const session = yield* app.create()
        const totals = [{ name: "Потери, руб.", value: "4 683 099,30" }]
        const conclusion = "Сварка теперь выше нормы"
        yield* app.prompt(session, [work, rule("sum"), save("first"), decide(), answer])
        yield* app.prompt(session, [
          rule("fix"), save("second"), decide({ totals: [] }), decide({ totals }), decide({ totals, conclusion }),
          // The person has not read the numbers of this turn yet.
          rule("fix-2"), decide({ totals: [{ ...totals[0], value: "4 700 000,00" }], conclusion }), answer,
        ])
        const line = "Прежние итоги: «Потери, руб.» — 4 351 855,15; дай их в totals под теми же именами."
        const read = replies((yield* app.requests(session)).at(-1)!)
        expect(read.map((reply) => reply.includes(line))).toEqual([false, true])
        const was = { name: "Потери, руб.", before: "4 351 855,15" }
        expect(yield* app.calls(session, name)).toMatchObject([
          { status: "completed" },
          { status: "error", error: { message: expect.stringContaining("totals has no «Потери, руб.»") } },
          { status: "error", error: { message: expect.stringContaining("conclusion is missing") } },
          { status: "completed", metadata: { loginomDecisions: { changes: [{ ...was, after: "4 683 099,30" }] } } },
          { status: "completed", metadata: { loginomDecisions: { changes: [{ ...was, after: "4 700 000,00" }] } } },
        ])
      }),
    timeout,
  )

  for (const [where, agent, activated, metadata, refusal] of [
    ["a fix from the review card", "build", "workflow-refactor", plan, "Tool is not available for this request"],
    ["a review", "build", "package-review", undefined, "LOGINOM_SCOPE_DENIED"],
    ["planning", "plan", "loginom-automation", undefined, "Идёт планирование"],
    ["a conversation that another one started", "build", "loginom-automation", undefined, "Tool is not available for this request"],
  ] as const)
    it.live(
      `are neither asked for nor taken in ${where}`,
      () =>
        Effect.gen(function* () {
          const app = yield* boot
          const session = yield* app.create(agent, where.startsWith("a conversation") ? yield* app.create() : undefined)
          yield* app.prompt(session, [skill(activated), rule("sum"), save("saved"), decide(), answer], metadata)
          const requests = yield* app.requests(session)
          expect(requests.filter(offers)).toEqual([])
          expect(replies(requests.at(-1)!).join()).not.toContain(name)
          expect(yield* app.calls(session, name)).toMatchObject([
            { status: "error", error: { message: expect.stringContaining(refusal) } },
          ])
          expect(yield* app.reminders(session)).not.toContain(asked)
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

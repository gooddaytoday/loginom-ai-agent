import fs from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { describe, expect } from "bun:test"
import { Agent } from "@opencode/core/agent"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { llmClient } from "@opencode/core/effect/app-node-platform"
import { Flag } from "@opencode/core/flag"
import { KV } from "@opencode/core/kv"
import { Model } from "@opencode/core/model"
import { PluginHost } from "@opencode/core/plugin/host"
import { SdkPlugins } from "@opencode/core/plugin/sdk"
import { Provider } from "@opencode/core/provider"
import { Schedule } from "@opencode/core/schedule"
import { Session } from "@opencode/core/session"
import { SessionRestart } from "@opencode/core/session/execution/restart"
import { SessionInbox } from "@opencode/core/session/inbox"
import { SessionTable } from "@opencode/core/session/sql"
import { Tool } from "@opencode/core/tool"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { define } from "@opencode/plugin/effect/plugin"
import { Form } from "@opencode/schema/form"
import { Location } from "@opencode/schema/location"
import { Permission } from "@opencode/schema/permission"
import { table } from "../../loginom-agent/src/permissions"
import { AbsolutePath } from "@opencode/schema/schema"
import { Skill } from "@opencode/schema/skill"
import { Global } from "@opencode/util/global"
import { eq } from "drizzle-orm"
import { Cause, Context, Deferred, Effect, Exit, Fiber, Layer, Schema, type Scope, Stream } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { LanguageModel, LLMClient, type LLMRequest } from "../../ai/src/effect"
import { OpenAIChat } from "../../ai/src/protocols/openai-chat"
import { TestLLM } from "../../ai/src/testing"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { skillDraftMarker } from "../../loginom-agent/src/conversation-skill"
import { Dashboard } from "../../loginom-agent/src/dashboard"
import { ServiceHost } from "../../loginom-agent/src/host"
import { temporaryData } from "../../loginom-agent/test/fixture/temporary-data"
import { resourceInventory } from "../../loginom-runtime/src/resource-inventory.mjs"
import { createEmbeddedRoutes } from "../src/routes"
import { dockTool, scriptedHost } from "./fixture/loginom-dock-host"
import { pluginsLoaded } from "./fixture/routes"

// Loginom access grants and the tool gate of the built-in product plugin `loginom.product` (guarantee G1, stage B2.2),
// on a real server with a scripted model. The spike S1 paths: a direct call, a call from CodeMode `execute`, a subsession,
// a scheduled wake and the granted control. Loginom tools arrive in B2.5, so a harness plugin registers stand-ins with
// the same names and rules, plus a Hub skill. The bundled product skills come from a verified resource catalog, as in an
// installation (B2.4); its verifier needs `npm ci` in `packages/loginom-runtime/client`. A user message carries its
// script as `SCRIPT<json>SCRIPT`: one entry per step (model call).

// A `gated` tool call streams only after the test opens the gate; its step keeps the tools it was offered.
type Step = { tool: string; input?: unknown; gated?: boolean } | { text: string }
const script = (...steps: Step[]) => `SCRIPT<${JSON.stringify(steps)}>SCRIPT`
const probe = "loginom_probe"
// Each test boots a server Location and runs several scripted sessions, and the schedule cases wait out the scheduler's
// real one-second wake: about 1–2 s each locally, too close to the server package's 5 s default on a loaded runner.
const timeout = 30_000
const denied = "LOGINOM_SCOPE_DENIED"
const bundled = ["loginom-automation", "loginom-dashboard", "package-review", "workflow-refactor"]

type PluginContext = Parameters<Parameters<typeof define>[0]["effect"]>[0]

// The bundled catalog under `LOGINOM_AI_AGENT_RESOURCES`: verified, damaged after its manifest was written, or not set.
type Catalog = "verified" | "damaged" | "missing"
// `sources` turns on OpenCode's project and `.claude` skill roots. `files`, relative to the project directory, are
// written before the server starts; the profile lives under `global/config` there and the home directory under `home`.
// `config` is the project config. `dashboard` puts the Location in a dashboard's work folder under the server's data
// root (B2.9b) instead of the project directory; `host` is a scripted Host the server starts first (B2.3).
type Options = {
  directory?: string
  catalog?: Catalog
  sources?: boolean
  files?: Record<string, string>
  config?: Record<string, unknown>
  dashboard?: boolean
  host?: ReturnType<typeof scriptedHost>
}

const boot = (
  extra: (ctx: PluginContext) => Effect.Effect<void, never, Scope.Scope> = () => Effect.void,
  options: Options = {},
) =>
  Effect.gen(function* () {
    const dir = options.directory ?? (yield* tmpdirScoped("loginom-access-")).path
    // The product plugin's own data directory (dashboards, file profiles) is the case's, not the runner's.
    yield* Effect.acquireRelease(
      Effect.promise(() => temporaryData()),
      (data) => Effect.promise(() => data[Symbol.asyncDispose]()),
    )
    const directory = options.dashboard ? yield* dashboardWork : dir
    const location = Location.Ref.make({ directory: AbsolutePath.make(directory) })
    const resources = path.join(dir, "resources")
    const global = path.join(dir, "global")
    yield* Effect.promise(async () => {
      const files = {
        ...Object.fromEntries(
          bundled.map((name) => [
            `resources/skills/${name}/SKILL.md`,
            `---\nname: ${name}\ndescription: Bundled ${name}.\n---\n\nBUNDLED ${name}\n`,
          ]),
        ),
        // The Hub stand-in the harness plugin registers below.
        "hub/loginom-automation/SKILL.md": "---\nname: Loginom automation from Hub\ndescription: Hub\n---\n\nHub\n",
        ...options.files,
      }
      for (const [file, text] of Object.entries(files)) {
        await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true })
        await fs.writeFile(path.join(dir, file), text)
      }
      await Bun.write(
        path.join(resources, "resource-manifest.json"),
        JSON.stringify({ protocol: 1, files: await resourceInventory(resources) }),
      )
      if (options.catalog === "damaged")
        await fs.appendFile(path.join(resources, "skills/loginom-automation/SKILL.md"), "\nTAMPERED\n")
    })
    // The product plugin reads the catalog root when the Location activates, as the service does in an installation.
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const previous = process.env.LOGINOM_AI_AGENT_RESOURCES
        if (options.catalog === "missing") delete process.env.LOGINOM_AI_AGENT_RESOURCES
        else process.env.LOGINOM_AI_AGENT_RESOURCES = resources
        return previous
      }),
      (previous) =>
        Effect.sync(() => {
          if (previous === undefined) delete process.env.LOGINOM_AI_AGENT_RESOURCES
          else process.env.LOGINOM_AI_AGENT_RESOURCES = previous
        }),
    )
    const host = options.host
    if (host)
      yield* Effect.acquireRelease(
        Effect.promise(() => ServiceHost.start({ data: path.join(dir, "data"), connect: host.connect })),
        () => Effect.promise(() => ServiceHost.close()),
      )
    const llm = yield* TestLLM.Test.pipe(Effect.provide(TestLLM.testLayer()))
    // Text answers the scripted model gave, as `<session> <text>`.
    const answered: string[] = []
    const gate = yield* Deferred.make<void>()
    yield* llm.serve((request) => respond(request, answered, gate))
    const model = SessionRunnerModel.resolved(
      LanguageModel.make({ id: "loginom-access-model", provider: "test", route: OpenAIChat.route }),
      {
        capabilities: { tools: true, input: ["text"], output: ["text"] },
        cost: [],
        limit: { context: 200_000, output: 8_192 },
      },
    )
    const context = yield* Layer.build(
      createEmbeddedRoutes(
        {
          // Schedules are on by default in the dev channel.
          app: { channel: "dev", version: "test" },
          database: { path: options.directory ? path.join(dir, "loginom-ai-agent.db") : ":memory:" },
          config: {
            ...(options.sources ? {} : { project: false, claude: false }),
            ...(options.config ? { content: JSON.stringify(options.config) } : {}),
          },
          models: { fetch: false, snapshot: false },
          fs: { filewatcher: false, fff: false },
        },
        [
          // Home and profile live in the test directory, so the machine's own `~/.agents` and `~/.claude` stay out.
          Global.node.replace(
            Global.layerWith({
              home: path.join(dir, "home"),
              config: path.join(global, "config"),
              data: path.join(global, "data"),
              cache: path.join(global, "cache"),
              state: path.join(global, "state"),
              tmp: path.join(global, "tmp"),
              bin: path.join(global, "bin"),
              log: path.join(global, "log"),
              repos: path.join(global, "repos"),
            }),
          ),
          llmClient.replace(Layer.succeed(LLMClient.Service, llm)),
          SessionRunnerModel.node.replace(
            Layer.succeed(SessionRunnerModel.Service, { resolve: () => Effect.succeed(model) }),
          ),
        ],
      ).pipe(Layer.provide(HttpServer.layerServices)),
    )
    const calls: string[] = []
    const prompts: { sessionID: string; skills: string[]; metadata?: Record<string, unknown> }[] = []
    const held = yield* Deferred.make<void>()
    yield* Context.get(context, SdkPlugins.Service).register(
      define({
        id: "test.loginom-access",
        effect: Effect.fnUntraced(function* (ctx) {
          yield* ctx.tool.transform((editor) => {
            // Same rule as the Loginom tools of B2.5; the second keeps CodeMode's default to show the product removes it.
            for (const name of [probe, "loginom_probe_codemode"])
              editor.add({
                name,
                description: `Stand-in Loginom tool ${name}`,
                input: Schema.Struct({}),
                output: Schema.String,
                ...(name === probe ? { options: { codemode: false } } : {}),
                execute: (_input, call) =>
                  Effect.sync(() => {
                    calls.push(`${call.sessionID} ${name}`)
                    return { output: "ran", content: "ran" }
                  }),
              })
            editor.add({
              name: "hold",
              description: "Wait until the test releases the call",
              input: Schema.Struct({}),
              output: Schema.String,
              options: { codemode: false },
              execute: () => Deferred.await(held).pipe(Effect.as({ output: "released", content: "released" })),
            })
          })
          // A Hub skill under its own ID; a product name itself belongs to the bundled catalog (G6).
          yield* ctx.skill.transform((editor) => {
            editor.add(
              Skill.Info.make({
                id: Skill.ID.make("hub.loginom-automation"),
                name: Skill.Name.make("Loginom automation from Hub"),
                description: "Loginom automation from Hub",
                path: AbsolutePath.make(path.join(dir, "hub/loginom-automation/SKILL.md")),
                content: "Hub",
              }),
            )
          })
          // Runs before the product's hook, so it sees each admitted prompt as the client sent it.
          yield* ctx.session.hook("prompt", (event) =>
            Effect.sync(() => {
              prompts.push({
                sessionID: event.sessionID,
                skills: (event.prompt.skills ?? []).map((skill) => skill.id),
                metadata: event.metadata,
              })
            }),
          )
          yield* extra(ctx)
        }),
      }),
    )
    // The server process runs the scheduler (`process.ts`); the embedded routes do not.
    yield* Effect.forkScoped(Context.get(context, Schedule.Service).run)
    const sessions = Context.get(context, Session.Service)
    const handler = Context.get(context, HttpRouter.HttpRouter)
      .asHttpEffect()
      .pipe(HttpEffect.toWebHandlerWith(context))
    const post = (route: string, body: unknown) =>
      Effect.promise(() =>
        handler(
          new Request(`http://opencode.local${route}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
        ),
      )
    const create = (title: string) =>
      sessions
        .create({ title, agent: Agent.ID.make("build"), model: model.ref, location })
        .pipe(Effect.map((s) => s.id))
    const prompt = (sessionID: Session.ID, text: string, skills?: string[]) =>
      sessions
        .prompt({ sessionID, text, skills: skills?.map((id) => ({ id: Skill.ID.make(id) })) })
        .pipe(Effect.andThen(sessions.wait(sessionID)))
    // The wizard's RPC. Before a Location's first work its RPC routes are not registered yet (spike S7).
    const wizard = (sessionID: Session.ID, profile: string, text: string) =>
      Effect.gen(function* () {
        const route = `/api/rpc/loginom.runner/start?location[directory]=${encodeURIComponent(directory)}`
        const output = yield* until(() =>
          post(route, { input: { sessionID, profile, text } }).pipe(
            Effect.flatMap((response) =>
              Effect.promise(() => response.text()).pipe(
                Effect.map((body) =>
                  response.status === 200
                    ? JSON.parse(body)
                    : body.includes("rpc.unavailable")
                      ? undefined
                      : { status: response.status, body },
                ),
              ),
            ),
          ),
        )
        yield* sessions.wait(sessionID)
        return output
      })
    const requests = (sessionID: Session.ID) =>
      llm
        .requests()
        .pipe(Effect.map((all) => all.filter((request) => header(request) === sessionID && request.tools.length > 0)))
    const ran = (sessionID: Session.ID) => calls.filter((call) => call.startsWith(`${sessionID} `)).length
    // The skill catalog over HTTP, once the Location's plugins have loaded (the server does not wait for them).
    const skills = pluginsLoaded(context, directory).pipe(
      Effect.andThen(
        Effect.promise(() =>
          handler(new Request(`http://opencode.local/api/skill?location[directory]=${encodeURIComponent(directory)}`)),
        ),
      ),
      Effect.flatMap((response) => Effect.promise(() => response.json())),
      Effect.map((body) => Schema.decodeUnknownSync(Schema.Struct({ data: Schema.Array(Skill.Info) }))(body).data),
    )
    const forms = (sessionID: Session.ID) =>
      Effect.promise(async () => {
        const response = await handler(new Request(`http://opencode.local/api/session/${sessionID}/form`))
        expect(response.status).toBe(200)
        return Schema.decodeUnknownSync(Schema.Struct({ data: Schema.Array(Form.Info) }))(await response.json()).data
      })
    const permissions = (sessionID: Session.ID) =>
      Effect.promise(async () => {
        const response = await handler(new Request(`http://opencode.local/api/session/${sessionID}/permission`))
        expect(response.status).toBe(200)
        return Schema.decodeUnknownSync(Schema.Struct({ data: Schema.Array(Permission.Request) }))(
          await response.json(),
        ).data
      })
    const deleteForm = (sessionID: Session.ID, formID: Form.ID, message: string) =>
      handler(
        new Request(
          `http://opencode.local/api/session/${sessionID}/form/${formID}?message=${encodeURIComponent(message)}`,
          { method: "DELETE" },
        ),
      )
    return {
      context,
      sessions,
      directory,
      create,
      prompt,
      wizard,
      post,
      forms,
      permissions,
      deleteForm,
      skills,
      requests,
      ran,
      answered,
      handler,
      prompts,
      held,
      gate,
      resources,
    }
  })

// A dashboard's folder with its `work` folder, under the root the product plugin reads: the case's temporary data
// directory (`boot`). Removed after the case.
const dashboardWork = Effect.acquireRelease(
  Effect.promise(async () => {
    await fs.mkdir(Dashboard.root(), { recursive: true })
    const folder = await fs.mkdtemp(path.join(Dashboard.root(), "access-"))
    await fs.mkdir(path.join(folder, "work"))
    return folder
  }),
  (folder) => Effect.promise(() => fs.rm(folder, { recursive: true, force: true })),
).pipe(Effect.map((folder) => path.join(folder, "work")))

it.live(
  "package access and package schema answer under separate public RPC IDs",
  () =>
    Effect.gen(function* () {
      const test = yield* boot(undefined, { catalog: "missing" })
      const sessionID = yield* test.create("package access")
      yield* test.skills
      const packagePath = "/user/shared/plan.lgp"
      const at = `location[directory]=${encodeURIComponent(test.directory)}`
      const access = yield* test.post(`/api/rpc/loginom.package-access/recheck?${at}`, {
        input: { sessionID, packagePath },
      })
      expect(access.status).toBe(200)
      expect(yield* Effect.promise(() => access.json())).toEqual({ output: { kind: "unavailable", packagePath } })
      const other = yield* tmpdirScoped("package-access-other-")
      const foreign = yield* test.sessions
        .create({
          title: "another location",
          agent: Agent.ID.make("build"),
          model: { providerID: Provider.ID.make("test"), id: Model.ID.make("fixture") },
          location: Location.Ref.make({ directory: AbsolutePath.make(other.path) }),
        })
        .pipe(Effect.map((session) => session.id))
      const denied = yield* test.post(`/api/rpc/loginom.package-access/recheck?${at}`, {
        input: { sessionID: foreign, packagePath },
      })
      expect(denied.status).not.toBe(200)
      const schema = yield* test.post(`/api/rpc/loginom.package/schema?${at}`, { input: { sessionID } })
      expect(schema.status).toBe(200)
      expect(yield* Effect.promise(() => schema.json())).toEqual({ output: { snapshot: null } })
    }).pipe(Effect.provideService(Flag.Overrides, undefined)),
  timeout,
)

it.live(
  "denying the save permission group refuses package copy RPCs before acquiring a Host",
  () =>
    Effect.gen(function* () {
      const host = scriptedHost()
      const test = yield* boot(undefined, { catalog: "missing", host })
      const sessionID = yield* test.create("package copy permissions")
      yield* test.skills
      const at = `location[directory]=${encodeURIComponent(test.directory)}`
      const revision = "a".repeat(64)
      const operationId = crypto.randomUUID()
      const requests = [
        { action: "save-version", revision },
        { action: "save-version", operationId },
        { action: "check-save", revision, copyPath: "/user/copy.lgp" },
      ]
      const post = ({ action, ...target }: typeof requests[number]) =>
        test.post(`/api/rpc/loginom.package-copy/${action}?${at}`, { input: { sessionID, ...target } })
      for (const request of requests) {
        const response = yield* post(request)
        expect(yield* Effect.promise(() => response.json())).toMatchObject({ _tag: "RpcError", type: "state_check_required" })
      }
      expect(host.requests("packageCopy")).toMatchObject(requests)
      yield* test.sessions.setPermissions({
        sessionID,
        permissions: table.filter(({ kind }) => kind === "save").map(({ action, resource }) => ({
          action, resource, effect: "deny" as const,
        })),
      })
      for (const request of requests) {
        const response = yield* post(request)
        expect(yield* Effect.promise(() => response.json())).toMatchObject({ _tag: "RpcError", type: "access_denied" })
      }
      expect(host.requests("packageCopy")).toHaveLength(requests.length)
    }).pipe(Effect.provideService(Flag.Overrides, undefined)),
  timeout,
)

it.live(
  "package copy undo and discard require an explicit target and forward it to the Host",
  () =>
    Effect.gen(function* () {
      const host = scriptedHost()
      const test = yield* boot(undefined, { catalog: "missing", host })
      const sessionID = yield* test.create("package copy targets")
      yield* test.skills
      const at = `location[directory]=${encodeURIComponent(test.directory)}`
      const path = "/user/Продажи — v2.lgp"
      const recordID = "a".repeat(64)
      const revision = "b".repeat(64)
      const undo = (target: { path: string; recordID?: string }) =>
        test.post(`/api/rpc/loginom.package-copy/undo-save?${at}`, { input: { sessionID, ...target } })
      const discard = (target: { revision?: string }) =>
        test.post(`/api/rpc/loginom.package-copy/discard?${at}`, { input: { sessionID, ...target } })

      expect((yield* undo({ path })).status).toBe(400)
      expect((yield* discard({})).status).toBe(400)
      expect(host.requests("packageCopy")).toHaveLength(0)
      const undoReply = yield* undo({ path, recordID })
      const discardReply = yield* discard({ revision })
      for (const response of [undoReply, discardReply]) {
        expect(yield* Effect.promise(() => response.json())).toMatchObject({ _tag: "RpcError", type: "state_check_required" })
      }
      expect(host.requests("packageCopy")).toMatchObject([
        { action: "undo-save", path, recordID },
        { action: "discard", revision },
      ])
    }).pipe(Effect.provideService(Flag.Overrides, undefined)),
  timeout,
)

describe("loginom.product access and tool gate (G1)", () => {
  it.live(
    "a stopped Loginom call keeps the partial result returned by the Host",
    () =>
      Effect.gen(function* () {
        const started = Promise.withResolvers<void>()
        const stopped = Promise.withResolvers<void>()
        const partial = "partial work from Loginom"
        const host = scriptedHost({
          catalog: () => [dockTool("dock_node_apply")],
          call: async () => {
            started.resolve()
            await stopped.promise
            await Bun.sleep(50)
            return { content: [{ type: "text", text: partial }] }
          },
          interrupt: () => stopped.resolve(),
        })
        const test = yield* boot(undefined, { catalog: "missing", host })
        const sessionID = yield* test.create("cooperative stop")
        const turn = yield* Effect.forkScoped(
          test.wizard(
            sessionID,
            "loginom-automation",
            script({ tool: "loginom_dock_node_apply", input: { path: "node" } }, { text: "must not continue" }),
          ),
        )
        yield* Effect.promise(() => started.promise)
        yield* test.sessions.interrupt(sessionID)
        yield* Fiber.join(turn)
        const messages = yield* test.sessions.messages({ sessionID })
        const call = messages
          .flatMap((message) => (message.type === "assistant" ? message.content : []))
          .find((part) => part.type === "tool" && part.name === "loginom_dock_node_apply")
        expect(call).toMatchObject({ state: { status: "completed", content: [{ type: "text", text: partial }] } })
        expect(yield* test.requests(sessionID)).toHaveLength(1)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "the third identical Loginom call pauses for a decision across waits and status checks",
    () =>
      Effect.gen(function* () {
        const applyTool = dockTool("dock_node_apply")
        const host = scriptedHost({
          catalog: () => [
            {
              ...applyTool,
              inputSchema: { type: "object", required: ["host_context_token"], additionalProperties: true },
            },
            ...["dock_prepare", "dock_node_wait", "dock_node_status", "dock_operation_inspect"].map((name) =>
              dockTool(name),
            ),
          ],
        })
        const test = yield* boot(undefined, { catalog: "missing", host })
        const sessionID = yield* test.create("repeats")
        const other = yield* test.create("independent repeats")
        const tool = "loginom_dock_node_apply"
        const step = { tool, input: { parameters: { filter: { path: "one.csv", rows: 2 } }, operation_id: "one" } }
        const reordered = { tool, input: { operation_id: "two", parameters: { filter: { rows: 2, path: "one.csv" } } } }
        const third = { tool, input: { ...step.input, operation_id: "three" } }
        const different = { tool, input: { ...step.input, parameters: { filter: { path: "two.csv", rows: 2 } } } }
        const executed = () => host.requests("call").filter((input) => input.name === "dock_node_apply").length
        const start = (...steps: Step[]) => test.wizard(sessionID, "loginom-automation", script(...steps))
        const question = (id = sessionID) => until(() => test.forms(id).pipe(Effect.map((forms) => forms[0])))
        const reply = (id: Form.ID, answer: Form.Answer) =>
          test.post(`/api/session/${sessionID}/form/${id}/reply`, { answer })

        const wait = { tool: "loginom_dock_node_wait", input: { path: "one" } }
        const status = { tool: "loginom_dock_node_status", input: { path: "two" } }
        const continued = yield* Effect.forkScoped(
          start(step, wait, reordered, wait, status, third, { text: "continued" }),
        )
        const confirmation = yield* question()
        expect(confirmation.metadata?.timelineGroup).toMatchObject({
          attempt: 3,
          formID: confirmation.id,
          summary: "Агент дважды вызвал применение настроек узла Loginom с теми же параметрами",
        })
        expect(host.requests("call").map((input) => input.name)).toEqual([
          "dock_node_apply",
          "dock_node_wait",
          "dock_node_apply",
          "dock_node_wait",
          "dock_node_status",
        ])

        const replies = yield* Effect.all(
          [reply(confirmation.id, { decision: "continue" }), reply(confirmation.id, { decision: "continue" })],
          { concurrency: "unbounded" },
        )
        expect(replies.some((response) => response.status === 204)).toBe(true)
        yield* Fiber.join(continued)
        expect(executed()).toBe(3)
        expect(yield* test.forms(sessionID)).toEqual([])

        yield* start(step, step, different, different, { text: "different paths" })
        expect(executed()).toBe(7)
        expect(yield* test.forms(sessionID)).toEqual([])

        const hinted = yield* Effect.forkScoped(start(step, step, step, step, { text: "hinted" }))
        const hintForm = yield* question()
        expect(executed()).toBe(9)
        expect((yield* reply(hintForm.id, { decision: "hint", hint: "Проверь только заголовок" })).status).toBe(204)
        yield* Fiber.join(hinted)
        expect(executed()).toBe(9)
        expect(JSON.stringify(yield* test.requests(sessionID))).toContain("Проверь только заголовок")
        expect(yield* test.forms(sessionID)).toEqual([])

        const noninteractive = yield* Effect.forkScoped(
          test.wizard(other, "loginom-automation", script(step, step, step, { text: "noninteractive" })),
        )
        const otherRepeat = yield* question(other)
        const feedback =
          "This non-interactive run cannot ask the user questions, so the question was cancelled. Continue without an answer; make reasonable assumptions and state them."
        const cancelled = yield* Effect.promise(() => test.deleteForm(other, otherRepeat.id, feedback))
        expect(cancelled.status).toBe(204)
        yield* Fiber.join(noninteractive)
        const otherMessages = JSON.stringify((yield* test.requests(other)).at(-1)?.messages)
        expect(otherMessages).toContain("Остановлено: третий одинаковый вызов подряд")
        expect(otherMessages).not.toContain("make reasonable assumptions")
        expect(executed()).toBe(11)

        const interrupted = yield* Effect.forkScoped(start(step, step, step, { text: "not executed" }))
        yield* question()
        const response = yield* test.post(`/api/session/${sessionID}/interrupt`, {})
        expect(response.status).toBe(200)
        yield* Fiber.join(interrupted)
        expect(executed()).toBe(13)
        expect(yield* test.forms(sessionID)).toEqual([])

        const beforePolling = host.requests("call").length
        const polling = ["dock_prepare", "dock_node_wait", "dock_operation_inspect"].flatMap((name) =>
          Array.from({ length: 3 }, () => ({ tool: `loginom_${name}`, input: { path: "same" } })),
        )
        yield* start(step, step, ...polling, step, { text: "polling and repeated prepare never ask" })
        expect(executed()).toBe(16)
        for (const name of ["dock_prepare", "dock_node_wait", "dock_operation_inspect"])
          expect(
            host
              .requests("call")
              .slice(beforePolling)
              .filter((input) => input.name === name),
          ).toHaveLength(3)

        const exportStep = { tool, input: { ...step.input, target: { type: "exports.csv" } } }
        const exportRun = yield* Effect.forkScoped(
          start(exportStep, exportStep, exportStep, { text: "permission refused" }),
        )
        const permission = () =>
          until(() =>
            test
              .permissions(sessionID)
              .pipe(Effect.map((requests) => requests.find((request) => request.action === tool))),
          )
        const decide = (id: string, decision: "once" | "reject") =>
          test.post(`/api/session/${sessionID}/permission/${id}/reply`, { decision })
        for (let previous = 0; previous < 2; previous++) {
          expect((yield* decide((yield* permission()).id, "once")).status).toBe(204)
          yield* until(() => Effect.succeed(executed() === 17 + previous ? true : undefined))
        }
        expect((yield* reply((yield* question()).id, { decision: "continue" })).status).toBe(204)
        const afterConsent = yield* permission()
        expect(afterConsent.resources).toEqual(["exports.csv"])
        expect(executed()).toBe(18)
        expect((yield* decide(afterConsent.id, "reject")).status).toBe(204)
        yield* Fiber.join(exportRun)
        expect(executed()).toBe(18)

        const stopped = yield* Effect.forkScoped(start(step, reordered, third, { text: "stopped run resumed" }))
        const repeat = yield* question()
        const queued = yield* test.sessions.prompt({
          sessionID,
          text: script({ text: "queued run resumed" }),
          delivery: "queue",
        })
        expect((yield* reply(repeat.id, { decision: "stop" })).status).toBe(204)
        yield* Fiber.join(stopped)
        expect(executed()).toBe(20)
        expect(yield* test.forms(sessionID)).toEqual([])
        expect((yield* test.sessions.inbox(sessionID)).map((item) => item.id)).toContain(queued.id)
        expect(test.answered.join("\n")).not.toMatch(/stopped run resumed|queued run resumed/)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "denying the repeat question blocks later identical calls before dispatch",
    () =>
      Effect.gen(function* () {
        const host = scriptedHost({ catalog: () => [dockTool("dock_node_apply")] })
        const test = yield* boot(undefined, { catalog: "missing", host })
        const sessionID = yield* test.create("denied repeat question")
        yield* test.sessions.setPermissions({
          sessionID,
          permissions: [{ action: "question", resource: "*", effect: "deny" }],
        })
        const apply = { tool: "loginom_dock_node_apply", input: { path: "same" } }

        yield* test.wizard(sessionID, "loginom-automation", script(apply, apply, apply, apply, { text: "done" }))

        expect(host.requests("call").map((input) => input.name)).toEqual(["dock_node_apply", "dock_node_apply"])
        expect(yield* test.forms(sessionID)).toEqual([])
        expect(JSON.stringify((yield* test.requests(sessionID)).at(-1)?.messages)).toContain("Остановлено")
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "S1: without a grant a Loginom tool is hidden and rejected, directly, from CodeMode and with permissive session rules",
    () =>
      Effect.gen(function* () {
        const test = yield* boot()
        const direct = yield* test.create("direct")
        yield* test.prompt(direct, script({ tool: probe }, { text: "end" }))
        const [first, second] = yield* test.requests(direct)
        expect(names(first)).not.toContain(probe)
        expect(names(first)).not.toContain("loginom_probe_codemode")
        // The terminal is off by default (B2.6a), so `shell` is not offered.
        expect(names(first)).toEqual(expect.arrayContaining(["read", "subagent", "skill"]))
        // The CodeMode catalog in the instructions never names a tool that needs a grant (spike S1 finding).
        expect(system(first)).not.toContain("loginom_probe")
        expect(JSON.stringify(second.messages)).toContain(denied)
        expect(test.ran(direct)).toBe(0)
        // A side question (`session.generate`, `/btw`) offers the session's tools too; the same filter applies.
        yield* test.sessions.generate({ sessionID: direct, prompt: "summary" })
        const asked = yield* test.requests(direct)
        expect(asked).toHaveLength(3)
        expect(names(asked[2])).not.toContain(probe)
        // So does a manual compaction.
        yield* test.sessions.compact({ sessionID: direct })
        yield* test.sessions.wait(direct)
        const compacted = (yield* test.requests(direct)).slice(3)
        expect(compacted.length).toBeGreaterThan(0)
        for (const request of compacted) expect(names(request)).not.toContain(probe)

        const codemode = yield* test.create("codemode")
        yield* test.prompt(
          codemode,
          script(
            { tool: "execute", input: { code: "return await tools.loginom_probe_codemode({})" } },
            { text: "end" },
          ),
        )
        expect(names((yield* test.requests(codemode))[0])).toContain("execute")
        expect(test.ran(codemode)).toBe(0)

        // A client may set any session rules; they neither show nor run a tool that needs a grant. Denying `execute`
        // turns CodeMode tools into direct ones.
        for (const permissions of [
          [{ action: "*", resource: "*", effect: "allow" as const }],
          [
            { action: "*", resource: "*", effect: "allow" as const },
            { action: "execute", resource: "*", effect: "deny" as const },
          ],
        ]) {
          const ruled = yield* test.create("rules")
          yield* test.sessions.setPermissions({ sessionID: ruled, permissions })
          yield* test.prompt(ruled, script({ tool: probe }, { tool: "loginom_probe_codemode" }, { text: "end" }))
          const seen = yield* test.requests(ruled)
          for (const request of seen) {
            expect(names(request)).not.toContain(probe)
            expect(names(request)).not.toContain("loginom_probe_codemode")
          }
          expect(JSON.stringify(seen.at(-1)?.messages)).toContain(denied)
          expect(test.ran(ruled)).toBe(0)
        }
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "the wizard, a user command and the agent itself grant access; Hub skills do not",
    () =>
      Effect.gen(function* () {
        const test = yield* boot()
        // Wizard: the RPC grants one prompt.
        const wizard = yield* test.create("wizard")
        expect(yield* test.wizard(wizard, "loginom-automation", script({ tool: probe }, { text: "end" }))).toEqual({
          output: { granted: true },
        })
        expect(names((yield* test.requests(wizard))[0])).toContain(probe)
        expect(test.ran(wizard)).toBe(1)
        // Owner decision skill-grant-persist-new-client (0.4 skill-activation-persist): the next prompt of the same chat
        // keeps the automation grant. An attached review makes a later task read-only and replaces the kept grant.
        yield* test.prompt(wizard, script({ tool: probe }, { text: "end" }))
        expect(test.ran(wizard)).toBe(2)
        yield* test.prompt(wizard, script({ tool: probe }, { text: "end" }), ["package-review"])
        yield* test.prompt(wizard, script({ tool: probe }, { text: "end" }))
        expect(test.ran(wizard)).toBe(2)

        // User command: the bundled skill attached to the prompt.
        const command = yield* test.create("command")
        yield* test.prompt(command, script({ tool: probe }, { text: "end" }), ["loginom-automation"])
        expect(test.ran(command)).toBe(1)

        // The agent loads the bundled skill in an ordinary conversation (decision 11); the tool appears in the next step.
        const agent = yield* test.create("agent")
        yield* test.prompt(
          agent,
          script({ tool: "skill", input: { id: "loginom-automation" } }, { tool: probe }, { text: "end" }),
        )
        const [before, after] = yield* test.requests(agent)
        expect(names(before)).not.toContain(probe)
        expect(names(after)).toContain(probe)
        expect(test.ran(agent)).toBe(1)
        // The agent's own activation is kept for the chat's next prompt too, such as an answer to its question.
        yield* test.prompt(agent, script({ tool: probe }, { text: "end" }))
        expect(test.ran(agent)).toBe(2)

        // A Hub skill grants nothing, attached by the user or loaded by the agent.
        const hub = yield* test.create("hub")
        yield* test.prompt(hub, script({ tool: probe }, { text: "end" }), ["hub.loginom-automation"])
        yield* test.prompt(
          hub,
          script({ tool: "skill", input: { id: "hub.loginom-automation" } }, { tool: probe }, { text: "end" }),
        )
        expect(test.ran(hub)).toBe(0)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  // Hunt p2a (27.12.2026): the agent loaded package-review and six seconds later loginom-automation. The second skill
  // answered as loaded, but its tools never came, in that turn or in the next ones, and the agent told the person that
  // Loginom had no tool for their files.
  it.live(
    "the last skill the agent loads itself decides its tools; a review the person attached stays read-only",
    () =>
      Effect.gen(function* () {
        const test = yield* boot()
        const load = (id: string) => ({ tool: "skill", input: { id } })
        const own = yield* test.create("own review")
        yield* test.prompt(own, script(load("package-review"), load("loginom-automation"), { tool: probe }, load("package-review"), { text: "end" }))
        const steps = (yield* test.requests(own)).map(names)
        expect(steps.map((tools) => [tools.includes("loginom_package_review_report"), tools.includes(probe)])).toEqual([
          [false, false], [true, false], [false, true], [false, true], [true, false],
        ])
        expect(test.ran(own)).toBe(1)

        const next = yield* test.create("next prompt")
        yield* test.prompt(next, script(load("package-review"), load("loginom-automation"), { text: "end" }))
        yield* test.prompt(next, script({ tool: probe }, { text: "end" }))
        expect(test.ran(next)).toBe(1)

        const attached = yield* test.create("attached review")
        yield* test.prompt(attached, script(load("loginom-automation"), { tool: probe }, { text: "end" }), ["package-review"])
        expect(names((yield* test.requests(attached)).at(-1))).toContain("loginom_package_review_report")
        expect(test.ran(attached)).toBe(0)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a review chat keeps its read-only review tools for the next prompt; a review plan starts without them",
    () =>
      Effect.gen(function* () {
        const test = yield* boot()
        // Owner decision skill-grant-persist-new-client: a follow-up such as «проверь открытый пакет» continues the
        // attached review with its tools and without the automation tools.
        const review = yield* test.create("review")
        yield* test.prompt(review, script({ text: "end" }), ["package-review"])
        yield* test.prompt(review, script({ tool: probe }, { text: "end" }))
        const followUp = (yield* test.requests(review)).at(-1)
        expect(names(followUp)).toEqual(expect.arrayContaining(["loginom_package_inspect", "loginom_package_find"]))
        expect(names(followUp)).not.toContain(probe)
        expect(test.ran(review)).toBe(0)
        // «Исправить» sends a review plan: that task starts outside the read-only review, so workflow-refactor can grant it.
        yield* test.sessions.prompt({
          sessionID: review,
          text: script({ text: "end" }),
          metadata: { loginomPackageReviewPlan: {
            version: 1, reviewTurnID: "review", packagePath: "/user/Продажи.lgp", packageName: "Продажи.lgp",
            mode: "batch", selected: [], customItems: ["выровнять узлы"],
          } },
        }).pipe(Effect.andThen(test.sessions.wait(review)))
        const plan = (yield* test.requests(review)).at(-1)
        expect(names(plan)).not.toContain("loginom_package_inspect")
        expect(JSON.stringify(plan)).toContain("The user submitted a package review plan")
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "S1: a subsession and a fork do not inherit a grant",
    () =>
      Effect.gen(function* () {
        const test = yield* boot()
        // Automation cannot start subagents at all.
        const granted = yield* test.create("granted parent")
        yield* test.wizard(
          granted,
          "loginom-automation",
          script(
            { tool: "subagent", input: { agent: "general", description: "child", prompt: script({ text: "x" }) } },
            { text: "end" },
          ),
        )
        expect(names((yield* test.requests(granted))[0])).not.toContain("subagent")
        expect(JSON.stringify((yield* test.requests(granted))[1]?.messages)).toContain(denied)

        // A child started before the parent's grant runs without it.
        const parent = yield* test.create("parent")
        yield* test.prompt(
          parent,
          script(
            {
              tool: "subagent",
              input: { agent: "general", description: "child", prompt: script({ text: "child ready" }) },
            },
            { text: "end" },
          ),
        )
        const children = (yield* test.sessions.list({ parentID: parent })).data
        expect(children).toHaveLength(1)
        const child = children[0].id
        yield* test.wizard(parent, "loginom-automation", script({ tool: probe }, { text: "end" }))
        expect(test.ran(parent)).toBe(1)
        yield* test.prompt(child, script({ tool: probe }, { text: "end" }))
        expect(test.ran(child)).toBe(0)

        // A fork of a granted session runs without the grant. A synthetic message wakes it without a prompt, and the
        // same kind of message keeps the parent's grant: it is not a new task.
        const original = yield* test.create("original")
        yield* test.prompt(original, script({ tool: probe }, { text: "end" }), ["loginom-automation"])
        const fork = yield* test.sessions.fork({ sessionID: original })
        yield* test.sessions.synthetic({ sessionID: fork.id, text: script({ tool: probe }, { text: "end" }) })
        yield* until(() => Effect.succeed(test.answered.includes(`${fork.id} end`) ? true : undefined))
        yield* test.sessions.wait(fork.id)
        expect(test.ran(fork.id)).toBe(0)
        yield* test.prompt(fork.id, script({ tool: probe }, { text: "own prompt" }), ["loginom-automation"])
        expect(test.ran(fork.id)).toBe(1)
        yield* test.sessions.synthetic({
          sessionID: original,
          text: script({ tool: probe }, { text: "synthetic end" }),
        })
        yield* until(() => Effect.succeed(test.answered.includes(`${original} synthetic end`) ? true : undefined))
        yield* test.sessions.wait(original)
        expect(test.ran(original)).toBe(2)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "S1: a scheduled wake runs without the grant, after the granted execution and while it still runs",
    () =>
      Effect.gen(function* () {
        const test = yield* boot()
        const schedule = (sessionID: Session.ID, text: string) =>
          test
            .post("/api/experimental/schedule", { sessionID, when: { in: "1 second" }, prompt: text })
            .pipe(Effect.tap((response) => Effect.sync(() => expect(response.status).toBe(200))))
        const woke = (sessionID: Session.ID) =>
          until(() => Effect.succeed(test.answered.includes(`${sessionID} wake end`) ? true : undefined))
        // After: the granted execution has ended when the wake arrives.
        const after = yield* test.create("after")
        yield* test.wizard(after, "loginom-automation", script({ tool: probe }, { text: "end" }))
        expect(test.ran(after)).toBe(1)
        yield* schedule(after, script({ tool: probe }, { text: "wake end" }))
        yield* woke(after)
        yield* test.sessions.wait(after)
        expect(test.ran(after)).toBe(1)

        // During: the wake joins the granted execution as a steer prompt.
        const during = yield* test.create("during")
        const run = yield* test
          .wizard(during, "loginom-automation", script({ tool: probe }, { tool: "hold" }, { text: "granted end" }))
          .pipe(Effect.forkScoped)
        yield* until(() => test.requests(during).pipe(Effect.map((all) => (all.length >= 2 ? true : undefined))))
        expect(test.ran(during)).toBe(1)
        yield* schedule(during, script({ tool: probe }, { text: "wake end" }))
        // The wake is admitted while `hold` still runs; it is delivered at the next step boundary of the same execution.
        yield* until(() =>
          Effect.succeed(
            test.prompts.some((item) => item.sessionID === during && item.metadata?.schedule) ? true : undefined,
          ),
        )
        yield* Deferred.succeed(test.held, undefined)
        yield* woke(during)
        yield* test.sessions.wait(during)
        yield* Fiber.join(run)
        expect(test.ran(during)).toBe(1)
        // The wake took the next step of the same execution: the granted script never reached its last entry.
        expect(test.answered).not.toContain(`${during} granted end`)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )
  it.live(
    "editing queued local files over HTTP keeps the active Loginom grant and sends only current file guidance",
    () =>
      Effect.gen(function* () {
        const test = yield* boot(undefined, { files: { "kept.db": "kept data", "removed.db": "removed data" } })
        const sessionID = yield* test.create("edit queued files")
        const local = (name: string) => ({ uri: pathToFileURL(path.resolve(test.resources, "..", name)).href })
        const kept = yield* test.sessions.prompt({
          sessionID,
          text: "initial kept prompt",
          files: [local("kept.db")],
          delivery: "queue",
          resume: false,
        })
        const removed = yield* test.sessions.prompt({
          sessionID,
          text: "initial removed prompt",
          files: [local("removed.db")],
          delivery: "steer",
          resume: false,
        })
        yield* test.sessions.queueInbox({ sessionID, inboxID: removed.id })
        const edit = (
          inboxID: string,
          body: { text: string; files?: { uri: string }[]; metadata?: Record<string, unknown> },
        ) =>
          Effect.promise(async () => {
            const response = await test.handler(
              new Request(`http://opencode.local/api/session/${sessionID}/inbox/${inboxID}`, {
                method: "PUT",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
              }),
            )
            expect(response.status).toBe(204)
          })
        const run = yield* test
          .wizard(sessionID, "loginom-automation", script({ tool: probe, gated: true }, { text: "granted end" }))
          .pipe(Effect.forkScoped)
        const first = yield* until(() => test.requests(sessionID).pipe(Effect.map((all) => all[0])))
        expect(names(first)).toContain(probe)
        expect(JSON.stringify(first.messages)).not.toContain("Attached local data reference:")
        yield* edit(kept.id, { text: "first edit", files: [local("kept.db")] })
        const queued = yield* test.sessions.inbox(sessionID)
        const metadata = (id: string) => {
          const item = queued.find((entry) => entry.id === id)
          return item?.type === "user" ? item.payload.metadata : undefined
        }
        const removedText = script({ text: "removed after edits" })
        yield* edit(kept.id, { text: "", files: [local("kept.db")], metadata: metadata(kept.id) })
        yield* edit(removed.id, { text: removedText, metadata: metadata(removed.id) })
        yield* Deferred.succeed(test.gate, undefined)
        yield* Fiber.join(run)
        expect(test.ran(sessionID)).toBe(1)

        for (const [row, needle] of [
          [kept, "kept.db. Use loginom_file_admit"],
          [removed, removedText],
        ] as const) {
          if ((yield* test.sessions.inbox(sessionID)).some((item) => item.id === row.id))
            yield* test.sessions.resume(sessionID)
          const request = yield* until(() =>
            test
              .requests(sessionID)
              .pipe(
                Effect.map((requests) =>
                  requests.find((item) => item.messages.some((message) => text(message).includes(needle))),
                ),
              ),
          )
          const contents = request.messages.map(text).join("\n")
          expect(contents).toContain(needle)
          expect(contents.match(/kept\.db\. Use loginom_file_admit/g)).toHaveLength(1)
          expect(contents).not.toContain("removed.db")
          yield* test.sessions.wait(sessionID)
        }

        const history = yield* test.sessions.messages({ sessionID })
        expect(history.find((item) => item.id === kept.id)).toMatchObject({ type: "user", text: "" })
        expect(
          history.filter((item) => item.type === "synthetic" && item.metadata?.loginom_attachment_reference),
        ).toEqual([])
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "editing a queued skill mention changes only the delivered task's Loginom grant",
    () =>
      Effect.gen(function* () {
        const test = yield* boot()
        const sessionID = yield* test.create("edit queued skill")
        const skill = { id: Skill.ID.make("loginom-automation") }
        const edit = (inboxID: string, body: { text: string; skills: Array<typeof skill> }) =>
          Effect.promise(async () => {
            const response = await test.handler(
              new Request(`http://opencode.local/api/session/${sessionID}/inbox/${inboxID}`, {
                method: "PUT",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
              }),
            )
            expect(response.status).toBe(204)
          })
        const run = yield* test
          .wizard(sessionID, "loginom-automation", script({ tool: probe, gated: true }, { text: "active end" }))
          .pipe(Effect.forkScoped)
        const first = yield* until(() => test.requests(sessionID).pipe(Effect.map((all) => all[0])))
        expect(names(first)).toContain(probe)

        const mention = "@loginom-automation"
        const row = yield* test.sessions.prompt({
          sessionID,
          text: `${mention} initial request`,
          skills: [{ ...skill, mention: { text: mention, start: 0, end: mention.length } }],
          delivery: "steer",
          resume: false,
        })
        const moved = yield* Effect.promise(() =>
          test.handler(
            new Request(`http://opencode.local/api/session/${sessionID}/inbox/${row.id}`, {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ delivery: "queue" }),
            }),
          ),
        )
        expect(moved.status).toBe(204)
        const removed = script({ tool: probe }, { text: "removed skill end" })
        yield* edit(row.id, { text: removed, skills: [] })
        const [edited] = yield* test.sessions.inbox(sessionID)
        expect(edited).toMatchObject({ id: row.id, type: "user", delivery: "queue", payload: { text: removed } })
        expect(edited?.type === "user" && edited.payload.skills).toBeUndefined()
        yield* Deferred.succeed(test.gate, undefined)
        yield* Fiber.join(run)
        if ((yield* test.sessions.inbox(sessionID)).some((item) => item.id === row.id))
          yield* test.sessions.resume(sessionID)

        const requestWith = (input: string) =>
          until(() =>
            test
              .requests(sessionID)
              .pipe(
                Effect.map((requests) =>
                  requests.find((request) => request.messages.some((message) => text(message).includes(input))),
                ),
              ),
          )
        // Owner decision skill-grant-persist-new-client: the chat keeps the wizard's automation grant, so removing the
        // queued mention no longer leaves the delivered task without it.
        expect(names(yield* requestWith(removed))).toContain(probe)
        yield* test.sessions.wait(sessionID)
        expect(test.ran(sessionID)).toBe(2)

        const ungranted = yield* test.sessions.prompt({ sessionID, text: "no skill", delivery: "queue", resume: false })
        const added = script({ tool: probe }, { text: "added skill end" })
        yield* edit(ungranted.id, { text: added, skills: [skill] })
        yield* test.sessions.resume(sessionID)
        expect(names(yield* requestWith(added))).toContain(probe)
        yield* test.sessions.wait(sessionID)
        expect(test.ran(sessionID)).toBe(3)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a queued prompt retains its attached Loginom skill after the server opens the same inbox again",
    () =>
      Effect.gen(function* () {
        const directory = (yield* tmpdirScoped("loginom-inbox-restart-")).path
        const tool = "loginom_dock_node_apply"
        const prompt = script({ tool, input: { path: "node" } }, { text: "resumed with skill" })
        const queued = yield* Effect.scoped(
          Effect.gen(function* () {
            const test = yield* boot(undefined, { directory })
            const sessionID = yield* test.create("pending before shutdown")
            const row = yield* test.sessions.prompt({
              sessionID,
              text: prompt,
              skills: [{ id: Skill.ID.make("loginom-automation") }],
              delivery: "queue",
              resume: false,
            })
            expect(yield* test.requests(sessionID)).toEqual([])
            return row
          }),
        )
        const host = scriptedHost({ catalog: () => [dockTool("dock_node_apply")] })
        const restarted = yield* boot(undefined, { directory, host })
        expect((yield* restarted.sessions.inbox(queued.sessionID)).map((item) => item.id)).toEqual([queued.id])
        yield* restarted.sessions.resume(queued.sessionID)
        yield* restarted.sessions.wait(queued.sessionID)
        const [first] = yield* restarted.requests(queued.sessionID)
        expect(names(first)).toContain(tool)
        expect(host.requests("call").map((input) => input.name)).toEqual(["dock_node_apply"])
        expect(yield* restarted.sessions.inbox(queued.sessionID)).toEqual([])
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a queued legacy improvement stops before it can run as ordinary automation",
    () =>
      Effect.gen(function* () {
        const test = yield* boot()
        const sessionID = yield* test.create("queued before upgrade")
        const row = yield* test.sessions.prompt({
          sessionID,
          text: script({ tool: probe }, { text: "changed" }),
          skills: [{ id: Skill.ID.make("loginom-automation") }],
          delivery: "queue",
          resume: false,
        })
        const storage = PluginHost.storage(Context.get(test.context, KV.Service), "loginom.product")
        yield* storage.set(`package-improve:${sessionID}:${row.id}`, { path: "/user/original.lgp", sha256: "a".repeat(64) })
        const result = yield* Effect.exit(test.sessions.resume(sessionID))
        expect(Exit.isFailure(result)).toBe(true)
        expect(yield* test.requests(sessionID)).toEqual([])
        expect(test.ran(sessionID)).toBe(0)

        yield* test.prompt(sessionID, script({ tool: probe }, { text: "fresh" }), ["loginom-automation"])
        expect(test.ran(sessionID)).toBe(1)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a newer steer revokes a queued grant even when its delivery is still being prepared",
    () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>()
        const release = yield* Deferred.make<void>()
        const test = yield* boot((ctx) =>
          ctx.session
            .hook("experimental.tools.prepare", () =>
              Effect.gen(function* () {
                if (yield* Deferred.succeed(started, undefined)) yield* Deferred.await(release)
              }),
            )
            .pipe(Effect.asVoid),
        )
        const sessionID = yield* test.create("new steer at delivery")
        const row = yield* test.sessions.prompt({
          sessionID,
          text: script({ tool: probe }, { text: "queued end" }),
          skills: [{ id: Skill.ID.make("loginom-automation") }],
          delivery: "queue",
          resume: false,
        })
        const run = yield* test.sessions.resume(sessionID).pipe(Effect.forkScoped)
        yield* Deferred.await(started)
        expect((yield* test.sessions.context(sessionID)).findLast((message) => message.type === "user")?.id).toBe(
          row.id,
        )
        yield* test.sessions.prompt({ sessionID, text: script({ text: "steer end" }) })
        yield* Deferred.succeed(release, undefined)
        yield* Fiber.join(run)
        yield* test.sessions.wait(sessionID)
        expect(test.answered).toContain(`${sessionID} steer end`)
        const [first] = yield* test.requests(sessionID)
        expect(first).toBeDefined()
        expect(names(first)).not.toContain(probe)
        expect(test.ran(sessionID)).toBe(0)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "recovers the delivered grant after a restart before the first model request",
    () =>
      Effect.gen(function* () {
        const directory = (yield* tmpdirScoped("loginom-delivery-restart-")).path
        const tool = "loginom_dock_node_apply"
        const row = yield* Effect.scoped(
          Effect.gen(function* () {
            const test = yield* boot(undefined, { directory })
            const sessionID = yield* test.create("delivered before shutdown")
            const row = yield* test.sessions.prompt({
              sessionID,
              text: script({ tool, input: { path: "node" } }, { text: "recovered" }),
              skills: [{ id: Skill.ID.make("loginom-automation") }],
              delivery: "queue",
              resume: false,
            })
            const { db } = Context.get(test.context, Database.Service)
            yield* db.update(SessionTable).set({ time_suspended: Date.now() }).where(eq(SessionTable.id, sessionID))
            yield* SessionInbox.promote(db, Context.get(test.context, Bus.Service), sessionID, "input")
            expect(yield* test.sessions.inbox(sessionID)).toEqual([])
            expect((yield* test.sessions.context(sessionID)).findLast((message) => message.type === "user")?.id).toBe(
              row.id,
            )
            expect(yield* test.requests(sessionID)).toEqual([])
            return row
          }),
        )
        const host = scriptedHost({ catalog: () => [dockTool("dock_node_apply")] })
        const restarted = yield* boot(undefined, { directory, host })
        yield* Context.get(restarted.context, SessionRestart.Service).resumeSuspendedSessions
        yield* until(() => Effect.succeed(restarted.answered.includes(`${row.sessionID} recovered`) ? true : undefined))
        yield* restarted.sessions.wait(row.sessionID)
        const [first] = yield* restarted.requests(row.sessionID)
        expect(names(first)).toContain(tool)
        expect(host.requests("call").map((input) => input.name)).toEqual(["dock_node_apply"])
        expect(restarted.answered).toContain(`${row.sessionID} recovered`)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a prompt admitted during a granted step revokes the grant for the calls that step still makes",
    () =>
      Effect.gen(function* () {
        const test = yield* boot()
        const session = yield* test.create("in flight")
        const run = yield* test
          .wizard(session, "loginom-automation", script({ tool: probe, gated: true }, { text: "granted end" }))
          .pipe(Effect.forkScoped)
        const [first] = yield* until(() =>
          test.requests(session).pipe(Effect.map((all) => (all.length > 0 ? all : undefined))),
        )
        // The step's tools were chosen with the grant; only `execute.before` stands between the call and the tool.
        expect(names(first)).toContain(probe)
        yield* test.sessions.prompt({ sessionID: session, text: script({ text: "steer end" }) })
        yield* Deferred.succeed(test.gate, undefined)
        yield* Fiber.join(run)
        yield* until(() => Effect.succeed(test.answered.includes(`${session} steer end`) ? true : undefined))
        yield* test.sessions.wait(session)
        expect(test.ran(session)).toBe(0)
        expect(JSON.stringify((yield* test.requests(session))[1]?.messages)).toContain(denied)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a queued prompt sent as a steer during a granted step revokes the grant for the calls that step still makes",
    () =>
      Effect.gen(function* () {
        const test = yield* boot()
        const session = yield* test.create("queued steer in flight")
        const run = yield* test
          .wizard(session, "loginom-automation", script({ tool: probe, gated: true }, { text: "granted end" }))
          .pipe(Effect.forkScoped)
        const [first] = yield* until(() =>
          test.requests(session).pipe(Effect.map((all) => (all.length > 0 ? all : undefined))),
        )
        expect(names(first)).toContain(probe)
        // The queue row's «Отправить»: no prompt hook runs, only the inbox moves the row to steer.
        const row = yield* test.sessions.prompt({
          sessionID: session,
          text: script({ text: "steer end" }),
          delivery: "queue",
          resume: false,
        })
        const moved = yield* Effect.promise(() =>
          test.handler(
            new Request(`http://opencode.local/api/session/${session}/inbox/${row.id}`, {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ delivery: "steer" }),
            }),
          ),
        )
        expect(moved.status).toBe(204)
        yield* Deferred.succeed(test.gate, undefined)
        yield* Fiber.join(run)
        yield* until(() => Effect.succeed(test.answered.includes(`${session} steer end`) ? true : undefined))
        yield* test.sessions.wait(session)
        expect(test.ran(session)).toBe(0)
        expect(JSON.stringify((yield* test.requests(session))[1]?.messages)).toContain(denied)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )
})

// The dashboard profile (G1, B2.9b): 0.4 `turn-lifecycle.test.ts` «a dashboard run never acquires a connected Loginom
// Host…», the two dashboard cases of `session/profile-tools.test.ts`, «the first dashboard prompt advertises only dashboard
// builtins» and «a dashboard directory rejects a persisted subtask…» of `session/prompt.test.ts`
// (`v0.4.0:packages/opencode/test`). The Location's folder is a dashboard's `work` folder, with its tools `dashboard_draft`
// (B2.9e), `dashboard_publish` (B2.9f) and `dashboard_delete` (B2.9g). The project config turns
// the terminal on and names an MCP server with instructions, so that what the session does not get is there to get: an
// ordinary Location of the same config is the control.
const dashboardTools = [
  "read",
  "glob",
  "grep",
  "edit",
  "write",
  "patch",
  "skill",
  "dashboard_draft",
  "dashboard_publish",
  "dashboard_delete",
]
const guide = "Use lookup before mutate."
const hint = "Activate the bundled skill for the Loginom task."
const dashboardOptions = (dashboard: boolean, host?: ReturnType<typeof scriptedHost>): Options => ({
  dashboard,
  host,
  config: {
    permissions: [{ action: "shell", resource: "*", effect: "allow" }],
    mcp: {
      servers: {
        guide: { type: "local", command: [process.execPath, path.join(import.meta.dir, "fixture", "mcp-guide.cjs")] },
      },
    },
  },
})

describe("loginom.product dashboard profile (G1, B2.9b)", () => {
  it.live(
    "a dashboard refuses a skill draft request before the model or the conversation history",
    () =>
      Effect.gen(function* () {
        const test = yield* boot(undefined, dashboardOptions(true))
        const sessionID = yield* test.create("dashboard")
        const exit = yield* test.sessions
          .prompt({ sessionID, text: script({ text: "end" }), metadata: { [skillDraftMarker]: true } })
          .pipe(Effect.exit)

        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) expect(String(Cause.squash(exit.cause))).toContain(denied)
        expect(yield* test.sessions.messages({ sessionID })).toEqual([])
        expect(yield* test.requests(sessionID)).toEqual([])
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a dashboard Location offers only its tools before any grant, leases no Host, sees no MCP server; skills, attachments and the wizard keep its base",
    () =>
      Effect.gen(function* () {
        const host = scriptedHost()
        const test = yield* boot(undefined, dashboardOptions(true, host))
        const plain = yield* test.create("dashboard")
        yield* test.prompt(
          plain,
          script(
            { tool: "subagent", input: { agent: "general", description: "child", prompt: script({ text: "x" }) } },
            { tool: probe },
            { tool: "skill", input: { id: "loginom-automation" } },
            { tool: probe },
            { text: "end" },
          ),
        )
        const seen = yield* test.requests(plain)
        expect(seen).toHaveLength(5)
        for (const request of seen) {
          expect(names(request).every((name) => dashboardTools.includes(name))).toBe(true)
          // OpenCode offers `patch` instead of `edit` and `write` to some models only, as 0.4 `apply_patch`.
          expect(names(request)).toEqual(expect.arrayContaining(["read", "glob", "grep", "skill", "edit", "write"]))
          // No Loginom hint and no MCP instructions either.
          expect(system(request)).not.toContain(hint)
          expect(JSON.stringify(request)).not.toContain(guide)
        }
        // The calls the model makes anyway are refused: a subagent, a Loginom tool before and after the skill that grants
        // it elsewhere. The terminal is not called: even on, it asks before every command (B2.6a), and nobody answers.
        expect(JSON.stringify(seen.at(-1)?.messages).split(denied).length - 1).toBe(3)
        expect((yield* test.sessions.list({ parentID: plain })).data).toEqual([])

        // The user attaches the skill; the wizard grants its profile.
        const attached = yield* test.create("attached")
        yield* test.prompt(attached, script({ tool: probe }, { text: "end" }), ["loginom-automation"])
        const wizard = yield* test.create("wizard")
        expect(yield* test.wizard(wizard, "loginom-automation", script({ tool: probe }, { text: "end" }))).toEqual({
          output: { granted: true },
        })
        for (const session of [attached, wizard])
          for (const request of yield* test.requests(session))
            expect(names(request).every((name) => dashboardTools.includes(name))).toBe(true)
        for (const session of [plain, attached, wizard]) expect(test.ran(session)).toBe(0)
        // Not one request reached the Host.
        expect(host.log).toEqual([])
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "control: an ordinary Location of the same config leases the Host and offers the terminal, subagents and the MCP server",
    () =>
      Effect.gen(function* () {
        const host = scriptedHost()
        const test = yield* boot(undefined, dashboardOptions(false, host))
        const session = yield* test.create("ordinary")
        yield* test.prompt(session, script({ text: "end" }))
        const [first] = yield* test.requests(session)
        expect(names(first)).toEqual(expect.arrayContaining(["shell", "subagent", "read"]))
        expect(system(first)).toContain(hint)
        expect(JSON.stringify(first)).toContain(guide)
        expect(host.requests("acquire")).toHaveLength(1)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a dashboard Location refuses an attached agent before the model; its subsessions and forks keep the profile",
    () =>
      Effect.gen(function* () {
        const test = yield* boot(undefined, dashboardOptions(true))
        const parent = yield* test.create("parent")
        const exit = yield* test.sessions
          .prompt({ sessionID: parent, text: script({ text: "end" }), agents: [{ name: "general" }] })
          .pipe(Effect.exit)
        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) expect(String(Cause.squash(exit.cause))).toContain(denied)
        expect(yield* test.sessions.messages({ sessionID: parent })).toEqual([])
        expect(yield* test.requests(parent)).toEqual([])
        expect((yield* test.sessions.list({ parentID: parent })).data).toEqual([])

        // A subsession (a subagent command creates one without the `subagent` tool) and a fork live in the same
        // Location, so its profile holds there too.
        yield* test.prompt(parent, script({ text: "parent end" }))
        const child = yield* test.sessions.create({ parentID: parent, title: "child" })
        const fork = yield* test.sessions.fork({ sessionID: parent })
        for (const session of [child.id, fork.id]) {
          yield* test.prompt(session, script({ tool: probe }, { text: "end" }))
          const seen = yield* test.requests(session)
          expect(seen).toHaveLength(2)
          for (const request of seen) expect(names(request).every((name) => dashboardTools.includes(name))).toBe(true)
          expect(JSON.stringify(seen.at(-1)?.messages)).toContain(denied)
          expect(test.ran(session)).toBe(0)
        }
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )
})

// Skill sources of `loginom.product` (guarantee G6, stage B2.4) and seam U3, the spike S3 cases. As in 0.4, every
// OpenCode source keeps its ordinary skills; a product ID or name comes only from the bundled catalog. Each root holds an
// impostor of every bundled and obsolete product name, a lookalike that only takes the name, and one
// ordinary skill.
const roots = {
  "home/.agents/skills": "home-agents",
  "home/.claude/skills": "home-claude",
  ".agents/skills": "project-agents",
  ".claude/skills": "project-claude",
  // The project config directory, named after the product in the fork.
  ".loginom-ai-agent/skills": "project-config",
  // The user's own skills in the profile.
  "global/config/skills": "profile",
  // `skills[]` of the project config.
  configured: "configured",
}
const obsolete = ["package_docs", "package-docs", "package-linter"]
const impostors = [...bundled, ...obsolete]
const skillFile = (name: string, text: string) => `---\nname: ${name}\ndescription: ${text}\n---\n\n${text}\n`
const sources = Object.fromEntries([
  ...Object.entries(roots).flatMap(([root, tag]) => [
    ...impostors.map((name) => [`${root}/${name}/SKILL.md`, skillFile(name, `IMPOSTOR ${tag}`)]),
    [`${root}/${tag}-lookalike/SKILL.md`, skillFile("loginom-automation", `IMPOSTOR ${tag}`)],
    [`${root}/${tag}-skill/SKILL.md`, skillFile(`${tag}-skill`, `Ordinary ${tag}`)],
  ]),
  ["loginom-ai-agent.json", JSON.stringify({ skills: ["configured"] })],
])
const product = (skill: Skill.Info) => impostors.includes(skill.id) || impostors.includes(skill.name)

describe("loginom.product skill sources (G6) and direct skill activation (U3)", () => {
  it.live(
    "S3: only the bundled catalog supplies product skills, in the list, the system prompt and the grant; ordinary skills stay",
    () =>
      Effect.gen(function* () {
        const test = yield* boot(undefined, { sources: true, files: sources })
        const listed = yield* test.skills
        const source = (name: string) => path.join(test.resources, "skills", name, "SKILL.md")
        expect(listed.filter(product).map((skill) => [skill.id, skill.name, skill.path])).toEqual(
          expect.arrayContaining(bundled.map((name) => [name, name, source(name)])),
        )
        const packaged = yield* Effect.promise(() =>
          fs.readFile(source("loginom-dashboard"), "utf8"),
        )
        expect(listed.find((skill) => skill.id === "loginom-dashboard")?.content).toBe(
          packaged.slice(packaged.indexOf("\n---\n") + 5),
        )
        expect(listed.filter(product)).toHaveLength(bundled.length)
        expect(JSON.stringify(listed)).not.toContain("IMPOSTOR")
        expect(listed.map((skill) => skill.id).filter((id) => id.endsWith("-skill"))).toEqual(
          expect.arrayContaining(Object.values(roots).map((tag) => `${tag}-skill`)),
        )

        // The model sees the same catalog, and the agent's load of the bundled skill grants access (decision 11).
        const session = yield* test.create("sources")
        yield* test.prompt(
          session,
          script({ tool: "skill", input: { id: "loginom-automation" } }, { tool: probe }, { text: "end" }),
        )
        const [first, second] = yield* test.requests(session)
        for (const id of [...bundled, ...Object.values(roots).map((tag) => `${tag}-skill`)])
          expect(system(first)).toContain(`<id>${id}</id>`)
        expect(system(first)).not.toContain("IMPOSTOR")
        expect(JSON.stringify(second.messages)).toContain("BUNDLED loginom-automation")
        expect(JSON.stringify(second.messages)).not.toContain("IMPOSTOR")
        expect(names(second)).toContain(probe)
        expect(test.ran(session)).toBe(1)

        // U3: while the grant holds, a direct activation through the API obeys the session's `skill` rules. A denied
        // skill is 403, a skill the product dropped is 404, an allowed ordinary skill still activates (В-41).
        yield* test.sessions.setPermissions({
          sessionID: session,
          permissions: [{ action: "skill", resource: "home-agents-skill", effect: "deny" }],
        })
        const activate = (id: string) =>
          test
            .post(`/api/experimental/session/${session}/skill`, { id, resume: false })
            .pipe(
              Effect.flatMap((response) =>
                Effect.promise(() => response.text()).pipe(Effect.map((body) => ({ status: response.status, body }))),
              ),
            )
        const forbidden = yield* activate("home-agents-skill")
        expect(forbidden.status).toBe(403)
        expect(JSON.parse(forbidden.body)).toMatchObject({ _tag: "ForbiddenError" })
        for (const id of [...obsolete, "home-agents-lookalike"]) {
          const missing = yield* activate(id)
          expect(missing.status).toBe(404)
          expect(JSON.parse(missing.body)).toMatchObject({ _tag: "SkillNotFoundError", skill: id })
        }
        expect((yield* activate("project-agents-skill")).status).toBe(204)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "an impostor loginom-automation grants nothing when the bundled catalog is damaged or missing",
    () =>
      Effect.gen(function* () {
        for (const catalog of ["damaged", "missing"] as const) {
          const test = yield* boot(undefined, { catalog, sources: true, files: sources })
          const listed = yield* test.skills
          expect(listed.filter(product)).toEqual([])
          expect(listed.map((skill) => skill.id)).toContain(Skill.ID.make("home-agents-skill"))
          // The agent cannot load it, the user cannot attach it, and the API cannot activate it.
          const agent = yield* test.create("agent")
          yield* test.prompt(
            agent,
            script({ tool: "skill", input: { id: "loginom-automation" } }, { tool: probe }, { text: "end" }),
          )
          const [, second] = yield* test.requests(agent)
          expect(names(second)).not.toContain(probe)
          expect(JSON.stringify(second.messages)).not.toContain("IMPOSTOR")
          expect(test.ran(agent)).toBe(0)
          expect(
            yield* test
              .prompt(agent, script({ tool: probe }, { text: "end" }), ["loginom-automation"])
              .pipe(Effect.flip),
          ).toMatchObject({ _tag: "Session.SkillNotFoundError" })
          expect(
            (yield* test.post(`/api/experimental/session/${agent}/skill`, { id: "loginom-automation", resume: false }))
              .status,
          ).toBe(404)
        }
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )
})

// The hooks the gate relies on, checked without the product's policy: `context` over `tools` (experimental per plan B,
// section B2), `execute.before` on a call nested in CodeMode, `prompt`, `fork` and `execute.after` of `skill`. A probe
// plugin registers them; the product plugin stays loaded but permits these tool names.
describe("OpenCode hooks the product gate relies on (contract)", () => {
  it.live(
    "context removes a tool from the request and its call; execute.before rejects a nested CodeMode call",
    () =>
      Effect.gen(function* () {
        const ran: string[] = []
        const before: string[] = []
        const test = yield* boot((ctx) =>
          Effect.gen(function* () {
            yield* ctx.tool.transform((editor) => {
              for (const [name, codemode] of [
                ["contract_hidden", false],
                ["contract_rejected", true],
                ["contract_allowed", true],
              ] as const)
                editor.add({
                  name,
                  description: name,
                  input: Schema.Struct({}),
                  output: Schema.String,
                  ...(codemode ? {} : { options: { codemode: false } }),
                  execute: () => Effect.sync(() => (ran.push(name), { output: name, content: name })),
                })
            })
            yield* ctx.session.hook("context", (event) => Effect.sync(() => void delete event.tools.contract_hidden))
            yield* ctx.tool.hook("execute.before", (event) =>
              Effect.suspend(() => {
                before.push(event.tool)
                if (event.tool !== "contract_rejected") return Effect.void
                return Effect.fail(new Tool.Error({ message: "contract rejection" }))
              }),
            )
          }),
        )
        const hidden = yield* test.create("hidden")
        yield* test.prompt(hidden, script({ tool: "contract_hidden" }, { text: "end" }))
        const [first, second] = yield* test.requests(hidden)
        expect(names(first)).not.toContain("contract_hidden")
        expect(JSON.stringify(second.messages)).toContain("Tool is not available for this request: contract_hidden")

        const nested = yield* test.create("nested")
        yield* test.prompt(
          nested,
          script(
            {
              tool: "execute",
              input: { code: "await tools.contract_allowed({}); return await tools.contract_rejected({})" },
            },
            { text: "end" },
          ),
        )
        expect(before).toEqual(expect.arrayContaining(["execute", "contract_allowed", "contract_rejected"]))
        expect(JSON.stringify((yield* test.requests(nested)).at(-1)?.messages)).toContain("contract rejection")
        expect(ran).toEqual(["contract_allowed"])
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "prompt sees user prompts and scheduled wakes but no synthetic message; fork names the new session; skill reports its ID",
    () =>
      Effect.gen(function* () {
        const forks: string[] = []
        const skills: { input: unknown; status: string }[] = []
        const test = yield* boot((ctx) =>
          Effect.gen(function* () {
            yield* ctx.session.hook("fork", (event) => Effect.sync(() => void forks.push(event.sessionID)))
            yield* ctx.tool.hook("execute.after", (event) =>
              Effect.sync(() => {
                if (event.tool === "skill") skills.push({ input: event.input, status: event.status })
              }),
            )
          }),
        )
        const session = yield* test.create("contract")
        yield* test.prompt(session, script({ tool: "skill", input: { id: "loginom-dashboard" } }, { text: "end" }), [
          "loginom-automation",
        ])
        expect(test.prompts.filter((item) => item.sessionID === session).map((item) => item.skills)).toEqual([
          ["loginom-automation"],
        ])
        expect(skills).toEqual([{ input: { id: "loginom-dashboard" }, status: "completed" }])

        yield* test.sessions.synthetic({ sessionID: session, text: script({ text: "synthetic end" }) })
        yield* until(() => Effect.succeed(test.answered.includes(`${session} synthetic end`) ? true : undefined))
        expect(test.prompts.filter((item) => item.sessionID === session)).toHaveLength(1)

        const response = yield* test.post("/api/experimental/schedule", {
          sessionID: session,
          when: { in: "1 second" },
          prompt: script({ text: "wake end" }),
        })
        expect(response.status).toBe(200)
        yield* until(() => Effect.succeed(test.answered.includes(`${session} wake end`) ? true : undefined))
        expect(test.prompts.filter((item) => item.sessionID === session).at(-1)?.metadata?.schedule).toBeDefined()

        const fork = yield* test.sessions.fork({ sessionID: session })
        expect(forks).toEqual([fork.id])
        expect(fork.id).not.toBe(session)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )
})

function respond(request: LLMRequest, answered: string[], gate: Deferred.Deferred<void>) {
  // Titles and other tool-less requests get plain text.
  const user = request.messages.findLastIndex((message) => message.role === "user" && text(message).includes("SCRIPT<"))
  if (user < 0 || request.tools.length === 0) return TestLLM.text("ok", "text_ok")
  const body = text(request.messages[user])
  const steps: Step[] = JSON.parse(body.slice(body.indexOf("SCRIPT<") + 7, body.lastIndexOf(">SCRIPT")))
  const step = steps[request.messages.slice(user + 1).filter((message) => message.role === "assistant").length]
  if (!step) return TestLLM.text("done", "text_done")
  if ("text" in step) {
    answered.push(`${header(request)} ${step.text}`)
    return TestLLM.text(step.text, `text_${crypto.randomUUID()}`)
  }
  const call = TestLLM.toolCall(`call_${crypto.randomUUID()}`, step.tool, step.input ?? {})
  if (!step.gated) return call
  return Stream.fromEffect(Deferred.await(gate)).pipe(Stream.flatMap(() => Stream.fromIterable(call)))
}

function text(message: LLMRequest["messages"][number]) {
  return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")
}

function header(request: LLMRequest) {
  return request.headers?.["x-opencode-session-id"]
}

function names(request: LLMRequest | undefined) {
  return (request?.tools ?? []).map((tool) => tool.name)
}

function system(request: LLMRequest) {
  return request.system.map((part) => part.text).join("\n")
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

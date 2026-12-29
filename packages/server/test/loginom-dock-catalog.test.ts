import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { describe, expect } from "bun:test"
import { Database } from "bun:sqlite"
import { Agent } from "@opencode/core/agent"
import { Config } from "@opencode/core/config"
import { Bus } from "@opencode/core/bus"
import { llmClient } from "@opencode/core/effect/app-node-platform"
import { Flag } from "@opencode/core/flag"
import { SdkPlugins } from "@opencode/core/plugin/sdk"
import { Session } from "@opencode/core/session"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { define } from "@opencode/plugin/effect/plugin"
import { Location } from "@opencode/schema/location"
import { SessionMessage } from "@opencode/schema/session-message"
import { SessionEvent } from "@opencode/schema/session-event"
import { AbsolutePath } from "@opencode/schema/schema"
import { Skill } from "@opencode/schema/skill"
import { Global } from "@opencode/util/global"
import { Context, Deferred, Effect, Fiber, Layer, Schema, Stream, type Scope } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { LanguageModel, LLMClient, LLMEvent, type LLMRequest } from "../../ai/src/effect"
import { OpenAIChat } from "../../ai/src/protocols/openai-chat"
import { TestLLM } from "../../ai/src/testing"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { exportReceipts } from "../../loginom-agent/src/export-receipts"
import { ServiceHost } from "../../loginom-agent/src/host"
import { declinedText, deniedKindsText, deniedText, policyDeniedText } from "../../loginom-agent/src/permissions"
import { settingRules } from "../../product/src/permissions"
import { withLoginomMetadata } from "../../loginom-runtime/client/lib/loginom-feed-metadata.mjs"
import { nodeResultReply } from "../../loginom-runtime/client/lib/node-result-reply.mjs"
import { resourceInventory } from "../../loginom-runtime/src/resource-inventory.mjs"
import { createEmbeddedRoutes } from "../src/routes"
import { PackageName } from "../../loginom-host/src/package-upload"
import { dockTool, scriptedHost } from "./fixture/loginom-dock-host"

// The Dock catalog of the built-in product plugin `loginom.product` (B2.5d): 0.4 `toolContributor.contribute` and the
// task binding of 0.4 `session/tools.ts` on a real server with a scripted model. The Host is scripted
// (`fixture/loginom-dock-host.ts`) behind `ServiceHost.start({ connect })`, so the test sets the connection generation,
// the catalog and the call results; the plugin binds, leases and calls it as it would the Node host. The bundled product
// skills come from a verified resource catalog, as in B2.2. A user message carries its script as `SCRIPT<json>SCRIPT`:
// one entry per step (model call).

type ToolCall = { tool: string; input?: unknown }
type Step = ToolCall | { parallel: ToolCall[] } | { text: string }
const script = (...steps: Step[]) => `SCRIPT<${JSON.stringify(steps)}>SCRIPT`
// Each case boots a server Location and runs one or two scripted sessions, about 1 s locally.
const timeout = 30_000
const bundled = ["loginom-automation", "loginom-dashboard", "package-review", "workflow-refactor"]
const fileTools = ["loginom_file_admit", "loginom_file_profile", "loginom_file_sample", "loginom_file_scan"]
// What the product itself gives a task with automation, whatever the Host lists.
const own = ["loginom_decisions_report", "loginom_file_profile", "loginom_file_scan", "loginom_package_find", "loginom_package_inspect"]

type PluginContext = Parameters<Parameters<typeof define>[0]["effect"]>[0]
type Host = ReturnType<typeof scriptedHost>
// A Dock tool of the Host catalog with its own input properties.
const tool = (name: string, properties: Record<string, unknown>) => ({
  name,
  description: `${name} tool`,
  inputSchema: { type: "object", properties: { host_context_token: { type: "string" }, ...properties } },
})
// The value of a failed call's result as the model reads it (`toSessionError`).
const failure = Schema.decodeUnknownSync(Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }))

// `config` is the product config as the settings write it (B2.6b: «Разрешения» as `permissions` rules); `policies` are
// the administrator's managed policy in the product's system config directory (B2.6c), here a directory of the case.
const boot = (
  host: Host,
  extra: (ctx: PluginContext) => Effect.Effect<void, never, Scope.Scope> = () => Effect.void,
  config?: Record<string, unknown>,
  policies?: readonly Record<string, unknown>[],
) =>
  Effect.gen(function* () {
    const dir = (yield* tmpdirScoped("loginom-dock-")).path
    const data = path.join(dir, "data")
    const location = Location.Ref.make({ directory: AbsolutePath.make(dir) })
    const resources = path.join(dir, "resources")
    const global = path.join(dir, "global")
    yield* Effect.promise(async () => {
      for (const name of bundled) {
        await fs.mkdir(path.join(resources, "skills", name), { recursive: true })
        await fs.writeFile(
          path.join(resources, "skills", name, "SKILL.md"),
          `---\nname: ${name}\ndescription: Bundled ${name}.\n---\n\nBUNDLED ${name}\n`,
        )
      }
      await Bun.write(
        path.join(resources, "resource-manifest.json"),
        JSON.stringify({ protocol: 1, files: await resourceInventory(resources) }),
      )
      if (policies) await Bun.write(path.join(global, "system", "loginom-ai-agent.json"), JSON.stringify({ policies }))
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
    // As the server process: the Host starts before the routes and closes after them.
    yield* Effect.acquireRelease(
      Effect.promise(() => ServiceHost.start({ data, connect: host.connect })),
      () => Effect.promise(() => ServiceHost.close()),
    )
    const llm = yield* TestLLM.Test.pipe(Effect.provide(TestLLM.testLayer()))
    yield* llm.serve(respond)
    const model = SessionRunnerModel.resolved(
      LanguageModel.make({ id: "loginom-dock-model", provider: "test", route: OpenAIChat.route }),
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
          config: { project: false, claude: false, ...(config ? { content: JSON.stringify(config) } : {}) },
          models: { fetch: false, snapshot: false },
          fs: { filewatcher: false, fff: false },
        },
        [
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
          ...(policies
            ? [
                Config.node.replace(
                  Config.configured({
                    project: false,
                    claude: false,
                    ...(config ? { content: JSON.stringify(config) } : {}),
                    system: path.join(global, "system"),
                  }),
                ),
              ]
            : []),
        ],
      ).pipe(Layer.provide(HttpServer.layerServices)),
    )
    const held = yield* Deferred.make<void>()
    const holding: string[] = []
    // The Location's registered tools, as a plugin lists them.
    const registry: { list?: PluginContext["tool"]["list"] } = {}
    yield* Context.get(context, SdkPlugins.Service).register(
      define({
        id: "test.loginom-dock",
        effect: Effect.fnUntraced(function* (ctx) {
          registry.list = ctx.tool.list
          yield* ctx.tool.transform((editor) => {
            editor.add({
              name: "hold",
              description: "Wait until the test releases the call",
              input: Schema.Struct({}),
              output: Schema.String,
              options: { codemode: false },
              execute: (_input, call) =>
                Effect.sync(() => holding.push(call.sessionID)).pipe(
                  Effect.andThen(Deferred.await(held)),
                  Effect.as({ output: "released", content: "released" }),
                ),
            })
          })
          yield* extra(ctx)
        }),
      }),
    )
    const sessions = Context.get(context, Session.Service)
    const handler = Context.get(context, HttpRouter.HttpRouter)
      .asHttpEffect()
      .pipe(HttpEffect.toWebHandlerWith(context))
    // A session allows everything unless `defaults` keeps the product's permission defaults (B2.6a).
    const create = (title: string, defaults = false) =>
      sessions.create({ title, agent: Agent.ID.make("build"), model: model.ref, location }).pipe(
        Effect.tap((session) =>
          sessions.setPermissions({
            sessionID: session.id,
            permissions: defaults ? [] : [{ action: "*", resource: "*", effect: "allow" }],
          }),
        ),
        Effect.map((session) => session.id),
      )
    const prompt = (sessionID: Session.ID, text: string, files?: { uri: string; name?: string }[]) =>
      sessions.prompt({ sessionID, text, files }).pipe(Effect.andThen(sessions.wait(sessionID)))
    // The wizard's RPC grants one prompt (B2.2). Before a Location's first work its RPC routes are not registered yet.
    const wizard = (sessionID: Session.ID, text: string, wait = true) =>
      until(() =>
        Effect.promise(() =>
          handler(
            new Request(
              `http://opencode.local/api/rpc/loginom.runner/start?location[directory]=${encodeURIComponent(dir)}`,
              {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ input: { sessionID, profile: "loginom-automation", text } }),
              },
            ),
          ),
        ).pipe(Effect.map((response) => (response.status === 200 ? true : undefined))),
      ).pipe(Effect.andThen(wait ? sessions.wait(sessionID) : Effect.void))
    // The server's HTTP API of the Location: permission questions and replies, a reload.
    const call = (route: string, body?: unknown, directory = dir, method = body === undefined ? "GET" : "POST") =>
      Effect.promise(async () => {
        const at = `location[directory]=${encodeURIComponent(directory)}`
        const response = await handler(
          new Request(`http://opencode.local${route}${route.includes("?") ? "&" : "?"}${at}`, {
            method,
            headers: { "content-type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
          }),
        )
        const text = await response.text()
        return { status: response.status, body: text ? JSON.parse(text) : undefined }
      })
    const requests = (sessionID: Session.ID) =>
      llm
        .requests()
        .pipe(Effect.map((all) => all.filter((request) => header(request) === sessionID && request.tools.length > 0)))
    // The session's completed or failed tool calls in order (message IDs ascend with time), as its history keeps them.
    const calls = (sessionID: Session.ID) =>
      sessions
        .messages({ sessionID })
        .pipe(
          Effect.map((messages) =>
            messages
              .toSorted((a, b) => a.id.localeCompare(b.id))
              .flatMap((message) =>
                message.type === "assistant"
                  ? message.content.flatMap((part) =>
                      part.type === "tool" ? [{ ...part, messageID: message.id }] : [],
                    )
                  : [],
              ),
          ),
        )
    // B2.6b: the session's first open permission question; the failed calls' results as the model read them in the
    // session's last request; and its answers (assistant messages) in order.
    const question = (sessionID: Session.ID) =>
      until(() =>
        call(`/api/session/${sessionID}/permission`).pipe(
          Effect.map((response) => (response.body.data as { id: string; action: string; metadata?: unknown }[])[0]),
        ),
      )
    const told = (sessionID: Session.ID) =>
      requests(sessionID).pipe(
        Effect.map((all) =>
          (all.at(-1)?.messages ?? [])
            .flatMap((message) => (message.role === "tool" ? message.content : []))
            .flatMap((part) =>
              part.type === "tool-result" && part.result.type === "error"
                ? [failure(part.result.value).error.message]
                : [],
            ),
        ),
      )
    const answers = (sessionID: Session.ID) =>
      sessions.messages({ sessionID }).pipe(
        Effect.map((messages) =>
          messages
            .toSorted((a, b) => a.id.localeCompare(b.id))
            .flatMap((message) =>
              message.type === "assistant"
                ? [
                    {
                      text: message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""),
                      finish: message.finish,
                      ...(message.error ? { error: message.error.message } : {}),
                    },
                  ]
                : [],
            ),
        ),
      )
    return {
      dir,
      sessions,
      bus: Context.get(context, Bus.Service),
      call,
      question,
      told,
      answers,
      create,
      prompt,
      wizard,
      requests,
      calls,
      holding,
      release: Deferred.succeed(held, undefined),
      registered: Effect.suspend(() => registry.list?.() ?? Effect.succeed([])).pipe(
        Effect.map((tools) =>
          tools
            .map((tool) => tool.id)
            .filter((id) => id.startsWith("loginom_dock") || id === "loginom_find")
            .toSorted(),
        ),
      ),
    }
  })

describe("loginom.product Dock catalog (B2.5d, 0.4 toolContributor)", () => {
  it.live(
    "offers the connection card before package work, including after a recoverable disconnect",
    () =>
      Effect.gen(function* () {
        const host = scriptedHost()
        const card = "loginom_connection_required"
        let state: "unconfigured" | "recoverable-error" | "ready" = "unconfigured"
        let browserFailed = false
        const app = yield* boot({
          ...host,
          connect: async () => ({
            ...(await host.connect()),
            async request(method: string) {
              if (method !== "connection.status") return
              return {
                revision: 0,
                generation: 0,
                url: "https://app.loginom.ai/",
                username: "user",
                folder: "/user",
                hasPassword: false,
                state,
                browser: browserFailed ? { state: "failed", failure: "LOGINOM_LOGIN_REJECTED" } : { state: "verified" },
              }
            },
          }),
        })
        yield* until(() => Effect.succeed(ServiceHost.connected() || undefined))
        const session = yield* app.create("connect Loginom")
        yield* app.prompt(session, script({ text: "A normal answer" }))
        const [first] = yield* app.requests(session)
        expect(first.tools.map((tool) => tool.name)).toContain(card)
        expect(system(first)).toContain(`call ${card} first`)
        expect(yield* app.calls(session)).toEqual([])

        state = "recoverable-error"
        yield* app.prompt(session, script({ tool: card }, { text: "Waiting for Loginom" }))
        expect(yield* app.calls(session)).toMatchObject([
          { name: card, state: { status: "completed", metadata: { connectionRequired: true } } },
        ])

        state = "ready"
        browserFailed = true
        yield* app.prompt(session, script({ tool: card }, { text: "Waiting for browser login" }))
        const browserRequest = (yield* app.requests(session)).at(-2)
        expect(browserRequest?.tools.map((tool) => tool.name)).toContain(card)

        browserFailed = false
        yield* app.prompt(session, script({ text: "Ready" }))
        const latest = (yield* app.requests(session)).at(-1)
        expect(latest?.tools.map((tool) => tool.name)).not.toContain(card)
      }),
    timeout,
  )

  it.live(
    "tells the agent whom to ask when the service no longer starts Loginom",
    () =>
      Effect.gen(function* () {
        const card = "loginom_connection_required"
        const app = yield* boot({ ...scriptedHost(), connect: () => Promise.reject(new Error("Host unavailable")) })
        yield* until(() => Effect.succeed(typeof ServiceHost.connectionSettings.startup() === "object" || undefined))
        const session = yield* app.create("Loginom is gone")
        yield* app.prompt(session, script({ tool: card }, { text: "Explained" }))
        const [first] = yield* app.requests(session)
        expect(loginom(first)).toEqual([card])
        expect(system(first)).toContain("«Обновить подключение»")
        const [call] = yield* app.calls(session)
        expect(call).toMatchObject({ name: card, state: { status: "completed" } })
        expect(JSON.stringify(call.state)).toContain("«Обновить подключение»")
        expect(call.state.status === "completed" && call.state.metadata?.connectionRequired).toBeUndefined()
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  for (const state of ["unconfigured", "ready"] as const) {
    it.live(
      `checks the first package request during the Host handshake (connection settles as ${state})`,
      () =>
        Effect.gen(function* () {
          const configured = state === "ready"
          const host = scriptedHost({ catalog: () => (configured ? [dockTool("find")] : []) })
          const handshake = Promise.withResolvers<void>()
          const app = yield* boot({
            ...host,
            connect: async () => {
              await handshake.promise
              return {
                ...(await host.connect()),
                async request(method: string) {
                  if (method !== "connection.status") throw Error(method)
                  return {
                    revision: 0,
                    generation: configured ? 1 : 0,
                    url: "https://loginom.example/",
                    username: "user",
                    folder: "/",
                    hasPassword: false,
                    state,
                  }
                },
              }
            },
          })
          yield* Effect.addFinalizer(() => Effect.sync(() => handshake.resolve()))
          const session = yield* app.create("first package request")
          const card = "loginom_connection_required"
          const prompt = yield* app.call(`/api/session/${session}/prompt`, {
            text: `Открой пакет «План» из Loginom. ${script({ tool: card }, { text: "Checked Loginom" })}`,
          })
          expect(prompt.status).toBe(200)
          const first = yield* until(() => app.requests(session).pipe(Effect.map((requests) => requests[0])))
          expect(loginom(first)).toEqual([card])
          expect(system(first)).toContain(`call ${card} first`)

          const pending = yield* until(() => app.calls(session).pipe(Effect.map((calls) => calls[0])))
          expect(pending.state.status).toBe("running")
          handshake.resolve()
          yield* app.sessions.wait(session)

          const [call] = yield* app.calls(session)
          expect(call).toMatchObject({ name: card, state: { status: "completed" } })
          expect(call.state.status === "completed" && call.state.metadata?.connectionRequired).toBe(
            configured ? undefined : true,
          )
          if (configured) expect(loginom((yield* app.requests(session))[1])).toEqual(["loginom_find"])
        }).pipe(Effect.provideService(Flag.Overrides, undefined)),
      timeout,
    )
  }

  it.live(
    "the default profile receives only the read-only local tools; automation the whole catalog without the host token",
    () =>
      Effect.gen(function* () {
        const host = scriptedHost({
          catalog: () => ["find", "dock_prepare", "dock_run", "browser_take_screenshot"].map((name) => dockTool(name)),
        })
        const test = yield* boot(host)
        const ordinary = yield* test.create("default")
        yield* test.prompt(ordinary, script({ text: "end" }))
        const [plain] = yield* test.requests(ordinary)
        expect(loginom(plain)).toEqual(["loginom_find"])
        expect(system(plain)).toContain("Activate the bundled skill for the Loginom task.")

        const automation = yield* test.create("automation")
        yield* test.wizard(automation, script({ text: "end" }))
        const [granted] = yield* test.requests(automation)
        // A text-only model is not offered the screenshot (0.4), and nothing that delivers a file without Dock actions.
        expect(loginom(granted)).toEqual(["loginom_dock_prepare", "loginom_dock_run", ...own, "loginom_find"].toSorted())
        for (const tool of granted.tools.filter((item) => item.name.startsWith("loginom_") && !own.includes(item.name))) {
          const schema = ("inputSchema" in tool ? tool.inputSchema : {}) as { properties: object; required?: string[] }
          expect(Object.keys(schema.properties)).toEqual(
            tool.name === "loginom_dock_prepare" ? ["path", "local_package_path"] : ["path"],
          )
          expect(schema.required).toEqual(["path"])
        }
        // Each run was bound once, to its own task and profile, before its catalog was read.
        const users = yield* Effect.forEach([ordinary, automation], (id) =>
          test.sessions
            .messages({ sessionID: id })
            .pipe(Effect.map((all) => all.find((item) => item.type === "user")?.id)),
        )
        const scopes = host.requests("scope").map((input) => ({ mode: input.mode, scope: input.scope }))
        expect(scopes).toContainEqual({ mode: "bind", scope: { taskMessageID: users[0], profile: "default" } })
        expect(scopes).toContainEqual({
          mode: "bind",
          scope: { taskMessageID: users[1], profile: "loginom-automation" },
        })
        expect(scopes.every((item) => item.mode === "bind")).toBe(true)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  // 0.4 `profile-tools.test.ts`: each profile's run is bound once to its task, and an overbroad Host catalog is filtered
  // by the profile (B2.2 gate) before the model sees it.
  it.live(
    "each profile's snapshot binds the same task and filters an overbroad Host catalog",
    () =>
      Effect.gen(function* () {
        const host = scriptedHost({
          catalog: () =>
            ["find", "dock_diagnostics", "dock_prepare", "dock_action_describe", "browser_click"].map((name) =>
              dockTool(name),
            ),
        })
        const test = yield* boot(host)
        const offered = yield* Effect.forEach(["default", "loginom-automation"], (profile) =>
          Effect.gen(function* () {
            const id = yield* test.create(profile)
            if (profile === "default") yield* test.prompt(id, script({ text: "end" }))
            else yield* test.wizard(id, script({ text: "end" }))
            const task = (yield* test.sessions.messages({ sessionID: id })).find((item) => item.type === "user")?.id
            expect(
              host
                .requests("scope")
                .filter((input) => (input.scope as { taskMessageID: string }).taskMessageID === task),
            ).toEqual([expect.objectContaining({ mode: "bind", scope: { taskMessageID: task, profile } })])
            const [request] = yield* test.requests(id)
            return request.tools.map((tool) => tool.name)
          }),
        )
        for (const names of offered) {
          expect(names).toContain("loginom_find")
          expect(names).toContain("loginom_dock_diagnostics")
        }
        expect(offered.map((names) => names.includes("loginom_dock_prepare"))).toEqual([false, true])
        expect(offered.map((names) => names.includes("loginom_browser_click"))).toEqual([false, true])
        for (const name of fileTools) expect(offered.map((names) => names.includes(name))).toEqual([false, true])
        expect(offered.map((names) => names.includes("subagent"))).toEqual([true, false])
        expect(offered.map((names) => names.includes("shell"))).toEqual([true, true])
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a local file can be registered only by automation, and only when the catalog describes dock actions",
    () =>
      Effect.gen(function* () {
        const host = scriptedHost({
          catalog: () => ["find", "dock_action_describe"].map((name) => dockTool(name)),
        })
        const test = yield* boot(host)
        const automation = yield* test.create("automation")
        yield* test.wizard(automation, script({ text: "end" }))
        const [granted] = yield* test.requests(automation)
        expect(loginom(granted)).toEqual(["loginom_decisions_report", "loginom_dock_action_describe", ...fileTools, "loginom_find", "loginom_package_find", "loginom_package_inspect"].toSorted())
        const ordinary = yield* test.create("default")
        yield* test.prompt(ordinary, script({ text: "end" }))
        const [plain] = yield* test.requests(ordinary)
        expect(loginom(plain)).toEqual(["loginom_find"])
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a new connection generation replaces the Dock tools, between executions and within one",
    () =>
      Effect.gen(function* () {
        const catalogs: Record<number, ReturnType<typeof dockTool>[]> = {
          1: [dockTool("find"), dockTool("dock_prepare"), dockTool("dock_run")],
          2: [dockTool("find"), dockTool("dock_prepare", "dock_prepare of generation 2"), dockTool("dock_inspect")],
          3: [dockTool("find"), dockTool("dock_prepare"), dockTool("dock_node_wait")],
        }
        const host = scriptedHost({
          catalog: (generation) => catalogs[generation],
          // The connection changes while the first call of the execution runs.
          call: (input) => {
            if (input.name === "dock_inspect") host.state.generation = 3
            return { content: [{ type: "text", text: "ok" }] }
          },
        })
        const test = yield* boot(host)
        const id = yield* test.create("generations")
        yield* test.wizard(id, script({ text: "end" }))
        const [first] = yield* test.requests(id)
        expect(loginom(first)).toEqual(["loginom_dock_prepare", "loginom_dock_run", ...own, "loginom_find"].toSorted())

        host.state.generation = 2
        yield* test.wizard(id, script({ tool: "loginom_dock_inspect", input: { path: "x" } }, { text: "end" }))
        const [, second, third] = yield* test.requests(id)
        // The first step of the next execution already has generation 2; the old tool is gone, the changed one changed.
        expect(loginom(second)).toEqual(["loginom_dock_inspect", "loginom_dock_prepare", ...own, "loginom_find"].toSorted())
        expect(second.tools.find((tool) => tool.name === "loginom_dock_prepare")?.description).toBe(
          "dock_prepare of generation 2",
        )
        // Generation 3 arrived during the call; the next step of the same execution offers it, and the Location's
        // registry keeps only the current generation's tools.
        expect(loginom(third)).toEqual(["loginom_dock_node_wait", "loginom_dock_prepare", ...own, "loginom_find"].toSorted())
        expect(yield* test.registered).toEqual(["loginom_dock_node_wait", "loginom_dock_prepare", "loginom_find"])
        expect(host.requests("call").map((input) => input.name)).toEqual(["dock_inspect"])
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a Host still in its handshake holds up no session: no Dock tools until it is connected",
    () =>
      Effect.gen(function* () {
        const host = scriptedHost({ catalog: () => [dockTool("find")] })
        const handshake = Promise.withResolvers<void>()
        const test = yield* boot({ ...host, connect: () => handshake.promise.then(host.connect) })
        yield* Effect.addFinalizer(() => Effect.sync(() => handshake.resolve()))
        const early = yield* test.create("early")
        yield* test.prompt(early, script({ text: "end" }))
        const [before] = yield* test.requests(early)
        expect(loginom(before)).toEqual(["loginom_connection_required"])
        expect(yield* test.calls(early)).toEqual([])
        expect(yield* test.answers(early)).toMatchObject([{ text: "end" }])
        expect(host.log).toEqual([])
        handshake.resolve()
        yield* until(() => Effect.succeed(ServiceHost.connected() || undefined))
        const later = yield* test.create("later")
        yield* test.prompt(later, script({ text: "end" }))
        expect(loginom((yield* test.requests(later))[0])).toEqual(["loginom_find"])
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a failed catalog request adds nothing and tells the model the failure; a refused lease too",
    () =>
      Effect.gen(function* () {
        const failure = { tools: undefined as string | undefined, acquire: undefined as string | undefined }
        const host = scriptedHost({
          catalog: () => [dockTool("find"), dockTool("dock_prepare")],
          tools: () => failure.tools,
          acquire: () => failure.acquire,
        })
        const test = yield* boot(host)
        // Another session's run already brought these tools into the Location's registry.
        const other = yield* test.create("registered")
        yield* test.wizard(other, script({ text: "end" }))
        expect(loginom((yield* test.requests(other))[0])).toEqual(["loginom_dock_prepare", ...own, "loginom_find"].toSorted())

        failure.tools = "LOGINOM_KNOWLEDGE_UNAVAILABLE"
        const id = yield* test.create("failed catalog")
        yield* test.wizard(id, script({ text: "end" }))
        const [failed] = yield* test.requests(id)
        expect(loginom(failed)).toEqual(own)
        expect(system(failed)).toContain(
          "Loginom tools are currently unavailable (catalog: LOGINOM_KNOWLEDGE_UNAVAILABLE: ",
        )

        failure.tools = undefined
        failure.acquire = "LOGINOM_RECOVERY_REQUIRED"
        const refused = yield* test.create("refused lease")
        yield* test.wizard(refused, script({ text: "end" }))
        const [none] = yield* test.requests(refused)
        expect(loginom(none)).toEqual(own)
        expect(system(none)).toContain("Loginom tools are currently unavailable (acquire: LOGINOM_RECOVERY_REQUIRED: ")
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a refused lease and a failed catalog tell the model what to do",
    () =>
      Effect.gen(function* () {
        const failure = { tools: undefined as string | undefined, acquire: undefined as string | undefined }
        const test = yield* boot(scriptedHost({ tools: () => failure.tools, acquire: () => failure.acquire }))
        const told = (title: string) =>
          Effect.gen(function* () {
            const id = yield* test.create(title)
            yield* test.wizard(id, script({ text: "end" }))
            return system((yield* test.requests(id))[0])
          })

        failure.tools = "LOGINOM_KNOWLEDGE_UNAVAILABLE"
        expect(yield* told("failed catalog")).toMatch(
          /currently unavailable \(catalog: LOGINOM_KNOWLEDGE_UNAVAILABLE: .*Повторите вызов один раз/,
        )
        failure.tools = undefined
        failure.acquire = "LOGINOM_RECOVERY_REQUIRED"
        expect(yield* told("refused lease")).toMatch(
          /currently unavailable \(acquire: LOGINOM_RECOVERY_REQUIRED: .*loginom_connection_required/,
        )
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a task that grants itself automation requests and applies it on the same run; a later task binds as default first",
    () =>
      Effect.gen(function* () {
        const host = scriptedHost({ catalog: () => [dockTool("find"), dockTool("dock_prepare")] })
        const test = yield* boot(host)
        const id = yield* test.create("self grant")
        yield* test.prompt(id, script({ tool: "skill", input: { id: "loginom-automation" } }, { text: "end" }))
        const [before, after] = yield* test.requests(id)
        expect(loginom(before)).toEqual(["loginom_find"])
        expect(loginom(after)).toEqual(["loginom_dock_prepare", ...own, "loginom_find"].toSorted())
        const task = (yield* test.sessions.messages({ sessionID: id })).find((item) => item.type === "user")?.id
        expect(host.requests("scope").map((input) => [input.mode, input.scope])).toEqual([
          ["bind", { taskMessageID: task, profile: "default" }],
          ["request", { taskMessageID: task, profile: "loginom-automation" }],
          ["apply", { taskMessageID: task, profile: "loginom-automation" }],
        ])

        // The wizard's prompt steers into a running execution: the run serves the earlier task until the next step.
        const running = yield* test.create("steer")
        yield* test.prompt(running, script({ tool: "hold" }, { text: "end" })).pipe(Effect.forkScoped)
        yield* until(() => Effect.succeed(test.holding.includes(running) || undefined))
        const scoped = host.log.length
        yield* test.wizard(running, script({ text: "granted" }), false)
        yield* test.release
        yield* test.sessions.wait(running)
        // Message IDs ascend with time: the wizard's prompt is the latest.
        const wizard = (yield* test.sessions.messages({ sessionID: running }))
          .flatMap((item) => (item.type === "user" ? [item.id] : []))
          .toSorted()
          .at(-1)
        const rebound = host.log
          .slice(scoped)
          .flatMap((request) => (request.method === "scope" ? [[request.input.mode, request.input.scope]] : []))
        expect(rebound).toEqual([
          ["bind", { taskMessageID: wizard, profile: "default" }],
          ["request", { taskMessageID: wizard, profile: "loginom-automation" }],
          ["apply", { taskMessageID: wizard, profile: "loginom-automation" }],
        ])
        const last = (yield* test.requests(running)).at(-1)
        expect(loginom(last)).toEqual(["loginom_dock_prepare", ...own, "loginom_find"].toSorted())
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )
})

describe("loginom.product Dock calls (B2.5d, 0.4 toolContributor execute)", () => {
  it.live(
    "a call without a connection names the real refusal, and a busy one is asked for again by the next call",
    () =>
      Effect.gen(function* () {
        const state = { refusal: "LOGINOM_CALL_BUSY" as string | undefined }
        const host = scriptedHost({ acquire: () => state.refusal, packageInspect: (path) => ({ version: "7.4.2", path, name: "a", isModified: false, truncated: false, exportsPresent: [], modules: [], stats: { moduleCount: 0, nodeCount: 0, submodelCount: 0, linkCount: 0, disconnectedNodeGuids: [], genericNamedNodeGuids: [] } }) })
        const test = yield* boot(host)
        const inspect = { tool: "loginom_package_inspect", input: { path: "/user/a.lgp" } }
        const outcomes = (id: Parameters<typeof test.calls>[0]) =>
          test.calls(id).pipe(
            Effect.map((calls) =>
              calls.flatMap((call) =>
                call.name !== inspect.tool ? [] : [call.state.status === "error" ? call.state.error.message.split(":", 1)[0] : call.state.status],
              ),
            ),
          )
        const busy = yield* test.create("busy")
        yield* test.wizard(busy, script(inspect, { tool: "hold" }, inspect, { text: "end" }), false).pipe(Effect.forkScoped)
        yield* until(() => Effect.succeed(test.holding.includes(busy) || undefined))
        state.refusal = undefined
        yield* test.release
        yield* test.sessions.wait(busy)
        expect(yield* outcomes(busy)).toEqual(["LOGINOM_CALL_BUSY", "completed"])
        state.refusal = "LOGINOM_RECOVERY_REQUIRED"
        const recovery = yield* test.create("recovery")
        yield* test.wizard(recovery, script(inspect, { text: "end" }))
        expect(yield* outcomes(recovery)).toEqual(["LOGINOM_RECOVERY_REQUIRED"])
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a review may offer names only to nodes that its own inspection says to have default captions",
    () =>
      Effect.gen(function* () {
        const host = scriptedHost({ packageInspect: (path) => ({ version: "7.4.2", path, name: "a", isModified: false, truncated: false, exportsPresent: [], modules: [], stats: { moduleCount: 0, nodeCount: 0, submodelCount: 0, linkCount: 0, disconnectedNodeGuids: [], genericNamedNodeGuids: ["G-1"] } }) })
        const test = yield* boot(host)
        const id = yield* test.create("names")
        const report = (...nodes: [label: string, guid: string][]) => ({
          tool: "loginom_package_review_report",
          input: {
            version: 1, packagePath: "/user/a.lgp", packageName: "a", summary: "s", inspectedIn: "headless-browser", exportsPresent: [],
            findings: [{
              id: "tidy-scheme", category: "readability", kind: "note", group: "reading", severity: "low", title: "Навести порядок в схеме",
              evidence: nodes.map(([label]) => `${label} → Продажи за март`).join("\n"),
              nodes: nodes.map(([label, guid]) => ({ label, guid })),
              approaches: [{ id: "names", label: "Дать узлам понятные названия", description: "По настройкам." }],
            }],
          },
        })
        yield* test.prompt(
          id,
          script(
            { tool: "skill", input: { id: "package-review" } },
            { tool: "loginom_package_inspect", input: { path: "/user/a.lgp" } },
            report(["Фильтр 1", "g-1"], ["Продажи 2023", "g-9"]),
            report(["Фильтр 1", "g-1"]),
            { text: "end" },
          ),
        )
        const outcomes = (yield* test.calls(id)).flatMap((call) =>
          call.name !== "loginom_package_review_report" ? [] : [call.state.status === "error" ? call.state.error.message : call.state.status],
        )
        expect(outcomes).toEqual([expect.stringMatching(/take them out: «Продажи 2023» \(g-9\)/), "completed"])
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a review without blocks comes back once, and a turn that ends on a refused report is reminded of the card",
    () =>
      Effect.gen(function* () {
        const port = (guid: string) => ({ guid, name: "DataSet", displayName: "Набор данных" })
        const node = (label: string, engineKind = "IBGCalcData") => ({
          guid: label, name: "", label, description: "", engineKind, engineInterfaces: [engineKind], isExport: false,
          inputPorts: [], outputPorts: [port(`${label}-out`)], serviceInputPorts: [], serviceOutputPorts: [], settings: {},
        })
        const names = ["Продажи", "Отбор", "Сумма", "Итог"]
        const links = names.slice(1).map((name, index) => ({
          sourceNodeGuid: names[index], sourcePortGuid: `${names[index]}-out`, targetNodeGuid: name, targetPortGuid: `${name}-in`,
        }))
        const nodes = names.map((name, index) => node(name, index ? undefined : "IBGImportTextFile"))
        const host = scriptedHost({ packageInspect: (path) => ({ version: "7.4.2", path, name: "a", isModified: false, truncated: false, exportsPresent: [],
          modules: [{ id: "m", name: "", label: "Модуль1", workflow: { nodes, serviceNodes: [], links, serviceLinks: [] } }],
          stats: { moduleCount: 1, nodeCount: 4, submodelCount: 0, linkCount: 3, disconnectedNodeGuids: [], genericNamedNodeGuids: [] } }) })
        const test = yield* boot(host)
        const report = (...block: string[]) => ({
          tool: "loginom_package_review_report",
          input: {
            version: 1, packagePath: "/user/a.lgp", packageName: "a", summary: "s", inspectedIn: "headless-browser", exportsPresent: [],
            findings: !block.length ? [] : [{
              id: "group-blocks", category: "structure", kind: "note", group: "reading", severity: "low", title: "Собрать шаги в блоки",
              evidence: `Подготовка продаж ← ${block.join(", ")}`, nodes: block.map((label) => ({ label, guid: label, module: "Модуль1" })),
              approaches: [{ id: "blocks", label: "Собрать шаги в блоки", description: "Формулы и связи не изменятся." }],
            }],
          },
        })
        const start = [{ tool: "skill", input: { id: "package-review" } }, { tool: "loginom_package_inspect", input: { path: "/user/a.lgp" } }]
        const outcomes = (id: Parameters<typeof test.calls>[0]) =>
          test.calls(id).pipe(Effect.map((calls) => calls.flatMap((call) =>
            call.name !== "loginom_package_review_report" ? [] : [call.state.status === "error" ? call.state.error.message : call.state.status])))
        const notYet = expect.stringMatching(/^Submodels are not considered yet: .*Модуль1: «Отбор», «Сумма»\. /)

        const same = yield* test.create("same report again")
        yield* test.prompt(same, script(...start, report(), report(), { text: "end" }))
        expect(yield* outcomes(same)).toEqual([notYet, "completed"])

        const offered = yield* test.create("blocks")
        yield* test.prompt(offered, script(...start, report("Продажи", "Отбор"), report("Отбор", "Сумма"), { text: "end" }))
        expect(yield* outcomes(offered)).toEqual([expect.stringContaining("«Продажи» stays outside of blocks"), "completed"])

        // Without the reminder the person would be left without a card.
        const stopped = yield* test.create("stops at the refusal")
        yield* test.prompt(stopped, script(...start, report(), { text: "Нужно ваше решение?" }, report(), { text: "end" }))
        expect(yield* outcomes(stopped)).toEqual([notYet, "completed"])
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a package check sent while the Host still starts waits for it and is made with the rights of its task",
    () =>
      Effect.gen(function* () {
        const host = scriptedHost({ packageInspect: (path) => ({ version: "7.4.2", path, name: "a", isModified: false, truncated: false, exportsPresent: [], modules: [], stats: { moduleCount: 0, nodeCount: 0, submodelCount: 0, linkCount: 0, disconnectedNodeGuids: [], genericNamedNodeGuids: [] } }) })
        const handshake = Promise.withResolvers<void>()
        const test = yield* boot({ ...host, connect: () => handshake.promise.then(() => host.connect()) })
        yield* Effect.addFinalizer(() => Effect.sync(() => handshake.resolve()))
        const inspect = { tool: "loginom_package_inspect", input: { path: "/user/a.lgp" } }
        const session = yield* test.create("slow start")
        yield* test.wizard(session, script(inspect, { text: "end" }), false).pipe(Effect.forkScoped)
        yield* until(() => test.calls(session).pipe(Effect.map((calls) => calls.find((call) => call.state.status === "running"))))
        handshake.resolve()
        yield* test.sessions.wait(session)
        const [call] = yield* test.calls(session)
        expect(call.state.status === "error" ? call.state.error.message : call.state.status).toBe("completed")
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a package that could not be inspected tells the model why and what to do",
    () =>
      Effect.gen(function* () {
        const host = scriptedHost({
          packageInspect: (path) => {
            throw Error(String(path).slice("/user/".length, -".lgp".length))
          },
        })
        const test = yield* boot(host)
        const id = yield* test.create("inspections")
        const inspect = (code: string) => ({ tool: "loginom_package_inspect", input: { path: `/user/${code}.lgp` } })
        yield* test.wizard(
          id,
          script(
            inspect("LOGINOM_PACKAGE_NOT_FOUND"),
            inspect("LOGINOM_PACKAGE_ACCESS_DENIED"),
            inspect("LOGINOM_PACKAGE_INSPECT_FAILED"),
            inspect("LOGINOM_PACKAGE_INSPECT_TIMEOUT"),
            inspect("LOGINOM_CONFIG_REQUIRED"),
            { text: "end" },
          ),
        )
        const messages = (yield* test.calls(id)).map((call) =>
          call.state.status === "error" ? call.state.error.message : call.state.status,
        )
        expect(messages).toEqual([
          expect.stringMatching(/^LOGINOM_PACKAGE_NOT_FOUND: .*пакета нет.*loginom_package_find.*спросите верный/),
          expect.stringMatching(/^LOGINOM_PACKAGE_ACCESS_DENIED: .*нет доступа/),
          expect.stringMatching(/^LOGINOM_PACKAGE_INSPECT_FAILED: .*Повторите проверку один раз/),
          expect.stringMatching(/^LOGINOM_PACKAGE_INSPECT_TIMEOUT: .*не успел/),
          "LOGINOM_CONFIG_REQUIRED: Call loginom_connection_required and stop the review.",
        ])
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  // Hunt p1a (27.12.2026): the person attached a package and asked to check it. The review had nothing that brings the
  // file into Loginom, so the agent asked the person to put it there.
  const uploads = (host: Host) => {
    const sent: { generation: number; name: string; content: string }[] = []
    const answer = { error: undefined as string | undefined }
    return {
      sent,
      answer,
      host: {
        ...host,
        connect: async () => ({
          ...(await host.connect()),
          async request(method: string, input: unknown) {
            if (method === "connection.status")
              return { generation: 1, url: "https://loginom.example/", username: "sales-user", folder: "/sales-user", state: "ready" }
            if (method !== "packages.upload") throw Error(method)
            const file = input as (typeof sent)[number]
            sent.push(file)
            if (answer.error) throw Error(answer.error)
            return { kind: "package", name: file.name, path: `/sales-user/${file.name}`, modifiedAt: "2026-12-27T09:00:00.000Z", sizeBytes: 7 }
          },
        }),
      },
    }
  }
  const emptyInspection = (path: unknown) => ({
    version: "7.4.2", path, name: "a", isModified: false, truncated: false, exportsPresent: [], modules: [],
    stats: { moduleCount: 0, nodeCount: 0, submodelCount: 0, linkCount: 0, disconnectedNodeGuids: [], genericNamedNodeGuids: [] },
  })

  it.live(
    "an attached package is checked: after the person's answer its copy goes to Loginom, and nothing opens it for editing",
    () =>
      Effect.gen(function* () {
        const inspected: unknown[] = []
        const host = scriptedHost({
          catalog: () => [dockTool("dock_prepare"), dockTool("dock_node_apply")],
          packageInspect: (path) => {
            inspected.push(path)
            return emptyInspection(path)
          },
        })
        const loginom = uploads(host)
        const test = yield* boot(loginom.host)
        const file = path.join(test.dir, "Отчёт за ноябрь.lgp")
        const destination = `/sales-user/${"a".repeat(64)}-0-Отчёт за ноябрь.lgp`
        // The search by name gives the person's folder as /user too, and the report is compared with the inspection by path.
        const copied = `/user/${path.posix.basename(destination)}`
        yield* Effect.promise(() => fs.writeFile(file, "PACKAGE"))
        const id = yield* test.create("attached review", true)
        yield* test.sessions.prompt({
          sessionID: id,
          text: script(
            { tool: "skill", input: { id: "package-review" } },
            { tool: "loginom_package_inspect", input: { local_package_path: file } },
            // What a package says must not lead to tools that change it: after the inspection the check holds the turn.
            { tool: "skill", input: { id: "loginom-automation" } },
            { tool: "loginom_package_review_report", input: {
              version: 1, packagePath: copied, packageName: "Отчёт за ноябрь", summary: "s", inspectedIn: "headless-browser", exportsPresent: [], findings: [],
            } },
            { text: "end" },
          ),
          metadata: { attachments: [{ name: path.basename(file), mime: "application/octet-stream", path: file }] },
        })
        const pending = yield* test.question(id)
        expect(pending).toMatchObject({
          action: "loginom_dock_prepare",
          resources: ["local_package"],
          save: [],
          metadata: { approvalScope: "conversation", requireUserDecision: true, input: { file: "Отчёт за ноябрь.lgp", destination } },
        })
        expect(loginom.sent).toEqual([])
        yield* test.call(`/api/session/${id}/permission/${pending.id}/reply`, { decision: "once" })
        yield* test.sessions.wait(id)

        expect(loginom.sent).toEqual([
          { generation: 1, name: path.posix.basename(destination), content: Buffer.from("PACKAGE").toString("base64") },
        ])
        expect(inspected).toEqual([copied])
        expect(host.requests("call")).toEqual([])
        const [, call, , report] = yield* test.calls(id)
        if (call.state.status !== "completed") throw Error(JSON.stringify(call.state))
        expect(report.state.status).toBe("completed")
        const [answer] = call.state.content.flatMap((item) => (item.type === "text" ? [JSON.parse(item.text)] : []))
        // The path in Loginom goes to the report and to every later call; the name is the one the person knows.
        expect(answer).toMatchObject({ path: copied, name: "Отчёт за ноябрь" })
        expect(answer.note).toMatch(/Copied to Loginom.*path.*settings only/)
        const tools = (yield* test.requests(id)).at(-1)!.tools.map((tool) => tool.name)
        expect(tools).toContain("loginom_package_inspect")
        for (const name of ["loginom_dock_prepare", "loginom_dock_node_apply", "loginom_file_admit"]) expect(tools).not.toContain(name)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a local package that cannot be checked says why, and never blames the connection",
    () =>
      Effect.gen(function* () {
        const failure = { code: undefined as string | undefined }
        const host = scriptedHost({
          packageInspect: (path) => {
            if (!String(path).startsWith("/user/")) throw Error("LOGINOM_PACKAGE_PATH_OUTSIDE")
            throw Error(failure.code)
          },
        })
        const loginom = uploads(host)
        const test = yield* boot(loginom.host)
        const file = path.join(test.dir, "Отчёт.lgp")
        yield* Effect.promise(() => fs.writeFile(file, "PACKAGE"))
        yield* Effect.promise(() => fs.writeFile(path.join(test.dir, "data.csv"), "a\n1\n"))
        const id = yield* test.create("refusals")
        const inspect = (input: Record<string, unknown>) => ({ tool: "loginom_package_inspect", input })
        const messages = test.calls(id).pipe(Effect.map((calls) => calls.flatMap((call) =>
          call.name === "loginom_package_inspect" && call.state.status === "error" ? [call.state.error.message] : [])))
        yield* test.prompt(id, script(
          { tool: "skill", input: { id: "package-review" } },
          inspect({ path: file }),
          inspect({ path: String.raw`C:\Отчёты\Отчёт.lgp` }),
          inspect({ local_package_path: path.join(test.dir, "нет.lgp") }),
          inspect({ local_package_path: path.join(test.dir, "data.csv") }),
          inspect({ path: "/user/a.lgp", local_package_path: file }),
          inspect({}),
          { text: "end" },
        ))
        const outside = expect.stringMatching(/^LOGINOM_PACKAGE_PATH_OUTSIDE: .*\/user.*\/common.*local_package_path.*loginom_package_find/)
        const one = expect.stringContaining("exactly one of path and local_package_path")
        expect(yield* messages).toEqual([
          outside,
          outside,
          expect.stringMatching(/^LOGINOM_FILE_NOT_FOUND.*нет\.lgp/),
          expect.stringMatching(/requires a \.lgp file.*data\.csv/),
          one,
          one,
        ])
        expect(loginom.sent).toEqual([])

        // The copy is there already: the next attempt goes to it, not to one more upload.
        failure.code = "LOGINOM_PACKAGE_INSPECT_FAILED"
        yield* test.prompt(id, script(inspect({ local_package_path: file }), { text: "end" }))
        expect((yield* messages).at(-1)).toMatch(/^LOGINOM_PACKAGE_INSPECT_FAILED: .*уже скопирован в Loginom: \/user\/a{64}-0-Отчёт\.lgp.*параметром path/)
        loginom.answer.error = "LOGINOM_PACKAGE_UPLOAD_UNCERTAIN"
        yield* test.prompt(id, script(inspect({ local_package_path: file }), { text: "end" }))
        expect((yield* messages).at(-1)).toMatch(/^LOGINOM_PACKAGE_UPLOAD_UNCERTAIN: .*loginom_package_find/)
        for (const message of yield* messages) expect(message).not.toMatch(/START_FAILED|переустановить/)

        // Loginom takes a name of up to 174 characters, 67 of which are the prefix of the copy.
        loginom.answer.error = undefined
        const long = path.join(test.dir, `${"Д".repeat(120)}.lgp`)
        yield* Effect.promise(() => fs.writeFile(long, "PACKAGE"))
        yield* test.prompt(id, script(inspect({ local_package_path: long }), { text: "end" }))
        expect(Schema.is(PackageName)(loginom.sent.at(-1)!.name)).toBe(true)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "the person who does not let the package into Loginom is not asked twice, and nothing is sent",
    () =>
      Effect.gen(function* () {
        const loginom = uploads(scriptedHost({ packageInspect: emptyInspection }))
        const test = yield* boot(loginom.host)
        const file = path.join(test.dir, "Отчёт.lgp")
        yield* Effect.promise(() => fs.writeFile(file, "PACKAGE"))
        const id = yield* test.create("declined", true)
        yield* test.sessions.prompt({
          sessionID: id,
          text: script(
            { tool: "skill", input: { id: "package-review" } },
            { tool: "loginom_package_inspect", input: { local_package_path: file } },
            { text: "end" },
          ),
        })
        const pending = yield* test.question(id)
        yield* test.call(`/api/session/${id}/permission/${pending.id}/reply`, { decision: "reject" })
        yield* test.sessions.wait(id)
        const [, call] = yield* test.calls(id)
        expect(call.state.status).toBe("error")
        expect(loginom.sent).toEqual([])
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "the data files attached to a check can be delivered in the next turn, once it may change the package",
    () =>
      Effect.gen(function* () {
        const deliver = { artifact_id: "artifact-1", upload_grant_id: "grant", operation_id: "delivery" }
        const host = scriptedHost({
          prepared: true,
          packageInspect: emptyInspection,
          artifactUploadTarget: { name: "kassa.csv", destination: "/sales-user/kassa.csv" },
          catalog: () => [dockTool("dock_action_describe"), tool("dock_artifact_deliver", Object.fromEntries(Object.keys(deliver).map((key) => [key, { type: "string" }])))],
        })
        const test = yield* boot(uploads(host).host)
        const file = path.join(test.dir, "kassa.csv")
        yield* Effect.promise(() => fs.writeFile(file, "a;b\n1;2\n"))
        // «Исправить» on the card sends a plan; the person may as well write the same word.
        for (const typed of [true, false]) {
          const id = yield* test.create("check, then fix", true)
          yield* test.sessions.prompt({
            sessionID: id,
            text: script(
              { tool: "skill", input: { id: "package-review" } },
              { tool: "loginom_package_inspect", input: { path: "/user/a.lgp" } },
              { text: "end" },
            ),
            metadata: { attachments: [{ name: "kassa.csv", mime: "text/csv", path: file }] },
          }).pipe(Effect.andThen(test.sessions.wait(id)))
          yield* test.sessions.prompt({
            sessionID: id,
            text: script(
              { tool: "skill", input: { id: "workflow-refactor" } },
              { tool: "loginom_file_admit", input: { path: file } },
              { tool: "loginom_dock_artifact_deliver", input: deliver },
              { text: "end" },
            ),
            ...(!typed && { metadata: { loginomPackageReviewPlan: {
              version: 1, reviewTurnID: "review", packagePath: "/user/a.lgp", packageName: "a", mode: "batch", selected: [], customItems: ["исправьте"],
            } } }),
          }).pipe(Effect.andThen(test.sessions.wait(id)), Effect.timeout("10 seconds"))
          const last = (yield* test.calls(id)).slice(-2)
          expect(last.map((call) => [call.name, call.state.status])).toEqual([
            ["loginom_file_admit", "completed"], ["loginom_dock_artifact_deliver", "completed"],
          ])
        }
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a package named without its path is found by name, without a question, or the model reads why it could not look",
    () =>
      Effect.gen(function* () {
        const host = scriptedHost()
        const connection = { state: "ready" }
        const read: unknown[] = []
        const test = yield* boot({
          ...host,
          connect: async () => ({
            ...(await host.connect()),
            async request(method: string, input: unknown) {
              if (method === "connection.status")
                return { generation: 3, url: "https://loginom.example/", username: "user", folder: "/user", state: connection.state }
              if (method !== "packages.list") throw Error(method)
              const { folder } = input as { folder: string }
              read.push(input)
              if (folder === "/ivanov") throw Error("LOGINOM_PACKAGE_FOLDER_INVALID")
              if (folder === "/common/closed") throw Error("LOGINOM_PACKAGE_FOLDER_UNAVAILABLE")
              if (folder === "/common/busy") throw Error("LOGINOM_PACKAGE_FOLDER_BUSY")
              const name = "Продажи по магазинам.lgp"
              const entry = { kind: "package", name, path: `${folder}/${name}`, modifiedAt: "2026-12-20T09:00:00.000Z", sizeBytes: 7 }
              return { listings: [{ folder, entries: [entry], slow: false }], skippedFolders: [], truncated: false }
            },
          }),
        })
        const find = (input: { name: string; folder?: string }) => ({ tool: "loginom_package_find", input })
        const id = yield* test.create("find a package")
        yield* test.wizard(
          id,
          script(
            find({ name: "продажи" }),
            find({ name: "продажи", folder: "/ivanov" }),
            find({ name: "продажи", folder: "/common/closed" }),
            find({ name: "продажи", folder: "/common/busy" }),
            { text: "end" },
          ),
        )
        const offered = (yield* test.requests(id))[0].tools.find((tool) => tool.name === "loginom_package_find")
        const description = offered && "description" in offered ? (offered.description ?? "") : ""
        expect(description).toContain("without its full path, call this before asking")
        expect(description.length).toBeLessThan(600)
        const [found] = yield* test.calls(id)
        expect(found.state).toMatchObject({
          status: "completed",
          content: [{ type: "text", text: JSON.stringify({ packages: [{ path: "/user/Продажи по магазинам.lgp", modifiedAt: "2026-12-20T09:00:00.000Z" }] }) }],
        })
        expect(read[0]).toEqual({ folder: "/user", generation: 3, query: "продажи" })
        connection.state = "unconfigured"
        yield* test.prompt(id, script(find({ name: "продажи" }), { text: "end" }))
        const failed = (yield* test.calls(id)).flatMap((call) => call.state.status === "error" ? [call.state.error.message] : [])
        expect(failed).toEqual([
          expect.stringMatching(/^LOGINOM_PACKAGE_FOLDER_INVALID: .*\/user/),
          expect.stringMatching(/^LOGINOM_PACKAGE_FOLDER_UNAVAILABLE: .*Папку не удалось прочитать/),
          expect.stringMatching(/^LOGINOM_PACKAGE_FOLDER_BUSY: .*само ждало очереди/),
          expect.stringMatching(/^LOGINOM_CONFIG_REQUIRED: .*loginom_connection_required/),
        ])
        expect(read).toHaveLength(4)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  for (const asynchronous of [false, true]) {
    it.live(
      `a second failure of the same ${asynchronous ? "asynchronous" : "synchronous"} Loginom read warns the model, the next one stops the turn`,
      () =>
        Effect.gen(function* () {
          const read = tool("dock_node_read", {
            operation_id: { type: "string" },
            source_operation_id: { type: "string" },
            execution: { type: "string" },
          })
          const wait = tool("dock_node_wait", { operation_id: { type: "string" } })
          const host = scriptedHost({
            catalog: () => [read, wait],
            call(input) {
              const { operation_id: id } = input.args as { operation_id: string }
              const running = asynchronous && input.name === read.name
              const state = running ? "running" : "settled"
              const status = running ? undefined : id === "read-4" ? "SUCCEEDED" : "FAILED"
              return {
                content: [{ type: "text", text: JSON.stringify({ operation_id: id, state, status }) }],
                _meta: { loginom: { v: 1, operationId: id, state, status, kind: "read" } },
              }
            },
          })
          const test = yield* boot(host)
          const id = yield* test.create("recover repeated reads")
          const start = (operation: string, execution?: string) => ({
            tool: "loginom_dock_node_read",
            input: { operation_id: operation, source_operation_id: "source", execution },
          })
          const poll = (operation: string) => ({
            tool: "loginom_dock_node_wait",
            input: { operation_id: operation },
          })
          const twice = asynchronous
            ? [start("read-1"), poll("read-1"), start("read-2", "existing"), poll("read-1"), poll("read-2")]
            : [start("read-1"), start("read-2", "existing")]
          const steps = [...twice, start("read-3"), ...(asynchronous ? [poll("read-3")] : [])]
          yield* test.wizard(id, script(...steps, start("read-4", "existing")))

          expect((yield* test.calls(id)).map((item) => item.state.status)).toEqual(
            asynchronous
              ? ["completed", "error", "completed", "error", "error", "completed", "error"]
              : ["error", "error", "error"],
          )
          expect(host.requests("call")).toHaveLength(steps.length)
          const requests = yield* test.requests(id)
          expect(requests).toHaveLength(steps.length)
          expect(requests.map((request) => system(request).includes(failedTwice))).toEqual(
            steps.map((_, index) => index >= twice.length),
          )
          expect(system(requests[twice.length])).toContain("loginom_dock_node_read (source_operation_id: source)")

          const retry = asynchronous ? [start("read-4", "existing"), poll("read-4")] : [start("read-4", "existing")]
          yield* test.wizard(id, script(...retry, { text: "read recovered" }))
          expect((yield* test.calls(id)).at(-1)?.state.status).toBe("completed")
          expect(host.requests("call")).toHaveLength(steps.length + retry.length)
          expect((yield* test.answers(id)).at(-1)?.text).toBe("read recovered")
        }).pipe(Effect.provideService(Flag.Overrides, undefined)),
      timeout,
    )
  }

  for (const scenario of ["competing rejection", "receiptless timeout", "repeated receiptless timeout"]) {
    it.live(
      `a third failure of a Loginom read stops the turn after a ${scenario}`,
      () =>
        Effect.gen(function* () {
          const read = tool("dock_node_read", {
            operation_id: { type: "string" },
            source_operation_id: { type: "string" },
            read: { type: "object", properties: { ports: { type: "array", items: { type: "integer" } } } },
          })
          const wait = tool("dock_node_wait", { operation_id: { type: "string" } })
          const timedOut = scenario !== "competing rejection"
          const bothTimedOut = scenario === "repeated receiptless timeout"
          const host = scriptedHost({
            catalog: () => [read, wait],
            call(input) {
              const { operation_id: id } = Schema.decodeUnknownSync(Schema.Struct({ operation_id: Schema.String }))(
                input.args,
              )
              if ((id === "read-1" && timedOut) || (["read-2", "read-3"].includes(id) && bothTimedOut))
                throw Error("LOGINOM_RUNTIME_TIMEOUT")
              const rejected = id === "read-b"
              const operationId = rejected ? "read-2" : id
              const state = input.name === wait.name || id === "read-3" || id === "read-4" ? "settled" : "running"
              const status = state === "settled" ? (id === "read-4" ? "SUCCEEDED" : "FAILED") : undefined
              const phase = rejected ? "request_rejected" : "read"
              const outputs = { ports: [0], variablePorts: [] }
              return {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      operation_id: operationId,
                      state,
                      status,
                      phase,
                      request_rejected: rejected,
                    }),
                  },
                ],
                _meta: {
                  loginom: {
                    v: 1,
                    operationId,
                    state,
                    status,
                    phase,
                    kind: "read",
                    attempt: rejected ? undefined : 1,
                    readSelection: timedOut && state === "running" ? undefined : { ...outputs, defaults: outputs },
                  },
                },
              }
            },
          })
          const test = yield* boot(host)
          const id = yield* test.create(scenario)
          const start = (operation: string, source = "orders", ports?: number[]) => ({
            tool: "loginom_dock_node_read",
            input: { operation_id: operation, source_operation_id: source, ...(ports && { read: { ports } }) },
          })
          const poll = (operation: string) => ({ tool: "loginom_dock_node_wait", input: { operation_id: operation } })
          const timedOutReads = [start("read-1"), start("read-2", "orders", [0])]
          const steps = timedOut
            ? [...timedOutReads, ...(bothTimedOut ? [] : [poll("read-2")])]
            : [start("read-1"), poll("read-1"), start("read-2"), start("read-b", "inventory"), poll("read-2")]
          yield* test.wizard(id, script(...steps, start("read-3"), start("read-4")))

          const requests = yield* test.requests(id)
          expect({ modelRequests: requests.length, hostCalls: host.requests("call").length }).toEqual({
            modelRequests: steps.length + 1,
            hostCalls: steps.length + 1,
          })
          expect(requests.map((request) => system(request).includes(failedTwice))).toEqual([
            ...steps.map(() => false),
            true,
          ])
          const errors = (yield* test.calls(id)).flatMap((call) =>
            call.state.status === "error" ? [call.state.error] : [],
          )
          expect(errors).toHaveLength(3)

          if (bothTimedOut) {
            for (const error of errors) expect(error.message).toStartWith("LOGINOM_RUNTIME_TIMEOUT: ")
            for (const control of [
              { source: "orders", firstPorts: [0], secondPorts: [0], warned: true },
              { source: "orders", firstPorts: [0], secondPorts: [1], warned: false },
              { source: "inventory", firstPorts: undefined, secondPorts: [0], warned: false },
            ]) {
              const trial = yield* test.create("compare timeouts by source and port")
              yield* test.wizard(
                trial,
                script(
                  start("read-1", "orders", control.firstPorts),
                  start("read-2", control.source, control.secondPorts),
                  { text: "continued with a separate target" },
                ),
              )
              const [, , last] = yield* test.requests(trial)
              expect(system(last).includes(failedTwice)).toBe(control.warned)
            }
          }
        }).pipe(Effect.provideService(Flag.Overrides, undefined)),
      timeout,
    )
  }

  it.live(
    "counts Loginom read timeouts using all confirmed outputs of a completed model response",
    () =>
      Effect.gen(function* () {
        const read = tool("dock_node_read", {
          operation_id: { type: "string" },
          source_operation_id: { type: "string" },
          execution: { type: "string" },
          read: {
            type: "object",
            properties: {
              ports: { type: "array", items: { type: "integer" } },
              variable_ports: { type: "array", items: { type: "integer" } },
            },
          },
        })
        const wait = tool("dock_node_wait", { operation_id: { type: "string" } })
        const host = scriptedHost({
          catalog: () => [read, wait],
          call(input) {
            const args = Schema.decodeUnknownSync(
              Schema.Struct({
                operation_id: Schema.String,
                source_operation_id: Schema.optional(Schema.String),
                read: Schema.optional(
                  Schema.Struct({
                    ports: Schema.Array(Schema.Int),
                    variable_ports: Schema.optional(Schema.Array(Schema.Int)),
                  }),
                ),
              }),
            )(input.args)

            if (args.operation_id === "all" || args.operation_id === "subset") throw Error("LOGINOM_RUNTIME_TIMEOUT")

            const pending = args.operation_id === "pending" && input.name === read.name
            const state = pending ? "running" : "settled"
            const status = pending ? undefined : "SUCCEEDED"
            const single = args.source_operation_id === "single"
            const defaults = single ? { ports: [0], variablePorts: [0] } : { ports: [0, 1], variablePorts: [] }
            const ports = args.read?.ports ?? [1]
            const variablePorts = args.read?.variable_ports ?? defaults.variablePorts
            const receipt = { operation_id: args.operation_id, state, status, ...(pending && { ok: true }) }

            return {
              content: [{ type: "text", text: JSON.stringify(receipt) }],
              _meta: {
                loginom: {
                  v: 1,
                  operationId: args.operation_id,
                  state,
                  status,
                  kind: "read",
                  readSelection: pending ? undefined : { ports, variablePorts, defaults },
                },
              },
            }
          },
        })
        const test = yield* boot(host)
        const start = (operation: string, source: string, ports?: number[], variablePorts?: number[], execution?: "execute") => ({
          tool: "loginom_dock_node_read",
          input: {
            operation_id: operation,
            source_operation_id: source,
            execution,
            ...(ports && { read: { ports, variable_ports: variablePorts } }),
          },
        })

        const answer = "continued after the completed model response"
        const observations = []
        const scenarios = [
          { timing: "earlier", evidence: "wide", source: "wide", ports: [1], warned: false },
          { timing: "earlier", evidence: "single", source: "single", ports: [0], warned: true },
          { timing: "earlier", evidence: "wide", source: "unconfirmed", ports: [1], warned: true },
          { timing: "parallel", evidence: "wide", source: "wide", ports: [1], warned: false },
          { timing: "parallel", evidence: "single", source: "single", ports: [0], variablePorts: [], warned: true },
          { timing: "parallel", evidence: "single", source: "single", ports: [0], warned: false },
          { timing: "late receipt", evidence: "wide", source: "wide", ports: [1], warned: false },
          { timing: "Execute receipt", evidence: "wide", source: "wide", ports: [1], warned: false },
        ]

        for (const { timing, evidence, source, ports, variablePorts, warned } of scenarios) {
          const all = start("all", source)
          const subset = start("subset", source, [0])
          const success = start("confirmed", evidence, ports, variablePorts)
          const execute = timing === "Execute receipt"
          const pending = start("pending", evidence, ports, undefined, execute ? "execute" : undefined)
          const receipt = { tool: "loginom_dock_node_wait", input: { operation_id: "pending" } }
          const polled = execute || timing === "late receipt"
          const sibling = polled ? receipt : success
          const prefix = execute ? [all, pending] : polled ? [pending, all] : [all]
          const steps =
            timing === "earlier"
              ? [[success, all, subset]]
              : [[...prefix, { parallel: [subset, sibling] }], [...prefix, { parallel: [sibling, subset] }]]

          for (const [order, calls] of steps.entries()) {
            const id = yield* test.create(`${timing}: ${source}, ports ${ports}, order ${order}`)
            const before = host.requests("call").length
            yield* test.wizard(id, script(...calls, { text: answer }))

            const requests = yield* test.requests(id)
            const actual = {
              modelRequests: requests.length,
              warned: system(requests.at(-1)!).includes(failedTwice),
              hostCalls: host.requests("call").length - before,
              errors: (yield* test.calls(id)).filter((call) => call.state.status === "error").length,
              answered: (yield* test.answers(id)).some((item) => item.text === answer),
            }
            const expected = {
              modelRequests: calls.length + 1,
              warned,
              hostCalls: polled ? 4 : 3,
              errors: 2,
              answered: true,
            }
            observations.push({ timing, source, ports, variablePorts, order, actual, expected })
          }
        }
        expect(observations).toEqual(observations.map((observation) => ({ ...observation, actual: observation.expected })))
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "three failures of one Loginom read stop the turn with implicit and explicit ports and parallel results",
    () =>
      Effect.gen(function* () {
        const read = tool("dock_node_read", {
          operation_id: { type: "string" },
          source_operation_id: { type: "string" },
          read: { type: "object", properties: { ports: { type: "array", items: { type: "integer" } } } },
        })
        const host = scriptedHost({
          catalog: () => [read],
          call(input) {
            const args = Schema.decodeUnknownSync(
              Schema.Struct({
                operation_id: Schema.String,
                source_operation_id: Schema.String,
                read: Schema.optional(Schema.Struct({ ports: Schema.Array(Schema.Int) })),
              }),
            )(input.args)
            if (args.operation_id === "timeout-wide") throw Error("LOGINOM_RUNTIME_TIMEOUT")
            const status = args.operation_id.startsWith("failed-") ? "FAILED" : "SUCCEEDED"
            const receipt = { operation_id: args.operation_id, state: "settled", status }
            const defaults = { ports: args.source_operation_id === "wide" ? [0, 1] : [0], variablePorts: [] }
            const ports = args.read?.ports ?? defaults.ports
            return {
              content: [{ type: "text", text: JSON.stringify(receipt) }],
              _meta: {
                loginom: {
                  v: 1,
                  operationId: args.operation_id,
                  state: "settled",
                  status,
                  kind: "read",
                  readSelection: { ports, variablePorts: [], defaults },
                },
              },
            }
          },
        })
        const test = yield* boot(host)
        const id = yield* test.create("recover a read from a parallel step")
        const call = (operation: string, source: string, ports?: number[]) => ({
          tool: "loginom_dock_node_read",
          input: { operation_id: operation, source_operation_id: source, ...(ports && { read: { ports } }) },
        })
        yield* test.wizard(
          id,
          script(
            call("failed-1", "orders"),
            {
              parallel: [
                call("inventory", "inventory"),
                call("failed-2", "orders", [0]),
                call("customers", "customers"),
              ],
            },
            call("failed-3", "orders"),
            call("failed-4", "orders"),
          ),
        )

        const calls = yield* test.calls(id)
        expect({
          modelRequests: (yield* test.requests(id)).length,
          hostCalls: host.requests("call").length,
          statuses: calls.map((item) => item.state.status).sort(),
        }).toEqual({ modelRequests: 3, hostCalls: 5, statuses: ["completed", "completed", "error", "error", "error"] })

        const replay = yield* test.create("a replay and a recovered read")
        yield* test.wizard(
          replay,
          script(
            call("failed-first", "orders"),
            { parallel: [call("inventory-again", "inventory"), call("failed-first", "orders")] },
            call("success", "orders"),
            call("failed-after-success", "orders"),
            { text: "continued after one new failure" },
          ),
        )
        const replayed = yield* test.requests(replay)
        expect(replayed).toHaveLength(5)
        expect(replayed.map((request) => system(request).includes(failedTwice))).toEqual([false, false, false, false, false])
        expect((yield* test.answers(replay)).at(-1)?.text).toBe("continued after one new failure")

        const subset = yield* test.create("different output selections")
        yield* test.wizard(
          subset,
          script(call("timeout-wide", "wide"), call("failed-subset", "wide", [0]), { text: "different outputs" }),
        )
        expect(yield* test.requests(subset)).toHaveLength(3)
        expect((yield* test.answers(subset)).at(-1)?.text).toBe("different outputs")
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a read repeated twice in one answer is warned about first, and a success withdraws the warning",
    () =>
      Effect.gen(function* () {
        const read = tool("dock_node_read", { operation_id: { type: "string" }, source_operation_id: { type: "string" } })
        const host = scriptedHost({
          catalog: () => [read],
          call: (input) => {
            const { operation_id: id } = Schema.decodeUnknownSync(Schema.Struct({ operation_id: Schema.String }))(input.args)
            const status = id.startsWith("failed-") ? "FAILED" : "SUCCEEDED"
            return {
              content: [{ type: "text", text: JSON.stringify({ operation_id: id, state: "settled", status }) }],
              _meta: { loginom: { v: 1, operationId: id, state: "settled", status, kind: "read" } },
            }
          },
        })
        const test = yield* boot(host)
        const call = (operation: string) => ({
          tool: "loginom_dock_node_read",
          input: { operation_id: operation, source_operation_id: "orders" },
        })
        const id = yield* test.create("parallel repeats")
        yield* test.wizard(
          id,
          script(
            { parallel: [call("failed-1"), call("failed-2"), call("failed-3")] },
            call("success"),
            call("failed-4"),
            { text: "went on" },
          ),
        )
        expect((yield* test.requests(id)).map((request) => system(request).includes(failedTwice))).toEqual([
          false,
          true,
          false,
          false,
        ])
        expect((yield* test.answers(id)).at(-1)?.text).toBe("went on")
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "failures on different nodes and failed Execute calls do not stop the turn as repeated reads",
    () =>
      Effect.gen(function* () {
        const read = tool("dock_node_read", {
          source_operation_id: { type: "string" },
          execution: { type: "string" },
          kind: { type: "string" },
          node: {
            type: "object",
            properties: {
              document_id: { type: "string" },
              workflow_id: { type: "string" },
              node_id: { type: "string" },
            },
          },
        })
        const host = scriptedHost({ catalog: () => [read], call: () => ({ isError: true, content: [] }) })
        const test = yield* boot(host)
        const id = yield* test.create("different reads and executions")
        const call = (source: string, execution: string) => ({
          tool: "loginom_dock_node_read",
          input: { source_operation_id: source, execution },
        })
        const source = (node: string) => ({
          tool: "loginom_dock_node_read",
          input: { kind: "source", node: { document_id: "package", workflow_id: "workflow", node_id: node } },
        })
        yield* test.wizard(
          id,
          script(
            call("left", "existing"),
            call("right", "existing"),
            call("right", "execute"),
            call("right", "execute"),
            source("left-script"),
            source("right-script"),
            { text: "finished without a repeated read" },
          ),
        )
        expect(host.requests("call")).toHaveLength(6)
        expect((yield* test.answers(id)).at(-1)?.text).toBe("finished without a repeated read")
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "summarizes first confirmations from Resume, Stop and Cancel in delivered and forked turns",
    () =>
      Effect.gen(function* () {
        const destination = "/server/exports/отчёт.csv"
        const localPath = path.join((yield* tmpdirScoped("loginom-export-local-")).path, "отчёт.csv")
        const longDestination = "/server/exports/" + Array(9).fill("界".repeat(75)).join("/") + "/отчёт.csv"
        expect(Buffer.byteLength(longDestination)).toBe(2064)
        const step = { outcome: "completed", retryAvailable: false, persistence: "step_unsaved", save: null }
        const manualEdits = {
          edits: [{ kind: "node_renamed", guid: "node-first", from: "Старый экспорт", to: "Выгрузка отчёта" }],
          omitted: 0,
        }
        const started = Promise.withResolvers<void>()
        const finish = Promise.withResolvers<void>()
        const busyStarted = Promise.withResolvers<void>()
        const busyFinish = Promise.withResolvers<void>()
        const markerStarted = Promise.withResolvers<void>()
        const markerFinish = Promise.withResolvers<void>()
        yield* Effect.addFinalizer(() => Effect.sync(() => {
          finish.resolve()
          busyFinish.resolve()
          markerFinish.resolve()
        }))
        const operation = (id: string) => id === "third" ? "second" : id
        const expected = (id: string) => ({
          artifact_id: `artifact-${id}`,
          verification_id: `${operation(id)}:export-download`,
          node: { document_id: "doc", workflow_id: "flow", node_id: `node-${id}` },
          destination: id === "third" || id === "journal-busy" ? longDestination : destination,
          name: id === "marker-only" ? "界".repeat(730) + ".csv" : "отчёт.csv",
          bytes: 24,
          sha256: "a".repeat(64),
        })
        const host = scriptedHost({
          catalog: () => ["apply", "resume", "stop", "cancel", "status", "read"].map((action) => dockTool(`dock_node_${action}`)),
          call: async (input) => {
            const { path: id } = Schema.decodeUnknownSync(Schema.Struct({ path: Schema.String }))(input.args)
            const tool = String(input.name)
            if (tool === "dock_node_apply" && id === "first") {
              started.resolve()
              await finish.promise
              return nodeResultReply({ operation_id: id, state: "running" }, { userProfile: true })
            }
            if (id === "journal-busy" && tool === "dock_node_apply") {
              busyStarted.resolve()
              await busyFinish.promise
            }
            if (id === "marker-only" && tool === "dock_node_apply") {
              markerStarted.resolve()
              await markerFinish.promise
            }
            const { node, name, ...file } = expected(id)
            const execution_id = `execution-${id}`
            const output =
              tool === "dock_node_read"
                ? { status: "complete", ports: [{ port: 0, row_count: 2, sample: [[]], schema: [] }] }
                : {
                    status: "complete",
                    file_artifacts: [
                      { ...file, execution_id, freshness_basis: "native_absence_check_and_completed_execution" },
                    ],
                  }
            const reply = nodeResultReply(
              {
                operation_id: operation(id),
                state: "settled",
                outcome: {
                  status: "SUCCEEDED",
                  action_key: "node.apply",
                  cleanup_complete: true,
                  output: { node, execution: { status: "completed", execution_id }, output },
                },
              },
              { userProfile: true },
            )
            const receipt = {
              operationId: operation(id),
              state: "settled",
              status: "SUCCEEDED",
              files: [{ artifactId: file.artifact_id, name, bytes: file.bytes }],
            } as const
            return tool === "dock_node_read"
              ? reply
              : withLoginomMetadata(
                  {
                    ...reply,
                    _meta: {
                      outputFiles: [{ artifact_id: file.artifact_id, path: localPath, name }],
                      loginomFields: {
                        step,
                        ...(id === "first" && tool === "dock_node_resume" ? { manualEdits, verificationStale: true } : {}),
                        export: {
                          artifactId: file.artifact_id,
                          verificationId: file.verification_id,
                          name,
                          destination: file.destination,
                          bytes: file.bytes,
                          sha256: file.sha256,
                          node: { documentId: node.document_id, workflowId: node.workflow_id, nodeId: node.node_id },
                        },
                      },
                    },
                  },
                  { receipt },
                )
          },
        })
        const journal = (yield* tmpdirScoped("loginom-export-journal-")).path
        const journalRoot = path.join(journal, "loginom", "export-receipts")
        const legacyDirectory = path.join(journalRoot, "a".repeat(64))
        const legacyPath = path.join(legacyDirectory, "exports.sqlite")
        yield* Effect.promise(() => fs.mkdir(legacyDirectory, { recursive: true }))
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const previous = Global.Path.data
            Global.Path.data = journal
            return previous
          }),
          (previous) =>
            Effect.sync(() => {
              Global.Path.data = previous
            }),
        )
        const closedProject = (yield* tmpdirScoped("loginom-export-closed-project-")).path
        const releaseActivation = yield* Deferred.make<void>()
        // Keep the destination's built-in plugin pending until after the DELETE, regardless of runner warm-up.
        const test = yield* boot(host, (ctx) =>
          ctx.location.directory === closedProject ? Deferred.await(releaseActivation) : Effect.void,
        )
        yield* Effect.addFinalizer(() => Deferred.succeed(releaseActivation, undefined))
        const id = yield* test.create("exports")
        const call = (action: string, id: string) => ({ tool: `loginom_dock_node_${action}`, input: { path: id } })
        const turn = (messageID: string, sessionID = id) =>
          test.call("/api/rpc/loginom.exports/turn", { input: { sessionID, messageID } })
        yield* test.wizard(id, script(call("apply", "first"), call("resume", "first"), call("status", "first")), false)
        yield* Effect.promise(() => started.promise)
        const [active] = yield* test.sessions.messages({ sessionID: id, order: "asc", type: "user" })
        const queued = yield* test.sessions.prompt({
          sessionID: id,
          text: script(call("status", "first")),
          skills: [{ id: Skill.ID.make("loginom-automation") }],
          delivery: "queue",
          resume: false,
        })
        expect(yield* turn(active.id)).toEqual({ status: 200, body: { output: { files: [] } } })
        expect((yield* turn(queued.id)).body).toMatchObject({ type: "not_found" })
        finish.resolve()
        yield* test.sessions.wait(id)
        yield* test.wizard(id, script(call("stop", "second"), call("cancel", "third"), call("status", "third")))
        yield* test.wizard(id, script(call("read", "sample")))

        const calls = yield* test.calls(id)
        expect(calls.map((part) => part.state.status)).toEqual(Array(8).fill("completed"))
        const feed = calls.map((part) => part.state.status === "completed" && part.state.metadata?.loginom)
        expect(feed[1]).toEqual({
          v: 1,
          operationId: "first",
          state: "settled",
          status: "SUCCEEDED",
          step,
          manualEdits,
          verificationStale: true,
          files: [{ artifactId: "artifact-first", name: "отчёт.csv", bytes: 24 }],
          export: {
            artifactId: "artifact-first",
            verificationId: "first:export-download",
            node: { documentId: "doc", workflowId: "flow", nodeId: "node-first" },
            destination,
            name: "отчёт.csv",
            bytes: 24,
            sha256: "a".repeat(64),
          },
        })
        expect(feed[3]).toEqual({ v: 1, operationId: "first", state: "settled", status: "SUCCEEDED", step })
        expect(feed[5]).toMatchObject({
          omitted: { "export.destination": expect.any(Number) },
          export: { artifactId: "artifact-third", destination: expect.stringContaining("…") },
        })
        expect(feed.filter((item) => item && typeof item === "object" && "export" in item)).toHaveLength(3)
        expect(feed.filter((item) => item && typeof item === "object" && "files" in item)).toHaveLength(3)
        expect(feed[7]).toBeUndefined()
        const messages = yield* test.sessions.messages({ sessionID: id, order: "asc", type: "user" })
        expect(messages.slice(0, 2).map((message) => message.id)).toEqual([active.id, queued.id])
        yield* test.sessions.compact({ sessionID: id })
        yield* test.sessions.wait(id)
        expect((yield* test.sessions.context(id)).some((message) => message.id === messages[0].id)).toBe(false)
        const summaries = [[expected("first")], [], [expected("second"), expected("third")], []]
        for (const [index, files] of summaries.entries()) {
          expect(yield* turn(messages[index].id)).toEqual({ status: 200, body: { output: { files } } })
        }
        expect(yield* test.call("/api/rpc/loginom.appVerified/summary", {
          input: { sessionID: id, promptID: active.id },
        })).toMatchObject({ status: 200, body: { output: { facts: [] } } })
        const lookup = (sessionID: string, name = "отчёт.csv", inputSessionID = sessionID) =>
          test.call(`/api/experimental/rpc/session/${sessionID}/loginom.exports/localFile`, {
            input: { sessionID: inputSessionID, artifactId: "artifact-first", name },
          })
        expect(yield* lookup(id)).toEqual({ status: 200, body: { output: { path: localPath } } })
        expect(yield* lookup(id, "другой.csv")).toEqual({ status: 200, body: { output: null } })
        expect(yield* test.call("/api/rpc/loginom.exports/localFile", {
          input: { sessionID: id, artifactId: "artifact-first", name: "отчёт.csv" },
        })).toMatchObject({ status: 400, body: { type: "rpc.invalid_input" } })

        const source = yield* test.call(`/api/experimental/session/${id}/export?sanitize=false`)
        expect(source.status).toBe(200)
        const imported = Session.ID.create()
        const user = source.body.data.messages.find((message: { id: string }) => message.id === active.id)
        const assistant = source.body.data.messages.find((message: { id: string }) => message.id === calls[1].messageID)
        const importedPrompt = SessionMessage.ID.create()
        expect(yield* test.call("/api/experimental/session/import", {
          info: { ...source.body.data.info, id: imported },
          location: source.body.data.info.location,
          messages: [
            { ...user, id: importedPrompt },
            { ...assistant, id: SessionMessage.ID.create(), metadata: { ...assistant.metadata, parentID: importedPrompt } },
          ],
        })).toMatchObject({ status: 200 })
        expect((yield* test.calls(imported)).find((call) => call.name === "loginom_dock_node_resume")?.state)
          .toMatchObject({ metadata: { outputFiles: [{ artifact_id: "artifact-first", path: localPath }] } })
        expect(yield* lookup(imported)).toEqual({ status: 200, body: { output: null } })
        expect(yield* lookup(imported, "отчёт.csv", id)).toMatchObject({ status: 400 })
        const forked = yield* test.sessions.fork({ sessionID: id })
        expect(yield* lookup(forked.id)).toEqual({ status: 200, body: { output: null } })
        const copied = yield* test.sessions.messages({ sessionID: forked.id, order: "asc", type: "user" })
        expect(copied).toHaveLength(messages.length)
        const forkedCalls = yield* test.calls(forked.id)
        expect(forkedCalls.find((part) => part.name === "loginom_dock_node_resume")?.state).toMatchObject({
          status: "completed",
          metadata: { loginom: { export: { artifactId: "artifact-first" } } },
        })
        for (const [index, files] of summaries.entries()) {
          expect(yield* turn(copied[index].id, forked.id)).toEqual({ status: 200, body: { output: { files } } })
        }
        const nested = yield* test.sessions.fork({ sessionID: forked.id })
        const nestedPrompts = yield* test.sessions.messages({ sessionID: nested.id, order: "asc", type: "user" })
        expect(yield* turn(nestedPrompts[2].id, nested.id)).toEqual({
          status: 200,
          body: { output: { files: summaries[2] } },
        })
        expect((yield* turn(messages[0].id, forked.id)).body).toMatchObject({ type: "not_found" })
        const partial = yield* test.sessions.fork({ sessionID: id, before: calls[1].messageID })
        const [partialPrompt] = yield* test.sessions.messages({ sessionID: partial.id, order: "asc", type: "user" })
        expect(yield* turn(partialPrompt.id, partial.id)).toEqual({ status: 200, body: { output: { files: [] } } })
        // A fork that runs on without a prompt of its own still answers its copied, inherited turn (#1561): the journal
        // does not register that turn as an empty one of the fork.
        const resumed = yield* test.sessions.fork({ sessionID: id, before: messages[3].id })
        const resumedPrompts = yield* test.sessions.messages({ sessionID: resumed.id, order: "asc", type: "user" })
        expect(resumedPrompts).toHaveLength(3)
        yield* test.sessions.synthetic({ sessionID: resumed.id, text: "Continue the copied task." })
        yield* test.sessions.wait(resumed.id)
        expect((yield* test.answers(resumed.id)).at(-1)).toEqual({ text: "done", finish: "stop" })
        expect(yield* turn(resumedPrompts[2].id, resumed.id)).toEqual({
          status: 200,
          body: { output: { files: summaries[2] } },
        })
        const cut = yield* test.sessions.fork({ sessionID: id, before: calls[5].messageID })
        const cutPrompts = yield* test.sessions.messages({ sessionID: cut.id, order: "asc", type: "user" })
        const other = yield* test.create("another conversation")
        expect((yield* turn(messages[0].id, other)).body).toMatchObject({ type: "not_found" })

        yield* test.wizard(id, script(call("apply", "journal-busy")), false)
        yield* Effect.promise(() => busyStarted.promise)
        const [busyPrompt] = yield* test.sessions.messages({ sessionID: id, order: "desc", type: "user", limit: 1 })
        const journalPath = path.join(journalRoot, "exports.sqlite")
        {
          using database = new Database(journalPath, { create: false })
          database.exec("BEGIN IMMEDIATE")
          busyFinish.resolve()
          yield* test.sessions.wait(id)
          expect(yield* turn(busyPrompt.id)).toEqual({
            status: 200,
            body: { output: { files: [expected("journal-busy")] } },
          })
          database.exec("ROLLBACK")
        }
        const otherExports = exportReceipts((yield* tmpdirScoped("loginom-other-exports-")).path)
        yield* Effect.sync(() => {
          for (let index = 0; index < 64; index++) otherExports.record(id, messages[0].id, expected(`pressure-${index}`))
        })
        const messagesWithRefs = test.sessions.messagesWithRefs
        let historyReads = 0
        yield* Effect.acquireUseRelease(
          Effect.sync(() => Object.assign(test.sessions, {
            messagesWithRefs: (input: Parameters<typeof messagesWithRefs>[0]) => {
              if (input.sessionID !== id && input.sessionID !== other) return messagesWithRefs(input)
              historyReads++
              return Effect.die("Export history unavailable")
            },
          })),
          () => test.wizard(id, script(call("status", "journal-busy"))).pipe(
            Effect.andThen(test.wizard(other, script(call("apply", "new-export")))),
          ),
          () => Effect.sync(() => Object.assign(test.sessions, { messagesWithRefs })),
        )
        const [statusPrompt] = yield* test.sessions.messages({ sessionID: id, order: "desc", type: "user", limit: 1 })
        expect(yield* turn(statusPrompt.id)).toEqual({ status: 200, body: { output: { files: [] } } })
        const repeated = (yield* test.calls(id))
          .slice(-2)
          .map((part) => part.state.status === "completed" && part.state.metadata?.loginom)
        expect(repeated[0]).toMatchObject({
          files: [{ artifactId: "artifact-journal-busy" }],
          export: { artifactId: "artifact-journal-busy" },
        })
        expect(repeated[1]).toEqual({ v: 1, operationId: "journal-busy", state: "settled", status: "SUCCEEDED", step })
        expect(yield* turn(busyPrompt.id)).toEqual({
          status: 200,
          body: { output: { files: [expected("journal-busy")] } },
        })
        const [newPrompt] = yield* test.sessions.messages({ sessionID: other, type: "user", order: "desc", limit: 1 })
        expect(yield* turn(newPrompt.id, other)).toEqual({
          status: 200,
          body: { output: { files: [expected("new-export")] } },
        })
        expect(historyReads).toBe(0)

        yield* test.wizard(other, script(call("apply", "marker-only")), false)
        yield* Effect.promise(() => markerStarted.promise)
        const [markerPrompt] = yield* test.sessions.messages({ sessionID: other, type: "user", order: "desc", limit: 1 })
        {
          using database = new Database(journalPath, { create: false })
          database.exec("BEGIN IMMEDIATE")
          markerFinish.resolve()
          yield* test.sessions.wait(other)
          const result = (yield* test.calls(other)).at(-1)?.state
          expect(result).toMatchObject({
            status: "completed",
            metadata: { loginomMissingExportReceipt: "artifact-marker-only" },
          })
          expect(result?.status === "completed" && result.metadata?.loginom).not.toHaveProperty("export")
          expect(yield* turn(markerPrompt.id, other)).toEqual({
            status: 200,
            body: { output: { files: [], incomplete: true } },
          })
        }
        yield* Effect.sync(() => {
          for (let index = 0; index < 64; index++) otherExports.record(id, messages[0].id, expected(`more-pressure-${index}`))
        })
        yield* test.wizard(other, script(call("status", "marker-only")))
        const [markerStatus] = yield* test.sessions.messages({ sessionID: other, type: "user", order: "desc", limit: 1 })
        expect(yield* turn(markerStatus.id, other)).toEqual({ status: 200, body: { output: { files: [] } } })
        expect(yield* turn(markerPrompt.id, other)).toEqual({
          status: 200,
          body: { output: { files: [expected("marker-only")] } },
        })
        const confirmationPath = path.join(journal, "loginom", "export-confirmations.sqlite")
        for (const lock of ["IMMEDIATE", "EXCLUSIVE"]) {
          const artifact = `confirmation-${lock.toLowerCase()}`
          const fallbackPrompt = yield* Effect.gen(function* () {
            using database = new Database(confirmationPath, { create: false })
            database.exec(`BEGIN ${lock}`)
            yield* test.wizard(other, script(call("apply", artifact)))
            const [prompt] = yield* test.sessions.messages({ sessionID: other, type: "user", order: "desc", limit: 1 })
            expect(yield* turn(prompt.id, other)).toEqual({
              status: 200,
              body: { output: { files: [expected(artifact)] } },
            })
            return prompt
          })
          yield* test.wizard(other, script(call("status", artifact)))
          const [fallbackStatus] = yield* test.sessions.messages({
            sessionID: other, type: "user", order: "desc", limit: 1,
          })
          expect(yield* turn(fallbackStatus.id, other)).toEqual({ status: 200, body: { output: { files: [] } } })
          expect(yield* turn(fallbackPrompt.id, other)).toEqual({
            status: 200,
            body: { output: { files: [expected(artifact)] } },
          })
        }
        const lockedFork = yield* Effect.gen(function* () {
          using database = new Database(journalPath, { create: false })
          database.exec("BEGIN IMMEDIATE")
          try {
            return yield* test.sessions.fork({ sessionID: id, before: messages[3].id })
          } finally {
            database.exec("ROLLBACK")
          }
        })

        const journalBackup = path.join(journal, "journal-backup")
        yield* Effect.promise(async () => {
          await fs.rename(journalRoot, journalBackup)
          await fs.writeFile(journalRoot, "not a directory")
        })
        expect(yield* turn(copied[2].id, forked.id)).toEqual({
          status: 200, body: { output: { files: summaries[2] } },
        })
        expect(yield* turn(messages[2].id)).toEqual({
          status: 200, body: { output: { files: summaries[2] } },
        })
        const unjournaled = yield* test.sessions.fork({ sessionID: id, before: messages[3].id })
        yield* test.wizard(id, script(call("apply", "journal-unavailable"), call("status", "journal-unavailable")))
        const [unavailable, unavailableRepeat] = (yield* test.calls(id)).slice(-2)
        expect(unavailable?.state).toMatchObject({
          status: "completed",
          metadata: { loginom: { step, export: { artifactId: "artifact-journal-unavailable" } } },
        })
        expect(unavailableRepeat?.state.status === "completed" && unavailableRepeat.state.metadata?.loginom).toEqual({
          v: 1, operationId: "journal-unavailable", state: "settled", status: "SUCCEEDED", step,
        })
        const [unavailablePrompt] = yield* test.sessions.messages({
          sessionID: id, order: "desc", type: "user", limit: 1,
        })
        expect(yield* turn(unavailablePrompt.id)).toEqual({
          status: 200, body: { output: { files: [expected("journal-unavailable")] } },
        })
        yield* test.prompt(id, script({ text: "chat is still working" }))
        expect((yield* test.answers(id)).at(-1)).toEqual({ text: "chat is still working", finish: "stop" })
        yield* Effect.promise(async () => {
          await fs.unlink(journalRoot)
          await fs.rename(journalBackup, journalRoot)
        })
        expect(yield* turn(messages[2].id)).toEqual({
          status: 200, body: { output: { files: summaries[2] } },
        })

        const project = (yield* tmpdirScoped("loginom-export-project-")).path
        expect(yield* test.call(`/api/session/${id}/move`, { directory: project })).toEqual({
          status: 204, body: undefined,
        })
        yield* test.prompt(id, script({ text: "First turn in the project." }))
        const [projectPrompt] = yield* test.sessions.messages({ sessionID: id, order: "desc", type: "user", limit: 1 })
        const projectTurn = (messageID: string) =>
          test.call("/api/rpc/loginom.exports/turn", { input: { sessionID: id, messageID } }, project)
        expect(yield* projectTurn(projectPrompt.id)).toEqual({ status: 200, body: { output: { files: [] } } })
        expect(yield* projectTurn(messages[2].id)).toEqual({
          status: 200, body: { output: { files: summaries[2] } },
        })
        expect((yield* turn(messages[2].id)).body).toMatchObject({ type: "not_found" })

        const stored = (file = journalPath) => {
          using database = new Database(file, { readonly: true })
          return database.query<{ turns: number; receipts: number; inherited: number }, [string]>(`
            SELECT (SELECT count(*) FROM turns WHERE session = ?1) AS turns,
                   (SELECT count(*) FROM export_artifacts WHERE session = ?1) AS receipts,
                   (SELECT count(*) FROM inherited_artifacts WHERE session = ?1) AS inherited
          `).get(id)
        }
        const beforeDelete = stored()
        expect(beforeDelete).toMatchObject({ receipts: 4 })
        {
          using database = new Database(journalPath, { create: false })
          database.exec("BEGIN IMMEDIATE")
          try {
            const refused = yield* test.call(`/api/session/${id}`, undefined, project, "DELETE")
            expect(stored()).toEqual(beforeDelete)
            expect(refused.status).toBe(500)
            expect(yield* test.call(`/api/session/${id}`, undefined, project)).toMatchObject({
              status: 200, body: { data: { id, location: { directory: project } } },
            })
          } finally {
            database.exec("ROLLBACK")
          }
        }

        const legacy = exportReceipts(legacyDirectory)
        const messageID = messages[2].id
        yield* Effect.sync(() => {
          for (const file of summaries[2]) legacy.record(id, messageID, file)
        })
        {
          using database = new Database(journalPath, { create: false })
          database.exec("PRAGMA foreign_keys = ON")
          database.run("DELETE FROM turns WHERE session = ? AND message = ?", [id, messageID])
        }
        const legacySummary = { status: 200, body: { output: { files: summaries[2] } } }
        expect(stored()).toMatchObject({ receipts: 2 })
        expect(stored(legacyPath)).toMatchObject({ receipts: 2 })
        expect(yield* projectTurn(messageID)).toEqual(legacySummary)
        {
          using database = new Database(journalPath, { create: false })
          database.exec("BEGIN IMMEDIATE")
          try {
            const refused = yield* test.call(`/api/session/${id}`, undefined, project, "DELETE")
            expect(refused.status).toBe(500)
            expect((yield* test.call(`/api/session/${id}`, undefined, project)).status).toBe(200)
            expect(yield* projectTurn(messageID)).toEqual(legacySummary)
            expect(stored()).toMatchObject({ receipts: 2 })
            expect(stored(legacyPath)).toMatchObject({ receipts: 2 })
          } finally {
            database.exec("ROLLBACK")
          }
        }
        expect(yield* projectTurn(messageID)).toEqual(legacySummary)
        expect(yield* test.call(`/api/session/${id}/move`, { directory: closedProject }, project)).toEqual({
          status: 204, body: undefined,
        })
        yield* until(() => test.sessions.get(id).pipe(
          Effect.map((session) => session.location.directory === closedProject ? true : undefined),
        ))
        expect(yield* test.call(`/api/session/${id}`, undefined, project, "DELETE")).toEqual({
          status: 204, body: undefined,
        })
        expect(stored()).toEqual({ turns: 0, receipts: 0, inherited: 0 })
        expect(stored(legacyPath)).toEqual({ turns: 0, receipts: 0, inherited: 0 })
        yield* Deferred.succeed(releaseActivation, undefined)
        const deleted = yield* until(() =>
          test.call("/api/rpc/loginom.exports/turn", { input: { sessionID: id, messageID: messages[2].id } }, closedProject)
            .pipe(Effect.map((response) => response.body?.type === "rpc.unavailable" ? undefined : response)),
        )
        expect(deleted).toMatchObject({ status: 400, body: { type: "not_found" } })
        const journalFailures = [["SQLITE_BUSY", lockedFork], ["ENOTDIR", unjournaled]] as const
        const inherited = []
        for (const [failure, session] of journalFailures) {
          const prompts = yield* test.sessions.messages({ sessionID: session.id, order: "asc", type: "user" })
          inherited.push({ failure, summary: yield* turn(prompts[2].id, session.id) })
        }
        expect(inherited).toEqual(journalFailures.map(([failure]) => ({
          failure, summary: { status: 200, body: { output: { files: summaries[2] } } },
        })))
        for (const [index, files] of summaries.entries()) {
          expect(yield* turn(copied[index].id, forked.id)).toEqual({ status: 200, body: { output: { files } } })
        }
        expect(yield* turn(cutPrompts[2].id, cut.id)).toEqual({
          status: 200, body: { output: { files: [expected("second")] } },
        })
        const afterDeletion = yield* test.sessions.fork({ sessionID: forked.id })
        const afterDeletionPrompts = yield* test.sessions.messages({ sessionID: afterDeletion.id, order: "asc", type: "user" })
        yield* test.sessions.remove(forked.id)
        expect((yield* turn(copied[2].id, forked.id)).body).toMatchObject({ type: "not_found" })
        for (const [session, prompts] of [[nested, nestedPrompts], [afterDeletion, afterDeletionPrompts]] as const) {
          expect(yield* turn(prompts[2].id, session.id)).toEqual({
            status: 200, body: { output: { files: summaries[2] } },
          })
        }

        yield* test.wizard(other, script(call("apply", "edited")))
        const [editedPrompt] = yield* test.sessions.messages({ sessionID: other, type: "user", order: "desc", limit: 1 })
        expect(yield* turn(editedPrompt.id, other)).toEqual({
          status: 200, body: { output: { files: [expected("edited")] } },
        })
        expect((yield* test.call(`/api/session/${other}/revert/stage`, {
          messageID: editedPrompt.id, files: false,
        })).status).toBe(200)
        expect((yield* test.call(`/api/session/${other}/revert/commit`, {})).status).toBe(204)
        yield* test.wizard(other, script(call("apply", "replacement")))
        const [replacementPrompt] = yield* test.sessions.messages({ sessionID: other, type: "user", order: "desc", limit: 1 })
        expect(yield* test.call("/api/rpc/loginom.appVerified/summary", {
          input: { sessionID: other, promptID: editedPrompt.id },
        })).toMatchObject({ status: 200, body: { output: {
          facts: [], notVerified: [{ reason: "promptUnavailable", status: "unconfirmed" }],
        } } })
        expect(yield* turn(editedPrompt.id, other)).toMatchObject({ status: 400, body: { type: "not_found" } })
        expect(yield* turn(replacementPrompt.id, other)).toEqual({
          status: 200, body: { output: { files: [expected("replacement")] } },
        })
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "host outputFiles are private metadata while model-facing output stays byte-identical",
    () =>
      Effect.gen(function* () {
        const text =
          ' {"state":"settled","status":"SUCCEEDED","output":{"file_artifacts":[{"artifact_id":"csv-1","destination":"/server/result.csv"}]}}\n'
        const files = [{ artifact_id: "csv-1", path: "/runtime/result.csv", name: "result.csv" }]
        const host = scriptedHost({
          catalog: () => [dockTool("dock_node_wait")],
          call: (input) => ({
            content: [{ type: "text", text }],
            ...((input.args as { meta?: boolean }).meta ? { _meta: { outputFiles: files } } : {}),
          }),
        })
        const test = yield* boot(host)
        const id = yield* test.create("output files")
        yield* test.wizard(
          id,
          script(
            { tool: "loginom_dock_node_wait", input: { path: "a" } },
            { tool: "loginom_dock_node_wait", input: { path: "b", meta: true } },
            { text: "end" },
          ),
        )
        const [base, result] = yield* test.calls(id)
        if (base.state.status !== "completed" || result.state.status !== "completed") throw Error("calls failed")
        expect(base.state.metadata?.outputFiles).toBeUndefined()
        expect(result.state.metadata?.outputFiles).toEqual(files)
        expect(result.state.metadata?.generation).toBe(1)
        expect(result.state.content).toEqual([{ type: "text", text }])
        expect(JSON.stringify(result.state.content)).toBe(JSON.stringify(base.state.content))
        expect(JSON.stringify(result.state.content)).not.toContain("/runtime/")
        // The Host got the call with the token stripped from the schema, the task it is bound to and no attachments.
        const [call] = host.requests("call")
        const task = (yield* test.sessions.messages({ sessionID: id })).find((item) => item.type === "user")?.id
        expect(call).toMatchObject({ name: "dock_node_wait", args: { path: "a" }, userMessage: task, admissions: [] })
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "the ordinary permission names the local package and its exact destination before upload",
    () =>
      Effect.gen(function* () {
        const prepare = {
          name: "dock_prepare",
          description: "Prepare Dock",
          inputSchema: {
            type: "object",
            properties: {
              host_context_token: { type: "string" },
              intent: { type: "string" },
              package_path: { type: "string" },
              operation_id: { type: "string" },
            },
            required: ["host_context_token", "intent"],
          },
        }
        const destination = `/sales-user/${"a".repeat(64)}-0-Демо.lgp`
        const receipt = {
          status: "SUCCEEDED",
          upload_operation_id: "package:upload",
          destination,
          upload_completion_verified: true,
          cleanup_complete: true,
        }
        const host = scriptedHost({
          catalog: () => [prepare],
          call: () => ({
            content: [{ type: "text", text: JSON.stringify({ prepared: true }) }],
            structuredContent: { local_package_upload: receipt },
            _meta: {
              loginomFields: {
                upload: { operationId: "package:upload", name: "Демо.lgp", folder: "/sales-user", destination },
              },
            },
          }),
        })
        const test = yield* boot(host)
        const bytes = Buffer.from("LGP package bytes")
        yield* Effect.promise(() => fs.writeFile(path.join(test.dir, "Демо.lgp"), bytes))
        yield* Effect.promise(() => fs.writeFile(path.join(test.dir, "data.csv"), "a\n1\n"))
        const id = yield* test.create("local package", true)
        yield* test.wizard(
          id,
          script(
            { tool: "loginom_dock_prepare", input: { intent: "open_package", local_package_path: "Демо.lgp" } },
            {
              tool: "loginom_dock_prepare",
              input: { intent: "open_package", local_package_path: "Демо.lgp", package_path: "/srv/x.lgp" },
            },
            { tool: "loginom_dock_prepare", input: { intent: "open_package", local_package_path: "data.csv" } },
            { text: "end" },
          ),
          false,
        )
        const pending = yield* test.question(id)
        expect(pending).toMatchObject({
          action: "loginom_dock_prepare",
          save: [],
          metadata: { requireUserDecision: true, input: { file: "Демо.lgp", destination } },
        })
        expect((yield* test.call(`/api/session/${id}/form`)).body.data).toEqual([])
        expect(host.requests("call")).toHaveLength(0)
        expect(
          (yield* test.call(`/api/session/${id}/permission/${pending.id}/reply`, { decision: "once" })).status,
        ).toBe(204)
        yield* test.sessions.wait(id)
        const [prepared, combined, other] = yield* test.calls(id)
        if (prepared.state.status !== "completed") throw Error("expected a completed local upload")
        expect(prepared.state.metadata?.loginom).toMatchObject({
          kind: "upload",
          operationId: "package:upload",
          upload: { operationId: "package:upload", name: "Демо.lgp", folder: "/sales-user", destination },
        })
        const calls = host.requests("call")
        expect(calls).toHaveLength(1)
        const args = calls[0].args as Record<string, unknown>
        const packageInput = calls[0].packageInput as { admissionID: string; file: unknown; target: unknown }
        expect(args.local_package_path).toBeUndefined()
        expect(args.intent).toBe("open_package")
        expect(typeof args.operation_id).toBe("string")
        expect(packageInput.file).toEqual({ name: "Демо.lgp", data: bytes.toString("base64") })
        expect(packageInput.target).toEqual({
          generation: 1, folder: "/sales-user", destination, approvalScope: "conversation",
        })
        expect(JSON.parse(packageInput.admissionID)).toEqual(["local-file", prepared.messageID, prepared.id])
        expect(JSON.stringify(calls[0])).not.toContain(test.dir)
        if (combined.state.status !== "error" || other.state.status !== "error") throw Error("expected failures")
        expect(combined.state.error.message).toContain("local_package_path requires open_package without package_path")
        expect(other.state.error.message).toContain("local_package_path requires a .lgp file")
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "the history keeps a verified local package upload when opening outlasts Stop",
    () =>
      Effect.gen(function* () {
        const name = "Демо.lgp"
        const destination = `/user/${"a".repeat(64)}-0-${name}`
        const upload = { operationId: "package:upload", name, folder: "/user", destination }
        const opening = Promise.withResolvers<void>()
        const host = scriptedHost({
          catalog: () => [tool("dock_prepare", {
            intent: { type: "string" },
            package_path: { type: "string" },
            operation_id: { type: "string" },
          })],
          call: async (_input, progress) => {
            progress({ upload, generation: 1 })
            // A native open can still be waiting when Core's cooperative stop budget ends.
            await opening.promise
            return { content: [{ type: "text", text: "late open" }] }
          },
        })
        yield* Effect.addFinalizer(() => Effect.sync(() => opening.resolve()))
        const test = yield* boot(host)
        yield* Effect.promise(() => fs.writeFile(path.join(test.dir, name), "LGP"))
        const session = yield* test.create("stop during package open", true)
        yield* test.wizard(session, script({
          tool: "loginom_dock_prepare",
          input: { intent: "open_package", local_package_path: name },
        }), false)
        const pending = yield* test.question(session)
        const progress = yield* test.bus.subscribe(SessionEvent.Tool.Progress).pipe(
          Stream.filter((event) => event.data.sessionID === session),
          Stream.take(1),
          Stream.runCollect,
          Effect.timeout("3 seconds"),
          Effect.forkChild({ startImmediately: true }),
        )
        expect((yield* test.call(`/api/session/${session}/permission/${pending.id}/reply`, { decision: "once" })).status).toBe(204)
        const [duringOpen] = Array.from(yield* Fiber.join(progress))
        expect(duringOpen?.data.metadata).toMatchObject({ loginom: { kind: "upload", upload } })
        yield* test.sessions.interrupt(session)
        yield* test.sessions.wait(session)
        const [stopped] = yield* test.calls(session)
        expect(stopped.state).toMatchObject({
          status: "error", error: { type: "aborted" },
          metadata: { generation: 1, loginom: { kind: "upload", upload } },
        })
        expect(host.requests("interrupt")).toHaveLength(1)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "the data-file delivery permission identifies the granted file and exact destination",
    () =>
      Effect.gen(function* () {
        const name = "sales#2025.csv"
        const destination = `/user/${"a".repeat(64)}-0-sales_2025.csv`
        const args = { artifact_id: "input-artifact", upload_grant_id: "input-grant", operation_id: "delivery" }
        const host = scriptedHost({
          prepared: true,
          artifactUploadTarget: { name, destination },
          catalog: () => [{
            name: "dock_artifact_deliver",
            inputSchema: {
              type: "object",
              properties: Object.fromEntries(Object.keys(args).map((key) => [key, { type: "string" }])),
              required: Object.keys(args),
            },
          }],
        })
        const test = yield* boot(host)
        const id = yield* test.create("tabular file delivery", true)
        // Without such a rule a data file is delivered without a question.
        yield* test.sessions.setPermissions({
          sessionID: id,
          permissions: [{ action: "loginom_dock_artifact_deliver", resource: "*", effect: "ask" }],
        })
        yield* test.wizard(id, script({ tool: "loginom_dock_artifact_deliver", input: args }, { text: "end" }), false)
        const pending = yield* test.question(id)
        expect(pending).toMatchObject({
          action: "loginom_dock_artifact_deliver",
          resources: [destination],
          save: [],
          metadata: { requireUserDecision: true, input: { file: name, destination } },
        })
        expect(host.requests("artifactUploadTarget")).toMatchObject([
          { artifactId: args.artifact_id, grantId: args.upload_grant_id },
        ])
        expect(host.requests("call")).toHaveLength(0)
        expect((yield* test.call(`/api/session/${id}/permission/${pending.id}/reply`, { decision: "once" })).status).toBe(204)
        yield* test.sessions.wait(id)
        expect(host.requests("call")).toMatchObject([{ name: "dock_artifact_deliver", args }])
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  // Delivery asks nothing unless a rule says so (owner decision 22.12.2026). Under such a rule a file the user pasted into
  // the prompt is still consent to deliver exactly its bytes, as a file attached by its path is (owner decision
  // attachment-upload-consent). Other bytes keep the "Загрузить в Loginom" question.
  for (const { pasted, rule } of [
    { pasted: true, rule: true },
    { pasted: false, rule: true },
    { pasted: false, rule: false },
  ])
    it.live(
      `delivery asks only under a rule and not for a pasted file: pasted ${pasted}, rule ${rule}`,
      () =>
        Effect.gen(function* () {
          const bytes = Buffer.from("a;b\n1;2\n")
          const name = "pasted.csv"
          const destination = `/user/${"a".repeat(64)}-0-pasted.csv`
          const args = { artifact_id: "input-artifact", upload_grant_id: "input-grant", operation_id: "delivery" }
          const sha256 = createHash("sha256").update(pasted ? bytes : Buffer.from("c\n3\n")).digest("hex")
          const host = scriptedHost({
            prepared: true,
            artifactUploadTarget: { name, destination, sha256 },
            catalog: () => [{
              name: "dock_artifact_deliver",
              inputSchema: {
                type: "object",
                properties: Object.fromEntries(Object.keys(args).map((key) => [key, { type: "string" }])),
                required: Object.keys(args),
              },
            }],
          })
          const test = yield* boot(host)
          const id = yield* test.create("pasted file delivery", true)
          if (rule)
            yield* test.sessions.setPermissions({
              sessionID: id,
              permissions: [{ action: "loginom_dock_artifact_deliver", resource: "*", effect: "ask" }],
            })
          yield* test.prompt(id, script({ text: "attached" }), [{ uri: `data:text/csv;base64,${bytes.toString("base64")}`, name }])
          yield* test.wizard(id, script({ tool: "loginom_dock_artifact_deliver", input: args }, { text: "end" }), false)
          const first = yield* until(() =>
            Effect.gen(function* () {
              if (host.requests("call").length) return "delivered" as const
              const open = (yield* test.call(`/api/session/${id}/permission`)).body.data as unknown[]
              return open.length ? ("asked" as const) : undefined
            }),
          )
          expect(first).toBe(rule && !pasted ? "asked" : "delivered")
          if (first === "delivered") expect(host.requests("call")).toMatchObject([{ name: "dock_artifact_deliver", args }])
          else expect(yield* test.question(id)).toMatchObject({ metadata: { requireUserDecision: true } })
        }).pipe(Effect.provideService(Flag.Overrides, undefined)),
      timeout,
    )

  it.live(
    "a failed Dock receipt fails the call; an oversized one keeps its control summary; inline attachments are admitted",
    () =>
      Effect.gen(function* () {
        const large = {
          operation_id: "large-table",
          status: "SUCCEEDED",
          state: "settled",
          execution: { status: "completed", execution_id: "original-execution" },
          output: { rows: [["Данные".repeat(12000)]] },
        }
        const host = scriptedHost({
          catalog: () => [dockTool("find"), dockTool("dock_run"), dockTool("dock_table")],
          call: (input) =>
            input.name === "dock_run"
              ? { content: [{ type: "text", text: JSON.stringify({ operation_id: "op", status: "FAILED" }) }] }
              : input.name === "dock_table"
                ? { content: [{ type: "text", text: JSON.stringify(large) }] }
                : { content: [{ type: "text", text: "help" }] },
        })
        const test = yield* boot(host)
        const id = yield* test.create("replies")
        const inline = `data:text/csv;base64,${Buffer.from("a;b\n1;2\n").toString("base64")}`
        const file = path.join(test.dir, "disk.csv")
        yield* Effect.promise(() => fs.writeFile(file, "c\n3\n"))
        yield* test.prompt(id, script({ text: "attached" }), [
          { uri: inline, name: "pasted.csv" },
          { uri: pathToFileURL(file).href },
        ])
        yield* test.wizard(
          id,
          script(
            { tool: "loginom_dock_run", input: { path: "a" } },
            { tool: "loginom_dock_table", input: { path: "b" } },
            { tool: "loginom_find", input: { path: "c" } },
            { text: "end" },
          ),
        )
        const [failed, table] = yield* test.calls(id)
        if (failed.state.status !== "error") throw Error("expected a failed call")
        expect(failed.state.error.message).toContain('"status":"FAILED"')
        if (table.state.status !== "completed") throw Error("expected a completed call")
        const content = JSON.stringify(table.state.content)
        expect(content).toContain("omitted_by_backend_size_limit")
        expect(content).toContain("original-execution")
        expect(content).not.toContain("Данные")
        const retained = table.state.metadata?.outputPath
        if (typeof retained !== "string") throw Error("expected the retained output")
        // The product keeps it where OpenCode keeps a truncated result, under the machine's data directory; as 0.4's
        // truncation test did, the case removes it.
        const original = yield* Effect.promise(() =>
          fs.readFile(retained, "utf8").finally(() => fs.rm(retained, { force: true })),
        )
        expect(original).toBe(JSON.stringify(large))
        expect(table.state.metadata?.truncated).toBe(true)
        // The pasted file reaches Dock calls as an admission of its message; the file on disk and help calls do not.
        const attached = (yield* test.sessions.messages({ sessionID: id })).find(
          (item) => item.type === "user" && item.files?.length,
        )?.id
        const [run, , help] = host.requests("call")
        expect(run.admissions).toEqual([
          {
            userMessage: attached,
            files: [{ name: "pasted.csv", data: Buffer.from("a;b\n1;2\n").toString("base64") }],
          },
        ])
        expect(help.admissions).toBeUndefined()
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "session messages expose terminal Loginom metadata only for native failures",
    () =>
      Effect.gen(function* () {
        const node = { document_id: "doc", workflow_id: "workflow", node_id: "fc94c88b-6b37-451b-9d57-a9378122d8a3" }
        const version = { v: 1, state: "settled", status: "FAILED" }
        const refused = {
          ...version,
          operationId: "refused",
          error: {
            code: "NODE_EXECUTION_FAILED",
            message: "Не удалось прочитать вход",
            source: "loginom",
            attribution: "verified_node",
            node,
          },
        }
        const reported = {
          ...version,
          operationId: "reported",
          error: {
            code: "NODE_EXECUTION_FAILED",
            message: "Ошибка после запуска",
            source: "loginom",
            attribution: "after_launch",
          },
        }
        const host = scriptedHost({
          catalog: () => [tool("dock_node_wait", { operation_id: { type: "string" } })],
          call: (input) => {
            const args = Schema.decodeUnknownSync(Schema.Struct({ operation_id: Schema.String }))(input.args)
            if (args.operation_id === "host") throw Error("LOGINOM_CALL_BUSY")
            if (args.operation_id === "host-async") return Promise.reject(Error("LOGINOM_CALL_BUSY"))
            const receipt = { operation_id: args.operation_id, state: "settled", status: "FAILED" }
            const { error, ...loginom } = args.operation_id === "refused" ? refused : reported
            return {
              content: [{ type: "text", text: JSON.stringify(receipt) }],
              structuredContent: receipt,
              _meta: { loginom, loginomFields: { error } },
            }
          },
        })
        const test = yield* boot(host)
        const id = yield* test.create("native Loginom errors")
        yield* test.wizard(
          id,
          script(
            { tool: "loginom_dock_node_wait", input: { operation_id: "refused" } },
            { tool: "loginom_dock_node_wait", input: { operation_id: "reported" } },
            { tool: "loginom_dock_node_wait", input: { operation_id: "host" } },
            { tool: "loginom_dock_node_wait", input: { operation_id: "host-async" } },
            { text: "end" },
          ),
        )
        const messages = yield* test.call(`/api/session/${id}/message?order=asc&type=assistant`)
        expect(messages.status).toBe(200)
        const calls = yield* test.calls(id)
        expect(calls.map((part) => part.state.status)).toEqual(["error", "error", "error", "error"])
        expect(calls.map((part) => (part.state.status === "error" ? part.state.metadata?.loginom : undefined))).toEqual([
          refused,
          reported,
          undefined,
          undefined,
        ])
        expect(
          calls.map((part) => (part.state.status === "error" ? part.state.metadata?.loginomHostError : undefined)),
        ).toEqual([undefined, undefined, "LOGINOM_CALL_BUSY", "LOGINOM_CALL_BUSY"])
        expect(JSON.stringify(messages.body)).toContain(JSON.stringify(refused.error))
        expect(JSON.stringify(messages.body)).toContain(JSON.stringify(reported.error))
        expect(JSON.stringify(messages.body)).toContain("LOGINOM_CALL_BUSY")
      }),
    timeout,
  )

  it.live(
    "the full text of an oversized Dock reply is read without the «outside the project» question (B2.6a2)",
    () =>
      Effect.gen(function* () {
        const large = {
          operation_id: "large-table",
          status: "SUCCEEDED",
          state: "settled",
          execution: { status: "completed", execution_id: "original-execution" },
          output: { rows: [["Данные".repeat(12000)]] },
        }
        const host = scriptedHost({
          catalog: () => [dockTool("dock_table")],
          call: () => ({ content: [{ type: "text", text: JSON.stringify(large) }] }),
        })
        const asked: string[] = []
        const test = yield* boot(host, (ctx) =>
          ctx.permission.hook("evaluate", (event) =>
            Effect.sync(() => {
              asked.push(`${event.action} ${event.effect}`)
            }),
          ),
        )
        // The product's defaults: reading outside the project asks.
        const id = yield* test.create("retained", true)
        yield* test.wizard(
          id,
          script(
            { tool: "loginom_dock_table", input: { path: "b" } },
            { tool: "read", input: { path: "@retained" } },
            { text: "end" },
          ),
        )
        const [table, read] = yield* test.calls(id)
        const retained = table.state.status === "completed" ? table.state.metadata?.outputPath : undefined
        if (typeof retained !== "string") throw Error("expected the retained output")
        yield* Effect.addFinalizer(() => Effect.promise(() => fs.rm(retained, { force: true })))
        expect(read.state.status).toBe("completed")
        expect(JSON.stringify(read.state.status === "completed" ? read.state.content : undefined)).toContain("Данные")
        // The stand's hook runs before the product's: OpenCode's rules ask, the product answers without a question (one
        // would hold the session, and nobody here answers it).
        expect(asked).toContain("external_directory ask")
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a Dock call names what it acts on, so the product's permission kinds tell a save and an export apart (B2.6a)",
    () =>
      Effect.gen(function* () {
        const host = scriptedHost({
          catalog: () => [
            tool("dock_prepare", { intent: { type: "string" } }),
            tool("dock_node_apply", { target: { type: "object" } }),
            tool("dock_action_run", { action_key: { type: "string" } }),
          ],
        })
        const asked: { action: string; resources: readonly string[] }[] = []
        const test = yield* boot(host, (ctx) =>
          ctx.permission.hook("evaluate", (event) =>
            Effect.sync(() => {
              if (event.action.startsWith("loginom_dock_"))
                asked.push({ action: event.action, resources: event.resources })
            }),
          ),
        )
        yield* Effect.promise(() => fs.writeFile(path.join(test.dir, "Демо.lgp"), "LGP package bytes"))
        const id = yield* test.create("kinds")
        yield* test.wizard(
          id,
          script(
            { tool: "loginom_dock_node_apply", input: { target: { kind: "new", type: "exports.text" } } },
            { tool: "loginom_dock_node_apply", input: { target: { kind: "new", type: "transform.sort" } } },
            { tool: "loginom_dock_action_run", input: { action_key: "package.save_as" } },
            { tool: "loginom_dock_prepare", input: { intent: "open_package", local_package_path: "Демо.lgp" } },
            { tool: "loginom_dock_prepare", input: { intent: "open_package" } },
            { text: "end" },
          ),
        )
        expect((yield* test.calls(id)).map((part) => part.state.status)).toEqual(Array(5).fill("completed"))
        expect(asked).toEqual([
          { action: "loginom_dock_node_apply", resources: ["exports.text"] },
          { action: "loginom_dock_node_apply", resources: ["transform.sort"] },
          { action: "loginom_dock_action_run", resources: ["*"] },
          { action: "loginom_dock_prepare", resources: ["local_package"] },
          { action: "loginom_dock_prepare", resources: ["*"] },
        ])
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )
})

describe("loginom.product refusals that do not end the turn (B2.6b, В-75)", () => {
  // The save kind of «Разрешения» in the product's Dock profile: `dock_action_run` saves, `dock_prepare` with a local
  // package uploads a copy into Loginom.
  const saving = (publicStand = false) =>
    scriptedHost({
      publicStand,
      catalog: () => [
        tool("dock_action_run", { action_key: { type: "string" }, parameters: { type: "object" } }),
        tool("dock_prepare", {
          intent: { type: "string" },
          package_path: { type: "string" },
          copy_for_edit: { type: "boolean" },
          operation_id: { type: "string" },
        }),
      ],
    })
  const save = { tool: "loginom_dock_action_run", input: { action_key: "package.save_as" } }
  const upload = { tool: "loginom_dock_prepare", input: { intent: "open_package", local_package_path: "Демо.lgp" } }

  it.live(
    "«Запрещено» for «Сохранять пакеты в Loginom»: nothing reaches Loginom, the model is told why and the turn goes on",
    () =>
      Effect.gen(function* () {
        const host = saving()
        // Persisted settings from before the package-copy feature.
        const test = yield* boot(host, undefined, {
          permissions: [
            { action: "loginom_dock_action_run", resource: "*", effect: "deny" },
            { action: "loginom_dock_prepare", resource: "local_package", effect: "deny" },
            { action: "dashboard_publish", resource: "*", effect: "deny" },
            { action: "dashboard_delete", resource: "*", effect: "deny" },
          ],
        })
        yield* Effect.promise(() => fs.writeFile(path.join(test.dir, "Демо.lgp"), "LGP package bytes"))
        const id = yield* test.create("save denied", true)
        const copy = { tool: "loginom_dock_prepare", input: { intent: "open_package", package_path: "/user/Демо.lgp", copy_for_edit: true } }
        yield* test.wizard(id, script(save, upload, copy, { text: "end" }))
        // OpenCode does not offer the save, whose rule denies it outright; a call by name (the bundled skill names it) is
        // told why. The upload is offered: its rule denies one resource of `dock_prepare`.
        const offered = loginom((yield* test.requests(id))[0])
        expect(offered).not.toContain("loginom_dock_action_run")
        expect(offered).toContain("loginom_dock_prepare")
        const said = [
          deniedText({ action: "loginom_dock_action_run", kind: "save" }),
          deniedText({ action: "loginom_dock_prepare", kind: "save" }),
          deniedText({ action: "loginom_dock_prepare:copy", kind: "save" }),
        ]
        expect(
          (yield* test.calls(id)).map((part) => (part.state.status === "error" ? part.state.error : part.state.status)),
        ).toEqual(said.map((message) => ({ type: "tool.execution", message })))
        expect(host.requests("call")).toEqual([])
        expect(yield* test.told(id)).toEqual(said)
        expect(yield* test.answers(id)).toEqual([
          { text: "", finish: "tool-calls" },
          { text: "", finish: "tool-calls" },
          { text: "", finish: "tool-calls" },
          { text: "end", finish: "stop" },
        ])
        // B2.6b2: every request names the denied kind before the model tries it, and each refused call says it was a
        // rule's deny.
        for (const request of yield* test.requests(id)) expect(system(request)).toContain(deniedKindsText(["save"]))
        expect(
          (yield* test.calls(id)).map((part) =>
            refusalOf(part.state.status === "error" ? part.state.metadata : undefined),
          ),
        ).toEqual(["denied", "denied", "denied"])
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "«Отклонить» in the question: nothing reaches Loginom, the model is told the user declined and the turn goes on",
    () =>
      Effect.gen(function* () {
        const host = saving()
        const test = yield* boot(host)
        yield* Effect.promise(() => fs.writeFile(path.join(test.dir, "Демо.lgp"), "LGP package bytes"))
        // Every action asks, so a check the product makes of the rules would show up here as a third question.
        const id = yield* test.create("save declined", true)
        yield* test.sessions.setPermissions({
          sessionID: id,
          permissions: [{ action: "*", resource: "*", effect: "ask" }],
        })
        yield* test.wizard(id, script(save, upload, { text: "end" }), false)
        for (const [action, metadata] of [
          ["loginom_dock_action_run", { loginom: { operation: "package.save_as" } }],
          ["loginom_dock_prepare", {
            requireUserDecision: true,
            input: { file: "Демо.lgp", destination: `/sales-user/${"a".repeat(64)}-0-Демо.lgp` },
          }],
        ] as const) {
          const pending = yield* test.question(id)
          expect(pending.action).toBe(action)
          expect(pending.metadata).toMatchObject(metadata)
          expect(
            (yield* test.call(`/api/session/${id}/permission/${pending.id}/reply`, { decision: "reject" })).status,
          ).toBe(204)
        }
        yield* test.sessions.wait(id)
        expect(
          (yield* test.calls(id)).map((part) => (part.state.status === "error" ? part.state.error : part.state.status)),
        ).toEqual([declinedText, declinedText].map((message) => ({ type: "tool.execution", message })))
        expect(host.requests("call")).toEqual([])
        expect(yield* test.told(id)).toEqual([declinedText, declinedText])
        // B2.6b2: nothing is denied, so no request names a denied kind; each refused call says the user declined it.
        for (const request of yield* test.requests(id))
          expect(system(request)).not.toContain("LOGINOM_PERMISSIONS_DENIED")
        expect(
          (yield* test.calls(id)).map((part) =>
            refusalOf(part.state.status === "error" ? part.state.metadata : undefined),
          ),
        ).toEqual(["declined", "declined"])
        expect(yield* test.answers(id)).toEqual([
          { text: "", finish: "tool-calls" },
          { text: "", finish: "tool-calls" },
          { text: "end", finish: "stop" },
        ])
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "the same copy called again after «not ready yet» is not asked about twice, another copy is",
    () =>
      Effect.gen(function* () {
        const host = saving()
        const test = yield* boot(host)
        const id = yield* test.create("copy repeated", true)
        const copy = (operation_id: string) => ({
          tool: "loginom_dock_prepare",
          input: { intent: "open_package", package_path: "/user/Демо.lgp", copy_for_edit: true, operation_id },
        })
        yield* test.wizard(id, script(copy("prep-1"), copy("prep-1"), copy("prep-2"), { text: "end" }), false)
        const asked: string[] = []
        for (const _ of ["prep-1", "prep-2"]) {
          const pending = yield* until(() =>
            test.question(id).pipe(Effect.map((value) => (asked.includes((value as { id: string }).id) ? undefined : (value as { id: string })))),
          )
          asked.push(pending.id)
          expect((yield* test.call(`/api/session/${id}/permission/${pending.id}/reply`, { decision: "once" })).status).toBe(204)
        }
        yield* test.sessions.wait(id)
        expect((yield* test.calls(id)).map((part) => part.state.status)).toEqual(["completed", "completed", "completed"])
        expect(host.requests("call")).toHaveLength(3)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "«Спрашивать» names the package and its folder before an agent copy, which runs only after the answer (В-75)",
    () =>
      Effect.gen(function* () {
        const host = saving()
        const test = yield* boot(host)
        const id = yield* test.create("copy asked", true)
        const copy = {
          tool: "loginom_dock_prepare",
          input: { intent: "open_package", package_path: "/user/Демо.lgp", copy_for_edit: true },
        }
        yield* test.wizard(id, script(copy, { text: "end" }), false)
        const pending = (yield* test.question(id)) as {
          id: string
          action: string
          message?: string
          metadata?: Record<string, unknown>
        }
        expect(pending.action).toBe("loginom_dock_prepare:copy")
        expect(pending.message).toBe("Сделать копию «Демо.lgp» рядом с оригиналом?")
        expect(pending.metadata).toMatchObject({ approvalScope: "conversation" })
        expect(pending.metadata?.input).toEqual({
          Пакет: "/user/Демо.lgp",
          Папка: "/user",
          Копия: "Демо — правка агента.lgp",
        })
        expect(host.requests("call")).toEqual([])
        expect(
          (yield* test.call(`/api/session/${id}/permission/${pending.id}/reply`, { decision: "once" })).status,
        ).toBe(204)
        yield* test.sessions.wait(id)
        expect(host.requests("call")).toMatchObject([{ name: "dock_prepare", args: copy.input }])
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  for (const reply of ["always", "dock"] as const) it.live(
    `a copy approval via ${reply} covers only copies in the same conversation (В-75)`,
    () =>
      Effect.gen(function* () {
        const host = saving()
        const permission = yield* Deferred.make<PluginContext["permission"]>()
        const test = yield* boot(host, (ctx) => Deferred.succeed(permission, ctx.permission).pipe(Effect.asVoid))
        const copy = (path: string) => ({
          tool: "loginom_dock_prepare",
          input: { intent: "open_package", package_path: path, copy_for_edit: true },
        })
        const first = yield* test.create("copies allowed", true)
        yield* test.wizard(first, script(copy("/user/Демо.lgp"), copy("/user/Отчёт.lgp"), save, { text: "end" }), false)
        const asked = yield* test.question(first)
        if (reply === "dock") {
          const permissions = yield* Deferred.await(permission)
          const pendingSave = yield* permissions.assert({
            sessionID: first, action: save.tool, resources: ["*"], save: ["*"],
          }).pipe(Effect.exit, Effect.forkScoped)
          const concurrent = yield* until(() => permissions.list({ sessionID: first }).pipe(
            Effect.map((requests) => requests.find((request) => request.action === save.tool)),
          ))
          expect((yield* test.call("/api/rpc/loginom.permission/conversation", {
            input: { sessionID: first, requestID: asked.id },
          })).status).toBe(200)
          expect((yield* permissions.get({ sessionID: first, requestID: concurrent.id })).id).toBe(concurrent.id)
          expect((yield* test.call(`/api/session/${first}/permission/${concurrent.id}/reply`, {
            decision: "reject",
          })).status).toBe(204)
          expect((yield* Fiber.join(pendingSave))._tag).toBe("Failure")
        } else {
          expect(
            (yield* test.call(`/api/session/${first}/permission/${asked.id}/reply`, { decision: "always" })).status,
          ).toBe(204)
        }
        const savingQuestion = yield* test.question(first)
        expect(savingQuestion.action).toBe(save.tool)
        expect((yield* test.call(`/api/session/${first}/permission/${savingQuestion.id}/reply`, {
          decision: "reject",
        })).status).toBe(204)
        yield* test.sessions.wait(first)
        expect(host.requests("call")).toHaveLength(2)
        const second = yield* test.create("another conversation", true)
        yield* test.wizard(second, script(copy("/user/План.lgp"), { text: "end" }), false)
        const again = (yield* test.question(second)) as { id: string; action: string; message?: string }
        expect(again.message).toBe("Сделать копию «План.lgp» рядом с оригиналом?")
        expect(host.requests("call")).toHaveLength(2)
        expect(
          (yield* test.call(`/api/session/${second}/permission/${again.id}/reply`, { decision: "reject" })).status,
        ).toBe(204)
        yield* test.sessions.wait(second)
        expect(host.requests("call")).toHaveLength(2)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  for (const [mode, effect] of [["allowed", "allow"], ["asked", "ask"], ["denied", "deny"], ["allowed in this conversation", "ask"]] as const) it.live(
    `a long build with saving ${mode} ${mode === "asked" || mode === "denied" ? "keeps no draft and asks nothing" : "keeps a draft without a question"}`,
    () =>
      Effect.gen(function* () {
        const host = scriptedHost({
          prepared: true,
          catalog: () => ["dock_prepare", "dock_node_apply", "dock_action_run"].map((name) => tool(name, {})),
          call: ({ name, args }) => {
            const { operation_id, parameters } = args as { operation_id: string; parameters?: { path: string } }
            const path = parameters?.path
            const body = name === "dock_prepare"
              ? { prepared: true, workspace: { document_id: "doc", package_ref: { path: null, persisted: false } }, storage_directories: { packages: "/user" } }
              : { operation_id, status: "SUCCEEDED", cleanup_complete: true, effect_possible: true, ...(path
                  ? { action_key: "package.save_checkpoint", output: { package_ref: { path, active_identity: path } } }
                  : { action_key: "node.apply", node: { document_id: "doc", node_id: operation_id } }) }
            return { content: [{ type: "text", text: JSON.stringify(body) }] }
          },
        })
        const test = yield* boot(host, undefined, { permissions: settingRules("save", effect) })
        const id = yield* test.create("Долгая сборка", true)
        const prepare = { tool: "loginom_dock_prepare", input: { intent: "new_draft", operation_id: "draft" } }
        const nodes = ["n1", "n2", "n3"].map((operation_id) => ({ tool: "loginom_dock_node_apply", input: { operation_id, target: { kind: "new", type: "transform.calculator", label: operation_id } } }))
        const granted = mode === "allowed in this conversation"
        // The person allows saving for the conversation on the agent's own save; the build that follows is another package.
        const own = { ...save, input: { action_key: "package.save_checkpoint", operation_id: "own", parameters: { path: "/user/Другой.lgp", conflict_policy: "fail" } } }
        yield* test.wizard(id, script(...(granted ? [own] : []), prepare, ...nodes, { text: "end" }), false)
        if (granted) {
          const asked = yield* test.question(id)
          expect((yield* test.call("/api/rpc/loginom.permission/conversation", { input: { sessionID: id, requestID: asked.id } })).status).toBe(200)
        }
        // An open question would hold the turn here for good.
        yield* test.sessions.wait(id)
        const saves = host.requests("call").filter(({ name }) => name === "dock_action_run").map(({ args }) => (args as typeof own.input).parameters)
        expect(saves.slice(granted ? 1 : 0)).toEqual(
          mode === "asked" || mode === "denied" ? [] : [{ path: "/user/Долгая сборка черновик.lgp", conflict_policy: "fail" }],
        )
        expect((yield* test.calls(id)).map((part) => part.state.status)).toEqual(Array(granted ? 5 : 4).fill("completed"))
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  // Loginom's side of a save, as the runtime answers it (`bridge.mjs`). The agent copy whose file holds a result of an
  // earlier turn (`keptResults`) is not written: its next copy is named, or, with nothing changed, there is nothing to save.
  const packages = () => {
    const copy = (index: number) => `/user/Отчёт — правка агента${index > 1 ? ` ${index}` : ""}.lgp`
    const state = { copy: 1, document: "", open: undefined as string | undefined, changed: false }
    const written: string[] = []
    const answer = (request: Record<string, unknown>) => {
      const { operation_id, intent, package_path, copy_for_edit, parameters } = request.args as {
        operation_id: string; intent?: string; package_path?: string; copy_for_edit?: boolean; parameters?: { path: string; conflict_policy: string }
      }
      if (request.name === "dock_prepare") {
        const path = intent === "open_package" ? (copy_for_edit ? copy(state.copy) : package_path) : undefined
        Object.assign(state, { document: operation_id, open: path, changed: false })
        return {
          prepared: true, storage_directories: { packages: "/user" },
          workspace: { document_id: operation_id, package_ref: { path: path ?? null, persisted: path !== undefined } },
          ...(copy_for_edit && { agent_copy: { path } }),
        }
      }
      if (!parameters) {
        state.changed = true
        return {
          operation_id, action_key: "node.apply", status: "SUCCEEDED", cleanup_complete: true, effect_possible: true,
          node: { document_id: state.document, node_id: operation_id },
        }
      }
      const { path, conflict_policy } = parameters
      const reply = { operation_id, action_key: "package.save_checkpoint", cleanup_complete: true }
      if (state.open === copy(state.copy) && (request.keptResults as string[] | undefined)?.includes(state.open)) {
        const next = { path: copy(state.copy + 1), conflict_policy: "fail" }
        const moves = state.changed && path === next.path && conflict_policy === "fail"
        if (!moves)
          return {
            ...reply, status: "NOT_APPLIED", effect_possible: false, output: {}, error: { code: "RESULT_KEPT", message: `The file ${state.open} holds the result of an earlier turn` },
            ...(state.changed && { next_step: { tool: "dock_action_run", arguments: { action_key: "package.save_checkpoint", parameters: next } } }),
          }
        state.copy++
      }
      Object.assign(state, { open: path, changed: false })
      written.push(`${operation_id.replace(/:.*/, "")} ${conflict_policy} ${path}`)
      return { ...reply, status: "SUCCEEDED", effect_possible: true, output: { package_ref: { path, active_identity: path } } }
    }
    const host = scriptedHost({
      prepared: true,
      catalog: () => ["dock_prepare", "dock_node_apply", "dock_action_run"].map((name) => tool(name, {})),
      call: (request) => ({ content: [{ type: "text", text: JSON.stringify(answer(request)) }] }),
    })
    return { host, written, copy }
  }
  const draft = { tool: "loginom_dock_prepare", input: { intent: "new_draft", operation_id: "draft" } }
  const nodes = (prefix: string, count = 6) => Array.from({ length: count }, (_, index) => ({
    tool: "loginom_dock_node_apply",
    input: { operation_id: `${prefix}${index + 1}`, target: { kind: "new", type: "transform.calculator", label: `${prefix}${index + 1}` } },
  }))
  const saveAs = (operation_id: string, path: string, conflict_policy = "replace") => ({
    tool: save.tool, input: { action_key: "package.save_checkpoint", operation_id, parameters: { path, conflict_policy } },
  })

  it.live(
    "the autosave goes on after the agent's own save within the turn, also past a reminder, and once the person has written again the work goes on in the next copy",
    () =>
      Effect.gen(function* () {
        const { host, written, copy } = packages()
        const test = yield* boot(host, undefined, { permissions: settingRules("save", "allow") })
        const id = yield* test.create("Правка отчёта", true)
        const open = (operation_id: string) => ({ tool: "loginom_dock_prepare", input: { intent: "open_package", package_path: "/user/Отчёт.lgp", copy_for_edit: true, operation_id } })
        const todos = (status: string) => ({ tool: "todowrite", input: { todos: [{ content: "Сверка", status }] } })
        /** What a turn wrote. */
        const turn = Effect.fnUntraced(function* (...steps: Parameters<typeof script>) {
          const before = written.length
          yield* test.wizard(id, script(...steps, { text: "Готово" }))
          return written.slice(before)
        })
        // The open step makes the product remind the agent, which goes on in the same turn.
        expect(yield* turn(open("first"), ...nodes("a"), saveAs("result", copy(1)), todos("in_progress"), { text: "Пока всё" }, ...nodes("b"), todos("completed")))
          .toEqual([`autosave replace ${copy(1)}`, `result replace ${copy(1)}`, `autosave replace ${copy(1)}`])
        expect((yield* test.sessions.messages({ sessionID: id })).filter(({ type }) => type === "synthetic")).toHaveLength(1)

        expect(yield* turn(...nodes("c"), saveAs("second", copy(2)))).toEqual([`autosave fail ${copy(2)}`, `second replace ${copy(2)}`])
        // The draft in between makes the product forget the copy, as a restart does: the history still knows.
        expect(yield* turn(draft, open("again"), ...nodes("d"))).toEqual([`autosave fail ${copy(3)}`])
        expect(yield* turn(saveAs("third", copy(3)), draft, open("within"), ...nodes("e"))).toEqual([`third replace ${copy(3)}`, `autosave replace ${copy(3)}`])
        // A save with nothing changed is refused and does not make the result work of this turn, in the history either.
        expect(yield* turn(open("idle"), saveAs("nothing", copy(3)), draft, open("idle again"), ...nodes("f"))).toEqual([`autosave fail ${copy(4)}`])

        // A message typed into the running work: what was saved before it is a result, though the work never stopped.
        const before = written.length
        yield* test.wizard(id, script(saveAs("fourth", copy(4)), { tool: "hold" }, { text: "Готово" }), false)
        yield* until(() => Effect.succeed(test.holding.length || undefined))
        yield* test.sessions.prompt({ sessionID: id, text: script(...nodes("g"), saveAs("fifth", copy(5)), { text: "Готово" }) })
        yield* test.release
        yield* test.sessions.wait(id)
        expect(written.slice(before)).toEqual([`fourth replace ${copy(4)}`, `autosave fail ${copy(5)}`, `fifth replace ${copy(5)}`])

        // The agent's own save over a result is refused too, and goes where the refusal sends it.
        expect(yield* turn(...nodes("h", 1), saveAs("over", copy(5)), saveAs("moved", copy(6), "fail"))).toEqual([`moved fail ${copy(6)}`])

        // A reload drops what the product remembers of the open package, which stays open in Loginom.
        expect((yield* test.call("/api/location/reload", {})).status).toBe(204)
        expect(yield* turn(...nodes("i", 1), saveAs("named", "/user/Декабрь.lgp", "fail"), saveAs("reloaded", copy(6)), saveAs("onward", copy(7), "fail")))
          .toEqual([`onward fail ${copy(7)}`])

        const replies = (yield* test.calls(id)).map(({ state }) => ({ id: (state.input as { operation_id?: string }).operation_id, status: state.status, text: JSON.stringify(state) }))
        expect(replies.filter(({ status }) => status !== "completed").map(({ id, text }) => [id, text.includes("RESULT_KEPT")])).toEqual([["nothing", true], ["over", true], ["named", true], ["reloaded", true]])
        // Each move is told once: the new file and the result that stayed.
        expect(replies.flatMap(({ id, text }) => {
          const [, now, result] = /в новый файл: (.+?\.lgp)\. Прежний результат (.+?\.lgp) остался как был/.exec(text) ?? []
          return now ? [[id, now, result]] : []
        })).toEqual([["c3", copy(2), copy(1)], ["d3", copy(3), copy(2)], ["f3", copy(4), copy(3)], ["g3", copy(5), copy(4)]])
        expect(replies.filter(({ text }) => text.includes("автосохранение его не переписывает"))).toEqual([])
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a file the agent created itself has no next copy: the autosave leaves the result alone and says so, the agent's own save goes there",
    () =>
      Effect.gen(function* () {
        const { host, written } = packages()
        const test = yield* boot(host, undefined, { permissions: settingRules("save", "allow") })
        const id = yield* test.create("Новый отчёт", true)
        const file = "/user/Итог.lgp"
        yield* test.wizard(id, script(draft, ...nodes("a", 2), saveAs("result", file, "fail"), { text: "Готово" }))
        yield* test.wizard(id, script(...nodes("b"), saveAs("second", file), { text: "Готово" }))
        yield* test.wizard(id, script(draft, { tool: "loginom_dock_prepare", input: { intent: "open_package", package_path: file, operation_id: "again" } }, ...nodes("c"), { text: "Готово" }))
        expect(written).toEqual([`result fail ${file}`, `second replace ${file}`])
        expect(host.requests("call").filter(({ name }) => name === "dock_action_run").map(({ keptResults }) => keptResults)).toEqual([undefined, [file]])
        const told = (yield* test.calls(id)).filter(({ state }) => JSON.stringify(state).includes("автосохранение его не переписывает"))
        expect(told.map(({ state }) => (state.input as { operation_id: string }).operation_id)).toEqual(["b1"])
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a local upload approval covers later uploads only in its conversation (В-75)",
    () =>
      Effect.gen(function* () {
        const host = saving()
        const test = yield* boot(host)
        yield* Effect.promise(() => fs.writeFile(path.join(test.dir, "Демо.lgp"), "LGP package bytes"))
        const first = yield* test.create("local upload", true)
        yield* test.wizard(first, script(upload, { text: "end" }), false)
        const asked = yield* test.question(first)
        expect(asked).toMatchObject({
          save: [],
          metadata: {
            approvalScope: "conversation",
            requireUserDecision: true,
            input: { file: "Демо.lgp", destination: `/sales-user/${"a".repeat(64)}-0-Демо.lgp` },
          },
        })
        const grant = yield* test.call("/api/rpc/loginom.permission/conversation", {
          input: { sessionID: first, requestID: asked.id },
        })
        expect(grant).toMatchObject({ status: 200, body: { output: { kind: "save" } } })
        yield* test.sessions.wait(first)
        expect(host.requests("call")).toHaveLength(1)

        const nextUpload = { ...upload, input: { ...upload.input, local_package_path: "Отчёт.lgp" } }
        yield* Effect.promise(() => fs.writeFile(path.join(test.dir, "Отчёт.lgp"), "Another LGP package"))
        yield* test.wizard(first, script(nextUpload, { text: "end" }), false)
        expect(
          yield* Effect.race(test.question(first), test.sessions.wait(first).pipe(Effect.as(undefined))),
        ).toBeUndefined()
        expect(host.requests("call")).toHaveLength(2)

        const copy = {
          tool: "loginom_dock_prepare",
          input: { intent: "open_package", package_path: "/user/План.lgp", copy_for_edit: true },
        }
        yield* test.wizard(first, script(copy, { text: "end" }), false)
        const otherAction = yield* Effect.race(test.question(first), test.sessions.wait(first).pipe(Effect.as(undefined)))
        expect(host.requests("call")).toHaveLength(2)
        if (!otherAction) throw Error("expected permission to copy after allowing uploads in the same conversation")
        expect((yield* test.call(`/api/session/${first}/permission/${otherAction.id}/reply`, { decision: "reject" })).status)
          .toBe(204)
        yield* test.sessions.wait(first)

        const second = yield* test.create("another conversation", true)
        yield* test.wizard(second, script(copy, { text: "end" }), false)
        const pending = yield* Effect.race(
          test.question(second),
          test.sessions.wait(second).pipe(Effect.as(undefined)),
        )
        expect(host.requests("call")).toHaveLength(2)
        if (!pending) throw Error("expected permission to copy a server package")
        expect(
          (yield* test.call(`/api/session/${second}/permission/${pending.id}/reply`, { decision: "once" })).status,
        ).toBe(204)
        yield* test.sessions.wait(second)
        expect(host.requests("call").slice(2)).toMatchObject([{ name: "dock_prepare", args: copy.input }])

        yield* test.wizard(second, script(upload, { text: "end" }), false)
        const again = yield* Effect.race(test.question(second), test.sessions.wait(second).pipe(Effect.as(undefined)))
        expect(host.requests("call")).toHaveLength(3)
        if (!again) throw Error("expected permission to upload in another conversation")
        expect(again).toMatchObject({
          action: "loginom_dock_prepare",
          resources: ["local_package"],
          save: [],
          metadata: { approvalScope: "conversation" },
        })
        expect(
          (yield* test.call(`/api/session/${second}/permission/${again.id}/reply`, { decision: "reject" })).status,
        ).toBe(204)
        yield* test.sessions.wait(second)
        expect(host.requests("call")).toHaveLength(3)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a public stand upload asks again in the same conversation after a consent (В-128)",
    () =>
      Effect.gen(function* () {
        const host = saving(true)
        const test = yield* boot(host)
        yield* Effect.promise(() => fs.writeFile(path.join(test.dir, "Демо.lgp"), "LGP package bytes"))
        yield* Effect.promise(() => fs.writeFile(path.join(test.dir, "Отчёт.lgp"), "Another LGP package"))
        const sessionID = yield* test.create("public stand upload", true)
        yield* test.wizard(sessionID, script(upload, { text: "end" }), false)
        const first = yield* test.question(sessionID)
        expect(first).toMatchObject({ save: [], metadata: { requireUserDecision: true } })
        const grant = yield* test.call("/api/rpc/loginom.permission/conversation", {
          input: { sessionID, requestID: first.id },
        })
        expect(grant.body).toMatchObject({ _tag: "RpcError", type: "not_grantable" })
        expect(host.requests("call")).toHaveLength(0)
        expect(
          (yield* test.call(`/api/session/${sessionID}/permission/${first.id}/reply`, { decision: "always" })).status,
        ).toBe(204)
        yield* test.sessions.wait(sessionID)
        expect(host.requests("call")).toHaveLength(1)

        const nextUpload = { ...upload, input: { ...upload.input, local_package_path: "Отчёт.lgp" } }
        yield* test.wizard(sessionID, script(nextUpload, { text: "end" }), false)
        const second = yield* Effect.race(test.question(sessionID), test.sessions.wait(sessionID).pipe(Effect.as(undefined)))
        expect(host.requests("call")).toHaveLength(1)
        if (!second) throw Error("expected permission for the next public stand upload")
        expect((yield* test.call(`/api/session/${sessionID}/permission/${second.id}/reply`, { decision: "reject" })).status)
          .toBe(204)
        yield* test.sessions.wait(sessionID)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a local package upload asks after an upgrade with a saved project approval (В-75)",
    () =>
      Effect.gen(function* () {
        const host = saving()
        const test = yield* boot(host)
        const previous = yield* test.create("before the upgrade", true)
        yield* test.sessions.setPermissions({
          sessionID: previous,
          permissions: [{ action: "loginom_dock_prepare", resource: "local_package", effect: "ask" }],
        })
        const old = yield* test.call(`/api/session/${previous}/permission`, {
          action: "loginom_dock_prepare",
          resources: ["local_package"],
          save: ["*"],
        })
        expect(old.body.data).toMatchObject({ effect: "ask" })
        expect(
          (yield* test.call(`/api/session/${previous}/permission/${old.body.data.id}/reply`, { decision: "always" })).status,
        ).toBe(204)
        expect((yield* test.call("/api/permission/saved")).body.data).toMatchObject([
          { action: "loginom_dock_prepare", resource: "*" },
        ])

        yield* Effect.promise(() => fs.writeFile(path.join(test.dir, "Демо.lgp"), "LGP package bytes"))
        const current = yield* test.create("after the upgrade", true)
        yield* test.wizard(current, script(upload, { text: "end" }), false)
        const pending = yield* Effect.race(test.question(current), test.sessions.wait(current).pipe(Effect.as(undefined)))
        expect(host.requests("call")).toEqual([])
        if (!pending) throw Error("expected permission to upload after the upgrade")
        expect(
          (yield* test.call(`/api/session/${current}/permission/${pending.id}/reply`, { decision: "reject" })).status,
        ).toBe(204)
        yield* test.sessions.wait(current)
        expect(host.requests("call")).toEqual([])

        yield* test.sessions.setPermissions({
          sessionID: current,
          permissions: [{ action: "loginom_dock_prepare", resource: "local_package", effect: "allow" }],
        })
        yield* test.wizard(current, script(upload, { text: "end" }))
        expect(host.requests("call")).toHaveLength(1)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "an explicit upload-only rule still asks before a server copy (В-75)",
    () =>
      Effect.gen(function* () {
        const host = saving()
        const test = yield* boot(host, undefined, {
          permissions: [{ action: "loginom_dock_prepare", resource: "local_package", effect: "allow" }],
        })
        const id = yield* test.create("upload allowed", true)
        const copy = {
          tool: "loginom_dock_prepare",
          input: { intent: "open_package", package_path: "/user/Демо.lgp", copy_for_edit: true },
        }
        yield* test.wizard(id, script(copy, { text: "end" }), false)
        const pending = yield* Effect.race(test.question(id), test.sessions.wait(id).pipe(Effect.as(undefined)))
        expect(host.requests("call")).toEqual([])
        if (!pending) throw Error("expected permission to copy a server package")
        expect((yield* test.call(`/api/session/${id}/permission/${pending.id}/reply`, { decision: "reject" })).status).toBe(204)
        yield* test.sessions.wait(id)
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "«сказать иначе» (В-22): the user's words reach the model as the call's result, and the turn goes on",
    () =>
      Effect.gen(function* () {
        const host = saving()
        const test = yield* boot(host)
        const id = yield* test.create("save corrected", true)
        const path = "C:\\Работа\\Демо.lgp"
        yield* test.wizard(
          id,
          script(
            { ...save, input: { ...save.input, parameters: { path, conflict_policy: "replace" } } },
            { text: "end" },
          ),
          false,
        )
        const pending = yield* test.question(id)
        expect(pending.metadata).toMatchObject({
          loginom: { operation: "package.save_as", path, conflictPolicy: "replace" },
        })
        const words = "Не сохраняй, сначала покажи итог"
        expect(
          (yield* test.call(`/api/session/${id}/permission/${pending.id}/reply`, {
            decision: "reject",
            message: words,
          })).status,
        ).toBe(204)
        yield* test.sessions.wait(id)
        expect(host.requests("call")).toEqual([])
        expect(yield* test.told(id)).toEqual([words])
        expect((yield* test.answers(id)).at(-1)).toEqual({ text: "end", finish: "stop" })
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a deny of another hook that is not the user's keeps its own text",
    () =>
      Effect.gen(function* () {
        const host = saving()
        const reason = "LOGINOM_PROBE_DENIED: the stand denies saving"
        const test = yield* boot(host, (ctx) =>
          ctx.permission.hook("evaluate", (event) =>
            Effect.sync(() => {
              if (event.action !== "loginom_dock_action_run") return
              event.effect = "deny"
              event.message = reason
            }),
          ),
        )
        const id = yield* test.create("save denied by a hook", true)
        yield* test.wizard(id, script(save, { text: "end" }))
        expect(host.requests("call")).toEqual([])
        expect(yield* test.told(id)).toEqual([reason])
        expect(
          (yield* test.calls(id)).map((part) =>
            refusalOf(part.state.status === "error" ? part.state.metadata : undefined),
          ),
        ).toEqual([undefined])
        expect((yield* test.answers(id)).at(-1)).toEqual({ text: "end", finish: "stop" })
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "the administrator's deny of saving wins in the wizard over the client's session rules; the model is told who denied it and the turn goes on (B2.6c)",
    () =>
      Effect.gen(function* () {
        const host = saving()
        // The managed policy denies both entries the wizard's model calls; the client's rules allow everything.
        const test = yield* boot(host, undefined, undefined, [
          { action: "tool.use", resource: "loginom_dock_action_run:*", effect: "deny" },
          { action: "tool.use", resource: "loginom_dock_prepare:*", effect: "deny" },
        ])
        yield* Effect.promise(() => fs.writeFile(path.join(test.dir, "Демо.lgp"), "LGP package bytes"))
        const id = yield* test.create("save denied by the administrator", true)
        yield* test.sessions.setPermissions({
          sessionID: id,
          permissions: [{ action: "*", resource: "*", effect: "allow" }],
        })
        const copy = {
          tool: "loginom_dock_prepare",
          input: { intent: "open_package", package_path: "/user/Демо.lgp", copy_for_edit: true },
        }
        yield* test.wizard(id, script(save, upload, copy, { text: "end" }))
        // The policy hides nothing: the model is offered the save and calls it.
        expect(loginom((yield* test.requests(id))[0])).toContain("loginom_dock_action_run")
        const said = [
          policyDeniedText({ action: "loginom_dock_action_run", kind: "save" }),
          policyDeniedText({ action: "loginom_dock_prepare", kind: "save" }),
          policyDeniedText({ action: "loginom_dock_prepare:copy", kind: "save" }),
        ]
        expect(
          (yield* test.calls(id)).map((part) => (part.state.status === "error" ? part.state.error : part.state.status)),
        ).toEqual(said.map((message) => ({ type: "tool.execution", message })))
        expect(host.requests("call")).toEqual([])
        expect(yield* test.told(id)).toEqual(said)
        expect(
          (yield* test.calls(id)).map((part) =>
            refusalOf(part.state.status === "error" ? part.state.metadata : undefined),
          ),
        ).toEqual(["policy", "policy", "policy"])
        expect(yield* test.answers(id)).toEqual([
          { text: "", finish: "tool-calls" },
          { text: "", finish: "tool-calls" },
          { text: "", finish: "tool-calls" },
          { text: "end", finish: "stop" },
        ])
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a reload cancels an open question as OpenCode does, not as the user's refusal",
    () =>
      Effect.gen(function* () {
        const host = saving()
        const test = yield* boot(host)
        const id = yield* test.create("save cancelled", true)
        yield* test.wizard(id, script(save, { text: "end" }), false)
        yield* test.question(id)
        expect((yield* test.call("/api/location/reload", {})).status).toBe(204)
        const failed = yield* until(() =>
          test.calls(id).pipe(Effect.map((parts) => parts.find((part) => part.state.status === "error"))),
        )
        expect(failed.state.status === "error" ? failed.state.error.message : undefined).toBe(
          "Interaction cancelled because the location shut down",
        )
        expect(host.requests("call")).toEqual([])
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )
})

describe("OpenCode hooks the Dock catalog relies on (contract)", () => {
  it.live(
    "a tool registry reload in the prompt hook reaches the first step; in execute.after the next step; in context only the next",
    () =>
      Effect.gen(function* () {
        const names: string[] = []
        const test = yield* boot(scriptedHost(), (ctx) =>
          Effect.gen(function* () {
            yield* ctx.tool.transform((editor) =>
              names.forEach((name) =>
                editor.add({
                  name,
                  description: name,
                  input: Schema.Struct({}),
                  output: Schema.String,
                  options: { codemode: false },
                  execute: () => Effect.succeed({ output: "ok", content: "ok" }),
                }),
              ),
            )
            const add = (name: string) =>
              Effect.suspend(() => {
                if (names.includes(name)) return Effect.void
                names.push(name)
                return ctx.tool.reload()
              })
            yield* ctx.session.hook("prompt", () => add("probe_prompt"))
            yield* ctx.session.hook("context", (event) =>
              add("probe_context").pipe(
                Effect.andThen(Effect.sync(() => event.system.push({ type: "text", text: "PROBE SYSTEM" }))),
              ),
            )
            yield* ctx.tool.hook("execute.after", (event) =>
              event.tool === "probe_prompt" ? add("probe_after") : Effect.void,
            )
          }),
        )
        const id = yield* test.create("reload")
        yield* test.prompt(id, script({ tool: "probe_prompt" }, { text: "end" }))
        const [first, second] = yield* test.requests(id)
        const probes = (request: LLMRequest) =>
          request.tools
            .map((tool) => tool.name)
            .filter((name) => name.startsWith("probe_"))
            .toSorted()
        expect(probes(first)).toEqual(["probe_prompt"])
        expect(probes(second)).toEqual(["probe_after", "probe_context", "probe_prompt"])
        expect(system(first)).toContain("PROBE SYSTEM")
      }).pipe(Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )
})

function respond(request: LLMRequest) {
  if (request.messages.some((message) => text(message).includes("Do not continue the task or call tools.")))
    return TestLLM.text("## Objective\n- Check confirmed file exports.", "text_summary")
  // Titles and other tool-less requests get plain text.
  const user = request.messages.findLastIndex((message) => message.role === "user" && text(message).includes("SCRIPT<"))
  if (user < 0 || request.tools.length === 0) return TestLLM.text("ok", "text_ok")
  const body = text(request.messages[user])
  const steps: Step[] = JSON.parse(body.slice(body.indexOf("SCRIPT<") + 7, body.lastIndexOf(">SCRIPT")))
  const step = steps[request.messages.slice(user + 1).filter((message) => message.role === "assistant").length]
  if (!step) return TestLLM.text("done", "text_done")
  if ("text" in step) return TestLLM.text(step.text, `text_${crypto.randomUUID()}`)
  // `@retained` stands for the file an earlier oversized Dock reply was kept in, as the model reads it from that reply.
  const retained = JSON.stringify(request.messages).match(/retained at (.+?)\. Do not/)?.[1]
  const calls = "parallel" in step ? step.parallel : [step]
  return TestLLM.toolCalls(
    ...calls.map((call) =>
      LLMEvent.toolCall({
        id: `call_${crypto.randomUUID()}`,
        name: call.tool,
        input: JSON.parse(JSON.stringify(call.input ?? {}).replaceAll('"@retained"', JSON.stringify(retained ?? ""))),
      }),
    ),
  )
}

function text(message: LLMRequest["messages"][number]) {
  return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")
}

function header(request: LLMRequest) {
  return request.headers?.["x-opencode-session-id"]
}

// The Loginom tools the request offers, sorted.
function loginom(request: LLMRequest | undefined) {
  return (request?.tools ?? [])
    .map((tool) => tool.name)
    .filter((name) => name.startsWith("loginom_"))
    .toSorted()
}

// What the model reads once a read has failed a second time (`repeatedReadReminder`).
const failedTwice = "отказало дважды"

function system(request: LLMRequest) {
  return request.system.map((part) => part.text).join("\n")
}

// The refusal a failed call's metadata names for clients (B2.6b2), or nothing.
function refusalOf(metadata: Record<string, unknown> | undefined) {
  return metadata?.permissionDenied === true ? metadata.permissionRefusal : undefined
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

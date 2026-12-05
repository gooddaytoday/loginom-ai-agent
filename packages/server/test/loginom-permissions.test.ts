import fs from "node:fs/promises"
import path from "node:path"
import { describe, expect } from "bun:test"
import { TerminalPolicy } from "@opencode/core/terminal-policy"
import { Agent } from "@opencode/core/agent"
import { Config } from "@opencode/core/config"
import { Database } from "@opencode/core/database/database"
import { llmClient } from "@opencode/core/effect/app-node-platform"
import { Flag } from "@opencode/core/flag"
import { KV } from "@opencode/core/kv"
import { PluginHost } from "@opencode/core/plugin/host"
import { SdkPlugins } from "@opencode/core/plugin/sdk"
import { Schedule } from "@opencode/core/schedule"
import { ScheduleTable } from "@opencode/core/schedule/sql"
import { Session } from "@opencode/core/session"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { define } from "@opencode/plugin/effect/plugin"
import { Location } from "@opencode/schema/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { Global } from "@opencode/util/global"
import { Wildcard } from "@opencode/util/wildcard"
import { sql } from "drizzle-orm"
import { Context, Deferred, Effect, Fiber, Layer, Schema, type Scope } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { LanguageModel, LLMClient, type LLMRequest } from "../../ai/src/effect"
import { OpenAIChat } from "../../ai/src/protocols/openai-chat"
import { TestLLM } from "../../ai/src/testing"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import {
  declinedText,
  deniedKindsText,
  deniedText,
  policyDeniedText,
  scheduleRunDenied,
  table,
  type Kind,
} from "../../loginom-agent/src/permissions"
import { resourceInventory } from "../../loginom-runtime/src/resource-inventory.mjs"
import { MachinePolicy } from "../../product/src/policy"
import { settingEffect, settingRules } from "../../product/src/permissions"
import { createEmbeddedRoutes } from "../src/routes"
import { pluginsLoaded } from "./fixture/routes"

// Product permissions of the built-in plugin `loginom.product` (B2.6a) on a real server: the defaults of В-30 and В-31
// for each kind of ux-spec «Разрешения», «Разрешать в этом разговоре» through the plugin's RPC, «Разрешить один раз»,
// a kind the config denies, the terminal, subagents and schedules. A request goes through the permission API
// (`POST /api/session/:id/permission`), which evaluates the rules and the `permission.evaluate` hooks as a tool's
// request does; real tools run on a scripted model, whose user message carries its script as `SCRIPT<json>SCRIPT`.

type Step = { tool: string; input?: unknown } | { text: string }
const script = (...steps: Step[]) => `SCRIPT<${JSON.stringify(steps)}>SCRIPT`
// Each case boots a server Location; the schedule case waits out the scheduler's real one-second wake.
const timeout = 30_000
const source = { type: "tool", messageID: "msg_probe", id: "call_probe" }

// One request per kind, as its tools and Dock operations make it; `read` asks only outside the project.
const asked: { kind: Kind; action: string; resources: string[] }[] = [
  { kind: "read", action: "external_directory", resources: ["/elsewhere/*"] },
  { kind: "write", action: "edit", resources: ["report.md"] },
  { kind: "save", action: "loginom_dock_action_run", resources: ["*"] },
  { kind: "save", action: "loginom_dock_prepare", resources: ["local_package"] },
  { kind: "save", action: "dashboard_publish", resources: ["*"] },
  { kind: "save", action: "dashboard_delete", resources: ["*"] },
  { kind: "export", action: "loginom_dock_node_apply", resources: ["exports.excel"] },
  { kind: "web", action: "webfetch", resources: ["https://example.com"] },
  { kind: "web", action: "websearch", resources: ["loginom"] },
]

type PluginContext = Parameters<Parameters<typeof define>[0]["effect"]>[0]

// `policies` are the administrator's (B2.6c): the managed policy of the product's system config directory
// (`/etc/loginom-ai-agent` in an installation), here a directory of the case.
const boot = (
  config: Record<string, unknown> = {},
  extra: (ctx: PluginContext) => Effect.Effect<void, never, Scope.Scope> = () => Effect.void,
  policies?: readonly Record<string, unknown>[],
  persisted?: string,
  beforeGrantWrite?: Effect.Effect<void>,
  profileConfig?: Record<string, unknown>,
  readPolicy?: typeof MachinePolicy.read,
) =>
  Effect.gen(function* () {
    const dir = persisted ?? (yield* tmpdirScoped("loginom-permissions-")).path
    const global = path.join(dir, "global")
    const system = path.join(global, "system")
    const location = Location.Ref.make({ directory: AbsolutePath.make(dir) })
    yield* Effect.promise(async () => {
      await fs.mkdir(path.join(global, "config"), { recursive: true })
      if (profileConfig) await Bun.write(path.join(global, "config", "loginom-ai-agent.jsonc"), JSON.stringify(profileConfig))
      await Bun.write(path.join(dir, "loginom-ai-agent.json"), JSON.stringify(config))
      await Bun.write(path.join(dir, "inside.txt"), "inside\n")
      if (policies) await Bun.write(path.join(system, "loginom-ai-agent.json"), JSON.stringify({ policies }))
    })
    const llm = yield* TestLLM.Test.pipe(Effect.provide(TestLLM.testLayer()))
    yield* llm.serve(respond)
    const model = SessionRunnerModel.resolved(
      LanguageModel.make({ id: "loginom-permissions-model", provider: "test", route: OpenAIChat.route }),
      {
        capabilities: { tools: true, input: ["text"], output: ["text"] },
        cost: [],
        limit: { context: 200_000, output: 8_192 },
      },
    )
    const context = yield* Layer.build(
      createEmbeddedRoutes(
        {
          // Schedules are on by default in the dev channel; the project's own config file is read.
          app: { channel: "dev", version: "test" },
          database: { path: persisted ? path.join(dir, "service.sqlite") : ":memory:" },
          config: { claude: false },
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
          ...(readPolicy ? [TerminalPolicy.node.replace(TerminalPolicy.configured(readPolicy))] : []),
          ...(policies ? [Config.node.replace(Config.configured({ claude: false, system }))] : []),
          ...(beforeGrantWrite
            ? [
                KV.node.replace(
                  KV.node.mapLayer((base) =>
                    Layer.effect(
                      KV.Service,
                      Effect.map(KV.Service, (kv) => ({
                        ...kv,
                        set: (key, value) =>
                          key.includes(":permission/conversation/")
                            ? beforeGrantWrite.pipe(Effect.andThen(kv.set(key, value)))
                            : kv.set(key, value),
                      })),
                    ).pipe(Layer.provide(base)),
                  ),
                ),
              ]
            : []),
        ],
      ).pipe(Layer.provide(HttpServer.layerServices)),
    )
    yield* Context.get(context, SdkPlugins.Service).register(
      define({
        id: "test.loginom-permissions",
        effect: Effect.fnUntraced(function* (ctx) {
          yield* extra(ctx)
        }),
      }),
    )
    yield* Effect.forkScoped(Context.get(context, Schedule.Service).run)
    const sessions = Context.get(context, Session.Service)
    const grants = PluginHost.storage(Context.get(context, KV.Service), "loginom.product")
    const conversationGrants = (sessionID: string) =>
      grants.scan({ prefix: `permission/conversation/${sessionID}/` }).pipe(Effect.map((result) => result.entries))
    const handler = Context.get(context, HttpRouter.HttpRouter)
      .asHttpEffect()
      .pipe(HttpEffect.toWebHandlerWith(context))
    const call = (route: string, body?: unknown, method = body === undefined ? "GET" : "POST") =>
      Effect.promise(async () => {
        const response = await handler(
          new Request(`http://opencode.local${route}`, {
            method,
            headers: { "content-type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
          }),
        )
        const text = await response.text()
        return { status: response.status, body: text ? JSON.parse(text) : undefined }
      })
    const at = `location[directory]=${encodeURIComponent(dir)}`
    // The rules, the product's defaults among them, exist once the Location's plugins have loaded.
    yield* pluginsLoaded(context, dir)
    const create = (title: string) =>
      sessions
        .create({ title, agent: Agent.ID.make("build"), model: model.ref, location })
        .pipe(Effect.map((s) => s.id))
    const ask = (
      sessionID: string,
      request: { action: string; resources: string[]; agent?: string; source?: unknown },
    ) =>
      call(`/api/session/${sessionID}/permission?${at}`, request).pipe(
        Effect.map((response) => response.body.data as { id: string; effect: string }),
      )
    const open = (sessionID: string) =>
      call(`/api/session/${sessionID}/permission?${at}`).pipe(
        Effect.map((response) => response.body.data as { id: string; action: string; resources: string[] }[]),
      )
    const reply = (
      sessionID: string,
      requestID: string,
      decision: "once" | "always" | "reject",
      message?: string,
      notice?: string,
    ) =>
      call(`/api/session/${sessionID}/permission/${requestID}/reply?${at}`, { decision, message, notice }).pipe(
        Effect.map((response) => response.status),
      )
    const conversation = (sessionID: string, requestID: string, notice?: string, onceNotice?: string) =>
      call(`/api/rpc/loginom.permission/conversation?${at}`, { input: { sessionID, requestID, notice, onceNotice } })
    const saved = call(`/api/permission/saved?${at}`).pipe(Effect.map((response) => response.body.data as unknown[]))
    const prompt = (sessionID: Session.ID, text: string) =>
      sessions.prompt({ sessionID, text }).pipe(Effect.andThen(sessions.wait(sessionID)))
    const requests = (sessionID: Session.ID) =>
      llm
        .requests()
        .pipe(Effect.map((all) => all.filter((request) => header(request) === sessionID && request.tools.length > 0)))
    const tools = (sessionID: Session.ID) =>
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
    // A schedule with a `run` check as one created before B2.6a2 lies in the database, already due; the case runs the
    // scheduler's tick itself, since a row written past the service does not wake its loop.
    const database = Context.get(context, Database.Service)
    const schedules = Context.get(context, Schedule.Service)
    const stored = (sessionID: Session.ID, run: string) =>
      Effect.gen(function* () {
        const id = Schedule.ID.create()
        const now = Date.now()
        yield* database.db
          .insert(ScheduleTable)
          .values({
            id,
            session_id: sessionID,
            action: { type: "prompt", prompt: "never" },
            check: { mode: "if", condition: { type: "shell", run } },
            when: { type: "in", in: "1 second" },
            tz: "UTC",
            next_due_at: now,
            time_created: now,
            time_updated: now,
          })
          .run()
          .pipe(Effect.orDie)
        return id
      })
    const outcome = (scheduleID: string) =>
      until(() =>
        schedules.tick.pipe(
          Effect.andThen(call(`/api/experimental/schedule/${scheduleID}`)),
          Effect.map((response) => response.body.data.lastOutcome as string | undefined),
        ),
      )
    return {
      dir,
      model,
      sessions,
      create,
      ask,
      open,
      reply,
      conversation,
      conversationGrants,
      db: database.db,
      saved,
      call,
      prompt,
      requests,
      tools,
      stored,
      outcome,
    }
  })

describe("loginom.product permissions (B2.6a)", () => {
  it.live("preserves both concurrent profile PATCHes from different workspaces", () =>
    Effect.gen(function* () {
      const test = yield* boot()
      const profile = path.join(test.dir, "global", "config", "loginom-ai-agent.jsonc")
      const workspaces = [path.join(test.dir, "first"), path.join(test.dir, "second")]
      yield* Effect.promise(async () => {
        await Promise.all(workspaces.map((workspace) => fs.mkdir(workspace)))
        await Bun.write(profile, JSON.stringify({ shell: "bash" }))
      })
      const at = workspaces.map((workspace) => `location[directory]=${encodeURIComponent(workspace)}`)
      for (const query of at) expect((yield* test.call(`/api/config?${query}`)).status).toBe(200)

      const patches = yield* Effect.all(
        [
          test.call(`/api/experimental/config?${at[0]}`, { permissions: settingRules("read", "ask") }, "PATCH"),
          test.call(`/api/experimental/config?${at[1]}`, { permissions: settingRules("write", "deny") }, "PATCH"),
        ],
        { concurrency: "unbounded" },
      )
      expect(patches.map((response) => response.status)).toEqual([204, 204])
      const saved = yield* Effect.promise(() => Bun.file(profile).json())
      expect(saved.shell).toBe("bash")
      expect(settingEffect("read", saved.permissions, Wildcard.match)).toBe("ask")
      expect(settingEffect("write", saved.permissions, Wildcard.match)).toBe("deny")
    }),
  )

  it.live(
    "a profile save denial blocks a package save requested by the model without changing other settings",
    () =>
      Effect.gen(function* () {
        const commits: string[] = []
        const test = yield* boot({}, (ctx) =>
          ctx.tool.transform((editor) =>
            editor.add({
              name: "package_save_probe",
              description: "Save a package to the fake Loginom host",
              input: Schema.Struct({ path: Schema.String }),
              output: Schema.String,
              options: { codemode: false },
              execute: (input, call) =>
                ctx.permission
                  .assert({
                    sessionID: call.sessionID,
                    action: "loginom_dock_action_run",
                    resources: ["*"],
                    source: { type: "tool", messageID: call.messageID, id: call.id },
                  })
                  .pipe(
                    Effect.map(() => {
                      commits.push(input.path)
                      return { output: "saved", content: "saved" }
                    }),
                  ),
            }),
          ),
        )
        const profile = path.join(test.dir, "global", "config", "loginom-ai-agent.jsonc")
        const at = `location[directory]=${encodeURIComponent(test.dir)}`
        const other = { action: "other_tool", resource: "*", effect: "deny" }
        const edit = { action: "edit", resource: "*", effect: "deny" }
        const exception = { action: "edit", resource: "docs/*", effect: "allow" }
        const agents = () =>
          test.call(`/api/agent?${at}`).pipe(
            Effect.map((response) => {
              expect(response.status).toBe(200)
              return response.body.data
            }),
          )
        const installed = yield* agents()
        yield* Effect.promise(() =>
          Bun.write(
            profile,
            `{
  // keep this comment
  "shell": "bash",
  "permissions": ${JSON.stringify([other, edit, exception])}
}\n`,
          ),
        )
        const rules = (effect: "allow" | "deny" | "ask") =>
          Effect.gen(function* () {
            const patch = yield* test.call(
              `/api/experimental/config?${at}`,
              effect === "ask"
                ? { removePermissions: settingRules("save") }
                : { permissions: settingRules("save", effect) },
              "PATCH",
            )
            expect(patch.status).toBe(204)
            return yield* until(() =>
              test.call(`/api/config?${at}`).pipe(
                Effect.map((response) => {
                  const entry = response.body.find((entry: { profile?: boolean }) => entry.profile)
                  return entry && settingEffect("save", entry.info.permissions, Wildcard.match) === effect
                    ? entry.info
                    : undefined
                }),
              ),
            )
          })

        yield* rules("allow")
        const allowed = yield* test.create("package save allowed")
        yield* test.prompt(allowed, script({ tool: "package_save_probe", input: { path: "allowed.lgp" } }))
        expect(commits).toEqual(["allowed.lgp"])

        const denied = yield* rules("deny")
        const id = yield* test.create("package save denied")
        yield* test.prompt(id, script({ tool: "package_save_probe", input: { path: "denied.lgp" } }))
        expect(commits).toEqual(["allowed.lgp"])
        expect(yield* test.open(id)).toEqual([])
        expect(yield* test.tools(id)).toMatchObject([{ state: { status: "error" } }])
        expect(denied.permissions).toEqual([other, edit, exception, ...settingRules("save", "deny")])
        expect(denied.shell).toBe("bash")
        expect(yield* Effect.promise(() => Bun.file(profile).text())).toContain("// keep this comment")

        const reset = yield* rules("ask")
        expect(reset.permissions).toEqual([other, edit, exception])
        const patch = (body: object) =>
          test
            .call(`/api/experimental/config?${at}`, body, "PATCH")
            .pipe(Effect.map((response) => expect(response.status).toBe(204)))
        for (const effect of ["ask", "deny"] as const) {
          yield* patch(
            effect === "ask"
              ? { removePermissions: settingRules("write") }
              : { permissions: settingRules("write", effect) },
          )
          const expected = effect === "ask" ? [other, exception] : [other, ...settingRules("write", effect), exception]
          const current = yield* until(() =>
            test.call(`/api/config?${at}`).pipe(
              Effect.map((response) => {
                const rules = response.body.find((entry: { profile?: boolean }) => entry.profile)?.info.permissions
                if (!rules) return
                const broad = rules.find(
                  (rule: { action: string; resource: string }) =>
                    rule.action === edit.action && rule.resource === edit.resource,
                )
                return (effect === "ask" ? !broad : broad?.effect === effect) ? rules : undefined
              }),
            ),
          )
          expect(current).toEqual(expected)
        }
        yield* until(() =>
          agents().pipe(
            Effect.map((current) => {
              const build = current.find((agent: { id: string }) => agent.id === "build")
              return build && settingEffect("write", build.permissions, Wildcard.match) === "deny" ? true : undefined
            }),
          ),
        )
        const editor = yield* test.create("docs edit exception")
        expect((yield* test.ask(editor, { action: "edit", resources: ["src/main.ts"], source })).effect).toBe("deny")
        expect((yield* test.ask(editor, { action: "edit", resources: ["docs/report.md"], source })).effect).toBe("allow")
        yield* patch({ removePermissions: [...settingRules("write"), exception, other] })
        yield* until(() =>
          agents().pipe(
            Effect.map((current) => (JSON.stringify(current) === JSON.stringify(installed) ? true : undefined)),
          ),
        )
        yield* patch({ permissions: [...settingRules("read", "ask"), ...settingRules("terminal", "allow")] })
        yield* until(() =>
          agents().pipe(
            Effect.map((current) => (JSON.stringify(current) !== JSON.stringify(installed) ? true : undefined)),
          ),
        )
        const reader = yield* test.create("read asks")
        const read = { action: "read", resources: ["inside.txt"], source }
        const outside = { action: "external_directory", resources: ["/elsewhere/*"], source }
        const external = yield* test.ask(reader, outside)
        expect(external.effect).toBe("ask")
        const first = yield* test.ask(reader, read)
        expect(first.effect).toBe("ask")
        expect((yield* test.conversation(reader, first.id)).body).toEqual({ output: { kind: "read" } })
        expect((yield* test.open(reader)).map((item) => item.id)).toEqual([external.id])
        expect((yield* test.ask(reader, read)).effect).toBe("allow")
        const nextExternal = yield* test.ask(reader, outside)
        expect(nextExternal.effect).toBe("ask")
        expect((yield* test.conversation(reader, external.id)).body).toMatchObject({
          type: "not_grantable",
          data: { action: "external_directory" },
        })
        expect(yield* test.reply(reader, external.id, "once")).toBe(204)
        expect((yield* test.open(reader)).map((item) => item.id)).toEqual([nextExternal.id])
        expect((yield* test.ask(reader, { action: "shell", resources: ["echo test"], source })).effect).toBe("ask")
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "profile settings cannot enable edits outside the Plan directory or shadow a narrower wildcard deny",
    () =>
      Effect.gen(function* () {
        const test = yield* boot()
        const profile = path.join(test.dir, "global", "config", "loginom-ai-agent.jsonc")
        const at = `location[directory]=${encodeURIComponent(test.dir)}`
        const secret = { action: "*", resource: "*.secret", effect: "deny" }
        yield* Effect.promise(() => Bun.write(profile, JSON.stringify({ permissions: [secret] })))
        const response = yield* test.call(
          `/api/experimental/config?${at}`,
          { permissions: [...settingRules("write", "allow"), ...settingRules("read", "ask")] },
          "PATCH",
        )
        expect(response.status).toBe(204)
        const config = yield* test.call(`/api/config?${at}`)
        expect(config.body.find((entry: { profile?: boolean }) => entry.profile)?.info.permissions.at(-1)).toEqual(
          secret,
        )
        yield* until(() =>
          test.call(`/api/agent?${at}`).pipe(
            Effect.map((result) => {
              const build = result.body.data.find((agent: { id: string }) => agent.id === "build")
              return build && settingEffect("read", build.permissions, Wildcard.match) === "ask" ? true : undefined
            }),
          ),
        )
        const id = yield* test.create("profile change")
        const edit = { action: "edit", resources: ["src/main.ts"], source }
        expect((yield* test.ask(id, edit)).effect).toBe("allow")
        expect((yield* test.ask(id, { ...edit, agent: "plan" })).effect).toBe("deny")
        const planFile = path.join(test.dir, "home", ".loginom-ai-agent", "plan", "review.md")
        expect((yield* test.ask(id, { ...edit, resources: [planFile], agent: "plan" })).effect).toBe("allow")
        expect((yield* test.ask(id, { action: "read", resources: ["data.secret"], source })).effect).toBe("deny")
        expect((yield* test.ask(id, { action: "read", resources: ["inside.txt"], source })).effect).toBe("ask")
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "PATCH keeps narrower profile rules effective across files and for a non-universal resource glob",
    () =>
      Effect.gen(function* () {
        const test = yield* boot()
        const profile = path.join(test.dir, "global", "config", "loginom-ai-agent")
        const at = `location[directory]=${encodeURIComponent(test.dir)}`
        const secret = { action: "*", resource: "*.secret", effect: "deny" }
        const excel = { action: "loginom_dock_node_apply", resource: "exports.excel", effect: "deny" }
        yield* Effect.promise(async () => {
          await Bun.write(`${profile}.json`, JSON.stringify({ permissions: [secret] }))
          await Bun.write(
            `${profile}.jsonc`,
            `{ "permissions": [\n  // Keep Excel exports blocked.\n  ${JSON.stringify(excel)}\n] }\n`,
          )
        })
        const patch = (kind: "read" | "export", effect: "ask" | "allow") =>
          test.call(`/api/experimental/config?${at}`, { permissions: settingRules(kind, effect) }, "PATCH")
        expect((yield* patch("read", "ask")).status).toBe(204)
        const session = yield* test.create("narrower profile rules")
        yield* until(() =>
          test.call(`/api/agent?${at}`).pipe(
            Effect.map((result) => {
              const build = result.body.data.find((agent: { id: string }) => agent.id === "build")
              return build && settingEffect("read", build.permissions, Wildcard.match) === "ask" ? true : undefined
            }),
          ),
        )
        expect((yield* test.ask(session, { action: "read", resources: ["data.secret"], source })).effect).toBe("deny")
        expect((yield* test.ask(session, { action: "read", resources: ["inside.txt"], source })).effect).toBe("ask")

        expect((yield* patch("export", "allow")).status).toBe(204)
        yield* until(() =>
          test.call(`/api/agent?${at}`).pipe(
            Effect.map((result) => {
              const build = result.body.data.find((agent: { id: string }) => agent.id === "build")
              return build && settingEffect("export", build.permissions, Wildcard.match) === "allow" ? true : undefined
            }),
          ),
        )
        const exportTo = (resource: string) =>
          test.ask(session, { action: "loginom_dock_node_apply", resources: [resource], source })
        expect((yield* exportTo("exports.excel")).effect).toBe("deny")
        expect((yield* exportTo("exports.text")).effect).toBe("allow")
        expect(yield* Effect.promise(() => Bun.file(`${profile}.jsonc`).text())).toContain("// Keep Excel exports blocked.")
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "defaults: project files without a question, the other kinds ask, reading outside the project asks, the terminal is off",
    () =>
      Effect.gen(function* () {
        const test = yield* boot()
        const id = yield* test.create("defaults")
        for (const action of ["read", "glob", "grep", "loginom_file_profile"])
          expect((yield* test.ask(id, { action, resources: ["inside.txt"] })).effect).toBe("allow")
        for (const request of asked)
          expect([request.kind, (yield* test.ask(id, request)).effect]).toEqual([request.kind, "ask"])
        expect((yield* test.ask(id, { action: "shell", resources: ["ls"], source })).effect).toBe("deny")
        expect((yield* test.ask(id, { action: "shell", resources: ["ls"] })).effect).toBe("deny")
        // Outside the kinds the product changes nothing: a server package, a node that is not an export.
        expect((yield* test.ask(id, { action: "loginom_dock_prepare", resources: ["*"] })).effect).toBe("allow")
        expect((yield* test.ask(id, { action: "loginom_dock_node_apply", resources: ["transform.sort"] })).effect).toBe(
          "allow",
        )
        expect((yield* test.ask(id, { action: "question", resources: ["*"] })).effect).toBe("allow")

        // The real tools: `read` inside the project asks nothing; outside it asks `external_directory` first.
        const outside = path.join(path.dirname(test.dir), `${path.basename(test.dir)}-outside.txt`)
        yield* Effect.promise(() => Bun.write(outside, "outside\n"))
        yield* Effect.addFinalizer(() => Effect.promise(() => fs.rm(outside, { force: true })))
        const reader = yield* test.create("read")
        yield* test.prompt(reader, script({ tool: "read", input: { path: "inside.txt" } }, { text: "end" }))
        expect((yield* test.tools(reader)).map((part) => part.state.status)).toEqual(["completed"])
        const running = yield* test
          .prompt(reader, script({ tool: "read", input: { path: outside } }, { text: "end" }))
          .pipe(Effect.forkScoped)
        const pending = yield* until(() => test.open(reader).pipe(Effect.map((items) => items[0])))
        expect(pending).toMatchObject({ action: "external_directory" })
        expect(yield* test.reply(reader, pending.id, "once")).toBe(204)
        yield* Fiber.join(running)
        expect((yield* test.tools(reader)).map((part) => part.state.status)).toEqual(["completed", "completed"])

        // The model is not offered the terminal, and a call to it runs nothing.
        const marker = path.join(test.dir, "terminal-ran")
        const shell = yield* test.create("terminal off")
        yield* test.prompt(shell, script({ tool: "shell", input: { command: `touch ${marker}` } }, { text: "end" }))
        expect(names((yield* test.requests(shell))[0])).not.toContain("shell")
        expect(names((yield* test.requests(shell))[0])).toEqual(expect.arrayContaining(["read", "edit", "webfetch"]))
        expect(yield* Effect.promise(() => Bun.file(marker).exists())).toBe(false)
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a decline that wins the reply race leaves no conversation grant",
    () =>
      Effect.gen(function* () {
        const checkingPolicy = yield* Deferred.make<void>()
        const continueGrant = yield* Deferred.make<void>()
        let pauseChecks = false
        const test = yield* boot({}, (ctx) =>
          ctx.permission.hook("evaluate", () =>
            pauseChecks
              ? Deferred.succeed(checkingPolicy, undefined).pipe(Effect.andThen(Deferred.await(continueGrant)))
              : Effect.void,
          ),
        )
        const id = yield* test.create("competing answers")
        const request = asked.find((item) => item.kind === "save")!
        const pending = yield* test.ask(id, request)
        expect(pending.effect).toBe("ask")
        pauseChecks = true
        const grant = yield* test.conversation(id, pending.id).pipe(Effect.forkScoped)
        yield* Deferred.await(checkingPolicy)
        const rejected = yield* test.reply(id, pending.id, "reject").pipe(
          Effect.ensuring(Deferred.succeed(continueGrant, undefined)),
        )
        expect(rejected).toBe(204)
        expect((yield* Fiber.join(grant)).status).toBeGreaterThanOrEqual(400)
        expect(yield* test.conversationGrants(id)).toEqual([])
        expect((yield* test.ask(id, request)).effect).toBe("ask")
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "reports a closed request when the first conversation permission lookup finds no pending request",
    () =>
      Effect.gen(function* () {
        const test = yield* boot()
        const sessionID = yield* test.create("permission closed elsewhere")
        const pending = yield* test.ask(sessionID, { action: "edit", resources: ["file.md"] })
        expect(yield* test.reply(sessionID, pending.id, "reject")).toBe(204)
        expect(yield* test.conversation(sessionID, pending.id)).toMatchObject({
          status: 400,
          body: { type: "request_closed", data: { requestID: pending.id } },
        })
        expect(yield* test.conversationGrants(sessionID)).toEqual([])
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "distinguishes a reply still being committed from a closed permission on HTTP and RPC",
    () =>
      Effect.gen(function* () {
        const writing = yield* Deferred.make<void>()
        const release = yield* Deferred.make<void>()
        const gate = Deferred.succeed(writing, undefined).pipe(Effect.andThen(Deferred.await(release)))
        const test = yield* boot({}, undefined, undefined, undefined, gate)
        const sessionID = yield* test.create("permission reply in progress")
        const action = { action: "edit", resources: ["file.md"] }
        const pending = yield* test.ask(sessionID, action)
        const reply = yield* test.conversation(sessionID, pending.id).pipe(Effect.forkScoped)
        try {
          yield* Deferred.await(writing)
          expect(yield* test.reply(sessionID, pending.id, "reject")).toBe(409)
          expect(yield* test.conversation(sessionID, pending.id)).toMatchObject({
            status: 400,
            body: { type: "reply_in_progress", data: { requestID: pending.id } },
          })
          expect((yield* test.open(sessionID)).map((item) => item.id)).toEqual([pending.id])
        } finally {
          yield* Deferred.succeed(release, undefined)
        }

        expect((yield* Fiber.join(reply)).status).toBe(200)
        expect(yield* test.open(sessionID)).toEqual([])
        expect(yield* test.reply(sessionID, pending.id, "reject")).toBe(404)
        expect(yield* test.conversation(sessionID, pending.id)).toMatchObject({
          status: 400,
          body: { type: "request_closed", data: { requestID: pending.id } },
        })
        expect((yield* test.ask(sessionID, action)).effect).toBe("allow")
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "«Разрешать в этом разговоре» answers the request and allows its kind in this session only, saving nothing",
    () =>
      Effect.gen(function* () {
        const test = yield* boot()
        const oneTime = ["dashboard_delete", "loginom_dock_prepare", "external_directory"]
        for (const request of asked.filter((item) => !oneTime.includes(item.action))) {
          const id = yield* test.create(`conversation ${request.action}`)
          const first = yield* test.ask(id, request)
          expect(first.effect).toBe("ask")
          const granted = yield* test.conversation(id, first.id)
          expect([request.action, granted.status, granted.body]).toEqual([
            request.action,
            200,
            { output: { kind: request.kind } },
          ])
          expect(yield* test.open(id)).toEqual([])
          expect((yield* test.ask(id, request)).effect).toBe("allow")
          // A per-request permission still asks even if the conversation grants its kind.
          for (const other of asked.filter((item) => item.kind !== request.kind || oneTime.includes(item.action)))
            expect([other.action, (yield* test.ask(id, other)).effect]).toEqual([other.action, "ask"])
          expect((yield* test.ask(id, { action: "shell", resources: ["ls"], source })).effect).toBe("deny")
          // Another conversation of the same project asks again: unlike OpenCode's `always`, nothing is project-wide.
          const other = yield* test.create(`other ${request.action}`)
          expect((yield* test.ask(other, request)).effect).toBe("ask")
        }
        expect(yield* test.saved).toEqual([])

        for (const request of asked.filter((item) => oneTime.includes(item.action))) {
          const id = yield* test.create(`conversation ${request.action}`)
          const pending = yield* test.ask(id, request)
          const refused = yield* test.conversation(id, pending.id)
          expect(refused.status).not.toBe(200)
          expect(refused.body).toMatchObject({ type: "not_grantable", data: { action: request.action } })
          expect((yield* test.open(id)).map((item) => item.id)).toEqual([pending.id])
        }

        // A grant answers the session's other open questions it now covers, and only those.
        const id = yield* test.create("parallel")
        const first = yield* test.ask(id, { action: "edit", resources: ["a.md"] })
        const second = yield* test.ask(id, { action: "edit", resources: ["b.md"] })
        const web = yield* test.ask(id, { action: "webfetch", resources: ["https://example.com"] })
        expect((yield* test.conversation(id, first.id)).status).toBe(200)
        expect((yield* test.open(id)).map((item) => item.id)).toEqual([web.id])
        expect(second.effect).toBe("ask")

        const saving = yield* test.create("save and publish")
        const save = yield* test.ask(saving, { action: "loginom_dock_action_run", resources: ["*"] })
        const publish = { action: "dashboard_publish", resources: ["*"] }
        const publication = yield* test.ask(saving, publish)
        expect(publication.effect).toBe("ask")
        expect((yield* test.conversation(saving, save.id)).status).toBe(200)
        expect(yield* test.open(saving)).toEqual([])
        expect((yield* test.ask(saving, publish)).effect).toBe("allow")
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "answers once and records only the one-time receipt when saving the conversation grant fails",
    () =>
      Effect.gen(function* () {
        const test = yield* boot()
        const sessionID = yield* test.create("grant write fails")
        const action = { action: "edit", resources: ["file.md"] }
        const request = yield* test.ask(sessionID, action)
        expect(request.effect).toBe("ask")
        yield* Effect.acquireRelease(
          test.db.run(sql`CREATE TRIGGER fail_conversation_grant BEFORE INSERT ON kv
            WHEN NEW.key GLOB '*:permission/conversation/*'
            BEGIN SELECT RAISE(ABORT, 'forced grant write failure'); END`),
          () => test.db.run(sql`DROP TRIGGER fail_conversation_grant`).pipe(Effect.orDie),
        )

        const onceNotice = "Allowed once: " + "📝".repeat(1986)
        const rejected = yield* test.conversation(sessionID, request.id, "Allowed for this conversation", onceNotice + "!")
        expect(rejected.status).toBe(400)
        expect(rejected.body.message).toContain("onceNotice")
        expect(rejected.body.message).toContain("2000")
        expect((yield* test.open(sessionID)).map((item) => item.id)).toEqual([request.id])
        expect(yield* test.sessions.messages({ sessionID })).toEqual([])

        const result = yield* test.conversation(sessionID, request.id, "Allowed for this conversation", onceNotice)
        expect(result).toEqual({ status: 200, body: { output: { kind: "write", saved: false } } })
        expect(yield* test.open(sessionID)).toEqual([])
        expect(yield* test.sessions.messages({ sessionID })).toEqual([
          expect.objectContaining({ type: "system", description: onceNotice }),
        ])
        expect(yield* test.conversationGrants(sessionID)).toEqual([])
        expect((yield* test.ask(sessionID, action)).effect).toBe("ask")
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  for (const write of ["fails", "succeeds"] as const) {
    it.live(
      `reports the actual grant outcome when the tool is cancelled and the write ${write}`,
      () =>
        Effect.gen(function* () {
          const writing = yield* Deferred.make<void>()
          const release = yield* Deferred.make<void>()
          const gate = Deferred.succeed(writing, undefined).pipe(Effect.andThen(Deferred.await(release)))
          const test = yield* boot({}, undefined, undefined, undefined, gate)
          const sessionID = yield* test.create("cancel while storing the grant")
          const filename = "cancelled.md"
          if (write === "fails")
            yield* test.db.run(sql`CREATE TRIGGER fail_conversation_grant BEFORE INSERT ON kv
              WHEN NEW.key GLOB '*:permission/conversation/*'
              BEGIN SELECT RAISE(ABORT, 'forced grant write failure'); END`)

          const running = yield* test
            .prompt(sessionID, script({ tool: "write", input: { path: filename, content: "never written" } }))
            .pipe(Effect.forkScoped)
          const request = yield* until(() => test.open(sessionID).pipe(Effect.map((items) => items[0])))
          const reply = yield* test
            .conversation(sessionID, request.id, "Allowed in this conversation", "Allowed once")
            .pipe(Effect.forkScoped)
          try {
            yield* Deferred.await(writing)
            yield* test.sessions.interrupt(sessionID)
            expect(yield* test.open(sessionID)).toEqual([])
          } finally {
            yield* Deferred.succeed(release, undefined)
          }

          const result = yield* Fiber.join(reply)
          yield* Fiber.join(running)
          if (write === "fails") {
            expect(result).toMatchObject({ status: 400, body: { type: "request_closed" } })
            expect(yield* test.conversationGrants(sessionID)).toEqual([])
          } else {
            expect(result).toEqual({ status: 200, body: { output: { kind: "write" } } })
            expect(yield* test.conversationGrants(sessionID)).toHaveLength(1)
          }
          expect(yield* Effect.promise(() => Bun.file(path.join(test.dir, filename)).exists())).toBe(false)
          expect((yield* test.sessions.messages({ sessionID })).some((message) => message.type === "system")).toBe(false)
          expect((yield* test.ask(sessionID, { action: "edit", resources: [filename] })).effect).toBe(
            write === "fails" ? "ask" : "allow",
          )
        }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
      timeout,
    )
  }

  it.live(
    "records a one-time decision for each upload in the session history",
    () =>
      Effect.gen(function* () {
        const test = yield* boot()
        for (const [action, resource, file, destination] of [
          ["loginom_dock_artifact_deliver", "/user/sales_2025.csv", "sales#2025.csv", "/user/sales_2025.csv"],
          ["loginom_dock_artifact_deliver", "/user/sales_2025.tsv", "sales#2025.tsv", "/user/sales_2025.tsv"],
          ["loginom_dock_prepare", "local_package", "Analysis.lgp", "/user/Analysis.lgp"],
        ]) {
          const sessionID = yield* test.create(file)
          const request = {
            action,
            resources: [resource],
            save: [],
            metadata: { requireUserDecision: true, input: { file, destination } },
          }
          const pending = yield* test.ask(sessionID, request)
          expect(pending.effect).toBe("ask")
          expect(yield* test.open(sessionID)).toEqual([
            expect.objectContaining({ action, save: [], metadata: request.metadata }),
          ])
          expect((yield* test.conversation(sessionID, pending.id)).body).toMatchObject({ type: "not_grantable" })
          expect(yield* test.sessions.messages({ sessionID })).toEqual([])
          const notice = action === "loginom_dock_prepare"
            ? `Вы разрешили один раз: Загрузить копию «${file}» в Loginom`
            : `Вы разрешили один раз: Загрузить в Loginom «${file}»`
          expect(yield* test.reply(sessionID, pending.id, "once", undefined, notice)).toBe(204)
          expect(yield* test.reply(sessionID, pending.id, "once", undefined, notice)).toBe(404)
          expect(yield* test.open(sessionID)).toEqual([])
          expect(yield* test.sessions.messages({ sessionID })).toEqual([
            expect.objectContaining({ type: "system", description: notice }),
          ])
          expect(yield* test.conversationGrants(sessionID)).toEqual([])
          expect((yield* test.ask(sessionID, request)).effect).toBe("ask")
        }
        expect(yield* test.saved).toEqual([])
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "limits permission reply notices to 2000 Unicode characters before settling the request",
    () =>
      Effect.gen(function* () {
        const test = yield* boot()
        const notice = "я".repeat(1999) + "📝"
        for (const endpoint of ["reply", "conversation"] as const) {
          const sessionID = yield* test.create(`notice length (${endpoint})`)
          const request = yield* test.ask(sessionID, { action: "edit", resources: ["file.md"] })
          expect(request.effect).toBe("ask")
          const send = (text: string) =>
            endpoint === "reply"
              ? test.call(`/api/session/${sessionID}/permission/${request.id}/reply`, { decision: "once", notice: text })
              : test.conversation(sessionID, request.id, text)

          const rejected = yield* send(notice + "!")
          expect(rejected.status).toBe(400)
          expect(rejected.body).toMatchObject(
            endpoint === "reply"
              ? { _tag: "InvalidRequestError", kind: "Payload" }
              : { _tag: "RpcError", type: "rpc.invalid_input" },
          )
          expect(rejected.body.message).toContain("notice")
          expect(rejected.body.message).toContain("2000")
          expect((yield* test.open(sessionID)).map((item) => item.id)).toEqual([request.id])
          expect(yield* test.sessions.messages({ sessionID })).toEqual([])

          const accepted = yield* send(notice)
          expect(accepted.status).toBe(endpoint === "reply" ? 204 : 200)
          expect(yield* test.open(sessionID)).toEqual([])
          expect(yield* test.sessions.messages({ sessionID })).toContainEqual(
            expect.objectContaining({ description: notice }),
          )
        }
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "removes only the conversation grants belonging to a deleted session",
    () =>
      Effect.gen(function* () {
        const test = yield* boot()
        const removed = yield* test.create("deleted conversation")
        const retained = yield* test.create("retained conversation")
        const edit = { action: "edit", resources: ["file.md"] }
        const web = { action: "webfetch", resources: ["https://example.test"] }
        for (const [sessionID, request] of [
          [removed, edit],
          [removed, web],
          [retained, edit],
        ] as const) {
          const pending = yield* test.ask(sessionID, request)
          expect((yield* test.conversation(sessionID, pending.id)).status).toBe(200)
        }
        expect(yield* test.conversationGrants(removed)).toHaveLength(2)

        yield* test.sessions.remove(removed)
        yield* until(() =>
          test.conversationGrants(removed).pipe(Effect.map((entries) => (entries.length === 0 ? entries : undefined))),
        )
        expect(yield* test.conversationGrants(retained)).toHaveLength(1)
        expect((yield* test.ask(retained, edit)).effect).toBe("allow")
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "retains a grant and chronological receipts across service restart, with no grant in children or forks",
    () =>
      Effect.gen(function* () {
        const dir = (yield* tmpdirScoped("loginom-permissions-restart-")).path
        const edit = { action: "edit", resources: ["file.md"] }
        const receipt = "You allowed editing in this conversation"
        const childReceipt = "You declined the child's edit"
        const parentID = yield* Effect.scoped(
          Effect.gen(function* () {
            const test = yield* boot({}, undefined, undefined, dir)
            const id = yield* test.create("original conversation")
            yield* test.prompt(id, script({ text: "before the permission" }))
            const first = yield* test.ask(id, edit)
            expect(first.effect).toBe("ask")
            expect((yield* test.conversation(id, first.id, receipt)).status).toBe(200)
            const child = yield* test.sessions.create({ parentID: id })
            const question = yield* test.ask(child.id, edit)
            expect(question.effect).toBe("ask")
            expect(yield* test.reply(child.id, question.id, "reject", undefined, childReceipt)).toBe(204)
            const messages = yield* test.sessions.messages({ sessionID: child.id })
            expect(messages).toContainEqual(expect.objectContaining({ description: childReceipt }))
            yield* test.prompt(id, script({ text: "after the permission" }))
            const context = JSON.stringify((yield* test.requests(id)).at(-1)?.messages)
            expect(context).not.toContain(receipt)
            expect(context).not.toContain(childReceipt)
            return id
          }),
        )
        const restarted = yield* boot({}, undefined, undefined, dir)
        expect((yield* restarted.ask(parentID, edit)).effect).toBe("allow")
        const fork = yield* restarted.sessions.fork({ sessionID: parentID })
        expect((yield* restarted.ask(fork.id, edit)).effect).toBe("ask")
        expect(yield* restarted.saved).toEqual([])
        const messages = yield* restarted.sessions.messages({ sessionID: parentID })
        const history = messages.map((message) => {
          if (message.type === "user") return message.text
          if (message.type === "system") return message.description
          return undefined
        })
        expect(history.filter(Boolean).toReversed()).toEqual([
          script({ text: "before the permission" }),
          receipt,
          childReceipt,
          script({ text: "after the permission" }),
        ])
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a read rule that matches on the host can grant conversation reads without granting other asks",
    () =>
      Effect.gen(function* () {
        const test = yield* boot({
          permissions: [{ action: process.platform === "win32" ? "READ" : "read", resource: "*", effect: "ask" }],
        })
        const session = yield* test.create("read rule")
        const read = { action: "read", resources: ["inside.txt"], source }
        const first = yield* test.ask(session, read)
        expect(first.effect).toBe("ask")
        expect((yield* test.conversation(session, first.id)).body).toEqual({ output: { kind: "read" } })
        expect((yield* test.ask(session, read)).effect).toBe("allow")
        expect(
          (yield* test.ask(session, { action: "external_directory", resources: ["/elsewhere/*"], source })).effect,
        ).toBe("ask")
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "«Разрешить один раз» answers one request of each kind; the next one asks again",
    () =>
      Effect.gen(function* () {
        const test = yield* boot()
        const id = yield* test.create("once")
        for (const request of asked) {
          const first = yield* test.ask(id, request)
          expect(yield* test.reply(id, first.id, "once")).toBe(204)
          expect(yield* test.open(id)).toEqual([])
          const again = yield* test.ask(id, request)
          expect([request.action, again.effect]).toEqual([request.action, "ask"])
          expect(yield* test.reply(id, again.id, "reject")).toBe(204)
        }
        expect(yield* test.saved).toEqual([])
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a kind the config denies is denied, its question never comes, and the conversation grant has nothing to answer",
    () =>
      Effect.gen(function* () {
        // The settings mechanism of ux-spec: config `permissions`. «Запрещено» for every kind but the terminal.
        const test = yield* boot({
          permissions: table
            .filter((entry) => entry.kind !== "terminal")
            .map((entry) => ({ action: entry.action, resource: entry.resource, effect: "deny" })),
        })
        const id = yield* test.create("denied")
        for (const request of [...asked, { kind: "read", action: "read", resources: ["inside.txt"] }])
          expect([request.action, (yield* test.ask(id, request)).effect]).toEqual([request.action, "deny"])
        expect(yield* test.open(id)).toEqual([])
        const missing = yield* test.conversation(id, "per_missing")
        expect(missing.status).not.toBe(200)
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a closed network denies model shell calls even with a saved terminal permission",
    () =>
      Effect.gen(function* () {
        const test = yield* boot({ network: "online" }, undefined, undefined, undefined, undefined, {
          network: "device",
          permissions: settingRules("terminal", "ask"),
        })
        const id = yield* test.create("closed network")
        const marker = path.join(test.dir, "terminal-ran")
        const command = `touch ${marker}`

        expect((yield* test.ask(id, { action: "shell", resources: [command], source })).effect).toBe("deny")
        const at = `location[directory]=${encodeURIComponent(test.dir)}`
        const policy = yield* test.call(`/api/rpc/loginom.permission/terminalPolicy?${at}`, { input: {} })
        expect(policy).toEqual({ status: 200, body: { output: { disabled: true, source: "network" } } })
        yield* test.prompt(id, script({ tool: "shell", input: { command } }, { text: "end" }))
        expect(names((yield* test.requests(id))[0])).not.toContain("shell")
        expect(yield* test.open(id)).toEqual([])
        expect(yield* test.tools(id)).toMatchObject([
          { state: { status: "error", metadata: { permissionDenied: true } } },
        ])
        expect(yield* Effect.promise(() => Bun.file(marker).exists())).toBe(false)
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a managed folder denial is shown as a partial restriction (F6)",
    () =>
      Effect.gen(function* () {
        const test = yield* boot({}, undefined, [
          { action: "tool.use", resource: "edit:private/*", effect: "deny" },
          { action: "tool.use", resource: "external_directory:/private/*", effect: "deny" },
        ])
        const id = yield* test.create("F6 managed folder")
        const at = `location[directory]=${encodeURIComponent(test.dir)}`
        const terminal = yield* test.call(`/api/rpc/loginom.permission/terminalPolicy?${at}`, { input: {} })
        expect(terminal.body).toEqual({
          output: {
            disabled: false,
            managed: [{ kind: "read", effect: "mixed" }, { kind: "write", effect: "mixed" }],
          },
        })
        expect((yield* test.ask(id, { action: "edit", resources: ["private/data.md"], source })).effect).toBe("deny")
        expect((yield* test.ask(id, { action: "edit", resources: ["public/data.md"], source })).effect).toBe("ask")
        expect((yield* test.ask(id, { action: "external_directory", resources: ["/private/*"], source })).effect).toBe("deny")
        expect((yield* test.ask(id, { action: "external_directory", resources: ["/public/*"], source })).effect).toBe("ask")
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "relaxing a closed startup policy restores shell approval on the same service (F6)",
    () =>
      Effect.gen(function* () {
        const file = "/etc/loginom-ai-agent/policy.json"
        let policy: MachinePolicy.Result = { kind: "valid", file, fields: { network: "intranet" } }
        const test = yield* boot(
          { permissions: settingRules("terminal", "ask") },
          undefined, undefined, undefined, undefined, { network: "online" },
          () => Promise.resolve(policy),
        )
        const id = yield* test.create("F6 live mode")
        const at = `location[directory]=${encodeURIComponent(test.dir)}`
        const terminal = () => test.call(`/api/rpc/loginom.permission/terminalPolicy?${at}`, { input: {} })
        expect((yield* terminal()).body).toEqual({ output: { disabled: true, source: "administrator" } })

        const command = "echo test"
        const request = { action: "shell", resources: [command], source }
        expect((yield* test.ask(id, request)).effect).toBe("deny")
        expect((yield* test.call(`/api/session/${id}/shell?${at}`, { command })).status).toBe(403)

        for (const fields of [{}, { network: "online" as const }]) {
          policy = { kind: "valid", file, fields }
          expect((yield* terminal()).body).toEqual({ output: { disabled: false } })
          const permission = yield* test.ask(id, request)
          expect(permission.effect).toBe("ask")
          expect(yield* test.reply(id, permission.id, "reject")).toBe(204)
        }
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a machine policy change revokes a pending shell launch and denies new launches in both closed modes (F6)",
    () =>
      Effect.gen(function* () {
        const file = "/etc/loginom-ai-agent/policy.json"
        let policy: MachinePolicy.Result = { kind: "valid", file, fields: { network: "online" } }
        const test = yield* boot(
          { permissions: settingRules("terminal", "ask") },
          undefined, undefined, undefined, undefined, undefined,
          () => Promise.resolve(policy),
        )
        const id = yield* test.create("F6")
        const at = `location[directory]=${encodeURIComponent(test.dir)}`
        const control = path.join(test.dir, "online-launches")
        const blocked = path.join(test.dir, "closed-launches")
        const command = `printf x >> ${JSON.stringify(blocked)}`
        const shell = (command: string) => test.call(`/api/session/${id}/shell?${at}`, { command })
        const status = () => test.call(`/api/rpc/loginom.permission/terminalPolicy?${at}`, { input: {} })

        expect((yield* status()).body).toEqual({ output: { disabled: false } })
        expect((yield* shell(`printf x >> ${JSON.stringify(control)}`)).status).toBe(204)
        expect(yield* Effect.promise(() => Bun.file(control).text())).toBe("x")

        const running = yield* test
          .prompt(id, script({ tool: "shell", input: { command } }, { text: "end" }))
          .pipe(Effect.forkScoped)
        const pending = yield* until(() => test.open(id).pipe(Effect.map((items) => items[0])))
        expect(pending.action).toBe("shell")
        policy = { kind: "valid", file, fields: { network: "intranet" } }
        // Even a reply made using the earlier prompt cannot launch this command.
        expect(yield* test.reply(id, pending.id, "always")).toBe(204)
        yield* Fiber.join(running)
        expect((yield* test.saved).length).toBe(1)
        expect(yield* test.tools(id)).toMatchObject([
          { state: { status: "error", metadata: { permissionDenied: true } } },
        ])
        expect(yield* Effect.promise(() => Bun.file(blocked).exists())).toBe(false)

        for (const network of ["intranet", "device"] as const) {
          policy = { kind: "valid", file, fields: { network } }
          const configured = yield* status()
          expect(configured.body).toEqual({ output: { disabled: true, source: "administrator" } })
          expect((yield* shell(command)).status).toBe(403)

          const pty = { command: "/bin/sh", args: ["-c", command], cwd: test.dir, title: "F6", env: {} }
          expect((yield* test.call(`/api/experimental/session/${id}/terminal`, pty)).status).toBe(403)
          expect((yield* test.call(`/api/pty?${at}`, pty)).status).toBe(403)
          const scheduled = yield* test.call("/api/experimental/schedule", {
            sessionID: id, when: { in: "1 second" }, if: { run: command }, prompt: "never",
          })
          expect([scheduled.status, scheduled.body.message]).toEqual([403, "Терминал недоступен в закрытом контуре."])
          expect(yield* test.outcome(yield* test.stored(id, command))).toBe("failed")

          const primary = yield* test.create(`Agent in ${network}`)
          const child = yield* test.sessions.create({
            parentID: primary, title: `Subagent in ${network}`, agent: Agent.ID.make("explore"),
            model: test.model.ref,
          })
          for (const sessionID of [primary, child.id]) {
            yield* test.sessions.setPermissions({
              sessionID, permissions: [{ action: "shell", resource: "*", effect: "allow" }],
            })
            yield* test.prompt(sessionID, script({ tool: "shell", input: { command } }, { text: "end" }))
            expect(names((yield* test.requests(sessionID))[0])).not.toContain("shell")
            expect(yield* test.open(sessionID)).toEqual([])
            expect(yield* test.tools(sessionID)).toMatchObject([{ state: { status: "error" } }])
          }
          expect(yield* Effect.promise(() => Bun.file(blocked).exists())).toBe(false)
        }
        expect(yield* test.open(id)).toEqual([])
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "the terminal on asks for every agent command, never for the conversation, whatever rule allows it (В-31)",
    () =>
      Effect.gen(function* () {
        // The user turns the terminal on; even a config `allow` leaves every command of the agent asking.
        const test = yield* boot({ permissions: [{ action: "shell", resource: "*", effect: "allow" }] })
        const marker = path.join(test.dir, "terminal-ran")
        const id = yield* test.create("terminal on")
        const running = yield* test
          .prompt(
            id,
            script(
              { tool: "shell", input: { command: `touch ${marker}` } },
              { tool: "shell", input: { command: `touch ${marker}` } },
              { text: "end" },
            ),
          )
          .pipe(Effect.forkScoped)
        const first = yield* until(() => test.open(id).pipe(Effect.map((items) => items[0])))
        expect(first).toMatchObject({ action: "shell", metadata: { input: { command: `touch ${marker}` } } })
        expect(names((yield* test.requests(id))[0])).toContain("shell")
        const refused = yield* test.conversation(id, first.id)
        expect(refused.status).not.toBe(200)
        expect(refused.body).toMatchObject({ type: "not_grantable", data: { action: "shell" } })
        expect((yield* test.open(id)).map((item) => item.id)).toEqual([first.id])
        // `always` saves a rule for the project, yet the next command asks again.
        expect(yield* test.reply(id, first.id, "always")).toBe(204)
        const second = yield* until(() =>
          test.open(id).pipe(Effect.map((items) => items.find((item) => item.id !== first.id))),
        )
        expect(second.action).toBe("shell")
        expect(yield* Effect.promise(() => Bun.file(marker).exists())).toBe(true)
        expect(yield* test.reply(id, second.id, "once")).toBe(204)
        yield* Fiber.join(running)
        expect((yield* test.tools(id)).map((part) => part.state.status)).toEqual(["completed", "completed"])
        expect((yield* test.saved).length).toBe(1)
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "the terminal on asks for a command that names no program too, and without an answer it does not run (B2.6a3)",
    () =>
      Effect.gen(function* () {
        const test = yield* boot({ permissions: [{ action: "shell", resource: "*", effect: "ask" }] })
        const file = (name: string) => path.join(test.dir, name)
        // `ShellParse` finds no program in the last four: before B2.6a3 they ran without a question.
        const commands = [
          `> ${JSON.stringify(file("redirected"))}`,
          `cd . > ${JSON.stringify(file("cd-redirected"))}`,
          "[[ -e inside.txt ]]",
          "X=1",
          "export X=1",
        ]
        for (const command of commands) {
          const id = yield* test.create(command)
          const running = yield* test
            .prompt(id, script({ tool: "shell", input: { command } }, { text: "end" }))
            .pipe(Effect.forkScoped)
          const pending = yield* until(() => test.open(id).pipe(Effect.map((items) => items[0])))
          expect([command, pending.action, pending.resources]).toEqual([command, "shell", [command]])
          expect(yield* test.reply(id, pending.id, "reject")).toBe(204)
          yield* Fiber.join(running).pipe(Effect.ignore)
          expect((yield* test.tools(id)).map((part) => part.state.status)).toEqual(["error"])
        }
        for (const name of ["redirected", "cd-redirected"])
          expect([name, yield* Effect.promise(() => Bun.file(file(name)).exists())]).toEqual([name, false])

        // A command with a program asks as before, and runs once answered.
        const ordinary = yield* test.create("ordinary")
        const touch = `touch ${JSON.stringify(file("touched"))}`
        const running = yield* test
          .prompt(ordinary, script({ tool: "shell", input: { command: touch } }, { text: "end" }))
          .pipe(Effect.forkScoped)
        const pending = yield* until(() => test.open(ordinary).pipe(Effect.map((items) => items[0])))
        expect([pending.action, pending.resources]).toEqual(["shell", [touch]])
        expect(yield* test.reply(ordinary, pending.id, "once")).toBe(204)
        yield* Fiber.join(running)
        expect(yield* Effect.promise(() => Bun.file(file("touched")).exists())).toBe(true)
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a subagent's own rules loosen nothing: explore asks for sites and outside reads and runs no command",
    () =>
      Effect.gen(function* () {
        const test = yield* boot({ permissions: [{ action: "shell", resource: "*", effect: "ask" }] })
        const id = yield* test.create("explore")
        // `explore` allows these itself; `build` with the terminal on asks.
        for (const request of [
          { action: "webfetch", resources: ["https://example.com"] },
          { action: "websearch", resources: ["loginom"] },
          { action: "external_directory", resources: ["/elsewhere/*"] },
        ])
          expect([request.action, (yield* test.ask(id, { ...request, agent: "explore" })).effect]).toEqual([
            request.action,
            "ask",
          ])
        expect((yield* test.ask(id, { action: "read", resources: ["inside.txt"], agent: "explore" })).effect).toBe(
          "allow",
        )
        expect((yield* test.ask(id, { action: "shell", resources: ["ls"], agent: "explore", source })).effect).toBe(
          "deny",
        )
        expect((yield* test.ask(id, { action: "shell", resources: ["ls"], source })).effect).toBe("ask")
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "schedule: a `run` check is neither created nor executed, with the terminal off or on (B2.6a2)",
    () =>
      Effect.gen(function* () {
        const test = yield* boot()
        const allow = [{ action: "shell", resource: "*", effect: "allow" as const }]
        const off = yield* test.create("terminal off")
        const on = yield* test.create("terminal on")
        yield* test.sessions.setPermissions({ sessionID: on, permissions: allow })
        const marker = (name: string) => path.join(test.dir, name)
        // A program, and a check that names none (`cd . > file` creates the file, and the parser finds no command).
        const runs = {
          program: (name: string) => `printf x >> ${JSON.stringify(marker(name))} && false`,
          builtin: (name: string) => `cd . > ${JSON.stringify(marker(name))}`,
        }
        const states = { off, on }
        // Off: the product's `shell * deny` rule refuses it before any hook. On: the product's hook refuses it.
        const reasons = { off: "Permission denied: shell", on: scheduleRunDenied }
        const names: string[] = []
        for (const [state, sessionID] of Object.entries(states) as ["off" | "on", Session.ID][])
          for (const [kind, run] of Object.entries(runs)) {
            const name = `created-${state}-${kind}`
            names.push(name)
            const refused = yield* test.call("/api/experimental/schedule", {
              sessionID,
              when: { in: "1 second" },
              if: { run: run(name) },
              prompt: "never",
            })
            expect([name, refused.status, refused.body.message]).toEqual([name, 403, reasons[state]])
          }
        for (const sessionID of [off, on])
          expect((yield* test.call(`/api/experimental/schedule?sessionID=${sessionID}`)).body).toEqual({ data: [] })

        // Checks stored before: at their tick none runs. A check that ran would end `checked` or `fired`; `failed` is its
        // refused permission. On the session that allows `shell`, only the hook refuses it, although nobody is present
        // to answer (`Permission.Unattended`): a hook's deny holds there too.
        for (const [state, sessionID] of Object.entries(states) as ["off" | "on", Session.ID][])
          for (const [kind, run] of Object.entries(runs)) {
            const name = `stored-${state}-${kind}`
            names.push(name)
            expect([name, yield* test.outcome(yield* test.stored(sessionID, run(name)))]).toEqual([name, "failed"])
          }
        for (const name of names)
          expect([name, yield* Effect.promise(() => Bun.file(marker(name)).exists())]).toEqual([name, false])
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "the product's own directories outside the project are read without a question; a neighbour and a write still ask (B2.6a2)",
    () =>
      Effect.gen(function* () {
        // Bundled skills and the home of the `plan` agent's plans, outside the project, as in an installation.
        const outside = (yield* tmpdirScoped("loginom-permissions-outside-")).path
        const resources = path.join(outside, "resources")
        const home = path.join(outside, "home")
        yield* environment("LOGINOM_AI_AGENT_RESOURCES", resources)
        yield* environment("LOGINOM_AI_AGENT_TEST_HOME", home)
        const guide = path.join(resources, "skills", "loginom-automation", "references", "guide.md")
        const plan = path.join(home, ".loginom-ai-agent", "plan", "plan.md")
        const neighbour = path.join(outside, "neighbour", "notes.md")
        // The machine's data directory keeps a large tool result, as OpenCode and `dock.ts` do; the case removes it.
        const result = path.join(Global.Path.data, "tool-output", `b26a2-${crypto.randomUUID()}.txt`)
        yield* Effect.addFinalizer(() => Effect.promise(() => fs.rm(result, { force: true })))
        // The verified bundled catalog of B2.4, so the `skill` tool lists the reference file itself.
        const skills = ["loginom-automation", "package-docs", "loginom-dashboard", "package-linter"].map((name) =>
          path.join(resources, "skills", name, "SKILL.md"),
        )
        yield* Effect.promise(async () => {
          await Promise.all(
            [guide, plan, neighbour, result, ...skills].map((file) =>
              fs
                .mkdir(path.dirname(file), { recursive: true })
                .then(() =>
                  Bun.write(
                    file,
                    path.basename(file) === "SKILL.md"
                      ? `---\nname: ${path.basename(path.dirname(file))}\ndescription: Bundled.\n---\n\nBUNDLED\n`
                      : `${path.basename(file)}\n`,
                  ),
                ),
            ),
          )
          await Bun.write(
            path.join(resources, "resource-manifest.json"),
            JSON.stringify({ protocol: 1, files: await resourceInventory(resources) }),
          )
        })
        const test = yield* boot()

        const reader = yield* test.create("own")
        yield* test.prompt(
          reader,
          script(
            // The reference file as the loaded skill lists it to the model.
            { tool: "skill", input: { id: "loginom-automation" } },
            { tool: "read", input: { path: "@listed" } },
            { tool: "read", input: { path: plan } },
            { tool: "read", input: { path: result } },
            { text: "end" },
          ),
        )
        const parts = yield* test.tools(reader)
        expect(parts.map((part) => part.state.status)).toEqual(Array(4).fill("completed"))
        expect(JSON.stringify(parts[0].state.status === "completed" ? parts[0].state.content : "")).toContain(guide)
        expect(JSON.stringify(parts[1].state.status === "completed" ? parts[1].state.content : "")).toContain(
          "guide.md",
        )

        // A neighbouring directory asks; so does writing into the plans.
        for (const step of [
          { tool: "read", input: { path: neighbour } },
          { tool: "write", input: { path: path.join(path.dirname(plan), "new.md"), content: "new" } },
        ]) {
          const id = yield* test.create(step.tool)
          const running = yield* test.prompt(id, script(step, { text: "end" })).pipe(Effect.forkScoped)
          const pending = yield* until(() => test.open(id).pipe(Effect.map((items) => items[0])))
          expect([step.tool, pending.action]).toEqual([step.tool, "external_directory"])
          expect(yield* test.reply(id, pending.id, "reject")).toBe(204)
          yield* Fiber.join(running).pipe(Effect.ignore)
        }
        expect(yield* Effect.promise(() => Bun.file(path.join(path.dirname(plan), "new.md")).exists())).toBe(false)
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )
})

describe("loginom.product refusals of built-in tools (B2.6b, В-75)", () => {
  it.live(
    "permission feedback reaches the model and a revised write asks for approval again",
    () =>
      Effect.gen(function* () {
        const test = yield* boot()
        const id = yield* test.create("correct a permission")
        const running = yield* test
          .prompt(
            id,
            script(
              { tool: "write", input: { path: "first.md", content: "draft" } },
              { tool: "write", input: { path: "revised.md", content: "draft" } },
              { text: "end" },
            ),
          )
          .pipe(Effect.forkScoped)
        const first = yield* until(() => test.open(id).pipe(Effect.map((items) => items[0])))
        const feedback = "Use revised.md instead"
        expect(first.resources).toEqual(["first.md"])
        expect(yield* test.reply(id, first.id, "reject", feedback)).toBe(204)
        const next = yield* until(() =>
          test.open(id).pipe(Effect.map((items) => items.find((item) => item.id !== first.id))),
        )
        expect(next.resources).toEqual(["revised.md"])
        expect(told((yield* test.requests(id)).at(-1)).join("\n")).toContain(feedback)
        expect(yield* test.reply(id, next.id, "once")).toBe(204)
        yield* Fiber.join(running)
        expect(yield* Effect.promise(() => Bun.file(path.join(test.dir, "first.md")).exists())).toBe(false)
        expect(yield* Effect.promise(() => Bun.file(path.join(test.dir, "revised.md")).text())).toBe("draft")
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "«Отклонить» on a write and «Запрещено» for files, a site and a hidden tool: nothing is done, the model is told why, the turn goes on",
    () =>
      Effect.gen(function* () {
        // Rules for some files and one site leave `write`, `edit`, `read` and `webfetch` offered.
        const test = yield* boot({
          permissions: [
            { action: "edit", resource: "denied.md", effect: "deny" },
            { action: "edit", resource: "inside.txt", effect: "deny" },
            { action: "external_directory", resource: "*", effect: "deny" },
            { action: "webfetch", resource: "https://denied.example/*", effect: "deny" },
          ],
        })
        const outside = path.join(path.dirname(test.dir), `${path.basename(test.dir)}-outside.txt`)
        yield* Effect.promise(() => Bun.write(outside, "outside\n"))
        yield* Effect.addFinalizer(() => Effect.promise(() => fs.rm(outside, { force: true })))
        const id = yield* test.create("built-in refusals")
        const running = yield* test
          .prompt(
            id,
            script(
              { tool: "write", input: { path: "declined.md", content: "declined" } },
              { tool: "write", input: { path: "denied.md", content: "denied" } },
              { tool: "edit", input: { path: "inside.txt", oldString: "inside", newString: "changed" } },
              { tool: "read", input: { path: outside } },
              { tool: "webfetch", input: { url: "https://denied.example/page" } },
              { text: "end" },
            ),
          )
          .pipe(Effect.forkScoped)
        // The user's «Отклонить»: a decline that OpenCode raises past the tool, so it would end the step.
        const pending = yield* until(() => test.open(id).pipe(Effect.map((items) => items[0])))
        expect([pending.action, pending.resources]).toEqual(["edit", ["declined.md"]])
        expect(yield* test.reply(id, pending.id, "reject")).toBe(204)
        yield* Fiber.join(running)
        const said = [
          declinedText,
          deniedText({ action: "edit", kind: "write" }),
          deniedText({ action: "edit", kind: "write" }),
          deniedText({ action: "external_directory", kind: "read" }),
          deniedText({ action: "webfetch", kind: "web" }),
        ]
        expect(
          (yield* test.tools(id)).map((part) => (part.state.status === "error" ? part.state.error.message : "ran")),
        ).toEqual(said)
        expect(told((yield* test.requests(id)).at(-1))).toEqual(said)
        // B2.6b2: each refused call says for clients whether the user declined it or a rule denied it; rules for some
        // files and one site deny no kind as a whole, so no request names one.
        expect(
          (yield* test.tools(id)).map((part) =>
            part.state.status === "error"
              ? [part.state.metadata?.permissionDenied, part.state.metadata?.permissionRefusal]
              : [],
          ),
        ).toEqual([[true, "declined"], ...Array(4).fill([true, "denied"])])
        for (const request of yield* test.requests(id))
          expect(request.system.map((part) => part.text).join("\n")).not.toContain("LOGINOM_PERMISSIONS_DENIED")
        for (const name of ["declined.md", "denied.md"])
          expect([name, yield* Effect.promise(() => Bun.file(path.join(test.dir, name)).exists())]).toEqual([
            name,
            false,
          ])
        const answers = (yield* test.sessions.messages({ sessionID: id })).filter((item) => item.type === "assistant")
        expect(answers.map((item) => (item.type === "assistant" ? [item.finish, item.error] : []))).toEqual([
          ["stop", undefined],
          ...Array(5).fill(["tool-calls", undefined]),
        ])
        expect(yield* Effect.promise(() => Bun.file(path.join(test.dir, "inside.txt")).text())).toBe("inside\n")

        // A rule that denies the whole action hides its tools; `write`, called by name anyway, asks the action `edit`.
        const hidden = yield* test.create("hidden write")
        yield* test.sessions.setPermissions({
          sessionID: hidden,
          permissions: [{ action: "edit", resource: "*", effect: "deny" }],
        })
        yield* test.prompt(
          hidden,
          script({ tool: "write", input: { path: "hidden.md", content: "x" } }, { text: "end" }),
        )
        expect(names((yield* test.requests(hidden))[0])).not.toContain("write")
        expect(told((yield* test.requests(hidden)).at(-1))).toEqual([deniedText({ action: "edit", kind: "write" })])
        // B2.6b2: the session's rule denies the kind as a whole, and every request names it.
        for (const request of yield* test.requests(hidden))
          expect(request.system.map((part) => part.text).join("\n")).toContain(deniedKindsText(["write"]))
        expect(
          (yield* test.tools(hidden)).map((part) =>
            part.state.status === "error" ? part.state.metadata?.permissionRefusal : undefined,
          ),
        ).toEqual(["denied"])
        expect(yield* Effect.promise(() => Bun.file(path.join(test.dir, "hidden.md")).exists())).toBe(false)
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )
})

describe("loginom.product the administrator's deny (B2.6c, В-69)", () => {
  // The administrator's deny is OpenCode's managed policy: `tool.use` statements on `<action>:<resource>`, which its
  // guarded policy plugin applies in `permission.evaluate` after the rules and before the product's hook.
  const deny = (action: string, resource: string) => ({
    action: "tool.use",
    resource: `${action}:${resource}`,
    effect: "deny",
  })
  const allowAll = [{ action: "*", resource: "*", effect: "allow" as const }]

  it.live(
    "a deny of every kind wins over the defaults, the user's settings and the client's session rules; nothing is asked",
    () =>
      Effect.gen(function* () {
        // Every entry of every kind, the terminal's too. The settings allow everything and so turn the terminal on.
        const everything = table.map((entry) => deny(entry.action, entry.resource))
        const requests = [
          ...asked,
          { kind: "read", action: "read", resources: ["inside.txt"] },
          { kind: "terminal", action: "shell", resources: ["ls"], source },
        ]
        for (const policies of [everything, undefined]) {
          const plain = yield* boot({}, undefined, policies)
          const defaults = yield* plain.create("defaults")
          const client = yield* plain.create("client")
          yield* plain.sessions.setPermissions({ sessionID: client, permissions: allowAll })
          const configured = yield* boot({ permissions: allowAll }, undefined, policies)
          const settings = yield* configured.create("settings")
          for (const [mode, test, id] of [
            ["defaults", plain, defaults],
            ["client", plain, client],
            ["settings", configured, settings],
          ] as const) {
            for (const request of requests) {
              const denied = (yield* test.ask(id, request)).effect === "deny"
              // Without the policy nothing here is denied but the terminal, off by default.
              const expected = policies !== undefined || (mode === "defaults" && request.kind === "terminal")
              expect([policies !== undefined, mode, request.action, denied]).toEqual([
                policies !== undefined,
                mode,
                request.action,
                expected,
              ])
            }
            if (policies) expect([mode, yield* test.open(id)]).toEqual([mode, []])
          }
        }
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "a kind the policy touches is not allowed for the conversation, for every kind the grant covers; a grant does not lift the policy's deny",
    () =>
      Effect.gen(function* () {
        // Every kind the conversation grant covers. The administrator denies a sibling entry of reading, saving and
        // sites, and one resource of writing and of exports, whose rows have one entry each. The project's own
        // `policies` load (their deny holds) and cannot allow back what the administrator denies.
        const test = yield* boot(
          {
            policies: [
              { action: "tool.use", resource: "webfetch:*", effect: "allow" },
              { action: "tool.use", resource: "question:*", effect: "deny" },
            ],
          },
          undefined,
          [
            deny("glob", "*"),
            deny("dashboard_delete", "*"),
            deny("webfetch", "*"),
            deny("edit", "secret.md"),
            deny("loginom_dock_node_apply", "exports.excel"),
          ],
        )
        const at = `location[directory]=${encodeURIComponent(test.dir)}`
        const status = yield* test.call(`/api/rpc/loginom.permission/terminalPolicy?${at}`, { input: {} })
        expect(status.body).toEqual({
          output: {
            disabled: false,
            managed: ["read", "write", "save", "export", "web"].map((kind) => ({ kind, effect: "mixed" })),
          },
        })
        const id = yield* test.create("locked")
        expect((yield* test.ask(id, { action: "question", resources: ["*"] })).effect).toBe("deny")
        expect((yield* test.ask(id, { action: "webfetch", resources: ["https://example.com"] })).effect).toBe("deny")
        // A request the policy leaves alone, of a locked row: the grant is refused, the question stays for «один раз».
        for (const request of [
          { action: "external_directory", resources: ["/elsewhere/*"] },
          { action: "loginom_dock_action_run", resources: ["*"] },
          { action: "websearch", resources: ["loginom"] },
        ]) {
          const pending = yield* test.ask(id, request)
          expect([request.action, pending.effect]).toEqual([request.action, "ask"])
          const refused = yield* test.conversation(id, pending.id)
          expect([request.action, refused.status === 200]).toEqual([request.action, false])
          expect(refused.body).toMatchObject({ type: "not_grantable", data: { action: request.action } })
          expect((yield* test.open(id)).map((item) => item.id)).toEqual([pending.id])
          expect(yield* test.reply(id, pending.id, "once")).toBe(204)
          const again = yield* test.ask(id, request)
          expect([request.action, again.effect]).toEqual([request.action, "ask"])
          expect(yield* test.reply(id, again.id, "reject")).toBe(204)
        }
        // A partial restriction leaves a conversation grant available for its other resources.
        for (const [kind, action, asked, other, denied] of [
          ["write", "edit", "report.md", "other.md", "secret.md"],
          ["export", "loginom_dock_node_apply", "exports.text", "exports.lgd", "exports.excel"],
        ] as const) {
          const pending = yield* test.ask(id, { action, resources: [asked] })
          const granted = yield* test.conversation(id, pending.id)
          expect([kind, granted.status, granted.body]).toEqual([kind, 200, { output: { kind } }])
          expect([kind, (yield* test.ask(id, { action, resources: [other] })).effect]).toEqual([kind, "allow"])
          expect([kind, (yield* test.ask(id, { action, resources: [denied] })).effect]).toEqual([kind, "deny"])
        }
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "real tools under a client that answers every question once: what the policy denies is never asked, the model is told the administrator denied it, the turn goes on",
    () =>
      Effect.gen(function* () {
        // The terminal is on; the policy denies it, one file, pages and reading outside the project.
        const test = yield* boot({ permissions: [{ action: "shell", resource: "*", effect: "allow" }] }, undefined, [
          deny("edit", "denied.md"),
          deny("webfetch", "*"),
          deny("shell", "*"),
          deny("external_directory", "*"),
        ])
        const marker = path.join(test.dir, "terminal-ran")
        // A large tool result in the machine's data directory, which the product reads without the «outside the
        // project» question (B2.6a2); the case removes it.
        const result = path.join(Global.Path.data, "tool-output", `b26c-${crypto.randomUUID()}.txt`)
        yield* Effect.addFinalizer(() => Effect.promise(() => fs.rm(result, { force: true })))
        yield* Effect.promise(() =>
          fs.mkdir(path.dirname(result), { recursive: true }).then(() => Bun.write(result, "x\n")),
        )
        const id = yield* test.create("policy tools")
        // `run --dangerously-skip-permissions` answers `once` to every question of its session
        // (`cli/src/run/noninteractive.ts`, `replyPermission`).
        const answered: string[] = []
        yield* test.open(id).pipe(
          Effect.flatMap((items) =>
            Effect.forEach(items, (item) =>
              test.reply(id, item.id, "once").pipe(Effect.tap(() => Effect.sync(() => answered.push(item.action)))),
            ),
          ),
          Effect.andThen(Effect.sleep("50 millis")),
          Effect.forever,
          Effect.forkScoped,
        )
        yield* test.prompt(
          id,
          script(
            { tool: "write", input: { path: "allowed.md", content: "allowed" } },
            { tool: "write", input: { path: "denied.md", content: "denied" } },
            { tool: "webfetch", input: { url: "https://denied.example/page" } },
            { tool: "shell", input: { command: `touch ${marker}` } },
            { tool: "read", input: { path: result } },
            { text: "end" },
          ),
        )
        expect(answered).toEqual(["edit"])
        const said = [
          policyDeniedText({ action: "edit", kind: "write" }),
          policyDeniedText({ action: "webfetch", kind: "web" }),
          policyDeniedText({ action: "shell", kind: "terminal" }),
          policyDeniedText({ action: "external_directory", kind: "read" }),
        ]
        expect(
          (yield* test.tools(id)).map((part) =>
            part.state.status === "error" ? part.state.error.message : part.state.status,
          ),
        ).toEqual(["completed", ...said])
        expect(told((yield* test.requests(id)).at(-1))).toEqual(said)
        expect(
          (yield* test.tools(id)).map((part) =>
            part.state.status === "error"
              ? [part.state.metadata?.permissionDenied, part.state.metadata?.permissionRefusal]
              : [],
          ),
        ).toEqual([[], ...Array(4).fill([true, "policy"])])
        for (const [name, exists] of [
          ["allowed.md", true],
          ["denied.md", false],
          ["terminal-ran", false],
        ] as const)
          expect([name, yield* Effect.promise(() => Bun.file(path.join(test.dir, name)).exists())]).toEqual([
            name,
            exists,
          ])
        const answers = (yield* test.sessions.messages({ sessionID: id })).filter((item) => item.type === "assistant")
        expect(answers.map((item) => (item.type === "assistant" ? [item.finish, item.error] : []))).toEqual([
          ["stop", undefined],
          ...Array(5).fill(["tool-calls", undefined]),
        ])
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )

  it.live(
    "«Свои навыки: выключены» (В-76) is the policy's `skill.use`: the user's own skills go, the bundled ones stay",
    () =>
      Effect.gen(function* () {
        // The verified bundled catalog of B2.4 and an own skill of the user, listed in the config's `skills`.
        const outside = (yield* tmpdirScoped("loginom-permissions-skills-")).path
        const resources = path.join(outside, "resources")
        yield* environment("LOGINOM_AI_AGENT_RESOURCES", resources)
        const bundled = ["loginom-automation", "package-docs", "loginom-dashboard", "package-linter"]
        yield* Effect.promise(async () => {
          for (const [directory, name] of [
            ...bundled.map((name) => [path.join(resources, "skills", name), name]),
            [path.join(outside, "own", "own-notes"), "own-notes"],
          ])
            await fs
              .mkdir(directory, { recursive: true })
              .then(() =>
                Bun.write(
                  path.join(directory, "SKILL.md"),
                  `---\nname: ${name}\ndescription: ${name}.\n---\n\n${name}\n`,
                ),
              )
          await Bun.write(
            path.join(resources, "resource-manifest.json"),
            JSON.stringify({ protocol: 1, files: await resourceInventory(resources) }),
          )
        })
        const listed: Record<string, string[]> = {}
        for (const [name, policies] of [
          ["policy", [{ action: "skill.use", resource: "*", effect: "deny" }]],
          ["none", undefined],
        ] as const) {
          const test = yield* boot({ skills: [path.join(outside, "own")] }, undefined, policies)
          listed[name] = (
            (yield* test.call(`/api/skill?location[directory]=${encodeURIComponent(test.dir)}`)).body.data as {
              id: string
            }[]
          )
            .map((skill) => skill.id)
            .toSorted()
        }
        // OpenCode's own `opencode`, `report` and `browser` skills go with the user's: `*` is every skill ID.
        expect(listed.none).toContain("own-notes")
        expect(listed.policy).not.toContain("own-notes")
        for (const name of bundled)
          expect([name, listed.none.includes(name), listed.policy.includes(name)]).toEqual([name, true, true])
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )
})

describe("permission.evaluate contract (B2.6a)", () => {
  // A probe plugin without the product's rules: the effects the product relies on beyond B2.5a's `ask` → `allow`.
  it.live(
    "a hook turns `allow` into a question, and `deny` with a message fails the call with it",
    () =>
      Effect.gen(function* () {
        const failures: string[] = []
        const test = yield* boot({}, (ctx) =>
          Effect.gen(function* () {
            yield* ctx.permission.hook("evaluate", (event) =>
              Effect.sync(() => {
                if (event.resources.includes("to-ask")) event.effect = "ask"
                if (event.resources.includes("to-deny")) {
                  event.effect = "deny"
                  event.message = "probe says no"
                }
              }),
            )
            yield* ctx.tool.transform((editor) =>
              editor.add({
                name: "probe",
                description: "Ask a permission",
                input: Schema.Struct({ resource: Schema.String }),
                output: Schema.String,
                options: { codemode: false },
                execute: (input, call) =>
                  ctx.permission
                    .assert({
                      sessionID: call.sessionID,
                      action: "contract_probe",
                      resources: [input.resource],
                      source: { type: "tool", messageID: call.messageID, id: call.id },
                    })
                    .pipe(
                      Effect.catch((error) => Effect.sync(() => failures.push(String(error.message)))),
                      Effect.as({ output: "done", content: "done" }),
                    ),
              }),
            )
          }),
        )
        const id = yield* test.create("contract")
        yield* test.sessions.setPermissions({
          sessionID: id,
          permissions: [{ action: "*", resource: "*", effect: "allow" }],
        })
        expect((yield* test.ask(id, { action: "contract_probe", resources: ["to-ask"] })).effect).toBe("ask")
        expect((yield* test.ask(id, { action: "contract_probe", resources: ["plain"] })).effect).toBe("allow")
        yield* test.prompt(id, script({ tool: "probe", input: { resource: "to-deny" } }, { text: "end" }))
        expect(failures).toEqual(["probe says no"])
      }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, undefined)),
    timeout,
  )
})

// Sets an environment variable for the rest of the case; the product plugin reads these when the Location activates.
function environment(name: string, value: string) {
  return Effect.acquireRelease(
    Effect.sync(() => {
      const previous = process.env[name]
      process.env[name] = value
      return previous
    }),
    (previous) =>
      Effect.sync(() => {
        if (previous === undefined) delete process.env[name]
        else process.env[name] = previous
      }),
  )
}

function respond(request: LLMRequest) {
  const user = request.messages.findLastIndex((message) => message.role === "user" && text(message).includes("SCRIPT<"))
  if (user < 0 || request.tools.length === 0) return TestLLM.text("ok", "text_ok")
  const body = text(request.messages[user])
  const steps: Step[] = JSON.parse(body.slice(body.indexOf("SCRIPT<") + 7, body.lastIndexOf(">SCRIPT")))
  const step = steps[request.messages.slice(user + 1).filter((message) => message.role === "assistant").length]
  if (!step) return TestLLM.text("done", "text_done")
  if ("text" in step) return TestLLM.text(step.text, `text_${crypto.randomUUID()}`)
  // `@listed` stands for the first file a loaded skill listed to the model.
  const listed = JSON.stringify(request.messages).match(/<file>(.+?)<\/file>/)?.[1]
  const input = JSON.parse(JSON.stringify(step.input ?? {}).replaceAll('"@listed"', JSON.stringify(listed ?? "")))
  return TestLLM.toolCall(`call_${crypto.randomUUID()}`, step.tool, input)
}

// The failed calls' results, as the model read them in a request (`toSessionError`).
function told(request: LLMRequest | undefined) {
  return (request?.messages ?? [])
    .flatMap((message) => (message.role === "tool" ? message.content : []))
    .flatMap((part) =>
      part.type === "tool-result" && part.result.type === "error" ? [failure(part.result.value).error.message] : [],
    )
}

const failure = Schema.decodeUnknownSync(Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }))

function text(message: LLMRequest["messages"][number]) {
  return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")
}

function header(request: LLMRequest) {
  return request.headers?.["x-opencode-session-id"]
}

function names(request: LLMRequest | undefined) {
  return (request?.tools ?? []).map((tool) => tool.name)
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

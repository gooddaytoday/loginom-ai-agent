import { expect, test } from "bun:test"
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { Location } from "@opencode/schema/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { WorkspaceID } from "@opencode/schema/workspace-id"
import { Global } from "@opencode/util/global"
import { Context, Effect, Layer } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { savedPackageSchema } from "../../loginom-host/src/package-schema"
import { LanguageModel, LLMClient } from "../../ai/src/effect"
import { OpenAIChat } from "../../ai/src/protocols/openai-chat"
import { TestLLM } from "../../ai/src/testing"
import { llmClient } from "../../core/src/effect/app-node-platform"
import { LocationServiceMap } from "../../core/src/location-service-map"
import { Plugin } from "../../core/src/plugin"
import { Rpc } from "../../core/src/rpc"
import { KV } from "../../core/src/kv"
import { PluginHost } from "../../core/src/plugin/host"
import { Session } from "../../core/src/session"
import { SessionRunnerModel } from "../../core/src/session/runner/model"
import { createEmbeddedRoutes } from "../src/routes"
import { scriptedHost } from "./fixture/loginom-dock-host"
import { pluginsLoaded } from "./fixture/routes"
import { ServiceHost } from "../../loginom-agent/src/host"
import { rememberSavedPackage } from "../../loginom-agent/src/package-schema"
import { savedPackageWithNodes } from "../../loginom-host/test/fixture/text-import-package"

const fixture = join(import.meta.dir, "../../../evals/tasks/filter-active-rows/reference.lgp")

test("package RPCs confine window, path and saved snapshots to the full Location", async () => {
  const root = await mkdtemp(join(tmpdir(), "loginom-schema-rpc-"))
  try {
    const project = join(root, "project")
    const other = join(root, "other")
    await Promise.all([mkdir(project), mkdir(other), mkdir(join(root, "config"))])
    const path = join(other, "attached.lgp")
    await copyFile(fixture, path)
    const host = scriptedHost()
    const requests: unknown[] = []
    const state = {
      open: true, path: "/user/result.lgp", modified: false, modifiedDetectedAt: null, lastSave: null, staleForSeconds: null,
      copy: { document_id: "doc", workflow_id: "workflow", workflow_ids: ["workflow"], path: "/user/result.lgp", lastSave: false },
    }
    let schemaReply: unknown
    const storedRequests: unknown[] = []
    const stored = await savedPackageSchema("Archive.lgp", await readFile(fixture))
    let generation = 1
    const seen = {
      source: "window",
      observed_at: "2026-11-27T00:00:00.000Z",
      scope: "active_workflow",
      complete: false,
      limitations: ["active_workflow_only", "no_submodels", "no_node_settings"],
      generation: 2,
      package: { name: "Draft" },
      workflow: {
        document_id: "doc",
        workflow_id: "workflow",
        navigation_path: [],
        nodes: [],
        links: [
          {
            source: {
              node_guid: "88fa4542-2b78-4dfb-858b-6372f0b0446a",
              port_guid: "58f7e6c3-511e-39d7-8853-036e0a1a7612",
            },
            target: {
              node_guid: "c34cbf70-4971-4537-8607-d3e5e422556a",
              port_guid: "9dc72a3f-56bf-3bfc-84ec-f979daf4da6b",
            },
            last_execution_row_count: 0,
            last_execution_started_at: Date.UTC(2026, 10, 27, 14, 5),
          },
        ],
      },
    }
    const run = Effect.gen(function* () {
      yield* Effect.acquireRelease(
        Effect.promise(() =>
          ServiceHost.start({
            data: root,
            connect: async () => ({
              ...(await host.connect()),
              request: async (method, input) => {
                if (method === "connection.settings.turn") return true
                if (method === "connection.status") return { generation, state: "ready", url: "https://loginom.test" }
                if (method === "packages.schema") {
                  storedRequests.push(input)
                  if (storedRequests.length === 1) throw Error("LOGINOM_SESSION_LIMIT")
                  if (storedRequests.length === 3) generation++
                  return stored
                }
                requests.push({ method, input })
                if (method === "package.state") return state
                expect(method).toBe("package.schema")

                return schemaReply === undefined ? seen : schemaReply
              },
            }),
          }),
        ),
        () => Effect.promise(() => ServiceHost.close()),
      )
      const llm = yield* TestLLM.Test.pipe(
        Effect.provide(
          TestLLM.testLayer({
            fallback: TestLLM.text("Fixture reply", "reply"),
          }),
        ),
      )
      const model = SessionRunnerModel.resolved(
        LanguageModel.make({ id: "schema-fixture", provider: "test", route: OpenAIChat.route }),
        {
          capabilities: { tools: false, input: ["text"], output: ["text"] },
          cost: [],
          limit: { context: 32_000, output: 2_000 },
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
            llmClient.replace(Layer.succeed(LLMClient.Service, llm)),
            SessionRunnerModel.node.replace(
              Layer.succeed(SessionRunnerModel.Service, { resolve: () => Effect.succeed(model) }),
            ),
            Global.node.replace(
              Global.layerWith({
                home: root,
                config: join(root, "config"),
                data: root,
                cache: join(root, "cache"),
                state: join(root, "state"),
                tmp: join(root, "tmp"),
                bin: join(root, "bin"),
                log: join(root, "log"),
                repos: join(root, "repos"),
              }),
            ),
          ],
        ).pipe(Layer.provide(HttpServer.layerServices)),
      )
      yield* pluginsLoaded(context, project)
      yield* pluginsLoaded(context, other)
      const sessions = Context.get(context, Session.Service)
      const session = yield* sessions.create({
        location: Location.Ref.make({ directory: AbsolutePath.make(project) }),
        model: model.ref,
      })
      const directory = AbsolutePath.make(project)
      const workspace = Location.Ref.make({ directory, workspaceID: WorkspaceID.create() })
      const otherWorkspace = Location.Ref.make({ directory, workspaceID: WorkspaceID.create() })
      const ownWorkspaceChat = yield* sessions.create({ location: workspace, model: model.ref })
      const otherWorkspaceChat = yield* sessions.create({ location: otherWorkspace, model: model.ref })
      yield* sessions.prompt({ sessionID: session.id, text: "Schema", files: [{ uri: pathToFileURL(path).href }] })
      yield* sessions.wait(session.id)
      expect((yield* llm.requests()).length).toBeGreaterThan(0)

      const handler = Context.get(context, HttpRouter.HttpRouter)
        .asHttpEffect()
        .pipe(HttpEffect.toWebHandlerWith(context))
      const call = (directory: string, rpc: string, input: object) =>
        Effect.promise(async () => {
          const response = await handler(
            new Request(
              `http://opencode.local/api/rpc/${rpc}?location[directory]=${encodeURIComponent(directory)}`,
              {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ input }),
              },
            ),
          )
          return { status: response.status, body: await response.json() }
        })
      const schema = "loginom.package/schema"
      const packageState = "loginom.package-state/snapshot"
      const own = { sessionID: session.id }
      const foreign = { sessionID: otherWorkspaceChat.id }
      const denied = { status: 400, body: { type: "invalid_session" } }
      expect(yield* call(other, schema, { ...own, source: "window" })).toMatchObject(denied)
      expect(yield* call(project, schema, foreign)).toMatchObject(denied)
      expect(yield* call(project, packageState, foreign)).toMatchObject(denied)
      expect(requests).toEqual([])

      const locations = Context.get(context, LocationServiceMap.Service)
      yield* Effect.gen(function* () {
        yield* Plugin.awaitActivation
        const rpc = yield* Rpc.Service
        const workspaceOwn = { sessionID: ownWorkspaceChat.id }

        for (const chat of [foreign, own]) {
          expect(yield* rpc.call("loginom.package", "schema", chat).pipe(Effect.flip)).toMatchObject({
            type: "invalid_session",
          })
          expect(yield* rpc.call("loginom.package-state", "snapshot", chat).pipe(Effect.flip)).toMatchObject({
            type: "invalid_session",
          })
        }
        expect(yield* rpc.call("loginom.package", "schema", workspaceOwn)).toEqual({ snapshot: seen })
        expect(yield* rpc.call("loginom.package-state", "snapshot", workspaceOwn)).toEqual(state)
      }).pipe(Effect.provide(locations.get(workspace)))

      expect(yield* call(project, schema, own)).toEqual({ status: 200, body: { output: { snapshot: seen } } })
      expect(yield* call(project, packageState, own)).toEqual({ status: 200, body: { output: state } })
      expect(requests).toEqual([
        { method: "package.schema", input: { sessionID: ownWorkspaceChat.id } },
        { method: "package.state", input: { sessionID: ownWorkspaceChat.id } },
        { method: "package.schema", input: own },
        { method: "package.state", input: own },
      ])
      const count = requests.length
      expect(yield* call(project, schema, { ...own, source: "saved" })).toMatchObject({
        status: 200,
        body: {
          output: {
            snapshot: {
              source: "saved",
              scope: "package",
              complete: true,
              workflows: [
                {
                  nodes: expect.arrayContaining([
                    expect.objectContaining({ label: "Filter", position: { x: 480, y: 224 } }),
                    expect.objectContaining({
                      type: "TBGImportTextFile",
                      text_import: { file_or_url: "data/orders.csv", column_separator: "," },
                    }),
                  ]),
                },
              ],
            },
          },
        },
      })
      const permissions = (action?: "external_directory" | "read") =>
        sessions.setPermissions({
          sessionID: session.id,
          permissions: action ? [{ action, resource: "*", effect: "deny" }] : [],
        })
      const unavailable = { status: 200, body: { output: { snapshot: null } } }
      for (const action of ["external_directory", "read"] as const) {
        yield* permissions(action)
        expect(yield* call(project, schema, { ...own, source: "saved" })).toEqual(unavailable)
      }
      yield* permissions()
      expect(yield* call(project, schema, { ...own, source: "saved" })).toMatchObject({
        status: 200, body: { output: { snapshot: { source: "saved" } } },
      })
      const sensitive = join(project, "import-sources.lgp")
      yield* Effect.promise(async () => {
        await writeFile(
          sensitive,
          await savedPackageWithNodes(`
          <Item Name="Remote">
            <Component><Engine xsi:type="TBGImportTextFile"
              FileName="https://fixture-user:fixture-password@example.invalid/orders.csv?download=fixture-query#fixture-fragment"/>
            </Component>
          </Item>
          <Item Name="Local">
            <Component><Engine xsi:type="TBGImportTextFile" FileName="C:\\Data\\orders.csv"/></Component>
          </Item>
        `),
        )
      })
      const importSession = yield* sessions.create({
        location: Location.Ref.make({ directory: AbsolutePath.make(project) }),
        model: model.ref,
      })
      yield* sessions.prompt({
        sessionID: importSession.id,
        text: "Import schema",
        files: [{ uri: pathToFileURL(sensitive).href }],
      })
      yield* sessions.wait(importSession.id)
      const imported = yield* call(project, schema, { sessionID: importSession.id, source: "saved" })
      expect(imported).toMatchObject({
        status: 200,
        body: {
          output: {
            snapshot: {
              workflows: [
                {
                  nodes: [
                    { text_import: { file_or_url: "https://example.invalid/orders.csv" } },
                    { text_import: { file_or_url: "C:\\Data\\orders.csv" } },
                  ],
                },
              ],
            },
          },
        },
      })
      expect(JSON.stringify(imported.body)).not.toMatch(/fixture-user|fixture-password|fixture-query|fixture-fragment/)

      const original = yield* Effect.promise(() => readFile(path))
      const preparedPath = join(other, "prepared.lgp")
      yield* Effect.promise(() => copyFile(fixture, preparedPath))
      const storage = PluginHost.storage(Context.get(context, KV.Service), "loginom.product")
      const windowBinding = { source: "window" as const, generation: 1, document_id: "doc", workflow_id: "workflow" }
      yield* Effect.promise(() => rememberSavedPackage(
        { set: (key, value) => Effect.runPromise(storage.set(key, value)) },
        session.id,
        { canonicalPath: preparedPath, sourcePath: preparedPath, file: { data: original.toString("base64") } },
        windowBinding,
      ))
      for (const action of ["external_directory", "read"] as const) {
        yield* permissions(action)
        expect(yield* call(project, schema, { ...own, source: "saved" })).toEqual(unavailable)
      }
      yield* permissions()
      expect(yield* call(project, schema, { ...own, source: "saved" })).toMatchObject({
        status: 200, body: { output: { snapshot: { source: "saved" } } },
      })
      expect(requests).toHaveLength(count)
      schemaReply = null
      const preparedTarget = { document_id: windowBinding.document_id, workflow_id: windowBinding.workflow_id }
      expect(yield* call(project, schema, { ...own, target: preparedTarget })).toMatchObject({
        status: 200, body: { output: { snapshot: { source: "saved", target: preparedTarget } } },
      })
      expect(yield* call(project, schema, { ...own, target: { ...preparedTarget, workflow_id: "other" } })).toEqual(unavailable)
      yield* Effect.promise(() => writeFile(preparedPath, Buffer.concat([original, Buffer.of(0)])))
      expect(yield* call(project, schema, { ...own, target: preparedTarget })).toEqual(unavailable)
      expect(yield* call(project, schema, { ...own, source: "saved" })).toEqual(unavailable)
      yield* storage.remove("package-schema:" + session.id)
      yield* Effect.promise(() => writeFile(path, Buffer.concat([original, Buffer.of(0)])))
      expect(yield* call(project, schema, { ...own, source: "saved" })).toEqual({ status: 200, body: { output: { snapshot: null } } })
      expect(requests).toHaveLength(count + 3)
      schemaReply = { source: "save_required" }
      const target = { document_id: "doc", workflow_id: "historical-workflow" }
      expect(yield* call(project, schema, { ...own, target })).toEqual({
        status: 200, body: { output: { snapshot: null, reason: "saveRequired" } },
      })
      expect(requests.at(-1)).toEqual({ method: "package.schema", input: { ...own, target } })
      const selected = { path: "/user/Archive.lgp", generation: 1 }
      const readStored = (input: typeof selected) => call(project, "loginom.package/storedSchema", input)
      expect(yield* readStored({ ...selected, path: "/user/../Archive.lgp" })).toEqual(unavailable)
      expect(yield* readStored({ ...selected, generation: 2 })).toEqual(unavailable)
      expect(storedRequests).toEqual([])
      expect(yield* readStored(selected)).toMatchObject({
        status: 400, body: { _tag: "RpcError", type: "session_limit" },
      })
      expect(yield* readStored(selected)).toEqual({ status: 200, body: { output: { snapshot: stored } } })
      expect(yield* readStored(selected)).toEqual(unavailable)
      expect(storedRequests).toEqual([selected, selected, selected])
    })
    await Effect.runPromise(run.pipe(Effect.scoped))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 30_000)

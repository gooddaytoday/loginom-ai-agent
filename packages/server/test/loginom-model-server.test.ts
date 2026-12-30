import { expect } from "bun:test"
import { createHash } from "node:crypto"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { OpenCode } from "@opencode/client/promise"
import type { ConfigPolicy } from "@opencode/schema/config/policy"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { FSUtil } from "@opencode/util/fs-util"
import { Deferred, Effect, Fiber, Layer, PlatformError, Schedule } from "effect"
import { ModelServerRpc } from "../../loginom-host/src/model-server-rpc"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { serveRoutes } from "./fixture/routes"

const fixture = (ids: readonly string[], echo?: { key: string; id: string }) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const requests: { path: string; authorization: string | null }[] = []
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          const path = new URL(request.url).pathname
          const authorization = request.headers.get("authorization")
          requests.push({ path, authorization })
          if (path === "/redirect/models" || path === "/redirect/chat/completions")
            return Response.redirect(new URL(`/v1${path.slice("/redirect".length)}`, request.url), 307)
          if (path === "/v1/models") {
            const models = echo && authorization === `Bearer ${echo.key}` ? [...ids, echo.id] : ids
            return Response.json({ data: models.map((id) => ({ id })) })
          }
          if (path === "/v1/chat/completions") {
            const body = await request.json()
            const messages = JSON.stringify(body?.messages)
            if (body?.model !== ids[0] || !messages?.includes("Fixture only"))
              return new Response(null, { status: 400 })
            if (messages.includes("Fixture only: rejected")) {
              const key = request.headers.get("authorization")?.slice("Bearer ".length)
              const message = `Fixture rejected credential ${key}`
              if (messages.includes("(sse)"))
                return new Response(`data: ${JSON.stringify({ error: { message } })}\r\n\r\n`, {
                  headers: { "content-type": "text/event-stream" },
                })
              if (messages.includes("(sse-invalid)"))
                return new Response(
                  `data: ${JSON.stringify({ choices: /^\d+$/u.test(key ?? "") ? Number(key) : message, [key ?? "unknown"]: "fixture diagnostic" })}\r\n\r\n`,
                  { headers: { "content-type": "text/event-stream" } },
                )

              return messages.includes("(plain)")
                ? new Response(message, { status: 401 })
                : Response.json({ error: { message } }, { status: 401 })
            }
            const chunk = (delta: object, finish_reason: "stop" | null) =>
              `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 0, model: ids[0], choices: [{ index: 0, delta, finish_reason }] })}\n\n`
            return new Response(
              `${chunk({ role: "assistant", content: "Local fixture response" }, null)}${chunk({}, "stop")}data: [DONE]\n\n`,
              {
                headers: { "content-type": "text/event-stream" },
              },
            )
          }
          return new Response(null, { status: 404 })
        },
      })
      return { server, requests, address: new URL("/v1", server.url).href }
    }),
    ({ server }) => Effect.promise(() => server.stop(true)),
  )

for (const policy of [
  "none",
  "only test",
  "allow one address",
  "deny custom servers",
  "overlapping deny",
  "union of denies",
  "partially overlapping deny",
]) {
  it.live(`reports custom setup and discovery under policy: ${policy}`, () =>
    Effect.gen(function* () {
      const { path } = yield* tmpdirScoped("loginom-model-server-policy-")
      const model = yield* fixture(["alpha"])
      const hash = createHash("sha256").update(model.address).digest("hex")
      const prefix = "loginom-model-server-"
      const addressID = prefix + hash
      const rule = (resource: string, effect: ConfigPolicy.Info["effect"]): ConfigPolicy.Info => ({
        action: "integration.connect",
        resource,
        effect,
      })
      const firstGroup = prefix + hash[0]
      const hex = "0123456789abcdef"
      const denies = (start: string) => Array.from(hex, (char) => rule(start + char + "*", "deny"))
      const policies: ConfigPolicy.Info[] =
        policy === "none"
          ? []
          : [
              rule(policy === "deny custom servers" ? prefix + "*" : "*", "deny"),
              rule(policy === "allow one address" ? addressID : "test", "allow"),
            ]
      if (policy === "overlapping deny")
        policies.push(rule(firstGroup + "*", "allow"), rule(firstGroup + "?*", "deny"))
      if (policy === "union of denies") policies.splice(0, policies.length, ...denies(prefix))
      if (policy === "partially overlapping deny")
        policies.push(rule(firstGroup + "* *", "allow"), rule(firstGroup + hash[1] + "*", "deny"))
      const routes = yield* serveRoutes({
        database: { path: ":memory:" },
        config: { directory: path, project: false, content: JSON.stringify({ policies }) },
        fs: { filewatcher: false },
        models: { fetch: false },
      })
      yield* routes.pluginsLoaded(path)
      const client = OpenCode.make({
        baseUrl: "http://opencode.local",
        fetch: Object.assign(
          (input: RequestInfo | URL, init?: RequestInit) => routes.handler(new Request(input, init)),
          { preconnect: fetch.preconnect },
        ),
      })
      const rpc = client.rpc(ModelServerRpc)
      const options = { location: { directory: path } }
      const allowed = policy === "none" || policy === "allow one address"

      expect(yield* Effect.promise(() => rpc.discover({ address: model.address }, options))).toEqual(
        allowed ? { ok: true, value: ["alpha"] } : { ok: false, issue: "modelServerDenied" },
      )
      expect(model.requests).toHaveLength(allowed ? 1 : 0)
      expect(yield* Effect.promise(() => rpc.catalogAvailable({}, options))).toMatchObject({
        ok: true,
        connectAllowed: allowed || policy === "partially overlapping deny",
      })
    }),
  )
}

it.live(
  "discovers, reconnects and removes two model servers without exposing credentials or following redirects",
  () =>
    Effect.gen(function* () {
      const { path } = yield* tmpdirScoped("loginom-model-server-")
      const config = join(path, "loginom-ai-agent.jsonc")
      yield* Effect.promise(() =>
        Bun.write(
          config,
          '{\n  // Keep this comment\n  "shell": "bash",\n  "providers": { "existing": { "name": "Existing" } },\n}\n',
        ),
      )
      const fixtureKey = "fixture-secret-not-an-api-key"
      const echoedID = `model-${fixtureKey}-chat`
      const first = yield* fixture(["alpha", "beta", "model", "alpha", "{env:HOME}", "__proto__"], {
        key: fixtureKey,
        id: echoedID,
      })
      const second = yield* fixture(["alpha"])
      let failProfileWrite = false
      const filesystem = Layer.effect(
        FSUtil.Service,
        Effect.gen(function* () {
          const fs = yield* FSUtil.Service
          return FSUtil.Service.of({
            ...fs,
            rename: (source, target) =>
              failProfileWrite && target === config
                ? Effect.fail(
                    PlatformError.systemError({
                      _tag: "PermissionDenied",
                      module: "FileSystem",
                      method: "rename",
                      pathOrDescriptor: target,
                    }),
                  )
                : fs.rename(source, target),
          })
        }),
      ).pipe(Layer.provide(LayerNode.compile(FSUtil.node)))
      const routes = yield* serveRoutes(
        {
          database: { path: ":memory:" },
          config: { directory: path, project: false, claude: false },
          fs: { filewatcher: false },
          models: { fetch: false },
          fetch: (input, init) => {
            const request = new Request(input, init)
            if (![first.server.url.origin, second.server.url.origin].includes(new URL(request.url).origin))
              throw new Error("Tests must not call an external model")
            return fetch(request)
          },
        },
        [FSUtil.node.replace(filesystem)],
      )
      yield* routes.pluginsLoaded(path)
      const client = OpenCode.make({
        baseUrl: "http://opencode.local",
        fetch: Object.assign(
          (input: RequestInfo | URL, init?: RequestInit) => routes.handler(new Request(input, init)),
          { preconnect: fetch.preconnect },
        ),
      })
      const rpc = client.rpc(ModelServerRpc)
      const location = { directory: path }
      const options = { location }

      const legacyID = "loginom-model-server-01234567-0123-0123-0123-0123456789ab"
      const removedLegacy = yield* Effect.promise(() =>
        rpc.remove({ providerID: legacyID }, options).then(() => "accepted", () => "rejected"),
      )
      expect(removedLegacy).toBe("rejected")

      const invalid = yield* Effect.promise(() => rpc.discover({ address: "file:///tmp/models" }, options))
      expect(invalid).toEqual({ ok: false, issue: "modelServerAddressInvalid" })
      expect(first.requests).toEqual([])
      for (const address of [
        "http://169.254.1.1",
        "http://169.254.169.254",
        "http://[::ffff:a9fe:a9fe]",
        "http://[fe80::1]",
        "http://[fd00:ec2::254]",
        "http://100.100.100.200",
      ]) {
        const blocked = { ok: false, issue: "modelServerAddressBlocked" } as const
        expect(yield* Effect.promise(() => rpc.discover({ address }, options))).toEqual(blocked)
        expect(yield* Effect.promise(() => rpc.save({ address, models: ["alpha"] }, options))).toEqual(blocked)
      }
      const gone = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() })
      const silent = gone.url.href
      yield* Effect.promise(() => gone.stop(true))
      expect(yield* Effect.promise(() => rpc.discover({ address: silent }, options))).toEqual({
        ok: false,
        issue: "modelServerUnreachable",
      })
      const redirect = yield* Effect.promise(() =>
        rpc.discover({ address: new URL("/redirect", first.server.url).href, key: fixtureKey }, options),
      )
      expect(redirect).toEqual({ ok: false, issue: "modelServerDiscoveryFailed" })
      expect(first.requests.map((request) => request.path)).toEqual(["/redirect/models"])

      const add = (address: string, ids: readonly string[], key?: string, extraModels: readonly string[] = []) =>
        Effect.gen(function* () {
          const found = yield* Effect.promise(() => rpc.discover({ address: `${address}/`, key }, options))
          expect(found).toEqual({ ok: true, value: ids })
          if (!found.ok) throw new Error("Local model discovery failed")
          const saved = yield* Effect.promise(() =>
            rpc.save({ address, key, models: [...found.value, ...extraModels] }, options),
          )
          expect(JSON.stringify(saved)).not.toContain(fixtureKey)
          if (!saved.ok) throw new Error(`Local model server save failed: ${saved.issue}`)
          return saved.value.providerID
        })
      const firstID = yield* add(first.address, ["alpha", "beta", "model"], fixtureKey, [echoedID])
      const safeProfile = yield* Effect.promise(() => Bun.file(config).text())
      expect(safeProfile).toContain('"modelID": "alpha"')
      expect(safeProfile).not.toContain(fixtureKey)
      expect(
        yield* Effect.promise(() => rpc.save({ address: first.address, key: fixtureKey, models: [echoedID] }, options)),
      ).toEqual({ ok: false, issue: "modelServerNoModels" })
      expect(yield* Effect.promise(() => Bun.file(config).text())).toBe(safeProfile)

      const secondID = yield* add(second.address, ["alpha"])
      expect(firstID).not.toBe(secondID)
      expect(first.requests.at(-1)).toEqual({ path: "/v1/models", authorization: `Bearer ${fixtureKey}` })
      expect(second.requests.at(-1)).toEqual({ path: "/v1/models", authorization: null })

      const nextKey = 'fixture-replacement-"key"'
      const reconnected = yield* Effect.promise(() =>
        rpc.save({ address: `${first.address}/`, key: nextKey, models: ["alpha", "beta", "model"] }, options),
      )
      expect(reconnected).toEqual({ ok: true, value: { providerID: firstID } })
      const credentials = () =>
        Effect.promise(() => client.credential.list()).pipe(
          Effect.map((result) => result.filter((entry) => entry.integrationID === firstID)),
        )
      expect(yield* credentials()).toHaveLength(1)

      const text = yield* Effect.promise(() => Bun.file(config).text())
      expect(text).toContain("// Keep this comment")
      expect(text).not.toContain(fixtureKey)
      expect(text).not.toContain(nextKey)
      expect(text).toContain('"shell": "bash"')
      expect(text).toMatch(/"existing":\s*\{\s*"name": "Existing"\s*\}/u)
      for (const [id, address] of [
        [firstID, first.address],
        [secondID, second.address],
      ]) {
        expect(text).toContain(`"${id}": {`)
        expect(text).toContain(`"baseURL": "${address}"`)
        expect(text).toContain(`"name": "${new URL(address).host}/v1"`)
      }

      const catalog = yield* Effect.promise(() => client.model.list({ location })).pipe(
        Effect.map((result) => result.data.filter((model) => [firstID, secondID].includes(model.providerID))),
        Effect.repeat({ until: (models) => models.length === 4, times: 50, schedule: Schedule.spaced(40) }),
      )
      expect(catalog.map((model) => `${model.providerID}/${model.id}`).sort()).toEqual(
        [`${firstID}/alpha`, `${firstID}/beta`, `${firstID}/model`, `${secondID}/alpha`].sort(),
      )
      for (const [id, target, authorization] of [
        [firstID, first, `Bearer ${nextKey}`],
        [secondID, second, null],
      ] as const) {
        expect(
          yield* Effect.promise(() =>
            client.experimental.generate.text({ model: { providerID: id, id: "alpha" }, prompt: "Fixture only" }),
          ),
        ).toEqual({ text: "Local fixture response" })
        expect(target.requests.at(-1)).toEqual({ path: "/v1/chat/completions", authorization })
      }

      for (const format of ["json", "plain", "sse"]) {
        const rejected = yield* Effect.promise(() =>
          routes.fetch("http://opencode.local/api/experimental/generate/text", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              model: { providerID: firstID, id: "alpha" },
              prompt: `Fixture only: rejected (${format})`,
            }),
          }),
        )
        expect(rejected.status).toBe(502)
        const error = yield* Effect.promise(() => rejected.text())
        expect(error).toContain("Fixture rejected credential [redacted]")
        expect(error).not.toContain("fixture-replacement-")
      }

      const failedFrame = Effect.promise(async (signal) => {
        const options = { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) }
        const session = await client.session.create({ location, model: { providerID: firstID, id: "alpha" } }, options)
        const events = client.event.subscribe(options)[Symbol.asyncIterator]()
        try {
          await events.next()
          await client.session.prompt({ sessionID: session.id, text: "Fixture only: rejected (sse-invalid)" }, options)
          for (;;) {
            const event = await events.next()
            if (event.done) throw new Error("Missing session error")
            if (event.value.type === "session.step.failed" && event.value.data.sessionID === session.id)
              return event.value.data.error
          }
        } finally {
          await events.return?.()
        }
      })
      const failed = yield* failedFrame
      expect(failed).toMatchObject({
        type: "provider.invalid-output",
        response: { body: '{"choices":"Fixture rejected credential [redacted]","[redacted]":"fixture diagnostic"}' },
      })
      expect(JSON.stringify(failed)).not.toContain("fixture-replacement-")

      for (const [key, body] of [
        ["12345678", '{"[redacted]":"fixture diagnostic","choices":[redacted]}'],
        ["tool_calls", '{"choices":"Fixture rejected credential [redacted]","[redacted]":"fixture diagnostic"}'],
      ] as const) {
        expect(
          yield* Effect.promise(() => rpc.save({ address: first.address, key, models: ["alpha"] }, options)),
        ).toEqual({ ok: true, value: { providerID: firstID } })
        const failure = yield* failedFrame

        expect(failure).toMatchObject({ type: "provider.invalid-output", response: { body } })
        expect(JSON.stringify(failure)).not.toContain(key)
      }

      for (const key of ["a", "1"]) {
        expect(yield* Effect.promise(() => rpc.discover({ address: first.address, key }, options))).toEqual({
          ok: true,
          value: ["alpha", "beta", "model"],
        })
        expect(
          yield* Effect.promise(() =>
            rpc.save({ address: first.address, key, models: ["alpha", "beta", "model"] }, options),
          ),
        ).toEqual({ ok: true, value: { providerID: firstID } })
      }

      const redirectAddress = new URL("/redirect", first.server.url).href
      const savedRedirect = yield* Effect.promise(() =>
        rpc.save({ address: redirectAddress, models: ["alpha"] }, options),
      )
      if (!savedRedirect.ok) throw new Error(`Redirect fixture save failed: ${savedRedirect.issue}`)
      const redirectedModel = { providerID: savedRedirect.value.providerID, id: "alpha" }
      yield* Effect.promise(() => client.model.list({ location })).pipe(
        Effect.repeat({
          until: (models) => models.data.some((model) => model.providerID === redirectedModel.providerID),
          times: 50,
          schedule: Schedule.spaced(40),
        }),
      )
      const priorPaths = first.requests.map((entry) => entry.path)
      const generation = yield* Effect.tryPromise(() =>
        client.experimental.generate.text({ model: redirectedModel, prompt: "Fixture only" }),
      ).pipe(Effect.exit)
      expect(generation._tag).toBe("Failure")
      expect(first.requests.slice(priorPaths.length).map((entry) => entry.path)).toEqual(["/redirect/chat/completions"])

      const isGone = (id: string) =>
        Effect.promise(() => client.model.list({ location })).pipe(
          Effect.map((result) => !result.data.some((model) => model.providerID === id)),
          Effect.repeat({ until: (gone) => gone, times: 50, schedule: Schedule.spaced(40) }),
        )
      failProfileWrite = true
      expect(yield* Effect.promise(() => rpc.remove({ providerID: firstID }, options))).toEqual({
        ok: false,
        issue: "modelServerRemoveProfileFailed",
      })
      expect(yield* credentials()).toEqual([])
      expect(yield* Effect.promise(() => Bun.file(config).text())).toContain(firstID)
      failProfileWrite = false

      for (const providerID of [firstID, secondID]) {
        expect(yield* Effect.promise(() => rpc.remove({ providerID }, options))).toEqual({ ok: true, value: true })
        expect(yield* isGone(providerID)).toBe(true)
      }
      expect(yield* Effect.promise(() => rpc.remove({ providerID: firstID }, options))).toEqual({ ok: true, value: true })
      expect(yield* credentials()).toEqual([])
      const after = yield* Effect.promise(() => Bun.file(config).text())
      expect(after).not.toContain(firstID)
      expect(after).not.toContain(secondID)
      expect(after).toMatch(/"existing":\s*\{\s*"name": "Existing"\s*\}/u)
      expect(after).toContain("// Keep this comment")
    }),
  20_000,
)

for (const { field, patch } of [
  { field: "shell", patch: { shell: "zsh" } },
  { field: "permissions", patch: { permissions: [{ action: "edit", resource: "*", effect: "deny" }] } },
]) {
  it.live(
    `preserves a model server and ${field} written concurrently from different Locations`,
    () =>
      Effect.gen(function* () {
        const { path } = yield* tmpdirScoped("loginom-model-server-concurrent-")
        const modelDirectory = join(path, "model-location")
        const patchDirectory = join(path, "patch-location")
        yield* Effect.promise(() => Promise.all([mkdir(modelDirectory), mkdir(patchDirectory)]))
        const config = join(path, "loginom-ai-agent.jsonc")
        yield* Effect.promise(() => Bun.write(config, '{\n  // keep this comment\n  "shell": "bash"\n}\n'))
        const patchWrite = yield* Deferred.make<void>()
        const releasePatch = yield* Deferred.make<void>()
        const delayedFilesystem = Layer.effect(
          FSUtil.Service,
          Effect.gen(function* () {
            const fs = yield* FSUtil.Service
            return FSUtil.Service.of({
              ...fs,
              rename: (source, target) =>
                Effect.gen(function* () {
                  if (target === config && (yield* Deferred.succeed(patchWrite, undefined)))
                    yield* Deferred.await(releasePatch)
                  yield* fs.rename(source, target)
                }),
            })
          }),
        ).pipe(Layer.provide(LayerNode.compile(FSUtil.node)))
        const routes = yield* serveRoutes(
          {
            database: { path: ":memory:" },
            config: { directory: path, project: false, claude: false },
            fs: { filewatcher: false },
            models: { fetch: false },
          },
          [FSUtil.node.replace(delayedFilesystem)],
        )
        yield* routes.pluginsLoaded(modelDirectory)
        yield* routes.pluginsLoaded(patchDirectory)
        const client = OpenCode.make({
          baseUrl: "http://opencode.local",
          fetch: Object.assign(
            (input: RequestInfo | URL, init?: RequestInit) => routes.handler(new Request(input, init)),
            { preconnect: fetch.preconnect },
          ),
        })
        const endpoint = new URL("http://opencode.local/api/experimental/config")
        endpoint.searchParams.set("location[directory]", patchDirectory)
        const configPatch = yield* Effect.promise(() =>
          routes.fetch(endpoint, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(patch),
          }),
        ).pipe(Effect.forkScoped)
        yield* Deferred.await(patchWrite)
        const provider = yield* Effect.promise(() =>
          client
            .rpc(ModelServerRpc)
            .save(
              { address: "http://127.0.0.1:41234/v1", models: ["alpha"] },
              { location: { directory: modelDirectory } },
            ),
        ).pipe(Effect.forkScoped({ startImmediately: true }))

        const finishedWhileBlocked = yield* Fiber.await(provider).pipe(Effect.timeoutOption("1 second"))
        yield* Deferred.succeed(releasePatch, undefined)
        const saved = yield* Fiber.join(provider)
        expect((yield* Fiber.join(configPatch)).status).toBe(204)
        if (!saved.ok) throw new Error(`Concurrent model server save failed: ${saved.issue}`)
        const entries = yield* Effect.promise(() => client.config.get({ location: { directory: path } }))
        const persisted = entries.find((entry) => entry.type === "document" && entry.profile)
        expect(persisted).toMatchObject({
          info: {
            ...patch,
            providers: { [saved.value.providerID]: { settings: { baseURL: "http://127.0.0.1:41234/v1" } } },
          },
        })
        expect(finishedWhileBlocked._tag).toBe("None")
        const text = yield* Effect.promise(() => Bun.file(config).text())
        expect(text).toContain("// keep this comment")
      }),
    20_000,
  )
}

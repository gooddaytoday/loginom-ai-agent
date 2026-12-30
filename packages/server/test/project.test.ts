import { expect, spyOn } from "bun:test"
import { ClientError, OpenCode } from "@opencode/client/promise"
import { Session } from "@opencode/schema/session"
import assert from "node:assert/strict"
import { mkdir, readFile, realpath, rmdir, stat, symlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import { tmpdir } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { failedSessionCreate } from "../../app/src/new-session/session-create-outcome"
import { forgetWorkspace } from "../../app/src/runtime/plugin/forget-workspace"
import { allocateManagedFolder } from "../../gui-plugins/src/loginom-gui/folders"
import { managedFolders } from "../../gui-plugins/src/loginom-gui/folders-main"
import { serveRoutes } from "./fixture/routes"

it.live("keeps registered hidden workspaces out of the public project list", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("project-visibility-")))
    const named = path.join(tmp.path, "named")
    const loose = path.join(tmp.path, "conversation")
    yield* Effect.promise(() => Promise.all([mkdir(named), mkdir(loose)]))
    const server = yield* serveRoutes({
      database: { path: ":memory:" },
      config: { directory: path.join(tmp.path, "config") },
      fs: { filewatcher: false },
      models: { fetch: false },
    })
    const stable = new URL("/api/project", "http://opencode.local")
    const url = new URL("/api/experimental/project", stable)
    const request = (payload: { directory: string; name?: string; experimental?: { hidden: boolean } }) =>
      Effect.promise(() =>
        server.fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }),
      )
    const project = yield* request({ directory: named, name: "Отчёт: Q1/Q2" })
    expect(project.status).toBe(200)
    const namedInfo = yield* Effect.promise(() => project.json())
    expect(namedInfo).toMatchObject({ name: "Отчёт: Q1/Q2", canonical: named })
    const hidden = yield* request({ directory: loose, experimental: { hidden: true } })
    expect(hidden.status).toBe(200)
    const hiddenInfo = yield* Effect.promise(() => hidden.json())
    expect(hiddenInfo).toMatchObject({ experimental: { hidden: true }, canonical: loose })
    expect(hiddenInfo).not.toHaveProperty("hidden")
    const location = new URL("/api/location", url)
    location.searchParams.set("location[directory]", loose)
    expect((yield* Effect.promise(() => server.fetch(location))).status).toBe(200)
    stable.searchParams.set("includeHidden", "true")
    const list = yield* Effect.promise(() => server.fetch(stable).then((response) => response.json()))
    expect(list).toContainEqual(expect.objectContaining({ canonical: named }))
    expect(list).not.toContainEqual(expect.objectContaining({ canonical: loose }))
    expect((yield* request({ directory: path.join(tmp.path, "missing"), experimental: { hidden: true } })).status).toBe(
      400,
    )
    expect((yield* Effect.promise(() => server.fetch(stable, { method: "POST" }))).status).not.toBe(200)
    const expanded = yield* Effect.promise(() => server.fetch(url).then((response) => response.json()))
    expect(expanded).toContainEqual(expect.objectContaining({ canonical: loose, experimental: { hidden: true } }))

    const forget = new URL(`${url.pathname}/${hiddenInfo.id}`, url)
    expect((yield* Effect.promise(() => server.fetch(forget, { method: "DELETE" }))).status).toBe(204)
    const sameProject = expect.objectContaining({ id: hiddenInfo.id, experimental: { hidden: true } })
    expect(yield* Effect.promise(() => server.fetch(url).then((response) => response.json()))).toContainEqual(sameProject)
    yield* Effect.promise(() => rmdir(loose))
    expect((yield* Effect.promise(() => server.fetch(forget, { method: "DELETE" }))).status).toBe(204)
    expect(yield* Effect.promise(() => server.fetch(url).then((response) => response.json()))).not.toContainEqual(sameProject)

    const cancel = new URL(`${url.pathname}/${namedInfo.id}?includeVisible=true`, url)
    expect((yield* Effect.promise(() => server.fetch(cancel, { method: "DELETE" }))).status).toBe(204)
    expect(yield* Effect.promise(() => server.fetch(stable).then((response) => response.json()))).toContainEqual(
      expect.objectContaining({ id: namedInfo.id }),
    )
    yield* Effect.promise(() => rmdir(named))
    expect((yield* Effect.promise(() => server.fetch(cancel, { method: "DELETE" }))).status).toBe(204)
    expect(yield* Effect.promise(() => server.fetch(stable).then((response) => response.json()))).not.toContainEqual(
      expect.objectContaining({ id: namedInfo.id }),
    )
  }),
)

it.live("recovers the persisted session by ID when its HTTP create response is lost", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("project-create-response-")))
    const directory = path.join(tmp.path, "conversation")
    yield* Effect.promise(() => mkdir(directory))
    const server = yield* serveRoutes({
      database: { path: ":memory:" },
      config: { directory: path.join(tmp.path, "config") },
      fs: { filewatcher: false },
      models: { fetch: false },
    })

    const client = OpenCode.make({
      baseUrl: "http://opencode.local",
      fetch: Object.assign(
        async (input: string | URL | Request, init?: RequestInit) => {
          const request = new Request(input, init)
          const response = await server.handler(request)
          if (request.method === "POST" && new URL(request.url).pathname === "/api/session") {
            expect(response.status).toBe(200)
            await response.body?.cancel()
            throw new Error("Connection lost after the handler committed")
          }
          return response
        },
        { preconnect: fetch.preconnect },
      ),
    })

    yield* Effect.promise(async () => {
      const project = await client.experimental.project.register({ directory, experimental: { hidden: true } })
      const id = Session.ID.create()
      const failure = await client.session.create({ id, location: { directory } }).then(
        () => undefined,
        (error) => {
          if (!(error instanceof ClientError)) throw error
          return error
        },
      )
      expect(failure).toBeInstanceOf(ClientError)
      expect(failure).toHaveProperty("reason", "Transport")

      const outcome = await failedSessionCreate(client.session, id, failure)
      expect(outcome).toMatchObject({ type: "created", session: { id, projectID: project.id, location: { directory } } })
      expect(await failedSessionCreate(client.session, Session.ID.create(), failure)).toEqual({ type: "unknown" })

      expect(await forgetWorkspace(client.experimental.project, directory, true)).toBe(false)
      expect(await client.experimental.project.list()).toContainEqual(expect.objectContaining({ id: project.id }))
      expect((await stat(directory)).isDirectory()).toBe(true)
    })
  }),
)

it.live("cancelled projects retain their directory until an interrupted HTTP rollback is confirmed", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("project-cancel-rollback-")))
    const documents = path.join(tmp.path, "documents")
    const redirect = path.join(tmp.path, "redirect")
    yield* Effect.promise(() => mkdir(documents).then(() => symlink(documents, redirect, "junction")))
    const folders = managedFolders(redirect, path.join(tmp.path, "profile"))
    const server = yield* serveRoutes({
      database: { path: ":memory:" },
      config: { directory: path.join(tmp.path, "config") },
      fs: { filewatcher: false },
      models: { fetch: false },
    })

    yield* Effect.promise(async () => {
      for (const fault of ["dropped-request", "lost-response", "offline", "nonempty", "before-register", "dropped-register"] as const) {
        let deletes = 0
        let registrationDropped = false
        const client = OpenCode.make({
          baseUrl: "http://opencode.local",
          fetch: Object.assign(
            async (input: string | URL | Request, init?: RequestInit) => {
              const request = new Request(input, init)
              if (fault === "dropped-register" && request.method === "POST" && !registrationDropped) {
                registrationDropped = true
                throw new Error("Connection lost before registration")
              }
              if (request.method !== "DELETE") return server.handler(request)
              deletes++
              if (fault === "offline" || (fault === "dropped-request" && deletes === 1))
                throw new Error("Connection lost before rollback")
              const response = await server.handler(request)
              if (fault === "lost-response" && deletes === 1) {
                expect(response.status).toBe(204)
                throw new Error("Connection lost after rollback")
              }
              return response
            },
            { preconnect: fetch.preconnect },
          ),
        })
        const directory = await folders.project(fault)
        const canonical = await realpath(directory)
        const file = path.join(directory, "input.csv")

        if (fault === "nonempty") await writeFile(file, "total\n12\n")

        const allocation = allocateManagedFolder(
          Promise.resolve(directory),
          async (directory) => {
            if (fault !== "before-register") await client.experimental.project.register({ directory, name: fault })
            throw new DOMException("Project creation was cancelled", "AbortError")
          },
          (directory) => forgetWorkspace(client.experimental.project, directory, false),
        )

        if (fault === "dropped-register") await expect(allocation).rejects.toBeInstanceOf(ClientError)
        else await expect(allocation).rejects.toMatchObject({ name: "AbortError" })

        const listed = (await client.project.list()).some((project) => project.canonical === canonical)
        expect(listed).toBe(fault === "offline" || fault === "nonempty")
        if (listed) expect((await stat(directory)).isDirectory()).toBe(true)
        else await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" })
        if (fault === "nonempty") expect(await readFile(file, "utf8")).toBe("total\n12\n")
        expect(deletes).toBe(fault === "offline" || fault === "dropped-request" ? 2 : 1)
        if (fault === "before-register" || fault === "dropped-register")
          expect(await folders.project(fault)).toBe(directory)
      }
    })
  }),
)

it.live("a delayed rollback cannot remove a new project with the same ID and directory", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("project-stale-rollback-")))
    const directory = path.join(tmp.path, "reports")
    const server = yield* serveRoutes({
      database: { path: ":memory:" },
      config: { directory: path.join(tmp.path, "config") },
      fs: { filewatcher: false },
      models: { fetch: false },
    })

    yield* Effect.promise(async () => {
      let delayed: string | undefined
      const client = OpenCode.make({
        baseUrl: "http://opencode.local",
        fetch: Object.assign(
          async (input: string | URL | Request, init?: RequestInit) => {
            const request = new Request(input, init)
            if (request.method === "DELETE" && !delayed) {
              delayed = request.url
              throw new Error("The first request is still in transit")
            }
            return server.handler(request)
          },
          { preconnect: fetch.preconnect },
        ),
      })
      await mkdir(directory)
      const original = await client.experimental.project.register({ directory, name: "Reports" })
      expect(await forgetWorkspace(client.experimental.project, directory, false)).toBe(true)
      await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" })
      assert(delayed)

      await mkdir(directory)
      const clock = spyOn(Date, "now").mockReturnValue(original.time.created)
      const replacement = await client.experimental.project
        .register({ directory, name: "Reports" })
        .finally(() => clock.mockRestore())

      expect(replacement.id).toBe(original.id)
      const stale = await server.fetch(delayed, { method: "DELETE" })
      expect(stale.status).toBe(204)
      expect(await client.project.list()).toContainEqual(replacement)
      expect((await stat(directory)).isDirectory()).toBe(true)
      expect(replacement.time.created).toBeGreaterThan(original.time.created)
      const unguarded = new URL(delayed)
      unguarded.searchParams.delete("expectedCreatedAt")
      expect((await server.fetch(unguarded, { method: "DELETE" })).status).toBe(400)
      expect((await stat(directory)).isDirectory()).toBe(true)
    })
  }),
)

it.live("a session racing the cancellation either keeps its workspace or is not created", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("project-cancel-race-")))
    const folders = managedFolders(tmp.path, path.join(tmp.path, "profile"))
    const alias = path.join(tmp.path, "documents")
    yield* Effect.promise(() => symlink(tmp.path, alias, "junction"))
    const server = yield* serveRoutes({
      database: { path: ":memory:" },
      config: { directory: path.join(tmp.path, "config") },
      fs: { filewatcher: false },
      models: { fetch: false },
    })

    yield* Effect.promise(async () => {
      for (const timing of ["before", "after", "direct-link", "chained-link", "dot-dot-link"] as const) {
        if (timing === "dot-dot-link" && process.platform === "win32") continue
        const directory = await folders.project(timing)
        const linked = path.join(tmp.path, `alias-${timing}`)
        const leafLink = timing !== "before" && timing !== "after"
        if (timing === "dot-dot-link") {
          const nested = path.join(path.dirname(directory), "nested")
          await mkdir(nested)
          await mkdir(path.join(tmp.path, path.basename(directory)))
          await symlink(nested, path.join(tmp.path, "hop"), "dir")
          await symlink(`hop/../${path.basename(directory)}`, linked, "dir")
          expect(await realpath(linked)).toBe(directory)
        } else if (leafLink) {
          const target = timing === "chained-link" ? `${linked}-intermediate` : directory
          if (target !== directory) await symlink(directory, target, "junction")
          await symlink(process.platform === "win32" ? target : path.relative(tmp.path, target), linked, "junction")
        }
        const location = leafLink ? linked : path.join(alias, path.relative(tmp.path, directory))
        const id = Session.ID.create()
        const create = (workspace = location) =>
          server.fetch("http://opencode.local/api/session", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id, location: { directory: workspace } }),
          })
        let created: Response | undefined
        const client = OpenCode.make({
          baseUrl: "http://opencode.local",
          fetch: Object.assign(
            async (input: string | URL | Request, init?: RequestInit) => {
              const request = new Request(input, init)
              if (request.method !== "DELETE") return server.handler(request)
              if (timing === "before") created = await create()
              const result = await server.handler(request)
              if (timing !== "before") created = await create()
              return result
            },
            { preconnect: fetch.preconnect },
          ),
        })
        const workspace = await allocateManagedFolder(
          Promise.resolve(directory),
          async (directory) => {
            await client.experimental.project.register({ directory, name: timing })
          },
          (directory) => forgetWorkspace(client.experimental.project, directory, false),
        )
        await workspace.finish(false)

        const persisted = await server.fetch(`http://opencode.local/api/session/${id}`)
        if (timing === "before") {
          expect(created?.status).toBe(200)
          expect(persisted.status).toBe(200)
          expect((await stat(directory)).isDirectory()).toBe(true)
        } else {
          expect(created?.status).toBe(404)
          if (timing === "dot-dot-link")
            expect((await create(`${tmp.path}/hop/../${path.basename(directory)}`)).status).toBe(404)
          expect(persisted.status).toBe(404)
          await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" })
          await mkdir(directory)
          expect((await create()).status).toBe(200)
        }
      }
    })
  }),
)

it.live("session creation and import persist the physical directory checked against rollback", () =>
  Effect.gen(function* () {
    if (process.platform === "win32") return

    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("project-physical-location-")))
    const physical = path.join(tmp.path, "actual", "reports")
    const lexical = path.join(tmp.path, "reports")
    const nested = path.join(tmp.path, "actual", "nested")
    const alias = `${tmp.path}/hop/../reports`
    const server = yield* serveRoutes({
      database: { path: ":memory:" },
      config: { directory: path.join(tmp.path, "config") },
      fs: { filewatcher: false },
      models: { fetch: false },
    })

    yield* Effect.promise(async () => {
      await Promise.all([mkdir(physical, { recursive: true }), mkdir(nested, { recursive: true }), mkdir(lexical)])
      await symlink(nested, path.join(tmp.path, "hop"), "dir")
      expect(await realpath(alias)).toBe(physical)
      expect(path.normalize(alias)).toBe(lexical)

      const client = OpenCode.make({
        baseUrl: "http://opencode.local",
        fetch: Object.assign((input: string | URL | Request, init?: RequestInit) => server.handler(new Request(input, init)), {
          preconnect: fetch.preconnect,
        }),
      })
      const project = await client.experimental.project.register({ directory: physical, name: "Physical" })
      const removed = await client.experimental.project.register({ directory: lexical, name: "Lexical" })
      expect(await forgetWorkspace(client.experimental.project, lexical, false)).toBe(true)
      await expect(stat(lexical)).rejects.toMatchObject({ code: "ENOENT" })

      const template = await client.session.create({ location: { directory: physical } })
      const exported = await client.experimental.session.export({ sessionID: template.id })
      const location = { directory: alias }
      const created = await client.session.create({ location })
      const imported = await client.experimental.session.import({
        ...exported,
        info: { ...exported.info, id: Session.ID.create() },
        location,
      })

      for (const result of [created, imported]) {
        expect(await client.session.get({ sessionID: result.id })).toMatchObject({
          location: { directory: physical },
          projectID: project.id,
        })
      }
      const projects = await client.experimental.project.list()
      expect(projects).not.toContainEqual(expect.objectContaining({ id: removed.id }))
      await expect(stat(lexical)).rejects.toMatchObject({ code: "ENOENT" })
    })
  }),
)

it.live("project history pages by creation, unaffected by renames of older conversations", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("project-history-")))
    const directory = path.join(tmp.path, "project")
    yield* Effect.promise(() => mkdir(directory))
    const server = yield* serveRoutes({
      database: { path: ":memory:" },
      config: { directory: path.join(tmp.path, "config") },
      fs: { filewatcher: false },
      models: { fetch: false },
    })

    yield* Effect.promise(async () => {
      const client = OpenCode.make({
        baseUrl: "http://opencode.local",
        fetch: Object.assign((input: string | URL | Request, init?: RequestInit) => server.handler(new Request(input, init)), {
          preconnect: fetch.preconnect,
        }),
      })
      const project = await client.experimental.project.register({ directory })
      const ids: string[] = []

      for (let index = 1; index <= 8; index++) {
        await Bun.sleep(2)
        const session = await client.session.create({ title: `Report ${index}`, location: { directory } })
        ids.push(session.id)
      }

      await Bun.sleep(2)
      for (const sessionID of ids.slice(0, 6)) await client.session.update({ sessionID, title: "Renamed" })

      const recent = await client.session.list({ project: project.id, limit: 6 })
      expect(recent.data.map((session) => session.id)).not.toContain(ids[7])

      const first = await client.session.list({ project: project.id, limit: 6, "experimental.sortBy": "created" })
      expect(first.data.map((session) => session.id)).toEqual(ids.slice(2).reverse())
      assert(first.cursor.next)

      const next = await client.session.list({ cursor: first.cursor.next, limit: 6 })
      expect(next.data.map((session) => session.id)).toEqual(ids.slice(0, 2).reverse())
      assert(next.cursor.previous)

      const previous = await client.session.list({ cursor: next.cursor.previous, limit: 6 })
      expect(previous.data.map((session) => session.id)).toEqual(ids.slice(2).reverse())
    })
  }),
)

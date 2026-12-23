import { afterEach, expect, test } from "bun:test"
import { mkdtemp, readFile, readdir, rename, rm, rmdir, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { OpenCode, isInvalidRequestError, isSessionNotFoundError } from "@opencode/client/promise"
import { managedFolders } from "./folders-main"
import { createSidebarOperations } from "./sidebar-operations"

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function fixture(
  fetch: (...args: Parameters<typeof globalThis.fetch>) => Promise<Response>,
  move?: typeof rename,
) {
  const root = await mkdtemp(path.join(tmpdir(), "loginom-sidebar-actions-"))
  roots.push(root)
  const folders = managedFolders(root, root, undefined, move)
  const project = { directory: await folders.project("Аналитика"), title: "Аналитика" }
  const source = await folders.conversation("Отчёт")
  const session = OpenCode.make({
    baseUrl: "http://127.0.0.1:1",
    fetch: Object.assign(fetch, { preconnect: () => undefined }),
  }).session
  const deleted: string[] = []

  const newProjects: string[] = []
  const renamed: [string, string][] = []
  const filled: unknown[] = []
  const makeOperations = (localFolders = folders) =>
    createSidebarOperations({
      session,
      folders: localFolders,
      project: (id) => (id === "reports" ? project : undefined),
      hidden: (item) => item.projectID === "loose",
      busy: () => false,
      createProject: async (title) => {
        const directory = await folders.project(title)
        newProjects.push(directory)
        return { directory, title }
      },
      forgetNewProject: async (directory) => {
        await rmdir(directory)
        return true
      },
      renameProject: async (id, name) => void renamed.push([id, name]),
      fillProject: async (directory, content) => void filled.push([directory, content]),
      registerLoose: async () => {},
      forgetLoose: async () => true,
      async removeSessions(ids, callbacks) {
        for (const sessionID of ids) {
          await callbacks.beforeRemove?.(sessionID)
          await session.remove({ sessionID }).catch((cause: unknown) => {
            if (!isSessionNotFoundError(cause)) throw cause
          })
          callbacks.onRemoved(sessionID)
        }

        return true
      },
      sessionDeleted: (id) => deleted.push(id),
      projectDeleted: async (id) => {
        deleted.push(id)
      },
    })

  return { folders, project, source, deleted, renamed, filled, newProjects, makeOperations, root, operations: makeOperations() }
}

const target = { type: "move", id: "chat", target: { type: "project", id: "reports" } } as const

for (const rejected of [false, true]) {
  test(
    rejected
      ? "restores a conversation folder after the move endpoint rejects it"
      : "sends the move with its files already in the project",
    async () => {
      let source = ""
      let project = ""
      let request = ""
      let confirmed = false
      let readsAfterAccept = 0
      const {
        operations,
        folders,
        project: selected,
        source: allocated,
      } = await fixture(async (url, init) => {
        if (init?.method !== "POST")
          return Response.json({
            data: {
              id: "chat",
              title: "Отчёт",
              location: { directory: confirmed && ++readsAfterAccept > 1 ? project : source },
              projectID: confirmed && readsAfterAccept > 1 ? "reports" : "loose",
              time: {},
            },
          })

        request = String(url)
        expect(JSON.parse(String(init.body))).toMatchObject({ directory: project })
        expect(await readFile(path.join(project, "Отчёт", "table.csv"), "utf8")).toBe("id,total")
        expect(await readdir(source)).toEqual([])

        if (rejected)
          return Response.json({ _tag: "InvalidRequestError", message: "Location unavailable" }, { status: 400 })

        confirmed = true
        return new Response(null, { status: 204 })
      })
      source = allocated
      project = selected.directory
      await writeFile(path.join(source, "table.csv"), "id,total")
      expect(await operations.count("chat")).toBe(1)

      if (rejected) {
        const error = await operations.execute(target).catch((cause: unknown) => cause)
        expect(isInvalidRequestError(error)).toBe(true)
        expect(await readFile(path.join(source, "table.csv"), "utf8")).toBe("id,total")
        expect(await readdir(project)).toEqual([])
      } else {
        expect(await operations.execute(target)).toEqual({ type: "moved", project: selected, count: 1 })
        expect(await readFile(path.join(project, "Отчёт", "table.csv"), "utf8")).toBe("id,total")
        await expect(stat(source)).rejects.toMatchObject({ code: "ENOENT" })
        expect(readsAfterAccept).toBe(2)
      }

      expect(new URL(request).pathname).toBe("/api/session/chat/move")
      await expect(folders.countConversationFiles(project)).rejects.toThrow("Expected a managed conversation folder")
    },
  )
}

test("restores files moved before Windows reports a locked entry", async () => {
  let calls = 0
  const { operations, project, source } = await fixture(
    async () =>
      Response.json({
        data: { id: "chat", title: "Отчёт", location: { directory: source }, projectID: "loose", time: {} },
      }),
    async (from, to) => {
      if (++calls === 2) throw Object.assign(new Error("locked"), { code: "EPERM" })

      await rename(from, to)
    },
  )
  await writeFile(path.join(source, "a.csv"), "a")
  await writeFile(path.join(source, "b.csv"), "b")

  await expect(operations.execute(target)).rejects.toMatchObject({ issue: "actionFilesBusy" })
  expect(await readFile(path.join(source, "a.csv"), "utf8")).toBe("a")
  expect(await readFile(path.join(source, "b.csv"), "utf8")).toBe("b")
  expect(await readdir(project.directory)).toEqual([])
})

for (const busy of [false, true]) {
  test(
    busy
      ? "keeps every session and the project folder when a later page is busy"
      : "removes every project session, including archived sessions, before the folder",
    async () => {
      let directory = ""
      const inventory = new Map([
        ["root", { id: "root", projectID: "reports", time: {} }],
        ["archived", { id: "archived", projectID: "reports", time: { archived: 1, ...(busy ? { busy: 2 } : {}) } }],
      ])
      const { operations, project, deleted } = await fixture(async (url, init) => {
        const parsed = new URL(String(url))
        const id = parsed.pathname.split("/").at(-1) ?? ""
        if (id === "active") return Response.json({ data: {} })
        if (id === "session") {
          if (parsed.searchParams.has("parentID")) return Response.json({ data: [], cursor: {} })
          expect(parsed.searchParams.get("archived")).toBeNull()
          const page = [...inventory.values()].slice(
            parsed.searchParams.has("cursor") ? 1 : 0,
            parsed.searchParams.has("cursor") ? 2 : 1,
          )

          return Response.json({
            data: page.map((item) => ({ ...item, location: { directory } })),
            cursor: { next: inventory.size > 1 && !parsed.searchParams.has("cursor") ? "next" : null },
          })
        }

        if (init?.method === "DELETE") {
          expect(await readFile(path.join(directory, "report.txt"), "utf8")).toBe("report")
          inventory.delete(id)

          return new Response(null, { status: 204 })
        }

        return Response.json({ data: { ...inventory.get(id), location: { directory } } })
      })
      directory = project.directory
      await writeFile(path.join(directory, "report.txt"), "report")

      const result = operations.execute({ type: "deleteProject", id: "reports" })
      if (busy) {
        await expect(result).rejects.toMatchObject({ issue: "actionBusy" })
        expect([...inventory.keys()]).toEqual(["root", "archived"])
        expect(deleted).toEqual([])
        expect(await readFile(path.join(directory, "report.txt"), "utf8")).toBe("report")
      } else {
        await result
        expect([...inventory.keys()]).toEqual([])
        expect(deleted).toEqual(["root", "archived", "reports"])
        await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" })
      }
    },
  )
}

test("keeps all conversations and files if a grandchild belongs to another project", async () => {
  let directory = ""
  const deletes: string[] = []
  const records = [
    { id: "parent", projectID: "reports" },
    { id: "child", projectID: "reports", parentID: "parent" },
    { id: "grandchild", projectID: "other", parentID: "child", time: { archived: 1 } },
  ]
  const { operations, project, deleted } = await fixture(async (url, init) => {
    const request = new URL(String(url))
    if (init?.method === "DELETE") {
      deletes.push(request.pathname)
      return new Response(null, { status: 204 })
    }
    if (request.pathname.endsWith("/active")) return Response.json({ data: {} })
    const parent = request.searchParams.get("parentID")
    const projectID = request.searchParams.get("project")
    const result = records.filter((row) => (parent ? row.parentID === parent : row.projectID === projectID))
    return Response.json({ data: result.map((row) => ({ time: {}, location: { directory }, ...row })), cursor: {} })
  })
  directory = project.directory
  await writeFile(path.join(directory, "report.csv"), "keep")

  await expect(operations.execute({ type: "deleteProject", id: "reports" })).rejects.toMatchObject({
    issue: "actionCrossProject",
  })
  expect(deletes).toEqual([])
  expect(deleted).toEqual([])
  expect(await readFile(path.join(directory, "report.csv"), "utf8")).toBe("keep")
})

test.each([
  { grandchildProject: "other", files: false },
  { grandchildProject: "other", files: true },
  { grandchildProject: "loose", files: true },
])("deleting a busy conversation with a grandchild in $grandchildProject (delete files: $files)", async (scenario) => {
  let directory = ""
  const deletes: string[] = []
  const records = [
    { id: "parent", projectID: "loose", time: { busy: 2 } },
    { id: "child", projectID: "loose", parentID: "parent" },
    { id: "grandchild", projectID: scenario.grandchildProject, parentID: "child", time: { archived: 1 } },
  ]
  const { operations, source, deleted } = await fixture(async (url, init) => {
    const request = new URL(String(url))
    const id = request.pathname.split("/").at(-1)
    if (init?.method === "DELETE") {
      deletes.push(request.pathname)
      return new Response(null, { status: 204 })
    }
    if (id === "active") return Response.json({ data: {} })
    const sessionInfo = (row: (typeof records)[number]) => ({ time: {}, location: { directory }, ...row })
    if (id === "session") {
      const parent = request.searchParams.get("parentID")
      const archived = request.searchParams.get("archived")
      const result = records.filter(
        (row) => row.parentID === parent && (archived === null || (archived === "true") === !!row.time?.archived),
      )
      return Response.json({ data: result.map(sessionInfo), cursor: {} })
    }
    const record = records.find((row) => row.id === id)
    if (record) return Response.json({ data: sessionInfo(record) })
    throw new Error(`Unexpected request: ${request.pathname}`)
  })
  directory = source
  const file = path.join(source, "report.csv")
  await writeFile(file, "keep")

  const deleting = operations.execute({ type: "deleteConversation", id: "parent", files: scenario.files })
  if (scenario.grandchildProject !== "loose") {
    await expect(deleting).rejects.toMatchObject({ issue: "actionCrossProject" })
    expect(deletes).toEqual([])
    expect(deleted).toEqual([])
    expect(await readFile(file, "utf8")).toBe("keep")
  } else {
    await deleting
    expect(deletes).toEqual(["/api/session/parent"])
    expect(deleted).toEqual(["parent"])
    await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" })
  }
})

test("keeps staged files when a second panel deletes the destination before or after the move reply", async () => {
  const submitted = Promise.withResolvers<void>()
  const accepted = Promise.withResolvers<void>()
  const checking = Promise.withResolvers<void>()
  const arrived = Promise.withResolvers<void>()
  let source = ""
  let destination = ""
  let postAccepted = false
  let listed = 0
  const {
    operations,
    makeOperations,
    folders,
    project,
    source: loose,
  } = await fixture(async (url, init) => {
    const request = new URL(String(url))
    if (request.pathname.endsWith("/move")) {
      submitted.resolve()
      await accepted.promise
      postAccepted = true
      return new Response(null, { status: 204 })
    }

    if (request.pathname.endsWith("/session")) {
      ++listed
      return Response.json({ data: [], cursor: {} })
    }

    if (postAccepted) {
      checking.resolve()
      await arrived.promise
      return Response.json({
        data: { id: "chat", projectID: "reports", location: { directory: destination }, time: {} },
      })
    }

    return Response.json({
      data: { id: "chat", title: "Отчёт", projectID: "loose", location: { directory: source }, time: {} },
    })
  })
  source = loose
  destination = project.directory
  await writeFile(path.join(source, "data.csv"), "keep")
  const moving = operations.execute(target)
  const otherPanel = makeOperations()
  try {
    await submitted.promise
    await expect(otherPanel.execute({ type: "deleteProject", id: "reports" })).rejects.toMatchObject({
      issue: "actionBusy",
    })
    accepted.resolve()
    await checking.promise
    await expect(otherPanel.execute({ type: "deleteProject", id: "reports" })).rejects.toMatchObject({
      issue: "actionBusy",
    })
    expect(listed).toBe(0)
    expect(await readFile(path.join(destination, "Отчёт", "data.csv"), "utf8")).toBe("keep")
    expect(await folders.projectMovePending(destination)).toMatchObject({ sessionID: "chat", destination })
  } finally {
    accepted.resolve()
    arrived.resolve()
    await expect(moving).resolves.toMatchObject({ type: "moved" })
  }
  expect(await folders.projectMovePending(destination)).toBeNull()
})

test("refuses deletion and retry after a lost reply even with a new main-process folder service", async () => {
  let source = ""
  const {
    operations,
    makeOperations,
    project,
    source: loose,
    root,
  } = await fixture(async (_url, init) => {
    if (init?.method === "POST") throw new Error("reply lost")
    return Response.json({
      data: { id: "chat", title: "Отчёт", projectID: "loose", location: { directory: source }, time: {} },
    })
  })
  source = loose
  await writeFile(path.join(source, "data.csv"), "keep")

  await expect(operations.execute(target)).rejects.toMatchObject({ issue: "actionMoveUncertain" })
  const restarted = makeOperations(managedFolders(root, root))
  await expect(restarted.execute({ type: "deleteProject", id: "reports" })).rejects.toMatchObject({
    issue: "actionProjectMovePending",
  })
  await expect(restarted.execute(target)).rejects.toMatchObject({ issue: "actionProjectMovePending" })
  expect(await readFile(path.join(project.directory, "Отчёт", "data.csv"), "utf8")).toBe("keep")
})

test("a rejected move to a new project restores files and frees the project name", async () => {
  let source = ""
  const {
    operations,
    newProjects,
    source: loose,
  } = await fixture(async (_url, init) => {
    if (init?.method === "POST")
      return Response.json({ _tag: "InvalidRequestError", message: "Location unavailable" }, { status: 400 })
    return Response.json({
      data: { id: "chat", title: "Отчёт", projectID: "loose", location: { directory: source }, time: {} },
    })
  })
  source = loose
  await writeFile(path.join(source, "data.csv"), "keep")
  const action = { type: "move", id: "chat", target: { type: "new", name: "Новый" } } as const

  for (let attempt = 0; attempt < 2; attempt++) {
    await expect(operations.execute(action)).rejects.toMatchObject({ name: "InvalidRequestError" })
    expect(await readFile(path.join(source, "data.csv"), "utf8")).toBe("keep")
  }

  expect(newProjects).toHaveLength(2)
  expect(newProjects[0]).toBe(newProjects[1])
  await expect(stat(newProjects[0])).rejects.toMatchObject({ code: "ENOENT" })
})

test("checks the latest conversation before reserving a new project name", async () => {
  let source = ""
  let reads = 0
  const {
    operations,
    newProjects,
    source: loose,
  } = await fixture(async () =>
    Response.json({
      data: {
        id: "chat",
        projectID: "loose",
        location: { directory: source },
        time: ++reads === 1 ? {} : { busy: 1 },
      },
    }),
  )
  source = loose

  await expect(
    operations.execute({
      type: "move",
      id: "chat",
      target: { type: "new", name: "Новый" },
    }),
  ).rejects.toMatchObject({ issue: "actionBusy" })
  expect(newProjects).toEqual([])
})

test("rechecks a persisted move marker against the confirmed server location", async () => {
  let directory = ""
  let arrived = false
  let deleted = false
  const { operations, folders, project } = await fixture(async (url, init) => {
    const target = new URL(String(url))
    if (target.pathname.endsWith("/active")) return Response.json({ data: {} })
    const item = {
      id: "chat",
      projectID: "reports",
      time: {},
      location: { directory: arrived ? directory : "/before" },
    }
    if (target.pathname.endsWith("/session")) {
      const inInventory = !deleted && !target.searchParams.has("parentID")
      return Response.json({ data: inInventory ? [item] : [], cursor: {} })
    }
    if (init?.method === "DELETE") {
      deleted = true
      return new Response(null, { status: 204 })
    }
    return Response.json({ data: item })
  })
  directory = project.directory
  const files = path.join(directory, "data.csv")
  await writeFile(files, "keep")
  await folders.startProjectMove({ directory, move: { sessionID: "chat", destination: directory } })

  await expect(operations.execute({ type: "deleteProject", id: "reports" })).rejects.toMatchObject({
    issue: "actionProjectMovePending",
  })
  expect(await readFile(files, "utf8")).toBe("keep")

  arrived = true
  await operations.execute({ type: "deleteProject", id: "reports" })
  expect(deleted).toBe(true)
  await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" })
})

test("renames a project by its ID and leaves its folder alone", async () => {
  const setup = await fixture(async () => new Response(null, { status: 500 }))
  await setup.operations.execute({ type: "renameProject", id: "reports", title: "Выручка" })
  expect(setup.renamed).toEqual([["reports", "Выручка"]])
  await expect(stat(setup.project.directory)).resolves.toBeDefined()
})

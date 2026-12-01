import { afterEach, expect, test } from "bun:test"
import { mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { OpenCode, isInvalidRequestError } from "@opencode/client/promise"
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

  return {
    folders,
    project,
    source,
    deleted,
    operations: createSidebarOperations({
      session,
      folders,
      project: (id) => (id === "reports" ? project : undefined),
      hidden: (item) => item.projectID === "loose",
      busy: () => false,
      createProject: async () => project,
      registerLoose: async () => {},
      forgetLoose: async () => true,
      sessionDeleted: (id) => deleted.push(id),
      projectDeleted: async (id) => {
        deleted.push(id)
      },
    }),
  }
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
              location: { directory: source },
              projectID: "loose",
              time: {},
            },
          })

        request = String(url)
        expect(JSON.parse(String(init.body))).toMatchObject({ directory: project })
        expect(await readFile(path.join(project, "Отчёт", "table.csv"), "utf8")).toBe("id,total")
        expect(await readdir(source)).toEqual([])

        if (rejected)
          return Response.json({ _tag: "InvalidRequestError", message: "Location unavailable" }, { status: 400 })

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
        if (id === "session") {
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

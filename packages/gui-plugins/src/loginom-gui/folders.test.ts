import { afterEach, expect, test } from "bun:test"
import { mkdtemp, readdir, realpath, rm, rmdir, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { allocateManagedFolder, availableProjectName, conversationTitle, isManagedProject, safeName } from "./folders"
import { managedFolders } from "./folders-main"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

test("each draft is private and conversations have separate dated folders", async () => {
  const documents = await realpath(await mkdtemp(path.join(tmpdir(), "loginom-folders-")))
  roots.push(documents)
  const profile = path.join(documents, "profile")
  const api = managedFolders(documents, profile, () => new Date(2026, 10, 27))
  const draft = await api.draftDirectory("first-draft")
  const other = await api.draftDirectory("second-draft")
  expect(draft).not.toBe(other)
  expect(path.dirname(draft)).toBe(path.join(profile, "drafts"))
  expect(await readdir(draft)).toEqual([])

  const title = conversationTitle("  Анализ продаж  \nИз файла", "Новый разговор")
  const [first, second] = await Promise.all([api.conversation(title), api.conversation(title)])
  expect(first).not.toBe(second)
  expect([first, second]).toContain(path.join(documents, "Loginom AI Agent", "Без проекта", "2026-11-27 Анализ продаж"))

  for (const directory of [first, second]) {
    expect(path.dirname(directory)).toBe(path.join(documents, "Loginom AI Agent", "Без проекта"))
    expect((await stat(directory)).isDirectory()).toBe(true)
  }

  const project = await api.project("Отчёты")
  expect(project).toBe(path.join(documents, "Loginom AI Agent", "Проекты", "Отчёты"))
  expect((await stat(project)).isDirectory()).toBe(true)
})

test("repeated long conversation titles fit the date and a multi-digit suffix", async () => {
  const documents = await realpath(await mkdtemp(path.join(tmpdir(), "loginom-folders-")))
  roots.push(documents)
  const api = managedFolders(documents, path.join(documents, "profile"), () => new Date(2026, 10, 27))
  const title = "😀".repeat(60)
  const directories = await Promise.all(Array.from({ length: 12 }, () => api.conversation(title)))
  const names = await readdir(path.join(documents, "Loginom AI Agent", "Без проекта"))
  expect(new Set(directories).size).toBe(12)
  expect(names).toHaveLength(12)
  expect(names).toContain(`2026-11-27 ${"😀".repeat(59)} (10)`)

  for (const name of names) {
    expect(name).toMatch(/^2026-11-27 😀+( \(\d+\))?$/u)
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(255)
  }
})

test("path characters in titles cannot escape the managed directories", async () => {
  const documents = await realpath(await mkdtemp(path.join(tmpdir(), "loginom-folders-")))
  roots.push(documents)
  const api = managedFolders(documents, path.join(documents, "profile"))
  const parent = path.join(documents, "Loginom AI Agent", "Проекты")
  expect(path.dirname(await api.project("../..\\elsewhere"))).toBe(parent)
  expect(path.basename(await api.project("CON.txt"))).toBe("_CON.txt")
  await expect(api.draftDirectory("../outside")).rejects.toThrow()
})

test("an unavailable Documents directory falls back to the profile", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "loginom-folders-")))
  roots.push(root)
  const documents = path.join(root, "Documents")
  await writeFile(documents, "")
  const profile = path.join(root, "profile")
  const api = managedFolders(documents, profile, () => new Date(2026, 10, 27))
  const directory = await api.conversation("Сводка")
  const parent = path.join(profile, "Loginom AI Agent", "Без проекта")
  expect(path.dirname(directory)).toBe(parent)
  expect(await readdir(parent)).toEqual(["2026-11-27 Сводка"])
})

test("project display names preserve punctuation and distinguish duplicates", () => {
  const requested = "Отчёт: Q1/Q2"
  expect(availableProjectName(requested, ["Отчёт- Q1-Q2"])).toBe(requested)
  expect(availableProjectName(requested, [requested])).toBe("Отчёт: Q1/Q2 (2)")
  expect(availableProjectName(requested, [requested, "ОТЧЁТ: Q1/Q2 (2)"])).toBe("Отчёт: Q1/Q2 (3)")
})

test("only private draft locations are eligible for cleanup on tab close", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "loginom-drafts-")))
  roots.push(root)

  const api = managedFolders(path.join(root, "Documents"), path.join(root, "profile"))
  const draft = await api.draftDirectory("unused")
  const project = await api.project("Project")
  expect(await api.isDraftDirectory(draft)).toBe(true)
  expect(await api.isDraftDirectory(project)).toBe(false)
})

test("a draft registration that completes after Ctrl+N times out is rolled back", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "loginom-drafts-")))
  roots.push(root)
  const folders = managedFolders(root, path.join(root, "profile"))
  const hidden = new Set<string>()
  const timeout = new AbortController()
  const registered = Promise.withResolvers<void>()
  const response = Promise.withResolvers<void>()

  const attempt = allocateManagedFolder(
    folders.draftDirectory("timed-out"),
    async (directory) => {
      hidden.add(directory)
      registered.resolve()
      await response.promise
      timeout.signal.throwIfAborted()
    },
    async (directory) => {
      await rmdir(directory)

      return hidden.delete(directory)
    },
  ).then(
    () => "opened",
    (error) => (error instanceof DOMException ? error.name : "failed"),
  )

  await registered.promise
  timeout.abort(new DOMException("Draft not opened", "TimeoutError"))
  response.resolve()
  expect(await attempt).toBe("TimeoutError")
  expect([...hidden]).toEqual([])
  await expect(stat(path.join(root, "profile", "drafts", "timed-out"))).rejects.toMatchObject({ code: "ENOENT" })
})

test("accepts mixed case in Windows managed project paths", () => {
  expect(isManagedProject("C:\\TEST-DOCS\\LOGINOM AI AGENT\\ПРОЕКТЫ\\Продажи")).toBe(true)
  expect(isManagedProject("\\\\Host\\Share\\Loginom AI Agent\\Проекты\\Продажи")).toBe(true)
  expect(isManagedProject("/tmp/LOGINOM AI AGENT/ПРОЕКТЫ/Продажи")).toBe(false)
})

test("rejects a redirected managed project even when it stays under a user-owned folder", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "loginom-folders-"))
  roots.push(root)
  const api = managedFolders(root, root)
  const project = await api.project("Продажи")
  const other = await api.conversation("Проверка")
  const link = path.join(path.dirname(project), "Ярлык")
  await symlink(other, link, "junction")

  await expect(api.removeProject(link)).rejects.toThrow("Redirected managed folder")
  expect((await stat(other)).isDirectory()).toBe(true)
})

test("a second window can claim a sidebar change after the owner goes away", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "loginom-sidebar-owner-"))
  roots.push(root)
  const folders = managedFolders(root, root)
  const owner = new AbortController()

  const first = await folders.claimSidebarChange((release: () => void) => {
    owner.signal.addEventListener("abort", release, { once: true })
    return () => owner.signal.removeEventListener("abort", release)
  })
  if (!first) throw new Error("The first window could not claim the sidebar change")
  expect(await folders.claimSidebarChange()).toBeNull()

  owner.abort()
  const second = await folders.claimSidebarChange()
  if (!second) throw new Error("The second window could not claim the sidebar change")
  await folders.releaseSidebarChange(first)
  expect(await folders.claimSidebarChange()).toBeNull()
  await folders.releaseSidebarChange(second)
  expect(await folders.claimSidebarChange()).toEqual(expect.any(String))
})

test("a moved conversation never lands among the project's documents", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "loginom-folders-")))
  roots.push(root)
  const api = managedFolders(root, path.join(root, "profile"))
  expect(path.basename(await api.project("Документы"))).toBe("Документы")

  // A project for each: macOS and Windows take the first two names for one.
  for (const [title, name] of [
    ["Документы", "_Документы"],
    ["  ДОКУМЕНТЫ. ", "_ДОКУМЕНТЫ"],
    ["Документы за май", "Документы за май"],
  ] as const) {
    const project = await api.project("Продажи")
    const source = await api.conversation(title)
    await writeFile(path.join(source, "report.txt"), "report")
    expect(await api.moveFiles({ source, project, title })).toEqual({
      type: "moved",
      directory: path.join(project, name),
      count: 1,
    })
  }
})

test("a name is accepted by every system and stays readable", () => {
  expect(safeName("Продажи филиалов")).toBe("Продажи филиалов")
  expect(safeName("Продажи: план/факт «2026»?")).toBe("Продажи- план-факт «2026»-")
  expect(safeName("Итоги за год...")).toBe("Итоги за год")
  expect(safeName("CON")).toBe("_CON")
  // Linux counts bytes, 255 of them with the extension, and a sign is never cut in half.
  const long = `${safeName("📊".repeat(100))}.html`
  expect(new TextEncoder().encode(long).length).toBe(245)
  expect(long).toBe(`${"📊".repeat(60)}.html`)
})

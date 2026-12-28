import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
import { tmpdir } from "../fixture/fixture"
import { Global } from "@opencode-ai/core/global"
import { dashboardDataRoot } from "@loginom-ai-agent/product/dashboard-root"
import { Permission } from "@/permission"
import { DashboardSession } from "../../src/product/dashboard-session"

async function dashboardFolder() {
  await mkdir(DashboardSession.dashboardRoot(), { recursive: true })
  const root = await mkdtemp(join(DashboardSession.dashboardRoot(), "fixture-"))
  await mkdir(join(root, "work"))
  return { root, work: join(root, "work"), [Symbol.asyncDispose]: () => rm(root, { recursive: true, force: true }) }
}

test("a dashboard work directory is recognized under the same root used by Desktop and CLI", async () => {
  await using folder = await dashboardFolder()
  expect(dashboardDataRoot(process.env)).toBe(DashboardSession.dashboardRoot())
  expect(DashboardSession.isDashboardWork(folder.work)).toBe(true)
  expect(DashboardSession.baseProfile(folder.work)).toBe("loginom-dashboard")
})

test("a regular file named work cannot select the dashboard profile", async () => {
  await using folder = await dashboardFolder()
  await rm(folder.work, { recursive: true })
  await Bun.write(folder.work, "synthetic file")
  expect(DashboardSession.isDashboardWork(folder.work)).toBe(false)
  expect(DashboardSession.baseProfile(folder.work)).toBe("default")
})

test("only the exact dashboard work directory selects the profile", async () => {
  await using folder = await dashboardFolder()
  await using outside = await tmpdir()
  await mkdir(join(folder.work, "src"))
  const direct = join(DashboardSession.dashboardRoot(), "work")
  await mkdir(direct)
  try {
    for (const directory of [
      folder.root,
      join(folder.work, "src"),
      direct,
      join(folder.root, "missing"),
      outside.path,
    ]) {
      expect(DashboardSession.isDashboardWork(directory)).toBe(false)
      expect(DashboardSession.baseProfile(directory)).toBe("default")
    }
    await mkdir(join(outside.path, "work"))
    expect(DashboardSession.isDashboardWork(join(outside.path, "work"))).toBe(false)
  } finally {
    await rm(direct, { recursive: true, force: true })
  }
})

test("the profile follows the real dashboard directory through an outside alias", async () => {
  await using folder = await dashboardFolder()
  await using outside = await tmpdir()
  const alias = join(outside.path, "dashboard-alias")
  await symlink(folder.work, alias, process.platform === "win32" ? "junction" : "dir")
  expect(DashboardSession.isDashboardWork(alias)).toBe(true)
  expect(DashboardSession.baseProfile(alias)).toBe("loginom-dashboard")
  await rm(folder.work, { recursive: true })
  await symlink(outside.path, folder.work, process.platform === "win32" ? "junction" : "dir")
  expect(DashboardSession.isDashboardWork(folder.work)).toBe(false)
  expect(DashboardSession.baseProfile(folder.work)).toBe("default")
})

test("dashboard paths stay within work for reading and src for writing, including inside a git repository", async () => {
  await using folder = await dashboardFolder()
  await using outside = await tmpdir()
  await mkdir(join(folder.work, "src"))
  await mkdir(join(folder.root, "control"))
  await Bun.write(join(folder.root, "control", "binding.json"), "synthetic")
  for (const file of ["src/main.tsx", "snapshot.json", "sample.json"])
    await Bun.write(join(folder.work, file), "synthetic")
  await symlink(join(folder.root, "control"), join(folder.work, "src", "link"), "dir")
  await symlink("main.tsx", join(folder.work, "src", "file.ts"))
  await symlink("../../control/new.json", join(folder.work, "src", "dangling.ts"))
  const git = join(process.env.XDG_DATA_HOME!, ".git")
  try {
    for (const repository of [false, true]) {
      if (repository) expect(Bun.spawnSync(["git", "init", process.env.XDG_DATA_HOME!]).exitCode).toBe(0)
      for (const target of [
        folder.work,
        join(folder.work, "snapshot.json"),
        join(folder.work, "src/main.tsx"),
        join(folder.work, "src/file.ts"),
      ])
        expect(DashboardSession.dashboardPathError(folder.work, target)).toBeUndefined()
      for (const target of [
        join(folder.root, "control/binding.json"),
        resolve(folder.work, "../control"),
        "/etc/hostname",
        Global.Path.data,
      ])
        expect(DashboardSession.dashboardPathError(folder.work, target)).toBe(
          "Сессия dashboard: доступна только рабочая папка",
        )
      for (const target of [join(folder.work, "src/main.tsx"), join(folder.work, "src/a/b.ts")])
        expect(DashboardSession.dashboardPathError(folder.work, target, true)).toBeUndefined()
      for (const target of [
        "sample.json",
        "snapshot.json",
        "vite.config.ts",
        "../control/binding.json",
        "src/../sample.json",
        "src/link/x.json",
        "src/link/binding.json",
      ])
        expect(DashboardSession.dashboardPathError(folder.work, resolve(folder.work, target), true)).toBe(
          "Сессия dashboard: запись разрешена только в src/",
        )
      for (const file of ["src/file.ts", "src/dangling.ts"])
        expect(DashboardSession.dashboardPathError(folder.work, join(folder.work, file), true)).toBe(
          "Сессия dashboard: запись в символьную ссылку запрещена",
        )
      expect(DashboardSession.dashboardPathError(folder.work, join(folder.work, "src/dangling.ts"))).toBe(
        "Сессия dashboard: путь ведёт в недоступную ссылку",
      )
      for (const write of [false, true])
        for (const target of [folder.work, "/etc/hostname", Global.Path.data, join(folder.work, "src/dangling.ts")])
          expect(DashboardSession.dashboardPathError(outside.path, target, write)).toBeUndefined()
    }
  } finally {
    await rm(git, { recursive: true, force: true })
  }
})

test("dashboard publication requires confirmation after user rules are merged", () => {
  expect(DashboardSession.dashboardRules("default")).toEqual([])
  const rules = Permission.merge(Permission.fromConfig({ "*": "allow" }), DashboardSession.dashboardRules("loginom-dashboard"))
  expect(Permission.evaluate("dashboard_publish", "orders", rules).action).toBe("ask")
})

test("revoked sample.json is denied for reads until refreshed to a new snapshot", async () => {
  await using folder = await dashboardFolder()
  await using outside = await tmpdir()
  const control = join(folder.root, "control")
  const activeId = crypto.randomUUID()
  const nextId = crypto.randomUUID()
  await mkdir(join(folder.work, "src"), { recursive: true })
  await mkdir(control, { recursive: true })
  await Bun.write(join(control, "binding.json"), JSON.stringify({ snapshotId: activeId }))
  await Bun.write(join(folder.work, "sample.json"), "secret-sample")
  await Bun.write(join(folder.work, "snapshot.json"), "snapshot-meta")
  await Bun.write(join(folder.work, "src", "main.tsx"), "source-code")
  await Bun.write(join(folder.work, "src", "sample.json"), "src-fixture")
  await symlink("../sample.json", join(folder.work, "src", "peek.json"))
  const alias = join(outside.path, "dashboard-alias")
  await symlink(folder.work, alias, process.platform === "win32" ? "junction" : "dir")

  const revokedMsg = "Сессия dashboard: образец данных отозван после публикации"
  expect(DashboardSession.dashboardPathError(folder.work, join(folder.work, "sample.json"))).toBeUndefined()

  const deniedTargets = [
    join(folder.work, "sample.json"),
    resolve(folder.work, "src/../sample.json"),
    join(folder.work, "src/peek.json"),
    join(alias, "sample.json"),
  ]
  const allowedTargets = [
    join(folder.work, "src/main.tsx"),
    join(folder.work, "src/sample.json"),
    join(folder.work, "snapshot.json"),
  ]
  const revokedPath = join(control, "revoked", activeId.toLowerCase() + ".json")

  // 1. Valid per-snapshot marker
  await mkdir(dirname(revokedPath), { recursive: true })
  await Bun.write(revokedPath, JSON.stringify({ snapshotId: activeId }))
  for (const target of deniedTargets)
    expect(DashboardSession.dashboardPathError(folder.work, target)).toBe(revokedMsg)
  for (const target of allowedTargets)
    expect(DashboardSession.dashboardPathError(folder.work, target)).toBeUndefined()

  // 2. Corrupt per-snapshot marker fails closed
  await Bun.write(revokedPath, "{broken")
  expect(DashboardSession.dashboardPathError(folder.work, join(folder.work, "sample.json"))).toBe(revokedMsg)
  await rm(revokedPath)

  // 3. Invalid binding.json fails closed
  await Bun.write(join(control, "binding.json"), "{broken")
  expect(DashboardSession.dashboardPathError(folder.work, join(folder.work, "sample.json"))).toBe(revokedMsg)
  await Bun.write(join(control, "binding.json"), JSON.stringify({ snapshotId: activeId }))

  // 4. SQLite fallback revocation
  const dbPath = join(dirname(folder.root), "." + basename(folder.root) + ".snapshot.sqlite")
  const db = new Database(dbPath, { create: true })
  try {
    db.exec("CREATE TABLE IF NOT EXISTS revoked_snapshots (snapshot_id TEXT PRIMARY KEY)")
    const stmt = db.prepare("INSERT OR IGNORE INTO revoked_snapshots (snapshot_id) VALUES (?)")
    try {
      stmt.run(activeId)
    } finally {
      stmt.finalize()
    }
  } finally {
    db.close()
  }
  expect(DashboardSession.dashboardPathError(folder.work, join(folder.work, "sample.json"))).toBe(revokedMsg)

  // 5. Directory sample.json/preserved is also denied while revoked
  await rm(join(folder.work, "sample.json"))
  await mkdir(join(folder.work, "sample.json"))
  await Bun.write(join(folder.work, "sample.json/preserved"), "preserved-sample")
  expect(DashboardSession.dashboardPathError(folder.work, join(folder.work, "sample.json/preserved"))).toBe(revokedMsg)

  // 6. Refresh to new snapshotId re-allows sample.json
  await Bun.write(join(control, "binding.json"), JSON.stringify({ snapshotId: nextId }))
  expect(DashboardSession.dashboardPathError(folder.work, join(folder.work, "sample.json"))).toBeUndefined()
  expect(DashboardSession.dashboardPathError(folder.work, join(folder.work, "sample.json/preserved"))).toBeUndefined()
})

test("grepExcludes excludes root sample.json when snapshotId changes after captureSampleAccess", async () => {
  await using folder = await dashboardFolder()
  const control = join(folder.root, "control")
  const s1 = crypto.randomUUID()
  const s2 = crypto.randomUUID()
  await mkdir(control, { recursive: true })
  await Bun.write(join(control, "binding.json"), JSON.stringify({ snapshotId: s1 }))

  const captured = DashboardSession.captureSampleAccess(folder.work)
  expect(captured).toEqual({ snapshotId: s1, revoked: false })
  expect(DashboardSession.grepExcludes(folder.work, folder.work, captured)).toBeUndefined()

  await Bun.write(join(control, "binding.json"), JSON.stringify({ snapshotId: s2 }))
  expect(DashboardSession.grepExcludes(folder.work, folder.work, captured)).toEqual([
    "/sample.json",
    "/sample.json/**",
  ])
})

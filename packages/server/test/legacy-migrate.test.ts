import { describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { Cause, Effect, Exit } from "effect"
import { existsSync } from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import { tempGlobalLayer } from "../../core/test/fixture/global"
import { tmpdir } from "../../core/test/fixture/tmpdir"
import { LegacyMigrate } from "../src/legacy-migrate"
import { closeFixture, legacyDirectories, readFixture, restoreLegacy } from "./fixture/legacy/restore"

const migrate = (input: LegacyMigrate.Input) =>
  Effect.runPromiseExit(LegacyMigrate.run(input).pipe(Effect.provide(tempGlobalLayer)))

const guard = (file: string) => Effect.runPromiseExit(LegacyMigrate.guard(file).pipe(Effect.provide(tempGlobalLayer)))

const hash = async (file: string) =>
  new Bun.CryptoHasher("sha256").update(await Bun.file(file).arrayBuffer()).digest("hex")

const rows = <T>(file: string, query: string) => {
  const db = readFixture(file)
  const result = db.query(query).all() as T[]
  db.close()
  return result
}

// A closed migration output on macOS may retain an empty WAL and the corresponding shared-memory index.
async function checkpointFiles(file: string) {
  const name = path.basename(file)
  if (process.platform !== "darwin" || !existsSync(file + "-wal")) return [name]
  expect((await fs.stat(file + "-wal")).size).toBe(0)
  expect((await fs.stat(file + "-shm")).isFile()).toBe(true)
  return [name, name + "-shm", name + "-wal"]
}

const failure = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? String(Cause.squash(exit.cause)) : "the migration succeeded"

// Every part that carries content must reappear in the migrated session: text (also synthetic text), tool calls, and
// attachments, either as a file or as the marker the transform leaves for a file:// attachment it cannot read.
function expectPartsMigrated(legacy: string, next: string) {
  const migrated = Map.groupBy(
    rows<{ session_id: string; data: string }>(next, "SELECT session_id, data FROM session_message"),
    (row) => row.session_id,
  )
  const parts = rows<{ session_id: string; data: string }>(legacy, "SELECT session_id, data FROM part")
  const missing = parts.flatMap((row) => {
    const part = JSON.parse(row.data)
    const text = (migrated.get(row.session_id) ?? []).map((message) => message.data).join("\n")
    const expected =
      part.type === "text"
        ? [JSON.stringify(part.text).slice(1, -1)]
        : part.type === "tool"
          ? [`"id":"${part.callID}","name":"${part.tool}"`]
          : part.type === "file"
            ? [
                part.url.startsWith("data:")
                  ? `"data":"${part.url.slice(part.url.indexOf(",") + 1)}"`
                  : `[Attachment unavailable after migration: ${part.filename} (${part.mime})]`,
              ]
            : []
    return expected.filter((value) => !text.includes(value)).map((value) => `${row.session_id} ${part.type}: ${value}`)
  })
  expect(missing).toEqual([])
  return parts.length
}

describe("LegacyMigrate", () => {
  // Loginom AI Agent (macOS WAL): a closed WAL database can have no sidecars at all.
  test("reads a closed WAL profile at a URI-sensitive path without creating sidecars", async () => {
    await using dir = await tmpdir("loginom-migrate-")
    const source = path.join(dir.path, "source %23 #1.db")
    const target = path.join(dir.path, "target.db")
    await restoreLegacy("0.4", source)
    const original = await hash(source)
    expect(await fs.readdir(dir.path)).toEqual([path.basename(source)])

    const result = await migrate({ source, target, backup: LegacyMigrate.backupPath(source) })
    expect(failure(result)).toBe("the migration succeeded")
    expect(Exit.isSuccess(result) && result.value.status === "migrated" && result.value.summary.migrated.sessions).toBe(4)
    expect(await hash(source)).toBe(original)
    expect((await fs.readdir(dir.path)).sort()).toEqual([path.basename(source), ...(await checkpointFiles(target))])
  })

  test("moves a 0.4 profile into the database at its own path, keeps it as the backup, and a rerun changes nothing", async () => {
    await using dir = await tmpdir("loginom-migrate-")
    const source = path.join(dir.path, "loginom-ai-agent.db")
    const backup = path.join(dir.path, "loginom-ai-agent.v1-backup.db")
    await restoreLegacy("0.4", source)
    const original = await hash(source)

    const exit = await migrate({ source, target: source, backup })

    expect(failure(exit)).toBe("the migration succeeded")
    if (Exit.isFailure(exit) || !("summary" in exit.value)) return
    expect(exit.value.status).toBe("migrated")
    expect(exit.value.summary).toMatchObject({
      rows: { sessions: 4, messages: 11, parts: 29 },
      migrated: { sessions: 4 },
      present: 0,
      warnings: [],
      backup,
    })
    expect(await hash(backup)).toBe(original)
    expect((await fs.readdir(dir.path)).sort()).toEqual([...(await checkpointFiles(source)), path.basename(backup)])
    expect(rows(source, "SELECT id FROM session_v2 ORDER BY id")).toEqual(
      rows(backup, "SELECT id FROM session ORDER BY id"),
    )
    // Every v1 message keeps its own row; the transform adds synthetic and system ones beside them.
    expect(rows(source, "SELECT id FROM session_message WHERE type IN ('user', 'assistant') ORDER BY id")).toEqual(
      rows(backup, "SELECT id FROM message ORDER BY id"),
    )
    expect(expectPartsMigrated(backup, source)).toBe(29)

    const migrated = await hash(source)
    const again = await migrate({ source, target: source, backup })

    expect(Exit.isSuccess(again) && again.value.status).toBe("already-migrated")
    expect(await hash(source)).toBe(migrated)
    expect(await hash(backup)).toBe(original)
  })

  test("copies a 0.3.9 profile into a separate database and leaves the original untouched", async () => {
    await using dir = await tmpdir("loginom-migrate-")
    const source = path.join(dir.path, "loginom-ai-agent.db")
    const target = path.join(dir.path, "loginom-ai-agent-local.db")
    await restoreLegacy("0.3.9", source)
    const original = await hash(source)

    const exit = await migrate({ source, target, backup: path.join(dir.path, "unused.db") })

    expect(failure(exit)).toBe("the migration succeeded")
    expect(Exit.isSuccess(exit) && exit.value.status).toBe("migrated")
    expect(await hash(source)).toBe(original)
    expect((await fs.readdir(dir.path)).sort()).toEqual([...(await checkpointFiles(target)), path.basename(source)])
    expect(rows(target, "SELECT COUNT(*) AS n FROM session_v2")).toEqual([{ n: 4 }])
    expect(expectPartsMigrated(source, target)).toBe(29)
  })

  test("gives the sessions of a directory without git that directory's project, as OpenCode 2 does", async () => {
    // 0.4 kept them under global; OpenCode 2 lists the sessions of a directory by its own project.
    await using dir = await tmpdir("loginom-migrate-")
    const source = path.join(dir.path, "legacy.db")
    const target = path.join(dir.path, "next.db")
    await restoreLegacy("0.4", source, dir.path)
    const directories = legacyDirectories(dir.path)

    const exit = await migrate({ source, target, backup: path.join(dir.path, "unused.db") })

    expect(failure(exit)).toBe("the migration succeeded")
    const owners = rows<{ directory: string; project_id: string; worktree: string; vcs: string | null }>(
      target,
      "SELECT DISTINCT s.directory, s.project_id, p.worktree, p.vcs FROM session_v2 s JOIN project p ON p.id = s.project_id ORDER BY s.directory",
    )
    expect(owners.map((owner) => ({ ...owner, project_id: owner.project_id === "global" ? "global" : "own" }))).toEqual(
      [
        { directory: directories.project, project_id: "own", worktree: directories.project, vcs: null },
        { directory: directories.repo, project_id: "own", worktree: directories.repo, vcs: "git" },
      ],
    )
    // The repository keeps the project 0.4 gave it.
    expect(owners[1].project_id).toBe(rows<{ id: string }>(source, "SELECT id FROM project WHERE vcs = 'git'")[0].id)
  })

  test("adds another profile to an existing database in place and skips sessions it already holds", async () => {
    await using dir = await tmpdir("loginom-migrate-")
    const target = path.join(dir.path, "loginom-ai-agent-local.db")
    const desktop = path.join(dir.path, "desktop.db")
    const copy = path.join(dir.path, "copy.db")
    const older = path.join(dir.path, "older.db")
    await restoreLegacy("0.4", desktop)
    await fs.copyFile(desktop, copy)
    await restoreLegacy("0.3.9", older)
    const backup = path.join(dir.path, "unused.db")
    expect(failure(await migrate({ source: desktop, target, backup }))).toBe("the migration succeeded")

    const same = await migrate({ source: copy, target, backup })
    const other = await migrate({ source: older, target, backup })

    expect(Exit.isSuccess(same) && "summary" in same.value && same.value.summary).toMatchObject({
      migrated: { sessions: 0, messages: 0 },
      present: 4,
    })
    expect(Exit.isSuccess(other) && "summary" in other.value && other.value.summary).toMatchObject({
      migrated: { sessions: 4 },
      present: 0,
    })
    expect(rows(target, "SELECT COUNT(*) AS n FROM session_v2")).toEqual([{ n: 8 }])
    expect(expectPartsMigrated(older, target)).toBe(29)
  })

  test("two migrations of one database at once run one after the other", async () => {
    // Two server starts, or a start and `migrate`, can reach the same 0.4 database together.
    await using dir = await tmpdir("loginom-migrate-")
    const source = path.join(dir.path, "loginom-ai-agent.db")
    const backup = path.join(dir.path, "loginom-ai-agent.v1-backup.db")
    await restoreLegacy("0.4", source)
    const original = await hash(source)

    const exits = await Promise.all([
      migrate({ source, target: source, backup }),
      migrate({ source, target: source, backup }),
    ])

    expect(exits.map((exit) => (Exit.isSuccess(exit) ? exit.value.status : failure(exit))).sort()).toEqual([
      "already-migrated",
      "migrated",
    ])
    expect(await hash(backup)).toBe(original)
    expect(rows(source, "SELECT COUNT(*) AS n FROM session_v2")).toEqual([{ n: 4 }])
  })

  test("an OpenCode 2 database at its own path has nothing to migrate", async () => {
    // A profile without 0.4 data: once the server has created the database, later runs must still succeed.
    await using dir = await tmpdir("loginom-migrate-")
    const legacy = path.join(dir.path, "legacy.db")
    const target = path.join(dir.path, "loginom-ai-agent.db")
    const backup = path.join(dir.path, "loginom-ai-agent.v1-backup.db")
    await restoreLegacy("0.4", legacy)
    expect(failure(await migrate({ source: legacy, target, backup }))).toBe("the migration succeeded")
    const current = await hash(target)

    const exit = await migrate({ source: target, target, backup })

    expect(Exit.isSuccess(exit) && exit.value.status).toBe("current")
    expect(await hash(target)).toBe(current)
    expect(existsSync(backup)).toBe(false)
  })

  test("a damaged profile stops the migration and changes nothing", async () => {
    await using dir = await tmpdir("loginom-migrate-")
    const source = path.join(dir.path, "loginom-ai-agent.db")
    await restoreLegacy("0.4", source)
    await fs.truncate(source, (await fs.stat(source)).size / 2)
    const original = await hash(source)

    const exit = await migrate({ source, target: source, backup: path.join(dir.path, "backup.db") })

    expect(failure(exit)).toContain(`cannot read ${source}: database disk image is malformed`)
    expect(await hash(source)).toBe(original)
    expect(await fs.readdir(dir.path)).toEqual(["loginom-ai-agent.db"])
  })

  test.each<{ layout: string; moved: readonly string[]; state: string }>([
    { layout: "original", moved: [], state: "preserved" },
    { layout: "split", moved: ["-wal"], state: "uncertain" },
    { layout: "backup", moved: ["", "-wal", "-shm"], state: "preserved" },
  ])(
    "restart reports the actual SQLite files for layout $layout",
    async ({ layout, moved, state }) => {
      await using dir = await tmpdir("loginom-migrate-")
      const source = path.join(dir.path, "loginom-ai-agent.db")
      const backup = LegacyMigrate.backupPath(source)
      const donor = path.join(dir.path, "donor.db")
      const suffixes = ["", "-wal", "-shm"]
      await restoreLegacy("0.4", donor)
      {
        using db = new Database(donor)
        db.run("ALTER TABLE session DROP COLUMN title")
        db.run("UPDATE session SET slug = 'only-in-wal'")
        await Promise.all(suffixes.map((suffix) => fs.copyFile(donor + suffix, source + suffix)))
      }
      const original = await Promise.all(suffixes.map((suffix) => hash(source + suffix)))
      const first = await guard(source)
      expect(failure(first)).toContain("no such column: title")

      for (const suffix of moved) await fs.rename(source + suffix, backup + suffix)
      const files = suffixes.map((suffix) => (moved.includes(suffix) ? backup : source) + suffix)
      const exit = await guard(source)
      expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
        code: "LEGACY_MIGRATION_FAILED",
        source: layout === "backup" ? backup : source,
        state,
        files: expect.arrayContaining(files.map((file) => path.basename(file))),
      })
      expect(failure(exit)).toContain("The previous migration did not finish")
      // SQLite can update shared-memory read marks. The actual database and WAL must be byte-identical.
      expect(await Promise.all(files.slice(0, 2).map(hash))).toEqual(original.slice(0, 2))
      const joined = path.join(dir.path, "joined.db")
      await Promise.all(files.map((file, index) => fs.copyFile(file, joined + suffixes[index])))
      expect(rows(joined, "SELECT DISTINCT slug FROM session")).toEqual([{ slug: "only-in-wal" }])
    },
  )

  test("only explicit migration resumes after a failure, even after repairing the source", async () => {
    await using dir = await tmpdir("loginom-migrate-")
    const source = path.join(dir.path, "loginom-ai-agent.db")
    const backup = LegacyMigrate.backupPath(source)
    await restoreLegacy("0.4", source)
    await fs.copyFile(source, path.join(dir.path, "healthy.db"))
    {
      using db = new Database(source)
      db.run("ALTER TABLE session DROP COLUMN title")
    }

    expect(failure(await guard(source))).toContain("no such column: title")
    await fs.copyFile(path.join(dir.path, "healthy.db"), source)
    const repaired = await hash(source)
    expect(failure(await guard(source))).toContain("The previous migration did not finish")
    expect(await hash(source)).toBe(repaired)
    expect(existsSync(backup)).toBe(false)

    expect(await migrate({ source, target: source, backup })).toMatchObject({ value: { status: "migrated" } })
    expect(await hash(backup)).toBe(repaired)
    expect(Exit.isSuccess(await guard(source))).toBe(true)
  })

  test("an attempt without SQLite files tells startup and explicit migration how to recover", async () => {
    await using dir = await tmpdir("loginom-migrate-")
    const source = path.join(dir.path, "loginom-ai-agent.db")
    const attempt = source + ".migration-attempt.json"
    const record = '{"original":[]}'
    await fs.writeFile(attempt, record)

    const startup = await guard(source)
    expect(Exit.isFailure(startup) && Cause.squash(startup.cause)).toMatchObject({
      code: "LEGACY_MIGRATION_FAILED",
      source,
      state: "uncertain",
      files: [],
    })
    const explicit = await migrate({ source, target: source, backup: LegacyMigrate.backupPath(source) })
    for (const result of [explicit, startup]) {
      const message = failure(result)
      expect(message).toContain(attempt)
      expect(message).toContain('step 2 of "Retry the upgrade after restoring your data"')
      expect(message).toContain("confirming the history in 0.4.x and saving a copy of the entire data folder")
    }
    expect(await fs.readFile(attempt, "utf8")).toBe(record)
    expect(await fs.readdir(dir.path)).toEqual([path.basename(attempt)])
  })

  test("a session that cannot be copied rolls the whole migration back", async () => {
    await using dir = await tmpdir("loginom-migrate-")
    const source = path.join(dir.path, "loginom-ai-agent.db")
    const target = path.join(dir.path, "loginom-ai-agent-local.db")
    await restoreLegacy("0.4", source)
    // OpenCode 2 accepts only session IDs that start with "ses"; this one sorts after the good sessions.
    const db = new Database(source)
    db.run(
      "INSERT INTO session SELECT 'zzz', project_id, workspace_id, parent_id, slug, directory, path, title, version, share_url, summary_additions, summary_deletions, summary_files, summary_diffs, metadata, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, revert, permission, agent, model, time_created, time_updated, time_compacting, time_archived FROM session LIMIT 1",
    )
    db.close()
    closeFixture(source)
    const original = await hash(source)

    const exit = await migrate({ source, target, backup: path.join(dir.path, "unused.db") })

    expect(failure(exit)).toContain("cannot copy session zzz")
    expect(await hash(source)).toBe(original)
    expect(existsSync(target)).toBe(false)
    expect(await fs.readdir(dir.path)).toEqual(["loginom-ai-agent.db"])
  })
})

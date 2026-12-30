import { Database } from "bun:sqlite"
import { describe, expect, test } from "bun:test"
import { chmod, stat, writeFile } from "node:fs/promises"
import path from "path"
import { sql } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import { layer, Service } from "@opencode/core/database/database"
import { Global } from "@opencode/util/global"
import { tmpdir } from "./fixture/tmpdir"

// Read while the connection is open: SQLite may remove the sidecars on close.
const openModes = (filename: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Layer.build(layer({ path: filename }))
      return yield* Effect.promise(() =>
        Promise.all(["", "-wal", "-shm"].map(async (suffix) => (await stat(filename + suffix)).mode & 0o777)),
      )
    }).pipe(Effect.scoped, Effect.provideService(Global.Service, Global.make({ data: path.dirname(filename) }))),
  )

describe.skipIf(process.platform === "win32")("Database file permissions", () => {
  test("creates the database and sidecars readable only by the owner", async () => {
    await using tmp = await tmpdir()

    expect(await openModes(path.join(tmp.path, "loginom-ai-agent.db"))).toEqual([0o600, 0o600, 0o600])
  })

  test("tightens an existing database and sidecars", async () => {
    await using tmp = await tmpdir()
    const filename = path.join(tmp.path, "loginom-ai-agent.db")
    await Promise.all(
      ["", "-wal", "-shm"].map(async (suffix) => {
        await writeFile(filename + suffix, "")
        await chmod(filename + suffix, 0o644)
      }),
    )

    expect(await openModes(filename)).toEqual([0o600, 0o600, 0o600])
  })
})

test("opens a database with committed WAL data without checkpointing it", async () => {
  await using tmp = await tmpdir()
  const filename = path.join(tmp.path, "startup.db")
  const database = layer({ path: filename })
  const run = Effect.runPromiseWith(Context.make(Global.Service, Global.make({ data: tmp.path })))
  await run(Effect.scoped(Layer.build(database)))

  const payloadSize = 8 * 1024 * 1024
  using writer = new Database(filename)
  writer.run("PRAGMA wal_autocheckpoint = 0")
  const sizeBefore = (await stat(filename)).size
  writer.run("CREATE TABLE _payload (data BLOB NOT NULL)")
  writer.run("INSERT INTO _payload (data) VALUES (zeroblob(?))", [payloadSize])
  expect((await stat(filename + "-wal")).size).toBeGreaterThan(payloadSize)

  await run(
    Effect.gen(function* () {
      const { db } = yield* Service
      expect(yield* db.get(sql`SELECT length(data) AS size FROM _payload`)).toEqual({ size: payloadSize })
      expect((yield* Effect.promise(() => stat(filename))).size).toBe(sizeBefore)
    }).pipe(Effect.provide(database)),
  )
})

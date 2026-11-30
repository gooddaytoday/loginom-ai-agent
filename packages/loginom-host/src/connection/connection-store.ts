import { randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { link, lstat, mkdir, open, readdir, rename, rm } from "node:fs/promises"
import { dirname, join } from "node:path"
import { Option, Schema } from "effect"
import { credentials, type CredentialCodec } from "./credentials"

const RecordSchema = Schema.Struct({
  generation: Schema.Number,
  revision: Schema.Number,
  url: Schema.String,
  urlSource: Schema.optional(Schema.Literal("explicit")),
  activationStarted: Schema.optional(Schema.Literal(true)),
  username: Schema.String,
  secrets: Schema.Union([
    // When Linux Desktop erased them (`retireOlderGenerations`); absent on records retired before it was kept.
    Schema.Struct({ retired: Schema.Literal(true), at: Schema.optional(Schema.Number) }),
    Schema.Struct({ apiKey: Schema.String, password: Schema.String }),
    Schema.Struct({ encrypted: Schema.String }),
    Schema.Struct({
      format: Schema.Literal("loginom-cli-secrets-v1"),
      protection: Schema.Literals(["plaintext", "dpapi", "keychain", "secret-service"]),
      payload: Schema.String,
    }),
  ]),
})
export type ConnectionRecord = typeof RecordSchema.Type
export type ActiveConnection = Omit<ConnectionRecord, "secrets" | "activationStarted"> & { apiKey: string; password: string }
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(RecordSchema))
const decodeMigration = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ state: Schema.Literals(["resetting", "complete"]) })),
)
const abandonedWrite = /\.json\.[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.tmp$/
const decodeDiscard = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ activeGeneration: Schema.Number, id: Schema.optionalKey(Schema.String) })),
)

// Only the owning host accesses this directory; it is outside renderer stores.
export function connectionStore(directory: string, codec: CredentialCodec = credentials(process.platform)) {
  const pendingPath = join(directory, "pending.json")
  const discardPath = join(directory, "pending-discarded.json")
  let initialized: Promise<void> | undefined
  async function protectDirectory() {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await mkdir(join(directory, "generations"), { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error
    })
    for (const path of [directory, join(directory, "generations")]) {
      const info = await lstat(path)
      if (!info.isDirectory() || info.isSymbolicLink() || (process.getuid && info.uid !== process.getuid())) {
        throw new Error("LOGINOM_STORE_OWNER_INVALID")
      }
      if (process.platform !== "win32" && (info.mode & 0o077) !== 0)
        throw new Error("LOGINOM_STORE_PERMISSIONS_INVALID")
    }
  }
  async function write(
    file: string,
    record: ConnectionRecord | { state: "resetting" | "complete" } | { activeGeneration: number; id: string },
    replace: boolean,
  ) {
    await protectDirectory()
    const temporary = `${file}.${randomUUID()}.tmp`
    try {
      const handle = await open(
        temporary,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      )
      try {
        await handle.writeFile(JSON.stringify(record))
        await handle.sync()
      } finally {
        await handle.close()
      }
      if (replace) await rename(temporary, file)
      if (!replace)
        await link(temporary, file).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "EEXIST") throw new Error("LOGINOM_GENERATION_EXISTS")
          throw error
        })
      // The directory entry must survive a power loss after the pointer commit.
      if (process.platform !== "win32") {
        const parent = await open(dirname(file), constants.O_RDONLY)
        try {
          await parent.sync()
        } finally {
          await parent.close()
        }
      }
    } finally {
      await rm(temporary, { force: true })
    }
  }
  async function readText(file: string) {
    await protectDirectory()
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined
      throw new Error("LOGINOM_STORE_READ_FAILED")
    })
    if (!handle) return
    try {
      const info = await handle.stat()
      if (
        !info.isFile() ||
        (process.getuid && info.uid !== process.getuid()) ||
        (process.platform !== "win32" && (info.mode & 0o077) !== 0)
      )
        throw new Error("LOGINOM_STORE_PERMISSIONS_INVALID")
      return await handle.readFile("utf8")
    } finally {
      await handle.close()
    }
  }
  async function read(file: string) {
    const value = await readText(file)
    if (value === undefined) return
    const result = decode(value)
    if (
      Option.isNone(result) ||
      !Number.isSafeInteger(result.value.generation) ||
      result.value.generation < 1 ||
      !Number.isSafeInteger(result.value.revision) ||
      result.value.revision < 1
    )
      throw new Error("LOGINOM_STORE_INVALID")
    return result.value
  }
  function initialize() {
    return initialized ??= migrate()
  }
  async function migrate() {
    const marker = join(directory, "v040-migration.json")
    const text = await readText(marker)
    const migration = text === undefined ? undefined : decodeMigration(text)
    if (migration && Option.isNone(migration)) throw new Error("LOGINOM_STORE_INVALID")
    if (migration && Option.isSome(migration) && migration.value.state === "complete") return
    const active = join(directory, "connection.json")
    function foreign(record: ConnectionRecord | undefined) {
      if (!record) return false
      if (!URL.canParse(record.url)) throw new Error("LOGINOM_STORE_INVALID")
      return new URL(record.url).hostname !== "app.loginom.ai"
    }
    if (migration || foreign(await read(active)) || foreign(await read(pendingPath))) {
      // Persist the intent first: an interrupted reset must finish removing
      // old secrets, even if its active pointer has already been removed.
      await write(marker, { state: "resetting" }, true)
      const generations = join(directory, "generations")
      const files = [
        active,
        pendingPath,
        ...(await readdir(generations))
          .filter((name) => /^\d+\.json$/.test(name))
          .map((name) => join(generations, name)),
      ]
      for (const file of files) {
        if (foreign(await read(file))) await rm(file)
      }
      if (process.platform !== "win32") {
        const handle = await open(generations, constants.O_RDONLY)
        try {
          await handle.sync()
        } finally {
          await handle.close()
        }
      }
    }
    // New and already-public profiles are marked too, so subsequent user
    // choices are never mistaken for settings from a pre-0.4.0 version.
    await write(marker, { state: "complete" }, true)
  }
  function generationPath(generation: number) {
    if (!Number.isSafeInteger(generation) || generation < 1) throw new Error("LOGINOM_GENERATION_INVALID")
    return join(directory, "generations", `${generation}.json`)
  }
  async function generations() {
    const names = await readdir(join(directory, "generations"))
    return names.filter((name) => /^\d+\.json$/.test(name)).map((name) => join(directory, "generations", name))
  }
  // A record that cannot be read or decoded stays as it is: startup then restores what it can and reports the rest
  // exactly as without Desktop's protection (`connection-service.ts`). Encoding still fails without Secret Service.
  function readable(file: string) {
    return read(file).catch(() => undefined)
  }
  async function retireOlderGenerations(active: number, files: string[]) {
    for (const file of files) {
      const record = await readable(file)
      if (record && record.generation < active && !("retired" in record.secrets))
        await write(file, { ...record, secrets: { retired: true, at: Date.now() } }, true)
    }
  }
  async function protectDesktopCredentials() {
    if (!codec.retireDesktopSecrets) return
    const activeFile = join(directory, "connection.json")
    const files = await generations()
    const active = await readable(activeFile)
    if (active) await retireOlderGenerations(active.generation, files)
    const pending = await readable(pendingPath)
    if (active && pending && !pending.activationStarted && pending.generation <= active.generation)
      await removeRecords(pendingPath)
    for (const file of [activeFile, pendingPath, ...files]) {
      const record = await readable(file)
      if (!record || !("format" in record.secrets) || record.secrets.protection !== "plaintext") continue
      const secrets = await Promise.resolve(record.secrets)
        .then((value) => codec.decode(value))
        .catch(() => undefined)
      if (secrets) await write(file, { ...record, secrets: await codec.encode(secrets) }, true)
    }
    for (const parent of [directory, join(directory, "generations")]) {
      for (const name of await readdir(parent)) {
        if (abandonedWrite.test(name)) await rm(join(parent, name), { force: true })
      }
    }
  }
  async function decodeRecord(record: ConnectionRecord): Promise<ActiveConnection> {
    if ("retired" in record.secrets) throw new Error("LOGINOM_STORE_INVALID")
    return {
      generation: record.generation,
      revision: record.revision,
      url: record.url,
      ...(record.urlSource ? { urlSource: record.urlSource } : {}),
      username: record.username,
      ...(await codec.decode(record.secrets)),
    }
  }
  async function removeRecords(...paths: string[]) {
    await protectDirectory()
    for (const path of paths) await rm(path, { force: true })
    if (process.platform === "win32") return
    const handle = await open(directory, constants.O_RDONLY)
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  }
  return {
    initialize,
    protectDesktopCredentials,
    async pending(): Promise<ActiveConnection | undefined> {
      const record = await read(pendingPath)
      return record && decodeRecord(record)
    },
    async pendingForStartup(activeGeneration: number) {
      const record = await read(pendingPath)
      if (record?.activationStarted) return { interruptedGeneration: record.generation }
      if (!record || record.generation <= activeGeneration) return
      // Claim older records and clean-shutdown handoffs before returning a candidate to activate.
      const candidate = await decodeRecord(record)
      await write(pendingPath, { ...record, activationStarted: true }, true)
      return candidate
    },
    recordPendingDiscard(notice: { activeGeneration: number; id: string }) {
      return write(discardPath, notice, true)
    },
    async pendingDiscarded(activeGeneration: number) {
      const text = await readText(discardPath)
      if (text === undefined) return
      const record = Option.getOrUndefined(decodeDiscard(text))
      if (!record) throw Error("LOGINOM_STORE_INVALID")
      if (record.activeGeneration === activeGeneration) return record.id ?? `legacy-${activeGeneration}`
    },
    clearPendingDiscard() {
      return removeRecords(discardPath)
    },
    async deferPending(candidate: Pick<ActiveConnection, "generation" | "revision">) {
      const record = await read(pendingPath)
      if (record?.generation !== candidate.generation || record.revision !== candidate.revision)
        throw Error("LOGINOM_STORE_WRITE_FAILED")
      await write(pendingPath, { ...record, activationStarted: undefined }, true)
    },
    async savePending(value: ActiveConnection) {
      await initialize()
      await write(
        pendingPath,
        {
          generation: value.generation,
          revision: value.revision,
          // Publish the request and its restart guard in the same atomic write.
          activationStarted: true,
          url: value.url,
          ...(value.urlSource ? { urlSource: value.urlSource } : {}),
          username: value.username,
          secrets: await codec.encode(value),
        },
        true,
      )
    },
    clearPending(options?: { forgetDiscard: true }) {
      // Cancelling a new save must not bring back an older failure for the same active generation.
      return options?.forgetDiscard ? removeRecords(discardPath, pendingPath) : removeRecords(pendingPath)
    },
    async staged(generation: number) {
      const record = await read(generationPath(generation))
      return record && !("retired" in record.secrets) ? decodeRecord(record) : undefined
    },
    // The last time Linux Desktop erased the secrets of a generation, or nothing: diagnostics no longer know them and
    // must not export what may have been written before (LOG-01). A record retired without the time has not been
    // written since, so its file's time stands for it.
    async retiredAt() {
      await protectDirectory()
      const times = await Promise.all(
        (await generations()).map(async (file) => {
          const record = await readable(file)
          if (!record || !("retired" in record.secrets)) return 0
          return record.secrets.at ?? (await lstat(file)).mtimeMs
        }),
      )
      return Math.max(0, ...times) || undefined
    },
    async latestGeneration() {
      await protectDirectory()
      const names = await readdir(join(directory, "generations"))
      return names.reduce(
        (highest, name) =>
          /^\d+\.json$/.test(name) && Number.isSafeInteger(Number(name.slice(0, -5)))
            ? Math.max(highest, Number(name.slice(0, -5)))
            : highest,
        0,
      )
    },
    async read(): Promise<ActiveConnection | undefined> {
      const record = await read(join(directory, "connection.json"))
      if (!record) return
      return decodeRecord(record)
    },
    async stage(value: ActiveConnection) {
      await initialize()
      const record = {
        generation: value.generation,
        revision: value.revision,
        url: value.url,
        ...(value.urlSource ? { urlSource: value.urlSource } : {}),
        username: value.username,
        secrets: await codec.encode(value),
      }
      await write(generationPath(value.generation), record, false)
    },
    async activate(generation: number) {
      await initialize()
      const record = await read(generationPath(generation))
      if (!record || record.generation !== generation || "retired" in record.secrets)
        throw new Error("LOGINOM_GENERATION_MISSING")
      await write(join(directory, "connection.json"), record, true)
      if (codec.retireDesktopSecrets) await retireOlderGenerations(generation, await generations())
    },
  }
}

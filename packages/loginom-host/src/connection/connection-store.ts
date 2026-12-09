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
  secretServiceKeyLost: Schema.optional(Schema.Literal(true)),
  username: Schema.String,
  secrets: Schema.Union([
    // When Linux Desktop erased them (`retireOlderGenerations`), 0 when that lost no value diagnostics mask; absent on
    // records retired before it was kept.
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
export type ConnectionIdentity = Pick<ConnectionRecord, "generation" | "revision" | "url" | "username">
export type ActiveConnection = ConnectionIdentity & Pick<ConnectionRecord, "urlSource"> & { apiKey: string; password: string }
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(RecordSchema))
const decodeMigration = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ state: Schema.Literals(["resetting", "complete"]) })),
)
const abandonedWrite = /\.json\.[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.tmp$/
const decodeDiscard = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ activeGeneration: Schema.Number, id: Schema.optionalKey(Schema.String) })),
)

function usesSecretService(record: ConnectionRecord) {
  return "protection" in record.secrets && record.secrets.protection === "secret-service"
}

function usesKeychain(record: ConnectionRecord) {
  return "protection" in record.secrets && record.secrets.protection === "keychain"
}

function usesProtectedProfileKey(record: ConnectionRecord) {
  return usesSecretService(record) || usesKeychain(record)
}

// Only the owning host accesses this directory; it is outside renderer stores.
export function connectionStore(directory: string, codec: CredentialCodec = credentials(process.platform)) {
  const activePath = join(directory, "connection.json")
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
  // The erase time moves only when a value that diagnostics mask is lost (owner, 30.11): saving the same password again
  // keeps the logs of the current run in the archive (LOG-01). A value that cannot be read counts as lost.
  async function retireOlderGenerations(active: ConnectionRecord, files: string[]) {
    const kept = await maskedValues(active)
    for (const file of files) {
      const record = await readable(file)
      if (!record || record.generation >= active.generation || "retired" in record.secrets) continue
      const values = await maskedValues(record)
      const lost = !kept || !values || values.some((value) => !kept.includes(value))
      await write(file, { ...record, secrets: { retired: true, at: lost ? Date.now() : 0 } }, true)
    }
  }
  // The secrets `profileSecrets` would mask (4 characters or more), or nothing when they cannot be decoded.
  function maskedValues(record: ConnectionRecord) {
    const secrets = record.secrets
    if ("retired" in secrets) return Promise.resolve(undefined)
    return Promise.resolve(secrets)
      .then((value) => codec.decode(value))
      .then(
        (value) => [value.apiKey, value.password].filter((item) => item.length >= 4),
        () => undefined,
      )
  }
  async function protectDesktopCredentials() {
    if (!codec.retireDesktopSecrets) return
    const activeFile = join(directory, "connection.json")
    const files = await generations()
    const active = await readable(activeFile)
    if (active) await retireOlderGenerations(active, files)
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
    await removeAbandonedWrites()
  }
  async function erasePlaintextAfterKeyLoss() {
    for (const file of [pendingPath, ...(await generations())]) {
      const record = await readable(file)
      if (!record) continue
      const { secrets } = record
      if (!("apiKey" in secrets) && !("protection" in secrets && secrets.protection === "plaintext")) continue
      if (file === pendingPath) await removeRecords(file)
      // Keep the generation reserved and prevent a sealed pending record from reusing this staged generation.
      else await write(file, { ...record, secrets: { retired: true, at: Date.now() } }, true)
    }
  }
  async function abandonedWrites() {
    const parents = [directory, join(directory, "generations")]
    const names = await Promise.all(parents.map(async (parent) => ({ parent, names: await readdir(parent) })))
    return names.flatMap((entry) =>
      entry.names.filter((name) => abandonedWrite.test(name)).map((name) => join(entry.parent, name)),
    )
  }
  async function removeAbandonedWrites() {
    for (const file of await abandonedWrites()) await rm(file, { force: true })
  }
  // Records that still hold a secret. One that cannot be read stays as it is, as everywhere in this store.
  async function heldSecrets() {
    const files = [...(await generations()), pendingPath, join(directory, "connection.json")]
    const held = await Promise.all(
      files.map(async (file) => {
        const record = await readable(file)
        if (!record || "retired" in record.secrets) return false
        return Promise.resolve(record.secrets)
          .then((value) => codec.decode(value))
          .then(
            (value) => Boolean(value.apiKey || value.password),
            () => true,
          )
      }),
    )
    return files.filter((_, index) => held[index])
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
  async function restoreActive() {
    const record = await read(activePath)
    if (!record) return { kind: "unconfigured" } as const
    try {
      return { kind: "active", active: await decodeRecord(record) } as const
    } catch (error) {
      const recoverable = (codec.retireDesktopSecrets && usesSecretService(record)) || usesKeychain(record)
      if (
        !recoverable ||
        !(error instanceof Error) ||
        (error.message !== "LOGINOM_CREDENTIAL_KEY_MISSING" &&
          !(record.secretServiceKeyLost && error.message === "LOGINOM_CREDENTIAL_FORMAT_INVALID"))
      )
        throw error
      return {
        kind: "key-missing",
        record,
        identity: {
          generation: record.generation,
          revision: record.revision,
          url: record.url,
          username: record.username,
        } satisfies ConnectionIdentity,
      } as const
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
    // Whether Desktop 0.4's store still holds what `eraseSecrets` removes.
    async holdsSecrets() {
      await protectDirectory()
      return (await heldSecrets()).length > 0 || (await abandonedWrites()).length > 0
    },
    // Desktop 0.4's store once its connection is in Secret Service (SEC-01, owner 30.11): each record keeps its metadata
    // with empty secrets, so 0.4 after a rollback asks for the password again. Abandoned writes are removed too.
    async eraseSecrets() {
      await protectDirectory()
      await removeAbandonedWrites()
      for (const file of await heldSecrets()) {
        const record = await readable(file)
        if (record) await write(file, { ...record, secrets: await codec.encode({ apiKey: "", password: "" }) }, true)
      }
    },
    async pending(): Promise<ActiveConnection | undefined> {
      const record = await read(pendingPath)
      return record && decodeRecord(record)
    },
    async pendingForStartup(activeGeneration: number, requireSecretService = false) {
      const record = await read(pendingPath)
      if (record?.activationStarted) return { interruptedGeneration: record.generation }
      if (!record || record.generation <= activeGeneration) return
      if (requireSecretService) {
        if (!usesProtectedProfileKey(record)) return
        const staged = await read(generationPath(record.generation))
        if (staged && !usesProtectedProfileKey(staged)) return
      }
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
    async savePending(value: ActiveConnection, missingKeyGeneration?: number) {
      await initialize()
      if (missingKeyGeneration !== undefined) {
        const restored = await restoreActive()
        if (
          restored.kind === "key-missing" &&
          restored.identity.generation === missingKeyGeneration &&
          !restored.record.secretServiceKeyLost
        )
          await write(activePath, { ...restored.record, secretServiceKeyLost: true }, true)
      }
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
    async identity(generation: number) {
      const record = await read(generationPath(generation))
      return record && { url: record.url, username: record.username }
    },
    async staged(generation: number) {
      const record = await read(generationPath(generation))
      return record && !("retired" in record.secrets) ? decodeRecord(record) : undefined
    },
    // Generations Linux Desktop erased: the last time that lost a value diagnostics mask, or nothing, and their logins.
    // Diagnostics no longer know those values and must not export what may have been written before (LOG-01); the
    // logins are still masked. A record retired without the time has not been written since, so its file's time stands.
    async retired() {
      await protectDirectory()
      const records = await Promise.all(
        (await generations()).map(async (file) => {
          const record = await readable(file)
          if (!record || !("retired" in record.secrets)) return []
          return [{ username: record.username, at: record.secrets.at ?? (await lstat(file)).mtimeMs }]
        }),
      )
      return {
        at: Math.max(0, ...records.flat().map((record) => record.at)) || undefined,
        users: records.flat().map((record) => record.username),
      }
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
      const record = await read(activePath)
      if (!record) return
      return decodeRecord(record)
    },
    async restore() {
      const restored = await restoreActive().catch((error: unknown) => ({ kind: "failed", error }) as const)
      if (restored.kind === "key-missing") {
        await removeAbandonedWrites()
        await erasePlaintextAfterKeyLoss()
        return { missingKey: restored.identity }
      }
      if (
        restored.kind === "failed" &&
        restored.error instanceof Error &&
        restored.error.message === "LOGINOM_CREDENTIAL_PROTECTION_UNAVAILABLE"
      )
        throw restored.error
      await protectDesktopCredentials()
      if (restored.kind === "failed") throw restored.error
      return { active: restored.kind === "active" ? restored.active : undefined }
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
      if (codec.retireDesktopSecrets) await retireOlderGenerations(record, await generations())
    },
  }
}

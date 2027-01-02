import { Database } from "bun:sqlite"
import { constants, existsSync, mkdirSync, readdirSync, statSync } from "node:fs"
import { copyFile, mkdir, readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, extname, isAbsolute, join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { NonNegativeInt } from "@opencode/schema/schema"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { Global } from "@opencode/util/global"
import { Effect, Option, Schema } from "effect"
import { ServiceHost } from "./host"
import { decodeLoginomMetadata, type ExportMetadata } from "./loginom-metadata"

const node = Schema.Struct({
  document_id: Schema.NonEmptyString,
  workflow_id: Schema.NonEmptyString,
  node_id: Schema.NonEmptyString,
})
const ExportRecord = Schema.Struct({
  artifact_id: Schema.NonEmptyString,
  destination: Schema.NonEmptyString,
  bytes: NonNegativeInt,
  sha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  verification_id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  node,
})
const storedReceipt = Schema.decodeUnknownSync(Schema.fromJsonString(ExportRecord))
export const missingExportReceipt = "loginomMissingExportReceipt"
export const fullExportDestination = "loginomExportDestination"
const confirmationsFile = "export-confirmations.sqlite"
const uncheckedReceipt = "CASE WHEN json_valid(receipt) THEN json_extract(receipt, '$.reserveUnchecked') END"
const reservedArtifacts = new Map<string, Set<string>>()
type JournalRow = { message: string; receipt: string; unchecked: number | null }

const decodeOutputFiles = Schema.decodeUnknownOption(Schema.Array(Schema.Struct({
  artifact_id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  path: Schema.NonEmptyString,
})))
const readLocalFile = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({
  name: Schema.NonEmptyString,
  localPath: Schema.optionalKey(Schema.NonEmptyString),
})))

export function confirmedLocalExport(file: typeof ExportMetadata.Type, outputFiles: unknown) {
  return Option.getOrUndefined(decodeOutputFiles(outputFiles))?.find((output) =>
    output.artifact_id === file.artifactId && output.name === file.name &&
    isAbsolute(output.path) && basename(output.path) === file.name,
  )?.path
}

export function downloadsFolder(platform: NodeJS.Platform, home: string, userDirs: string) {
  const configured = platform === "linux" ? /^XDG_DOWNLOAD_DIR="(.+)"$/m.exec(userDirs)?.[1] : undefined
  return configured ? configured.replace(/^\$HOME/, home) : join(home, "Downloads")
}

export async function userDownloadsFolder() {
  const config = process.env.XDG_CONFIG_HOME || join(homedir(), ".config")
  const userDirs = await readFile(join(config, "user-dirs.dirs"), "utf8").catch(() => "")
  return downloadsFolder(process.platform, homedir(), userDirs)
}

/** Never overwrites: a taken name gets the next number. */
async function copyBeside(source: string, directory: string, name: string) {
  await mkdir(directory, { recursive: true })
  const extension = extname(name)
  const stem = name.slice(0, name.length - extension.length)
  for (let number = 1; ; number++) {
    const path = join(directory, number === 1 ? name : `${stem} (${number})${extension}`)
    try {
      await copyFile(source, path, constants.COPYFILE_EXCL)
      return path
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    }
  }
}

export function exportSummary(
  messages: readonly SessionMessage.Info[],
  files: readonly (typeof ExportRecord.Type)[],
  options?: { incomplete?: boolean; allowsMetadata?: (artifactID: string) => boolean },
) {
  const known = new Map(files.map((file) => [file.artifact_id, file]))
  const missing = new Set<string>()
  for (const { file, omitted } of copiedExports(messages)) {
    if (known.has(file.artifact_id) || options?.allowsMetadata?.(file.artifact_id) === false) continue
    if (omitted) missing.add(file.artifact_id)
    else known.set(file.artifact_id, file)
  }
  const incomplete = options?.incomplete || [...missing].some((id) => !known.has(id)) || messages.some((message) =>
    message.type === "assistant" && message.content.some((part) => {
      if (part.type !== "tool" || part.state.status !== "completed") return false
      const missing = part.state.metadata?.[missingExportReceipt]
      return typeof missing === "string" && !known.has(missing) && options?.allowsMetadata?.(missing) !== false
    }),
  )
  return { files: [...known.values()], ...(incomplete && { incomplete: true as const }) }
}

export function exportRecord(file: typeof ExportMetadata.Type): typeof ExportRecord.Type {
  return {
    artifact_id: file.artifactId,
    destination: file.destination,
    bytes: file.bytes,
    sha256: file.sha256,
    verification_id: file.verificationId,
    name: file.name,
    node: { document_id: file.node.documentId, workflow_id: file.node.workflowId, node_id: file.node.nodeId },
  }
}

export function* copiedExports(messages: readonly SessionMessage.MediaInfo[]) {
  for (const message of messages) {
    if (message.type !== "assistant") continue
    for (const part of message.content) {
      if (part.type !== "tool" || part.state.status !== "completed" || !part.name.startsWith("loginom_dock_")) continue
      const metadata = decodeLoginomMetadata(part.state.metadata?.loginom)
      const file = metadata?.state === "settled" ? metadata.export : undefined
      if (!file) continue
      const omitted = metadata?.omitted?.["export.destination"] !== undefined
      const full = omitted ? part.state.metadata?.[fullExportDestination] : undefined
      if (typeof full === "string" && full) {
        yield { file: exportRecord({ ...file, destination: full }), omitted: false }
      } else {
        yield { file: exportRecord(file), omitted }
      }
    }
  }
}

export async function copiedExportTurn(
  messages: readonly SessionMessage.Info[],
  promptID: SessionMessage.ID,
  original: (file: typeof ExportRecord.Type) => Promise<typeof ExportRecord.Type | undefined>,
) {
  const prompt = messages[0]
  if (prompt?.type !== "user" || prompt.id !== promptID) return
  const files = new Map<string, typeof ExportRecord.Type>()
  for (const { file, omitted } of copiedExports(messages)) {
    if (files.has(file.artifact_id)) continue
    const receipt = omitted ? await original(file) : file
    if (receipt) files.set(file.artifact_id, receipt)
  }
  return exportSummary(messages, [...files.values()])
}

const turnInput = Schema.Struct({ sessionID: Session.ID, messageID: SessionMessage.ID })
const localFileInput = Schema.Struct({
  sessionID: Session.ID,
  artifactId: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
})

export const exportReceiptsRpc = {
  id: "loginom.exports",
  methods: {
    localFile: {
      input: Schema.toStandardSchemaV1(localFileInput),
      // `sent`: the web service, where `download` sends the file to the person's browser.
      output: Schema.toStandardSchemaV1(
        Schema.NullOr(Schema.Struct({ path: Schema.NonEmptyString, sent: Schema.optionalKey(Schema.Literal(true)) })),
      ),
      errors: {},
    },
    download: {
      input: Schema.toStandardSchemaV1(localFileInput),
      output: Schema.toStandardSchemaV1(Schema.NullOr(Schema.Struct({ path: Schema.NonEmptyString }))),
      errors: {},
    },
    turn: {
      input: Schema.toStandardSchemaV1(turnInput),
      output: Schema.toStandardSchemaV1(Schema.Struct({
        files: Schema.Array(ExportRecord),
        incomplete: Schema.optional(Schema.Literal(true)),
      })),
      errors: { not_found: Schema.toStandardSchemaV1(Schema.Undefined) },
    },
  },
  events: {},
}

export function profileExportReceipts() {
  const previous = join(Global.Path.data, "loginom")
  let root = ServiceHost.storageRoot() ?? previous
  // Keep the entire journal together for CLI profiles that already wrote to the old location.
  if (
    root !== previous &&
    (existsSync(join(previous, "export-receipts")) || existsSync(join(previous, confirmationsFile)))
  )
    root = previous
  return exportReceipts(join(root, "export-receipts"), join(root, confirmationsFile))
}

export function removeExportReceipts(sessionID: string) {
  profileExportReceipts().remove(sessionID)
}

function journalErrorCode(error: unknown) {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined
  return typeof code === "string" && /^(?:E[A-Z0-9_]{1,15}|SQLITE_[A-Z0-9_]{1,48})$/.test(code) ? code : "UNKNOWN"
}

export function exportReceipts(directory: string, confirmationsPath = join(directory, confirmationsFile)) {
  const path = join(directory, "exports.sqlite")
  let legacyPaths: readonly string[] | undefined
  // Older versions partitioned the same session-keyed schema by a hash of the Location.
  const listLegacyPaths = () =>
    readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^[0-9a-f]{64}$/u.test(entry.name))
      .map((entry) => join(directory, entry.name, "exports.sqlite"))
  function* journals(strict = false) {
    const exists = strict ? (file: string) => statSync(file, { throwIfNoEntry: false }) !== undefined : existsSync
    const legacy = exists(directory)
      ? (strict ? listLegacyPaths() : (legacyPaths ??= bestEffort("legacy", listLegacyPaths))) ?? []
      : []
    const confirmations = strict ? [confirmationsPath, ...legacy.map((file) => join(dirname(file), confirmationsFile))] : []
    for (const file of [...legacy, path, ...confirmations]) {
      if (exists(file)) yield file
    }
  }
  function open(file = path, create = true) {
    if (create) mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    const database = new Database(file, { create })
    try {
      // A locked reserve writer must leave the committed first confirmation readable.
      if (create && file === confirmationsPath) database.exec("PRAGMA journal_mode = WAL")
      database.exec(`
        PRAGMA foreign_keys = ON;
        CREATE TABLE IF NOT EXISTS turns (
          session TEXT NOT NULL, message TEXT NOT NULL, PRIMARY KEY (session, message)
        );
        CREATE TABLE IF NOT EXISTS export_artifacts (
          session TEXT NOT NULL, message TEXT NOT NULL, artifact TEXT NOT NULL, receipt TEXT NOT NULL,
          UNIQUE (session, artifact), FOREIGN KEY (session, message) REFERENCES turns ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS export_artifacts_turn ON export_artifacts (session, message);
        CREATE TABLE IF NOT EXISTS inherited_artifacts (
          session TEXT NOT NULL, artifact TEXT NOT NULL, receipt TEXT NOT NULL, PRIMARY KEY (session, artifact)
        );
      `)
      if (file === path) database.exec(`
        CREATE INDEX IF NOT EXISTS export_artifacts_unchecked ON export_artifacts(session)
        WHERE ${uncheckedReceipt} = 1
      `)
      return database
    } catch (error) {
      database.close()
      throw error
    }
  }
  const register = (database: Database, sessionID: string, messageID: string) =>
    database.run("INSERT OR IGNORE INTO turns VALUES (?, ?)", [sessionID, messageID])
  const warnUnavailable = (operation: string, code: string) =>
    Effect.runSync(Effect.logWarning("Loginom export journal unavailable", { operation, code }))
  function bestEffort<Value>(operation: string, run: () => Value) {
    try {
      return run()
    } catch (error) {
      warnUnavailable(operation, journalErrorCode(error))
    }
  }
  function lookup(file: string, sessionID: string, artifactID: string) {
    try {
      if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return null
      using database = new Database(file, { readonly: true })
      return database.query<JournalRow, [string, string]>(
        `SELECT message, receipt, ${uncheckedReceipt} AS unchecked
         FROM export_artifacts WHERE session = ? AND artifact = ?`,
      ).get(sessionID, artifactID) ?? null
    } catch (error) {
      const code = journalErrorCode(error)
      if (code === "ENOTDIR") return null
      warnUnavailable("lookup", code)
    }
  }
  const reserveKey = (sessionID: string) => JSON.stringify([confirmationsPath, sessionID])

  function clearConfirmation(sessionID: string, artifactID: string) {
    const cleared = bestEffort("clear confirmation", () => {
      using database = open(confirmationsPath)
      database.run("DELETE FROM export_artifacts WHERE session = ? AND artifact = ?", [sessionID, artifactID])
      return true
    })
    if (!cleared) return
    const key = reserveKey(sessionID)
    const reserved = reservedArtifacts.get(key)
    reserved?.delete(artifactID)
    if (!reserved?.size) reservedArtifacts.delete(key)
  }

  function reconcileUnchecked(sessionID: string) {
    const rows = bestEffort("lookup unchecked exports", () => {
      if (!existsSync(path)) return []
      using database = new Database(path, { readonly: true })
      return database.query<JournalRow & { artifact: string }, [string]>(
        `SELECT artifact, message, receipt, 1 AS unchecked FROM export_artifacts
         WHERE session = ? AND ${uncheckedReceipt} = 1`,
      ).all(sessionID)
    }) ?? []

    for (const row of rows) {
      const first = lookup(confirmationsPath, sessionID, row.artifact)
      if (first === undefined) return
      const changed = bestEffort("reconcile export", () => {
        using database = open(path, false)
        return database.transaction(() => {
          if (first) register(database, sessionID, first.message)
          return database.run(
            `UPDATE export_artifacts SET message = ?, receipt = COALESCE(?, json_remove(receipt, '$.reserveUnchecked'))
             WHERE session = ? AND artifact = ? AND receipt = ?`,
            [first?.message ?? row.message, first?.receipt ?? null, sessionID, row.artifact, row.receipt],
          ).changes
        })()
      })
      if (changed && first) clearConfirmation(sessionID, row.artifact)
    }
  }

  function localFile({ sessionID, artifactId, name }: typeof localFileInput.Type) {
    // Only a live producer can write this field, and a fork or imported transcript cannot supply it.
    reconcileUnchecked(sessionID)
    const row = lookup(path, sessionID, artifactId)
    if (!row || row.unchecked) return null
    return bestEffort("localFile", () => {
      const local = readLocalFile(row.receipt)
      return local.name === name && local.localPath ? { path: local.localPath } : null
    }) ?? null
  }

  return {
    start(sessionID: string, messageID: string) {
      bestEffort("start", () => {
        using database = open()
        register(database, sessionID, messageID)
      })
    },
    record(sessionID: string, messageID: string, receipt: typeof ExportRecord.Type, localPath?: string) {
      const artifactID = receipt.artifact_id
      let stored = lookup(path, sessionID, artifactID)
      if (stored?.unchecked) {
        reconcileUnchecked(sessionID)
        stored = lookup(path, sessionID, artifactID)
        if (stored?.unchecked) return "duplicate"
      }
      const pending = lookup(confirmationsPath, sessionID, artifactID)
      const key = reserveKey(sessionID)
      // A known reserve entry must wait for its original row. An older, unreadable reserve cannot
      // veto a new primary write, but that write needs a check before it establishes ownership.
      const knownReserve = pending === undefined && reservedArtifacts.get(key)?.has(artifactID)
      if (!stored && !pending && (stored === undefined || knownReserve)) return "unavailable"
      const first = stored ?? pending ?? {
        message: messageID,
        receipt: JSON.stringify({ ...receipt, localPath, ...(pending === undefined && { reserveUnchecked: true }) }),
      }
      const outcome = bestEffort("record", () => {
        using database = open()
        return database.transaction(() => {
          register(database, sessionID, messageID)
          if (stored) return "duplicate"
          register(database, sessionID, first.message)
          const result = database.run("INSERT OR IGNORE INTO export_artifacts VALUES (?, ?, ?, ?)", [
            sessionID, first.message, artifactID, first.receipt,
          ])
          return pending || result.changes === 0 ? "duplicate" : "recorded"
        })()
      })
      if (outcome !== undefined && pending) clearConfirmation(sessionID, artifactID)
      if (stored || pending || outcome !== undefined) return outcome ?? "duplicate"
      if (pending === undefined) return "unavailable"
      const confirmed = bestEffort("confirm", () => {
        using database = open(confirmationsPath)
        return database.transaction(() => {
          register(database, sessionID, first.message)
          return database.run("INSERT OR IGNORE INTO export_artifacts VALUES (?, ?, ?, ?)", [
            sessionID, first.message, artifactID, first.receipt,
          ]).changes
        })()
      })
      if (confirmed === undefined) return "unavailable"
      const reserved = reservedArtifacts.get(key) ?? new Set<string>()
      reserved.add(artifactID)
      reservedArtifacts.set(key, reserved)
      return confirmed === 0 ? "duplicate" : undefined
    },
    turn({ sessionID, messageID }: typeof turnInput.Type) {
      reconcileUnchecked(sessionID)
      const files = new Map<string, typeof ExportRecord.Type>()
      let found = false
      let incomplete = false
      for (const file of journals()) {
        const receipts = bestEffort("turn", () => {
          using database = new Database(file, { readonly: true })
          if (!database.query("SELECT 1 FROM turns WHERE session = ? AND message = ?").get(sessionID, messageID))
            return undefined
          return database
            .query<{ receipt: string; unchecked: number | null }, [string, string]>(
              `SELECT receipt, ${uncheckedReceipt} AS unchecked FROM export_artifacts
               WHERE session = ? AND message = ? ORDER BY rowid`,
            )
            .all(sessionID, messageID)
            .map(({ receipt, unchecked }) => unchecked ? undefined : storedReceipt(receipt))
        })
        if (!receipts) continue
        found = true
        for (const receipt of receipts) {
          if (receipt) files.set(receipt.artifact_id, receipt)
          else incomplete = true
        }
      }
      if (found) return { files: [...files.values()], ...(incomplete && { incomplete: true as const }) }
    },
    allowsMetadata({ sessionID, messageID }: typeof turnInput.Type, artifactID: string) {
      const row = lookup(path, sessionID, artifactID)
      return !row || (!row.unchecked && row.message === messageID)
    },
    localFile,
    /** Copies this conversation's own export into `directory`, under a free name. */
    async download(input: typeof localFileInput.Type, directory: string) {
      const file = localFile(input)
      return file ? { path: await copyBeside(file.path, directory, input.name) } : null
    },
    original(sessionID: string, copied: typeof ExportRecord.Type) {
      reconcileUnchecked(sessionID)
      for (const file of journals()) {
        const original = bestEffort("original", () => {
          using database = new Database(file, { readonly: true })
          const parameters = [sessionID, copied.artifact_id] as const
          const own = database.query<{ receipt: string }, [string, string]>(
            `SELECT receipt FROM export_artifacts
             WHERE session = ? AND artifact = ? AND COALESCE(${uncheckedReceipt}, 0) = 0`,
          ).get(...parameters)
          const row = own ?? (database.query("SELECT 1 FROM sqlite_master WHERE name = 'inherited_artifacts'").get()
            ? database.query<{ receipt: string }, [string, string]>(
                "SELECT receipt FROM inherited_artifacts WHERE session = ? AND artifact = ?",
              ).get(...parameters)
            : undefined)
          if (!row) return
          const receipt = storedReceipt(row.receipt)
          return isDeepStrictEqual(receipt, { ...copied, destination: receipt.destination }) ? receipt : undefined
        })
        if (original) return original
      }
    },
    inherit(sessionID: string, files: readonly (typeof ExportRecord.Type)[]) {
      if (files.length === 0) return
      bestEffort("inherit", () => {
        using database = open()
        const insert = database.query("INSERT OR IGNORE INTO inherited_artifacts VALUES (?, ?, ?)")
        database.transaction(() => {
          for (const file of files) insert.run(sessionID, file.artifact_id, JSON.stringify(file))
        })()
      })
    },
    remove(sessionID: string) {
      const databases: Database[] = []
      try {
        for (const file of journals(true)) {
          const database = open(file, false)
          databases.push(database)
          // Reserve every journal before deleting any rows. EXCLUSIVE also rules out a reader blocking COMMIT.
          database.exec("BEGIN EXCLUSIVE")
        }
        for (const database of databases) {
          database.run("DELETE FROM turns WHERE session = ?", [sessionID])
          database.run("DELETE FROM inherited_artifacts WHERE session = ?", [sessionID])
        }
        for (const database of databases) database.exec("COMMIT")
      } catch (error) {
        throw new Error(`Loginom export journal unavailable (${journalErrorCode(error)})`)
      } finally {
        // Closing a connection rolls back any uncommitted changes.
        for (const database of databases) database.close()
      }
      reservedArtifacts.delete(reserveKey(sessionID))
    },
  }
}

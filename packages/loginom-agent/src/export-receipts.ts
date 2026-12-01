import { Database } from "bun:sqlite"
import { existsSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { NonNegativeInt } from "@opencode/schema/schema"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { Effect, Schema } from "effect"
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
// The first confirmation of an artifact publishes its card even when the journal refuses the write. Later confirmations
// are repeats whatever the journal says, and the receipt is journaled for the first turn once the journal accepts it.
// Kept per journal and session for the process: a Runtime artifact ID dies with the process, while the idle sweep can
// rebuild the Location plugin that owns the journal.
type Confirmation = { message: string; receipt: typeof ExportRecord.Type; journaled: boolean }
const confirmed = new Map<string, Map<string, Confirmation>>()

export function exportSummary(
  messages: readonly SessionMessage.Info[] | undefined,
  files: readonly (typeof ExportRecord.Type)[],
) {
  const known = new Set(files.map((file) => file.artifact_id))
  const incomplete = !messages || messages.some((message) =>
    message.type === "assistant" && message.content.some((part) => {
      if (part.type !== "tool" || part.state.status !== "completed") return false
      const missing = part.state.metadata?.[missingExportReceipt]
      return typeof missing === "string" && !known.has(missing)
    }),
  )
  return { files, ...(incomplete && { incomplete: true as const }) }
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

export async function copiedExportTurn(
  messages: readonly SessionMessage.Info[],
  promptID: SessionMessage.ID,
  original: (file: typeof ExportRecord.Type) => Promise<typeof ExportRecord.Type | undefined>,
) {
  const prompt = messages[0]
  if (prompt?.type !== "user" || prompt.id !== promptID) return
  const files = new Map<string, typeof ExportRecord.Type>()
  for (const message of messages.slice(1)) {
    if (message.type !== "assistant") continue
    for (const part of message.content) {
      if (part.type !== "tool" || part.state.status !== "completed" || !part.name.startsWith("loginom_dock_")) continue
      const metadata = decodeLoginomMetadata(part.state.metadata?.loginom)
      const file = metadata?.state === "settled" ? metadata.export : undefined
      if (!file || files.has(file.artifactId)) continue
      const copy = exportRecord(file)
      const receipt = metadata?.omitted?.["export.destination"] ? await original(copy) : copy
      if (!receipt) return
      files.set(file.artifactId, receipt)
    }
  }
  return { files: [...files.values()] }
}

const turnInput = Schema.Struct({ sessionID: Session.ID, messageID: SessionMessage.ID })

export const exportReceiptsRpc = {
  id: "loginom.exports",
  methods: {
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

export function exportReceipts(directory: string) {
  const path = join(directory, "exports.sqlite")
  function open() {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const database = new Database(path)
    try {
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
      `)
      return database
    } catch (error) {
      database.close()
      throw error
    }
  }
  const register = (database: Database, sessionID: string, messageID: string) =>
    database.run("INSERT OR IGNORE INTO turns VALUES (?, ?)", [sessionID, messageID])
  function bestEffort<Value>(operation: string, run: () => Value) {
    try {
      return run()
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error && typeof error.code === "string" &&
        /^(?:E[A-Z0-9_]{1,15}|SQLITE_[A-Z0-9_]{1,48})$/.test(error.code)
          ? error.code
          : "UNKNOWN"
      Effect.runSync(Effect.logWarning("Loginom export journal unavailable", { operation, code }))
    }
  }
  return {
    start(sessionID: string, messageID: string) {
      bestEffort("start", () => {
        using database = open()
        register(database, sessionID, messageID)
      })
    },
    record(sessionID: string, messageID: string, receipt: typeof ExportRecord.Type) {
      const key = JSON.stringify([path, sessionID])
      const session = confirmed.get(key) ?? new Map<string, Confirmation>()
      confirmed.set(key, session)
      const first = session.get(receipt.artifact_id)
      const entry = first ?? { message: messageID, receipt, journaled: false }
      session.set(receipt.artifact_id, entry)
      const outcome = bestEffort("record", () => {
        using database = open()
        return database.transaction(() => {
          register(database, sessionID, messageID)
          if (entry.journaled) return "duplicate"
          register(database, sessionID, entry.message)
          const result = database.run("INSERT OR IGNORE INTO export_artifacts VALUES (?, ?, ?, ?)", [
            sessionID, entry.message, receipt.artifact_id, JSON.stringify(entry.receipt),
          ])
          return result.changes === 0 ? "duplicate" : "recorded"
        })()
      })
      entry.journaled ||= outcome !== undefined
      return first ? "duplicate" : outcome
    },
    turn({ sessionID, messageID }: typeof turnInput.Type) {
      if (!existsSync(path)) return undefined
      return bestEffort("turn", () => {
        using database = new Database(path, { readonly: true })
        if (!database.query("SELECT 1 FROM turns WHERE session = ? AND message = ?").get(sessionID, messageID))
          return undefined
        const rows = database
          .query<{ receipt: string }, [string, string]>(
            "SELECT receipt FROM export_artifacts WHERE session = ? AND message = ? ORDER BY rowid",
          )
          .all(sessionID, messageID)
        return { files: rows.map(({ receipt }) => storedReceipt(receipt)) }
      })
    },
    original(sessionID: string, copied: typeof ExportRecord.Type) {
      if (!existsSync(path)) return undefined
      return bestEffort("original", () => {
        using database = new Database(path, { readonly: true })
        const row = database.query<{ receipt: string }, [string, string]>(
          "SELECT receipt FROM export_artifacts WHERE session = ? AND artifact = ?",
        ).get(sessionID, copied.artifact_id)
        if (!row) return
        const receipt = storedReceipt(row.receipt)
        return isDeepStrictEqual(receipt, { ...copied, destination: receipt.destination }) ? receipt : undefined
      })
    },
    remove(sessionID: string) {
      confirmed.delete(JSON.stringify([path, sessionID]))
      if (!existsSync(path)) return
      bestEffort("remove", () => {
        using database = open()
        database.run("DELETE FROM turns WHERE session = ?", [sessionID])
      })
    },
  }
}

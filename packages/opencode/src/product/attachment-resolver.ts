import {
  attachmentReceiptID,
  attachmentReceiptSource,
  bindAttachmentReceipt,
  createAttachmentReceipt,
} from "@loginom-ai-agent/loginom-host/attachment-receipt"
import { inputGroupIssue, type InputGroupIssue } from "@loginom-ai-agent/loginom-host/inputs"
import { stat } from "node:fs/promises"
import path from "path"
import { fileURLToPath } from "url"
import { Effect, Schema } from "effect"
import { and, eq, sql } from "drizzle-orm"
import { Database } from "@opencode-ai/core/database/database"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { MessageTable, PartTable } from "@opencode-ai/core/session/sql"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import type { MessageID, SessionID } from "@/session/schema"
import { attachmentContext, attachmentPreview } from "@/util/attachment-preview"
import { decodeDataUrl } from "@/util/data-url"
import { fileSnapshot } from "@/util/file-snapshot"

const PACKAGE_MIME = "application/x-loginom-package"
const LARGE_LOCAL_FILE_BYTES = 16 * 1024 * 1024

export function isLoginomPackage(mime: string, filename?: string) {
  return mime.toLowerCase().split(";")[0] === PACKAGE_MIME || filename?.toLowerCase().endsWith(".lgp") === true
}

export function loginomAdmissionFile(part: Pick<FileDraft, "filename" | "mime" | "url">) {
  if (!part.filename || isLoginomPackage(part.mime, part.filename) || part.mime === "application/x-directory") return []
  const match = part.url.match(/^data:([^,]*);base64,([A-Za-z0-9+/=]*)$/)
  if (!match || isLoginomPackage(match[1])) return []
  return [{ name: part.filename, data: match[2] }]
}

export function describeInputGroupIssue(issue: InputGroupIssue) {
  if (issue.type === "too_many") return `${issue.actual} > ${issue.limit} files (limit ${issue.limit} per message)`
  return `same filename ignoring case: ${JSON.stringify(issue.name)}`
}

export function inputGroupErrorMessage(issue: InputGroupIssue) {
  const guidance = issue.type === "too_many" ? "Split the files across messages." : "Rename the duplicate files."
  return `Loginom attachments: ${describeInputGroupIssue(issue)}. ${guidance}`
}

export class LoginomAttachmentGroupError extends Schema.TaggedErrorClass<LoginomAttachmentGroupError>()(
  "LoginomAttachmentGroupError",
  { message: Schema.String },
) {}

type Draft<T> = T extends SessionV1.Part ? Omit<T, "id"> & { id?: string } : never
type FileDraft = Omit<SessionV1.FilePart, "id" | "sessionID" | "messageID"> & { id?: string }
type Owner = { messageID: MessageID; sessionID: SessionID }
type PreflightOptions = { includeLocalTextFiles?: boolean }

export function preflightAttachmentGroup(files: readonly FileDraft[], options?: PreflightOptions) {
  return preflightError(files.map((file) => preflightCandidate(file, options)))
}

export function preflightPromptAttachmentGroup(files: readonly FileDraft[]) {
  return Effect.gen(function* () {
    const candidates = yield* Effect.forEach(files, (file) =>
      Effect.gen(function* () {
        const candidate = preflightCandidate(file)
        const url = candidate?.url
        if (!url || url.search || url.hash) return candidate

        const info = yield* Effect.tryPromise(() => stat(fileURLToPath(url))).pipe(
          Effect.orElseSucceed(() => undefined),
        )
        if (info?.isDirectory() || (info?.isFile() && info.size > LARGE_LOCAL_FILE_BYTES)) return undefined
        return candidate
      }),
    )
    const error = preflightError(candidates)
    if (error) return yield* error
  })
}

function preflightCandidate(file: FileDraft, options?: PreflightOptions): { name: string; url?: URL } | undefined {
  if (file.source?.type === "resource") return
  if (file.url.startsWith("data:")) return loginomAdmissionFile(file)[0]
  if (!file.url.startsWith("file:") || !file.filename) return
  const parsed = URL.canParse(file.url) ? new URL(file.url) : undefined
  if (
    file.mime === "application/x-directory" ||
    isLoginomPackage(file.mime, file.filename) ||
    (parsed && isLoginomPackage(file.mime, parsed.pathname)) ||
    attachmentReceiptID(file.source?.text.value)
  )
    return
  if (file.mime === "text/plain") {
    if (parsed?.search || parsed?.hash) return
    // Outside standalone mode, only explicit CLI attachments count as local text files.
    if (!options?.includeLocalTextFiles && !process.env.LOGINOM_AI_AGENT_CLI_ROOT) return
  }
  return { name: file.filename, url: parsed }
}

function preflightError(candidates: readonly ({ name: string } | undefined)[]) {
  const issue = inputGroupIssue(candidates.filter((candidate) => candidate !== undefined))
  if (issue) return new LoginomAttachmentGroupError({ message: inputGroupErrorMessage(issue) })
}

export const attachmentResolver = {
  mentionMime: (filepath: string) => (FSUtil.mimeType(filepath) === PACKAGE_MIME ? PACKAGE_MIME : "text/plain"),

  packageParts(part: FileDraft, filepath: string, owner: Owner): Draft<SessionV1.Part>[] | undefined {
    if (!isLoginomPackage(part.mime, filepath)) return undefined
    return [
      { ...owner, type: "text", synthetic: true, text: `Attached Loginom package path: ${filepath}` },
      { ...part, mime: PACKAGE_MIME, filename: part.filename ?? path.basename(filepath), ...owner },
    ]
  },

  // Local file receipts reach the model as bounded references, without file bytes.
  referenceParts: Effect.fnUntraced(function* (part: FileDraft, filepath: string, url: URL, owner: Owner) {
    const receiptID = attachmentReceiptID(part.source?.type === "file" ? part.source.text.value : undefined)
    const info = receiptID ? undefined : yield* Effect.promise(() => stat(filepath).catch(() => undefined))
    if (!receiptID && !(info?.isFile() && info.size > LARGE_LOCAL_FILE_BYTES && !url.search && !url.hash))
      return undefined
    if (url.search || url.hash) return yield* Effect.die(Error("LOGINOM_INPUT_INVALID"))
    const source = receiptID
      ? part.source
      : attachmentReceiptSource(yield* Effect.promise(() => createAttachmentReceipt(filepath)))
    const id = attachmentReceiptID(source?.type === "file" ? source.text.value : undefined)!
    const guidance =
      part.mime === "application/octet-stream" || part.mime === "application/vnd.ms-excel"
        ? "Use loginom_file_admit for verified delivery, or explain if the format is unsupported."
        : "Use loginom_file_profile before reading or admission; then scan, sample and validate the scenario on the sample before delivering the full file."
    const parts: Draft<SessionV1.Part>[] = [
      {
        ...owner,
        type: "text",
        synthetic: true,
        text: `Attached local data reference: ${filepath}. ${guidance} No file bytes are included in this message.`,
      },
      // References are represented to the provider by the bounded text above.
      // Keep CSV/XLSX paths out of provider file/download handling.
      { ...part, mime: "text/plain", source, ...owner },
    ]
    return {
      parts,
      bind: Effect.promise(() =>
        bindAttachmentReceipt(id, filepath, { session: owner.sessionID, message: owner.messageID }),
      ),
    }
  }),

  dataContext: (url: string, fsys: FSUtil.Interface) =>
    attachmentContext(decodeDataUrl(url)).pipe(Effect.provideService(FSUtil.Service, fsys)),

  // Use the same original-user snapshot for model context and admission.
  // Line references never authorize transferring the rest of the file.
  snapshot: Effect.fnUntraced(function* (input: {
    filepath: string
    url: URL
    filename?: string
    hasAttachments: boolean
  }) {
    if (
      !process.env.LOGINOM_AI_AGENT_CLI_ROOT ||
      input.url.search ||
      input.url.hash ||
      !input.filename ||
      input.hasAttachments
    )
      return undefined
    const bytes = yield* Effect.promise(() => fileSnapshot(input.filepath))
    return {
      text: attachmentPreview(bytes.toString("utf8")),
      dataUrl: (mime: string) => `data:${mime};base64,${bytes.toString("base64")}`,
    }
  }),

  // Compacted messages still own the canonical data URLs used by saved snapshot links.
  retainCompacted: Effect.fnUntraced(function* (
    db: Database.Service["Service"]["db"],
    fsys: FSUtil.Interface,
    sessionID: SessionID,
  ) {
    const attachments = yield* db
      .select({ url: sql<string>`json_extract(${PartTable.data}, '$.url')` })
      .from(MessageTable)
      .innerJoin(PartTable, eq(PartTable.message_id, MessageTable.id))
      .where(
        and(
          eq(MessageTable.session_id, sessionID),
          sql`json_extract(${MessageTable.data}, '$.role') = 'user'`,
          sql`json_extract(${PartTable.data}, '$.type') = 'file'`,
          sql`json_extract(${PartTable.data}, '$.mime') = 'text/plain'`,
        ),
      )
      .all()
      .pipe(Effect.orDie)
    yield* Effect.forEach(
      new Set(
        attachments.map((part) => part.url).filter((url) => URL.canParse(url) && new URL(url).protocol === "data:"),
      ),
      (url) => attachmentContext(decodeDataUrl(url)),
      { discard: true },
    ).pipe(Effect.provideService(FSUtil.Service, fsys))
  }),

  // Subtasks receive text, so retain attachment context after template and shell expansion.
  subtaskText: (part: { type: string; text?: string; ignored?: boolean; mime?: string; url?: string }): string[] => {
    if (part.type === "text") return part.ignored ? [] : [part.text ?? ""]
    if (part.mime === PACKAGE_MIME && part.url?.startsWith("file:"))
      return [`Attached Loginom package path: ${fileURLToPath(part.url)}`]
    return []
  },
}

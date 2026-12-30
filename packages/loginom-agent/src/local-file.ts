// Local data files for Loginom: authorization, byte or reference admission and the `loginom_file_admit` tool (B2.5a).
// Ported from 0.4 `packages/opencode/src/tool/loginom-local-file.ts` and the tool in
// `packages/opencode/src/product/tool-contributor.ts`: the order of checks and the error texts are 0.4's. OpenCode 2
// gives a plugin its tool context, `permission.assert` and the session's context messages instead of 0.4's services.
import { NetworkGate } from "@loginom-ai-agent/product/network-gate"
import { createHash, randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { access, realpath, stat } from "node:fs/promises"
import { basename, dirname, isAbsolute, join, parse, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { fileError, hostErrorText, scenarioErrorText } from "@loginom-ai-agent/loginom-host/errors"
import {
  inspectReferenceFile,
  openReferenceFile,
  type FileReference,
  type ReferenceSnapshot,
} from "@loginom-ai-agent/loginom-host/file-reference"
import { maxPackageBytes } from "@loginom-ai-agent/loginom-host/package-schema"
import type { Plugin } from "@opencode/plugin"
import type { SessionContext } from "@opencode/plugin/promise/session"
import type { Info, ToolContext } from "@opencode/plugin/promise/tool"
import { Tool } from "@opencode/schema/tool"
import { FSUtil } from "@opencode/util/fs-util"
import { Option, Schema } from "effect"
import { exactFileDigest, matchesExactWorkbookBytes, MAX_BYTE_ADMISSION } from "./file-profile-core"
import { fileSnapshot } from "./file-snapshot"
import { askWithdrawn } from "./permissions"

const sampleReceipt = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ path: Schema.String, manifest: Schema.Struct({ sha256: Schema.String }) })),
)
// Plugin storage (B2.5d): the identity of a file the user attached, kept with its message (0.4 attachment receipt), and
// the attachments a compaction carried past its summary.
const receiptKey = (sessionID: string, messageID: string, uri: string) =>
  `attachment-receipt:${sessionID}:${messageID}:${uri}`
const carriedKey = (sessionID: string, compactionID: string) => `compacted-attachments:${sessionID}:${compactionID}`
// Owner decision attachment-upload-consent: a file the user attached is consent to deliver it to Loginom. Kept per
// admitted artifact; another file still asks "Загрузить в Loginom".
const uploadConsentKey = (sessionID: string, artifactId: string) => `upload-consent:${sessionID}:${artifactId}`
const decodeArtifactId = Schema.decodeUnknownOption(Schema.Struct({ artifact_id: Schema.String }))
const AttachmentReceipt = Schema.Struct({
  canonical_path: Schema.String,
  size: Schema.Number,
  mtime: Schema.Number,
  ctime: Schema.Number,
  file_id: Schema.String,
})
const decodeReceipt = Schema.decodeUnknownOption(AttachmentReceipt)
const decodePackageReceipt = Schema.decodeUnknownOption(
  Schema.Struct({
    ...AttachmentReceipt.fields,
    mtime_ns: Schema.String,
    ctime_ns: Schema.String,
  }),
)
const decodeCarried = Schema.decodeUnknownOption(
  Schema.Array(Schema.Struct({ message: Schema.String, uri: Schema.String })),
)
// The 0.5 composer sends a path attachment as a text line and `metadata.attachments`, not as a file of the message.
const decodePathAttachments = Schema.decodeUnknownOption(
  Schema.Struct({ attachments: Schema.Array(Schema.Struct({ path: Schema.String })) }),
)
const pathAttachments = (metadata: unknown) =>
  Option.match(decodePathAttachments(metadata), {
    onNone: () => [],
    onSome: (value) => value.attachments.flatMap((file) => (isAbsolute(file.path) ? [pathToFileURL(file.path).href] : [])),
  })

const attachmentHint = ". Для CLI передайте файл через --file; в Desktop/TUI приложите файл к сообщению."
// Metadata key of a rules-only check (0.4 `checkDeny`): this module's `permission.evaluate` hook settles it without
// asking. A configured deny is decided before plugin hooks run, so it still fails the check.
const check = "loginom.local-file.check"
const queuedReference = "loginom_queued_file_reference"

export type ReferenceHost = {
  reserveReference(userMessage: string, name: string, snapshot: ReferenceSnapshot): Promise<FileReference>
  admitReference(reference: FileReference): Promise<unknown>
  discardReference(grant: string): Promise<unknown>
}
export type AdmitHost = ReferenceHost & {
  admit(userMessage: string, files: { name: string; data: string }[]): Promise<unknown>
}
/** The Host run that serves a session's current task, and the task's user message (0.4 `turnLifecycle`; B2.3). */
export type Lease = { host: AdmitHost & { readonly generation: number }; userMessage: string }
type Authorized = { sourcePath: string; canonicalPath: string; verifyAttachment?: (bytes?: Buffer) => Promise<unknown> }

function addQueuedReferences(event: SessionContext) {
  event.messages = event.messages.map((message) => {
    if (message.role !== "user" || !message.metadata) return message
    const { [queuedReference]: text, ...metadata } = message.metadata
    if (typeof text !== "string" || !text) return message
    return { ...message, metadata, content: [{ type: "text", text }, ...message.content] }
  })
}

const admittedReferences = new WeakMap<ReferenceHost, Map<string, { sourcePath: string; artifact: unknown }>>()

/** Local file admission for one plugin instance; `profiles` holds `file-profiles/<session>` of the file tools. */
export async function localFiles(
  plugin: Pick<Plugin.Context, "location" | "permission" | "session" | "storage">,
  profiles: string,
) {
  const token = randomUUID()
  await plugin.permission.hook("evaluate", (event) => {
    if (event.metadata?.[check] === token && event.effect === "ask") event.effect = "allow"
  })
  // Attachment receipts (0.4 `createAttachmentReceipt`, B2.5d): the identity of each file the user attached by its path,
  // taken when the prompt is admitted and kept with its message. The attachment then authorizes that file only while it
  // is unchanged, and is checked again before the file is admitted.
  await plugin.session.hook("prompt", async (event) => {
    const references = [...(event.prompt.files ?? []).map((file) => file.uri), ...pathAttachments(event.metadata)].flatMap(
      (uri) => {
        const path = attachedPath(uri)
        return path ? [{ uri, path, text: referenceText(path) }] : []
      },
    )
    await Promise.all(
      references.map(async ({ uri, path }) => {
        const key = receiptKey(event.sessionID, event.messageID, uri)
        if (event.operation === "edit" && (await plugin.storage.get(key)) !== undefined) return
        const identity = await inspectReferenceFile(path).catch(() => undefined)
        if (identity) await plugin.storage.set(key, identity)
      }),
    )
    const text = references.flatMap(({ text }) => (text ? [text] : [])).join("\n\n")
    if (event.metadata) delete event.metadata[queuedReference]
    if (text) event.metadata = { ...event.metadata, [queuedReference]: text }
  })
  await plugin.session.hook("context", addQueuedReferences)
  // A compaction keeps the attachments of the messages it summarizes, as 0.4 replayed their prompt (B2.5d). The hook runs
  // while the compaction is open, before its summary is written; once completed, its message heads the session's
  // context, and only then do the attachments it carried count. A failed or reverted compaction never heads it.
  await plugin.session.hook("compaction", async (event) => {
    const history = await plugin.session.context({ sessionID: event.sessionID })
    addQueuedReferences(event)
    const open = history.findLast((message) => message.type === "compaction" && message.status === "running")
    if (open)
      await plugin.storage.set(carriedKey(event.sessionID, open.id), await attachments(event.sessionID, history))
  })
  // The attachments of the session's context: what its leading compaction carried and what its user messages attach.
  // The context starts at the latest completed compaction, and only a compaction's message has an entry.
  const attachments = async (sessionID: string, history: Awaited<ReturnType<typeof plugin.session.context>>) => {
    const head = history[0]
    const carried = head
      ? Option.getOrElse(decodeCarried(await plugin.storage.get(carriedKey(sessionID, head.id))), () => [])
      : []
    return [
      ...carried,
      ...history.flatMap((message) =>
        message.type !== "user"
          ? []
          : [
              ...(message.files ?? []).flatMap((file) =>
                file.source.type === "uri" ? [{ message: message.id, uri: file.source.uri }] : [],
              ),
              ...pathAttachments(message.metadata).map((uri) => ({ message: message.id, uri })),
            ],
      ),
    ]
  }
  const ask = (
    call: ToolContext,
    input: { action: string; resources: string[]; save?: string[]; metadata?: Record<string, unknown> },
  ) => askWithdrawn(plugin.permission, call, input)

  // Large files cross private IPC only as backend-authorized original references.
  const admitReference = async (
    path: string,
    call: ToolContext,
    host: ReferenceHost,
    userMessage: string,
    authorized?: Authorized,
  ) => {
    const source = authorized ?? (await authorize(path, call))
    const result = await (async () => {
      const identity = await inspectReferenceFile(source.sourcePath)
      if (identity.canonical_path !== source.canonicalPath) throw Error("LOGINOM_FILE_CHANGED")
      const sha256 = await exactFileDigest(identity, join(profiles, call.sessionID))
      if (call.signal.aborted) throw Error("LOGINOM_UPLOAD_CANCELLED")
      const reference = await host.reserveReference(userMessage, basename(source.canonicalPath), {
        ...identity,
        sha256: sha256 ?? null,
      })
      if (call.signal.aborted) {
        await host.discardReference(reference.grant)
        throw Error("LOGINOM_UPLOAD_CANCELLED")
      }
      // Once commit starts its reply may be lost. Retain the grant for an
      // exact retry or confirmed Host shutdown rather than discarding it here.
      const artifact = await host.admitReference(reference)
      return { sourcePath: source.sourcePath, artifact }
    })().catch((error) => {
      throw Error(scenarioErrorText(fileError(error)) + " Путь: " + source.sourcePath)
    })
    if (source.verifyAttachment) await source.verifyAttachment()
    return result
  }

  const admit = async (path: string, call: ToolContext, host: AdmitHost, userMessage: string) => {
    const source = await authorize(path, call)
    const result = await admitAuthorized(source, path, call, host, userMessage)
    const artifact = Option.getOrUndefined(decodeArtifactId(result.artifact))
    if (source.attached && artifact) await plugin.storage.set(uploadConsentKey(call.sessionID, artifact.artifact_id), true)
    return result
  }
  const uploadConsented = async (sessionID: string, artifactId: string) =>
    (await plugin.storage.get(uploadConsentKey(sessionID, artifactId))) === true

  const admitAuthorized = async (
    source: Awaited<ReturnType<typeof authorize>>,
    path: string,
    call: ToolContext,
    host: AdmitHost,
    userMessage: string,
  ) => {
    if (source.canonicalPath.toLowerCase().endsWith(".lgp"))
      throw Error("Use loginom_dock_prepare with local_package_path for a local .lgp: " + source.sourcePath)
    const identity = await inspectReferenceFile(source.canonicalPath).catch((error) => {
      throw Error(hostErrorText(fileError(error)) + " Путь: " + source.sourcePath)
    })
    if (identity.size > MAX_BYTE_ADMISSION) {
      const key = JSON.stringify([call.sessionID, userMessage, identity])
      const cache = admittedReferences.get(host) ?? new Map()
      admittedReferences.set(host, cache)
      const previous = cache.get(key)
      if (previous) return previous
      const result = await admitReference(path, call, host, userMessage, source)
      cache.set(key, result)
      return result
    }
    const bytes = await fileSnapshot(source.canonicalPath, MAX_BYTE_ADMISSION).catch((error) => {
      throw Error(hostErrorText(error) + " Путь: " + source.sourcePath)
    })
    await source.verifyAttachment(bytes)
    const artifacts = await host
      .admit(JSON.stringify(["local-file", call.messageID, call.id]), [
        { name: basename(source.canonicalPath), data: bytes.toString("base64") },
      ])
      .catch((error) => {
        throw Error(scenarioErrorText(error))
      })
    if (!Array.isArray(artifacts) || artifacts.length !== 1) throw Error("LOGINOM_INPUT_INVALID: " + source.sourcePath)
    return { sourcePath: source.sourcePath, artifact: artifacts[0] as unknown }
  }

  const snapshot = async (path: string, call: ToolContext) => {
    const source = await authorize(path, call)
    const bytes = await fileSnapshot(source.canonicalPath, MAX_BYTE_ADMISSION).catch((error) => {
      throw Error(hostErrorText(error) + " Путь: " + source.sourcePath)
    })
    await source.verifyAttachment(bytes)
    return {
      sourcePath: source.sourcePath,
      canonicalPath: source.canonicalPath,
      file: { name: basename(source.canonicalPath), data: bytes.toString("base64") },
    }
  }

  const directory = plugin.location.directory
  const worktree = plugin.location.project.directory
  const inside = (target: string) =>
    FSUtil.contains(directory, target) || (worktree !== parse(worktree).root && FSUtil.contains(worktree, target))
  const resource = (target: string) =>
    (inside(target) ? relative(directory, target) || "." : target).replaceAll("\\", "/")

  // Match the resources named by OpenCode's own file tools.
  const fileReadChecks = (target: string) => [
    { action: "read", resources: [resource(target)] },
    ...(!inside(target)
      ? [{ action: "external_directory", resources: [join(dirname(target), "*").replaceAll("\\", "/")] }]
      : []),
  ]
  const checkPackagePath = async (sessionID: string, target: string, signal: AbortSignal) => {
    for (const request of fileReadChecks(target)) {
      signal.throwIfAborted()
      await plugin.permission.assert({ sessionID, ...request, metadata: { [check]: token } })
    }
    signal.throwIfAborted()
  }

  const attachedPackage = async (sessionID: string, signal: AbortSignal) => {
    const history = await plugin.session.context({ sessionID })
    const local = (await attachments(sessionID, history)).flatMap((file) => {
      const path = attachedPath(file.uri)
      return path?.toLowerCase().endsWith(".lgp") ? [{ ...file, path }] : []
    })
    const inline = history.flatMap((message) =>
      message.type === "user" ? (message.files ?? []).flatMap((file) =>
        file.source.type === "inline" && file.name?.toLowerCase().endsWith(".lgp")
          ? [{ message: message.id, name: basename(file.name), data: file.data }] : [],
      ) : [],
    )
    const packages = [...local, ...inline]
    const packageMessages = new Set(packages.map((file) => file.message))
    const message =
      history.findLast((item) => item.type === "user" && packageMessages.has(item.id))?.id ?? local.at(-1)?.message
    const candidates = packages.filter((file) => file.message === message)
    if (candidates.length !== 1) return null
    const file = candidates[0]
    if ("data" in file) {
      if (file.data.length > Math.ceil(maxPackageBytes / 3) * 4) throw Error("PACKAGE_SCHEMA_TOO_LARGE")
      return { name: file.name, bytes: Buffer.from(file.data, "base64") }
    }
    const identity = decodePackageReceipt(await plugin.storage.get(receiptKey(sessionID, file.message, file.uri)))
    if (Option.isNone(identity)) return null
    if (identity.value.size > maxPackageBytes) throw Error("PACKAGE_SCHEMA_TOO_LARGE")
    await checkPackagePath(sessionID, file.path, signal)
    const canonicalPath = await realpath(file.path)
    if (canonicalPath !== identity.value.canonical_path) return null
    if (canonicalPath !== file.path) await checkPackagePath(sessionID, canonicalPath, signal)
    const handle = await openReferenceFile({ ...identity.value, sha256: null }, { signal })
    try {
      return { name: basename(file.path), bytes: await handle.readBytes(maxPackageBytes) }
    } finally {
      await handle.close()
    }
  }

  const authorize = async (path: string, call: ToolContext) => {
    call.signal.throwIfAborted()
    const sourcePath = resolve(directory, path)
    const share = NetworkGate.shareRefusal(sourcePath, directory)
    if (share) throw new Tool.Error({ message: share.message })
    const checkDeny = async (target: string) => {
      try {
        for (const request of fileReadChecks(target)) {
          await ask(call, { ...request, metadata: { [check]: token } })
        }
      } catch (error) {
        if (!(error instanceof Tool.Error) || reason(error) !== "Permission.BlockedError") throw error
        throw new Tool.Error({
          message: deniedText(error, sourcePath),
          error: error.error,
          metadata: { permissionDenied: true },
        })
      }
    }
    await checkDeny(sourcePath)
    const canonicalPath = await realpath(sourcePath).catch((error) => {
      throw Error(hostErrorText(fileError(error)) + " Путь: " + sourcePath)
    })
    await checkDeny(canonicalPath)
    const info = await stat(canonicalPath).catch((error) => {
      throw Error(hostErrorText(fileError(error)) + " Путь: " + sourcePath)
    })
    if (!info.isFile()) throw Error(hostErrorText("LOGINOM_FILE_NOT_REGULAR") + " Путь: " + sourcePath)
    await access(canonicalPath, constants.R_OK).catch((error) => {
      throw Error(hostErrorText(fileError(error)) + " Путь: " + sourcePath)
    })
    // The session's context: messages since its latest compaction (`session.context`).
    const history = await plugin.session.context({ sessionID: call.sessionID })
    // A completed tool result is the session-owned record of issuance. A filename
    // or a manifest sitting in file-profiles alone cannot grant access.
    const sampled = await (async () => {
      const dir = join(profiles, call.sessionID)
      if (
        path.split(/[\\/]/).includes("..") ||
        relative(sourcePath, canonicalPath) !== "" ||
        relative(dir, dirname(sourcePath)) !== "" ||
        relative(dir, dirname(canonicalPath)) !== ""
      )
        return false
      const realDir = await realpath(dir).catch(() => undefined)
      if (!realDir || relative(dir, realDir) !== "") return false
      // The receipt is the JSON text of a completed `loginom_file_sample` call (B2.5b).
      const receipts = history.flatMap((message) =>
        message.type !== "assistant"
          ? []
          : message.content.flatMap((part) => {
              if (part.type !== "tool" || part.name !== "loginom_file_sample" || part.state.status !== "completed")
                return []
              const text = part.state.content.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("\n")
              const receipt = Option.getOrUndefined(sampleReceipt(text))
              return receipt && relative(receipt.path, canonicalPath) === "" ? [receipt] : []
            }),
      )
      if (!receipts.length) return false
      return fileSnapshot(canonicalPath, 8 * 1024 * 1024).then(
        (bytes) =>
          receipts.some((receipt) => receipt.manifest.sha256 === createHash("sha256").update(bytes).digest("hex")),
        () => false,
      )
    })()
    // A file the user attached by its path, in the context or carried by its compaction. With a receipt, the attachment
    // names the file it named when the prompt was admitted, and only while that file is unchanged (0.4
    // `verifyAttachmentReceipt`); without one (attached before B2.5d, or unreadable then), the file its path resolves to.
    const attached = await Promise.all(
      (await attachments(call.sessionID, history)).map(async (file) => {
        const path = attachedPath(file.uri)
        if (!path) return
        const receipt = await plugin.storage.get(receiptKey(call.sessionID, file.message, file.uri))
        const identity = Option.getOrUndefined(decodeReceipt(receipt))
        if (!identity)
          return (await realpath(path).catch(() => undefined)) === canonicalPath
            ? { verify: async (_bytes?: Buffer) => {} }
            : undefined
        if (path !== sourcePath && identity.canonical_path !== canonicalPath) return
        await checkDeny(path)
        await checkDeny(identity.canonical_path)
        return {
          verify: async (bytes?: Buffer) => {
            const current = await inspectReferenceFile(path).catch((error) => {
              throw Error(hostErrorText(fileError(error)) + " Путь: " + path)
            })
            if (JSON.stringify(current) === JSON.stringify(receipt)) return
            // 0.4.2: an exact scan of the same small workbook resolves a timestamp-only change.
            if (
              await matchesExactWorkbookBytes(
                path,
                identity,
                () => exactFileDigest(identity, join(profiles, call.sessionID), "xlsx"),
                bytes,
              )
            )
              return
            throw Error(hostErrorText("LOGINOM_FILE_CHANGED") + " Путь: " + path)
          },
        }
      }),
    )
    const verifyAttachment = (bytes?: Buffer) => Promise.all(attached.map((entry) => entry?.verify(bytes)))
    await verifyAttachment()
    if (!sampled && !attached.some(Boolean))
      await (async () => {
        if (!inside(canonicalPath)) {
          const glob = join(dirname(canonicalPath), "*").replaceAll("\\", "/")
          await ask(call, {
            action: "external_directory",
            resources: [glob],
            save: [glob],
            metadata: { filepath: canonicalPath, parentDir: dirname(canonicalPath) },
          })
        }
        await ask(call, {
          action: "read",
          resources: [...new Set([sourcePath, canonicalPath].map(resource))],
          save: ["*"],
          metadata: { filepath: canonicalPath },
        })
      })().catch((error) => {
        throw permissionFailure(sourcePath, error)
      })

    return { sourcePath, canonicalPath, verifyAttachment, attached: attached.some(Boolean) }
  }

  // Model-facing name, description and input as in 0.4. Without a Host lease there is no Loginom run to admit into;
  // 0.4 did not offer the tool then.
  const admitTool = (lease: (sessionID: string) => Promise<Lease | undefined> | Lease | undefined): Info => ({
    name: "loginom_file_admit",
    description:
      "Register one local data file by its literal path (relative to the session directory or absolute), including files of several GiB. Files over 16 MiB use a private streaming snapshot, without sending bytes through IPC. Returns an input artifact for dock_artifact_deliver; does not upload it. Register each source separately, including equal filenames in different folders. For a local .lgp use loginom_dock_prepare with local_package_path.",
    input: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (input, call) => {
      const current = await lease(call.sessionID)
      if (!current) throw Error(scenarioErrorText("LOGINOM_HOST_NOT_READY"))
      const path = (input as { path: string }).path
      await ask(call, { action: "loginom_file_admit", resources: ["*"], save: ["*"] }).catch((error) => {
        throw permissionFailure(resolve(plugin.location.directory, path), error)
      })
      const source = await admit(path, call, current.host, current.userMessage)
      return {
        content: JSON.stringify({ source_path: source.sourcePath, artifact: source.artifact }),
        metadata: { generation: current.host.generation, truncated: false },
      }
    },
  })

  return { ask, authorize, admit, admitReference, snapshot, attachedPackage, checkPackagePath, admitTool, uploadConsented }
}

/**
 * 0.4 `localFilePermissionFailure`. A deny rule or a rejection with feedback fails with the file's path. A plain
 * rejection stays as it is: the plugin's `execute.after` recognizes it by the original error and tells the model (B2.6b).
 */
export function permissionFailure(path: string, error: unknown) {
  if (!(error instanceof Tool.Error)) return error
  if (reason(error) === "Permission.BlockedError")
    return new Tool.Error({ message: deniedText(error, path), error: error.error })
  if (reason(error) === "Permission.CorrectedError")
    return new Tool.Error({
      message: deniedText(error, path) + attachmentHint,
      error: error.error,
      metadata: { permissionDenied: true },
    })
  return error
}

/**
 * The text that tells the model how to use an attached local data file (0.4.2 `attachment-resolver`): binary data goes to
 * `loginom_file_admit`, any other data file is profiled first. Text, images and PDFs reach the model themselves.
 */
export function referenceText(path: string) {
  // Without this an attached package read as a data file: the agent looked for it in Loginom, saw no tool of the name it
  // had been given and asked the person to put the files there.
  if (path.toLowerCase().endsWith(".lgp"))
    return `Attached Loginom package: ${path}. It is not in Loginom yet: do not search for it there or ask the user to put it there. To check it, activate package-review and call loginom_package_inspect with local_package_path. To open it, or only to put it into Loginom, activate loginom-automation and call loginom_dock_prepare with intent open_package and local_package_path. Copy it once: after either call use the path in Loginom from the answer. Data files attached with it get there by loginom_file_admit, then loginom_dock_artifact_deliver, offered after loginom_dock_prepare. No file bytes are included in this message.`
  const mime = FSUtil.mimeType(path)
  const binary = mime === "application/octet-stream" || mime === "application/vnd.ms-excel"
  if (!binary && (mime.startsWith("text/") || mime.startsWith("image/") || mime === "application/pdf")) return
  const guidance = binary
    ? "Use loginom_file_admit for verified delivery, or explain if the format is unsupported."
    : // The reference sits in the user message: an unconditional sample cycle read as a condition set by the user and
      // stopped work on a whole JSON document, which has no sample (`file-profile-core.ts` says so in next_step).
      "Use loginom_file_profile before reading or admission. Only when it returns a table profile (CSV-like text or XLSX), scan, sample and validate the scenario on the sample before delivering the full file; otherwise follow its next_step."
  return `Attached local data reference: ${path}. ${guidance} No file bytes are included in this message.`
}

// The local path of a file attachment, or nothing for another source or a line range (`?`) or fragment (`#`) of a file.
function attachedPath(uri: string) {
  const url = URL.parse(uri)
  if (!url || url.protocol !== "file:" || url.search || url.hash) return
  return fileURLToPath(url)
}

function deniedText(error: Tool.Error, path: string) {
  return hostErrorText("LOGINOM_FILE_ACCESS_DENIED") + " " + error.message + " Путь: " + path
}

// The permission error inside a `Tool.Error` from `permission.assert`; Core's error classes stay out of the plugin.
function reason(error: Tool.Error) {
  const cause = error.error
  return cause && typeof cause === "object" && "_tag" in cause ? cause._tag : undefined
}

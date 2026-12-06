import { createHash } from "node:crypto"
import { lstat, realpath } from "node:fs/promises"
import { basename } from "node:path"
import { StoredPackage, StoredPackageSchemaErrors } from "@loginom-ai-agent/loginom-host/package-folder"
import { maxPackageBytes, PackageWorkflow, savedPackageSchema } from "@loginom-ai-agent/loginom-host/package-schema"
import type { Plugin } from "@opencode/plugin"
import { Option, Schema } from "effect"
import { fileSnapshot } from "./file-snapshot"
import { checkKey, decodeCheck } from "./package-check"
import { PackageSchemaRef } from "./loginom-metadata"
import { ServiceHost } from "./host"
import type { localFiles } from "./local-file"

const output = {
  type: "object",
  properties: { snapshot: { anyOf: [{ type: "object" }, { type: "null" }] } },
  required: ["snapshot"],
  additionalProperties: false,
} as const

const rpc = {
  id: "loginom.package",
  methods: {
    schema: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string", minLength: 1 },
          source: { type: "string", enum: ["window", "saved", "checked"] },
          target: {
            type: "object",
            properties: { document_id: { type: "string", minLength: 1 }, workflow_id: { type: "string", minLength: 1 } },
            required: ["document_id", "workflow_id"],
            additionalProperties: false,
          },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      errors: { invalid_session: { type: "object", additionalProperties: false } },
      output: {
        ...output,
        properties: { ...output.properties, reason: { type: "string", const: "saveRequired" } },
      },
    },
    storedSchema: {
      input: {
        type: "object",
        properties: { path: { type: "string", maxLength: 1024 }, generation: { type: "integer", minimum: 1 } },
        required: ["path", "generation"],
        additionalProperties: false,
      },
      output,
      errors: StoredPackageSchemaErrors,
    },
  },
  events: {},
} as const

const Request = Schema.Struct({
  sessionID: Schema.NonEmptyString,
  target: Schema.optionalKey(PackageWorkflow),
  source: Schema.optionalKey(Schema.Literals(["window", "saved", "checked"])),
})
const SavedRef = Schema.Struct({
  path: Schema.NonEmptyString,
  sourcePath: Schema.optionalKey(Schema.NonEmptyString),
  sha256: Schema.NonEmptyString,
  windowBinding: Schema.optionalKey(PackageSchemaRef),
})
const decodeSavedRef = Schema.decodeUnknownOption(SavedRef)
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
const storageKey = (sessionID: string) => "package-schema:" + sessionID

export async function rememberSavedPackage(
  storage: Pick<Plugin.Context["storage"], "set">,
  sessionID: string,
  source: { canonicalPath: string; sourcePath: string; file: { data: string } } | undefined,
  windowBinding?: typeof PackageSchemaRef.Type,
) {
  await storage.set(
    storageKey(sessionID),
    source
      ? {
          path: source.canonicalPath,
          sourcePath: source.sourcePath,
          sha256: digest(Buffer.from(source.file.data, "base64")),
          ...(windowBinding ? { windowBinding } : {}),
        }
      : null,
  )
}

export async function registerPackageSchema(
  ctx: Pick<Plugin.Context, "location" | "rpc" | "session" | "storage">,
  files: Pick<Awaited<ReturnType<typeof localFiles>>, "attachedPackage" | "checkPackagePath">,
  ownsSession: (sessionID: string) => Promise<boolean>,
) {
  await ctx.rpc.register(rpc, {
    async storedSchema(value, { signal, error }) {
      const input = Schema.decodeUnknownOption(StoredPackage)(value)
      if (Option.isNone(input)) return { snapshot: null }
      try {
        const snapshot = await ServiceHost.storedPackageSchema(input.value, signal)
        signal.throwIfAborted()
        return { snapshot }
      } catch (cause) {
        signal.throwIfAborted()
        if (cause instanceof Error && cause.message === "LOGINOM_SESSION_LIMIT")
          return error("session_limit", "All Loginom sessions are in use")
        return error("unavailable", "Could not read the saved package diagram")
      }
    },
    async schema(value, { error, signal }) {
      const input = Schema.decodeUnknownSync(Request)(value)
      const denied = () => error("invalid_session", "The conversation is unavailable in this location", {})

      const owns = async () => {
        const session = await ctx.session.get({ sessionID: input.sessionID }).catch(() => undefined)
        return (
          session?.projectID === ctx.location.project.id &&
          (await ownsSession(input.sessionID).catch(() => false))
        )
      }
      if (!(await owns())) return denied()
      signal.throwIfAborted()

      if (input.source === "checked") {
        const checked = decodeCheck(await ctx.storage.get(checkKey(input.sessionID)))
        signal.throwIfAborted()
        if (!(await owns())) return denied()
        return { snapshot: Option.getOrUndefined(checked)?.snapshot ?? null }
      }

      const window =
        input.source === "saved" ? null : await ServiceHost.packageSchema(input.sessionID, input.target, signal).catch(() => null)
      const snapshot =
        window ??
        (input.source === "window" || (input.source === "saved" && input.target)
          ? null
          : await (async () => {
              const stored = await ctx.storage.get(storageKey(input.sessionID))
              if (stored === null) return null
              const ref = decodeSavedRef(stored)
              if (ref._tag === "Some") {
                const { path, sourcePath = path, sha256, windowBinding } = ref.value
                const target = input.target

                if (
                  target &&
                  (windowBinding?.document_id !== target.document_id || windowBinding.workflow_id !== target.workflow_id)
                )
                  return null

                await files.checkPackagePath(input.sessionID, sourcePath, signal)
                if (await realpath(sourcePath) !== path) return null
                if (path !== sourcePath) await files.checkPackagePath(input.sessionID, path, signal)
                const bytes = await fileSnapshot(path, maxPackageBytes, async (opened) => {
                  signal.throwIfAborted()
                  if (await realpath(path) !== path) throw Error("LOGINOM_FILE_CHANGED")
                  const current = await lstat(path, { bigint: true })
                  if (current.dev !== opened.dev || current.ino !== opened.ino) throw Error("LOGINOM_FILE_CHANGED")
                })
                if (digest(bytes) !== sha256) return null
                const snapshot = await savedPackageSchema(basename(path), bytes)

                return target ? { ...snapshot, target } : snapshot
              }
              if (input.target) return null
              const attached = await files.attachedPackage(input.sessionID, signal)
              return attached && savedPackageSchema(attached.name, attached.bytes)
            })().catch(() => null))
      signal.throwIfAborted()
      if (!(await owns())) return denied()

      if (snapshot && typeof snapshot === "object" && "source" in snapshot && snapshot.source === "save_required")
        return { snapshot: null, reason: "saveRequired" }
      return { snapshot }
    },
  })
}

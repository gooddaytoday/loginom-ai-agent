import { createHash } from "node:crypto"
import { lstat, realpath } from "node:fs/promises"
import { basename } from "node:path"
import { StoredPackage, StoredPackageSchemaErrors } from "@loginom-ai-agent/loginom-host/package-folder"
import { maxPackageBytes, savedPackageSchema } from "@loginom-ai-agent/loginom-host/package-schema"
import type { Plugin } from "@opencode/plugin"
import { Option, Schema } from "effect"
import { fileSnapshot } from "./file-snapshot"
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
          source: { type: "string", enum: ["window", "saved"] },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output,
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
  source: Schema.optionalKey(Schema.Literals(["window", "saved"])),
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
    async schema(value, { signal }) {
      const input = Schema.decodeUnknownSync(Request)(value)
      const owns = async () => {
        const session = await ctx.session.get({ sessionID: input.sessionID }).catch(() => undefined)
        return (
          session?.projectID === ctx.location.project.id &&
          (await ownsSession(input.sessionID).catch(() => false))
        )
      }
      if (!(await owns())) return { snapshot: null }
      signal.throwIfAborted()

      const window =
        input.source === "saved" ? null : await ServiceHost.packageSchema(input.sessionID).catch(() => null)
      const snapshot =
        window ??
        (input.source === "window"
          ? null
          : await (async () => {
              const stored = await ctx.storage.get(storageKey(input.sessionID))
              if (stored === null) return null
              const ref = decodeSavedRef(stored)
              if (ref._tag === "Some") {
                const { path, sourcePath = path, sha256, windowBinding } = ref.value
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

                return windowBinding ? { ...snapshot, windowBinding } : snapshot
              }
              const attached = await files.attachedPackage(input.sessionID, signal)
              return attached && savedPackageSchema(attached.name, attached.bytes)
            })().catch(() => null))
      signal.throwIfAborted()
      return { snapshot: (await owns()) ? snapshot : null }
    },
  })
}

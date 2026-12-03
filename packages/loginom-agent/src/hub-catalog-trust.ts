import { readFile, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { Metadata, MetadataKind } from "@tufjs/models"
import { Option, Schema } from "effect"

const filesSchema = Schema.Record(Schema.String, Schema.String)
const decodeFiles = Schema.decodeUnknownSync(filesSchema)
const decodeCache = Schema.decodeUnknownOption(
  Schema.Struct({
    roots: Schema.NonEmptyArray(Schema.String),
    files: filesSchema,
  }),
)
const refreshRoles = [MetadataKind.Timestamp, MetadataKind.Snapshot] as const

export function readOptional(path: string) {
  return readFile(path, "utf8").catch((error: Error) => {
    if (!("code" in error && error.code === "ENOENT")) throw error
  })
}

function rootMetadata(bytes: string) {
  const metadata = Metadata.fromJSON(MetadataKind.Root, JSON.parse(bytes))
  if (metadata.signed.type !== MetadataKind.Root) throw new Error("Expected Hub root metadata")
  metadata.verifyDelegate(MetadataKind.Root, metadata)
  return { bytes, metadata }
}

type TrustedRoot = ReturnType<typeof rootMetadata>

function verifyRotation(previous: TrustedRoot, next: TrustedRoot) {
  if (next.metadata.signed.version !== previous.metadata.signed.version + 1) throw new Error("Invalid Hub root version")
  previous.metadata.verifyDelegate(MetadataKind.Root, next.metadata)
  return next
}

function sameRefreshKeys(left: TrustedRoot, right: TrustedRoot) {
  const keyPolicy = ({ metadata: { signed } }: TrustedRoot, name: (typeof refreshRoles)[number]) => {
    const role = signed.roles[name]
    return [role.threshold, [...role.keyIDs].sort().map((id) => [id, signed.keys[id].toJSON()])]
  }
  return refreshRoles.every((name) => isDeepStrictEqual(keyPolicy(left, name), keyPolicy(right, name)))
}

export async function stageCatalogTrust(input: {
  anchor: string
  dir: string
  cache: string
  metadataFiles: readonly string[]
}) {
  const installed = rootMetadata(input.anchor)
  const saved = await readOptional(input.cache)
  const raw: unknown = saved === undefined ? undefined : JSON.parse(saved)
  const current = Option.getOrUndefined(decodeCache(raw))
  const legacy = raw !== undefined && !current ? decodeFiles(raw) : undefined
  const files = current?.files ?? legacy ?? {}
  const previous = current?.roots.map(rootMetadata) ?? (legacy ? [rootMetadata(legacy["root.json"])] : [])
  const last = previous.at(-1)

  const roots = [installed]
  const installedIndex = previous.findIndex(({ metadata }) =>
    isDeepStrictEqual(metadata.signed.toJSON(), installed.metadata.signed.toJSON()),
  )
  if (installedIndex !== -1) {
    // Recheck the cached chain from this installation's root, including intermediate roots.
    for (const next of previous.slice(installedIndex + 1)) {
      roots.push(verifyRotation(roots.at(-1) ?? installed, next))
    }
  } else if (legacy && last && last.metadata.signed.version === installed.metadata.signed.version + 1) {
    // The old cache saved only its final root. Keep it only if the installed root verifies that single step.
    try {
      roots.push(verifyRotation(installed, last))
    } catch {
      // The installed root takes precedence when the old cache cannot prove continuity.
    }
  }

  let trusted = roots.at(-1) ?? installed
  const keepRefreshVersions = last && sameRefreshKeys(last, trusted)
  await Promise.all(
    input.metadataFiles.map((file) => {
      if (file === "root.json") return writeFile(join(input.dir, file), trusted.bytes)
      if (!keepRefreshVersions && refreshRoles.some((role) => file === `${role}.json`)) return
      const bytes = files[file]
      if (bytes !== undefined) return writeFile(join(input.dir, file), bytes)
    }),
  )

  let persisted = saved
  return async () => {
    const root = await readFile(join(input.dir, "root.json"), "utf8")
    if (root !== trusted.bytes) {
      // tuf-js persists one accepted root before asking for the next one.
      const next = verifyRotation(trusted, rootMetadata(root))
      if (!sameRefreshKeys(trusted, next)) {
        await Promise.all(refreshRoles.map((role) => rm(join(input.dir, `${role}.json`), { force: true })))
      }
      roots.push(next)
      trusted = next
    }

    const records: Record<string, string> = {}
    for (const file of input.metadataFiles) {
      if (file === "root.json") continue
      const bytes = await readOptional(join(input.dir, file))
      if (bytes !== undefined) records[file] = bytes
    }
    const value = JSON.stringify({ roots: roots.map(({ bytes }) => bytes), files: records })
    if (value === persisted) return
    const next = join(input.dir, "trust.next")
    await writeFile(next, value, { mode: 0o600 })
    await rename(next, input.cache)
    persisted = value
  }
}

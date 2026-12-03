import { Option, Schema } from "effect"
import { packageFolderPath, packageStoragePath } from "../../loginom-runtime/src/package-folder-path.mjs"

const StoragePath = Schema.String.check(Schema.isMaxLength(1024), Schema.isPattern(packageStoragePath))
export const StoragePackagePath = StoragePath.check(Schema.isPattern(/\.lgp$/i))
export const Folder = StoragePath.check(Schema.isPattern(packageFolderPath))
const Name = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024))
const Bytes = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

const directory = { kind: Schema.Literal("folder"), name: Name }
const pkg = {
  kind: Schema.Literal("package"),
  name: Name,
  modifiedAt: Schema.String,
  sizeBytes: Bytes,
}
export const Package = Schema.Struct({ ...pkg, path: Folder.check(Schema.isPattern(/\.lgp$/i)) })
export const FolderListing = Schema.Struct({
  folder: Folder,
  entries: Schema.Array(Schema.Union([Schema.Struct({ ...directory, path: Folder }), Package])),
  slow: Schema.Boolean,
})
export type FolderListing = typeof FolderListing.Type
const decodeStorageListing = Schema.decodeUnknownOption(Schema.Struct({
  folder: Schema.Union([Schema.Literal("/"), StoragePath]),
  entries: Schema.Array(Schema.Union([
    Schema.Struct({ ...directory, path: StoragePath }),
    Schema.Struct({ ...pkg, path: StoragePackagePath }),
  ])),
  slow: Schema.Boolean,
}), { onExcessProperty: "error" })

export function decodePackageStorageListing(value: unknown, folder: string): FolderListing {
  const result = decodeStorageListing(value)
  const prefix = folder === "/" ? "/" : folder + "/"
  if (Option.isNone(result) || result.value.folder !== folder ||
    result.value.entries.some(({ name, path }) => name.includes("/") || path !== prefix + name))
    throw Error("LOGINOM_REPLY_INVALID")
  return result.value
}

export const ReadFolder = Schema.Struct({
  folder: Folder,
  generation: Schema.Int.check(Schema.isGreaterThan(0)),
  query: Schema.optional(Schema.String.check(Schema.isMaxLength(1024))),
})
export type ReadFolder = typeof ReadFolder.Type

export const StoredPackage = Schema.Struct({
  path: Package.fields.path,
  generation: ReadFolder.fields.generation,
})
export type StoredPackage = typeof StoredPackage.Type

export const StoredPackageSchemaErrors = {
  session_limit: Schema.toStandardSchemaV1(Schema.Undefined),
  unavailable: Schema.toStandardSchemaV1(Schema.Undefined),
}

const FolderReadResult = Schema.Struct({
  listings: Schema.Array(FolderListing),
  skippedFolders: Schema.Array(Folder),
  truncated: Schema.Boolean,
})
export type FolderReadResult = typeof FolderReadResult.Type

const decodeListings = Schema.decodeUnknownOption(FolderReadResult, { onExcessProperty: "error" })
export function decodeFolderListings(value: unknown, { folder, query }: ReadFolder) {
  const result = decodeListings(value)
  if (Option.isNone(result) || result.value.listings[0]?.folder !== folder ||
    (query === undefined && (result.value.listings.length !== 1 || result.value.truncated)))
    throw Error("LOGINOM_REPLY_INVALID")
  const seen = new Set<string>()
  for (const page of result.value.listings) {
    if (seen.has(page.folder) || (page.folder !== folder && !page.folder.startsWith(folder + "/")) ||
      page.entries.some((entry) => entry.name.includes("/") || entry.path !== page.folder + "/" + entry.name ||
        (query !== undefined && entry.kind !== "package"))) throw Error("LOGINOM_REPLY_INVALID")
    seen.add(page.folder)
  }
  if (result.value.skippedFolders.length && !result.value.truncated) throw Error("LOGINOM_REPLY_INVALID")
  for (const skipped of result.value.skippedFolders) {
    if (!skipped.startsWith(folder + "/") || seen.has(skipped)) throw Error("LOGINOM_REPLY_INVALID")
    seen.add(skipped)
  }
  return result.value
}

export function packageConnectionError({ state, failure }: { state?: string; failure?: string }) {
  if (state === "ready") return
  if (failure === "LOGINOM_RUNTIME_START_FAILED" || failure === "LOGINOM_STORE_READ_FAILED") return failure
  if (state === "unconfigured") return "LOGINOM_CONFIG_REQUIRED"
  if (state === "recoverable-error") return "LOGINOM_RECOVERY_REQUIRED"
  if (state === "starting" || state === "pending") return "LOGINOM_CONNECTION_NOT_READY"
}

import { Schema, SchemaGetter } from "effect"

export const Package = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  folder: Schema.String,
  modified: Schema.String,
  size: Schema.Number,
})

export type Package = typeof Package.Type

export const Folder = Schema.Struct({ name: Schema.String, path: Schema.String })

export type Folder = typeof Folder.Type

const Listing = Schema.Struct({ folders: Schema.Array(Folder), packages: Schema.Array(Package) })

export type Listing = typeof Listing.Type

/** Folders already read, by path. */
const Folders = Schema.Record(Schema.String, Schema.Struct({ ...Listing.fields, readAt: Schema.Number }))

export type Folders = typeof Folders.Type

/** What the picker last saw under one account, so it opens with a list while Loginom signs in. */
export const Listings = Schema.Struct({ account: Schema.String, folders: Folders })

const Recent = Schema.Struct({ package: Package, usedAt: Schema.Number, action: Schema.optionalKey(Schema.String) })

export type Recent = typeof Recent.Type

const AccountHistory = Schema.Struct({ accounts: Schema.Record(Schema.String, Schema.Array(Recent)) })

const LegacyHistory = Schema.Struct({ connection: Schema.String, items: Schema.Array(Recent) }).pipe(
  Schema.decodeTo(AccountHistory, {
    decode: SchemaGetter.transform(({ connection, items }) => ({ accounts: connection ? { [connection]: items } : {} })),
    encode: SchemaGetter.forbidden(() => "Legacy package history is read-only"),
  }),
)

export const History = Schema.Union([AccountHistory, LegacyHistory])

export function remember(items: readonly Recent[], recent: Recent) {
  return [recent, ...items.filter((item) => item.package.path !== recent.package.path)].slice(0, 3)
}

export function matches(name: string, query: string) {
  const normalized = (text: string) => text.normalize("NFC").toLocaleLowerCase("ru")

  return normalized(name).includes(normalized(query.trim()))
}

export const PERSONAL = "/user"

export const SHARED = "/common"

const ROOTS = [PERSONAL, SHARED]

const MAX_FOLDERS = 200

/** How long a folder nobody opened answers a search before it is read again. */
const FRESH_MS = 5 * 60_000

/** Paths under both roots, nearest first. Folders that were not read yet end their branch. */
function known(folders: Folders) {
  const paths = [...ROOTS]

  // The list grows while it is walked.
  for (const path of paths) folders[path]?.folders.forEach((folder) => paths.push(folder.path))

  return paths
}

/** The folders a search covers. */
export const reachable = (folders: Folders) => known(folders).slice(0, MAX_FOLDERS)

/** Folders whose packages a search cannot name: without access, or past the limit. */
export const unreadFolders = (folders: Folders) =>
  known(folders).filter((path, index) => index >= MAX_FOLDERS || !folders[path]).length

/** The folder to read next: the open one once per visit, then the rest, so a search covers every folder. */
export function nextFolder(folders: Folders, open: string, since: number, skipped: ReadonlySet<string>) {
  const unread = (path: string, limit: number) => !skipped.has(path) && (folders[path]?.readAt ?? 0) < limit

  if (unread(open, since)) return open

  return reachable(folders).find((path) => unread(path, since - FRESH_MS))
}

/** Adds a read folder and drops the ones it no longer leads to. */
export function withFolder(folders: Folders, path: string, listing: Listing, readAt: number) {
  const next: Folders = { ...folders, [path]: { ...listing, readAt } }
  const kept = new Set([...reachable(next), path])

  return Object.fromEntries(
    Object.entries(next)
      .filter(([key]) => kept.has(key))
      .map(([key, item]) => [key, { ...item, folders: [...item.folders], packages: [...item.packages] }]),
  )
}

export function searchPackages(folders: Folders, query: string) {
  return reachable(folders).flatMap((path) => (folders[path]?.packages ?? []).filter((item) => matches(item.name, query)))
}

export function sortPackages(packages: readonly Package[], byName: boolean, locale: string) {
  const compare = new Intl.Collator(locale, { numeric: true }).compare

  return packages.toSorted((left, right) => {
    const byDate = (Date.parse(right.modified) || 0) - (Date.parse(left.modified) || 0)

    return (!byName && byDate) || compare(left.name, right.name)
  })
}

export type Age = "today" | "week" | "month" | "earlier"

export function packageAge(modified: string, now: Date): Age {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const days = (midnight.getTime() - Date.parse(modified)) / 86_400_000

  if (days <= 0) return "today"

  if (days <= 6) return "week"

  return days <= 30 ? "month" : "earlier"
}

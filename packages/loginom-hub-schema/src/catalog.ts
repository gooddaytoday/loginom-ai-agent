import { Schema } from "effect"
import semver from "semver"

export const itemRoles = ["loginom", "verified", "community"] as const
export const itemRole = Schema.Literals(itemRoles)
export type ItemRole = typeof itemRole.Type

// tuf-js matches TUF path patterns segment by segment.
export const rolePaths = {
  loginom: "loginom/*/*.zip",
  verified: "verified/*/*.zip",
  community: "community/*/*.zip",
  revocations: "revoked.json",
} as const

export const fileLimit = 1024 * 1024
export const treeLimit = 5 * fileLimit
export const zipLimit = treeLimit + fileLimit
// The generic plugin RPC wraps the payload in JSON and is also used through the desktop bridge.
export const hubBundleUploadLimit = 16 * fileLimit

export function supportsAgent(card: Card, agentVersion: string) {
  return semver.satisfies(agentVersion, card.requires.agent)
}

export const itemID = Schema.String.check(Schema.isPattern(/^(?!loginom|package-docs$)[a-z0-9]+(?:-[a-z0-9]+)*$/u)).check(
  Schema.isMinLength(3),
  Schema.isMaxLength(64),
)
export const itemVersion = Schema.String.check(
  Schema.isMaxLength(100),
  Schema.makeFilter((value) => /^\d/u.test(value) && value === value.trim() && !!semver.valid(value)),
)
const kind = Schema.Literals(["skill", "action", "scenario", "connection"])
const text = (limit: number) => Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(limit))
const hash = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u))
const date = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u),
  Schema.makeFilter((value) => {
    const parsed = new Date(value)
    return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value
  }),
)
const filePath = text(200).check(
  Schema.makeFilter((value) => {
    const parts = value.split("/")
    return (
      value === value.normalize("NFC") &&
      parts.length <= 4 &&
      parts.every(
        (part) =>
          part !== "." && part !== ".." && !/[\\:<>|?*"\p{Cc}]/u.test(part) && !/[. ]$/u.test(part) && part.length > 0,
      )
    )
  }),
)
const range = text(100).check(Schema.makeFilter((value) => !!value.trim() && semver.validRange(value) !== null))
const review = Schema.Struct({
  permissions: Schema.Literal(true),
  visibleText: Schema.Literal(true),
  files: Schema.Literal(true),
  example: Schema.Literal(true),
  date,
  reviewer: text(120),
})
const details = {
  id: itemID,
  version: itemVersion,
  title: text(160),
  summary: text(500),
  description: text(5_000),
  publisher: text(160),
  requires: Schema.Struct({ agent: range, loginom: Schema.optionalKey(range) }),
  review: Schema.optionalKey(review),
}
const access = { internet: Schema.Boolean, loginom: Schema.Boolean }
const itemDetails = Schema.Union([
  Schema.Struct({
    ...details,
    kind: Schema.Literal("action"),
    needs: Schema.Struct({
      ...access,
      adapter: Schema.Literals(["document", "review"]),
    }),
  }),
  Schema.Struct({
    ...details,
    kind: Schema.Literals(["skill", "scenario", "connection"]),
    needs: Schema.Struct(access),
  }),
])
export const inventory = Schema.Array(
  Schema.Tuple([
    filePath,
    hash,
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(fileLimit)),
  ]),
).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(50),
  Schema.makeFilter(
    (files) =>
      new Set(files.map(([path]) => path.toLowerCase())).size === files.length &&
      files.reduce((total, [, , bytes]) => total + bytes, 0) <= treeLimit,
  ),
)
export const Item = Schema.Union(
  itemDetails.members.map((entry) =>
    Schema.Struct({
      ...entry.fields,
      files: inventory,
      tree: hash,
    }),
  ),
)
export type Item = typeof Item.Type
export const Card = Schema.Struct({
  ...details,
  tier: itemRole,
  kind,
  needs: Schema.Struct({ ...access, adapter: Schema.optionalKey(Schema.Literals(["document", "review"])) }),
  size: Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(zipLimit)),
})
export type Card = typeof Card.Type
export const Revocations = Schema.Array(
  Schema.Struct({
    tier: itemRole,
    id: itemID,
    versions: Schema.NonEmptyArray(itemVersion),
    reason: text(500),
    date,
  }),
)
export type Revocations = typeof Revocations.Type

export function itemPath(tier: ItemRole, item: Pick<Item, "id" | "version">) {
  return `${tier}/${item.id}/${item.version}.zip`
}

const decode = Schema.decodeUnknownSync(Item, { onExcessProperty: "error" })

export function readItem(tier: ItemRole, raw: unknown): Item {
  const item = decode(raw)
  if (
    tier !== "loginom" &&
    ((item.kind !== "skill" && item.kind !== "action") || /loginom|логином/iu.test(item.publisher))
  )
    throw new Error("Invalid Hub publisher or kind")
  if ((tier === "verified") !== Boolean(item.review)) throw new Error("Invalid Hub review")

  const paths = item.files.map(([path]) => path)
  const valid = {
    skill: paths.includes("SKILL.md") && paths.every((path) => /\.(?:md|txt|csv|json|yaml)$/iu.test(path)),
    action: paths.length === 1 && paths.includes("action.json"),
    scenario: paths.length === 2 && paths.includes("README.md") && paths.some((path) => /\.lgp$/iu.test(path)),
    connection: paths.length === 1 && paths.includes("connection.json"),
  }
  if (!valid[item.kind]) throw new Error("Invalid Hub item inventory")
  return item
}

export const compareItemVersions = semver.compareBuild

export function latestCards(cards: readonly Card[]) {
  const latest = new Map<string, Card>()
  for (const card of cards) {
    const previous = latest.get(card.id)
    if (!previous || compareItemVersions(card.version, previous.version) > 0) latest.set(card.id, card)
  }
  return [...latest.values()]
}

export function loginomCompatibility(version: string | undefined, range: string | undefined) {
  if (version && semver.valid(version)) return { version, supported: !range || semver.satisfies(version, range) }
}

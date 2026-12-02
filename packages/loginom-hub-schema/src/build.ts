import { canonicalize } from "@tufjs/canonical-json"
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"
import { Schema } from "effect"
import { itemPath, itemRoles, readItem, Revocations, rolePaths, type Item, type ItemRole } from "./catalog"
import { sha256, treeDigest } from "./digest"

type Signer = { publicKey: string; sign: (bytes: Uint8Array) => Uint8Array }
type Role = keyof typeof rolePaths
type Entry = {
  tier: ItemRole
  item: Omit<Item, "files" | "tree">
  files: Readonly<Record<string, Uint8Array>>
}

function tufKey(publicKey: string) {
  if (!/^[a-f0-9]{64}$/u.test(publicKey)) throw new Error("Expected an Ed25519 public key")
  const key = { keytype: "ed25519", scheme: "ed25519", keyval: { public: publicKey } }
  return { id: sha256(canonicalize(key)), key }
}

function signed(data: object, signer: Signer) {
  const { id } = tufKey(signer.publicKey)
  const sig = Buffer.from(signer.sign(Buffer.from(canonicalize(data)))).toString("hex")
  return Buffer.from(JSON.stringify({ signed: data, signatures: [{ keyid: id, sig }] }))
}

function measure(bytes: Uint8Array) {
  return { length: bytes.byteLength, hashes: { sha256: sha256(bytes) } }
}

const topLevel = ["root", "targets", "snapshot", "timestamp"] as const
const delegated = [...itemRoles, "revocations"] as const
const lifetimes = {
  root: 730,
  targets: 730,
  loginom: 730,
  verified: 730,
  community: 365,
  revocations: 365,
  snapshot: 7,
  timestamp: 1,
}

export async function buildCatalog(input: {
  entries: readonly Entry[]
  revoked: Revocations
  signers: Record<(typeof topLevel)[number] | Role, Signer>
  backupRootKey: string
  version: number
  now?: Date
}) {
  if (!Number.isSafeInteger(input.version) || input.version < 1) throw new Error("Invalid Hub release version")
  const now = input.now ?? new Date()
  const metadata = (type: string, days: number, version = input.version) => ({
    _type: type,
    spec_version: "1.0.31",
    expires: new Date(now.valueOf() + days * 86_400_000).toISOString(),
    version,
  })
  const published = new Map<string, Uint8Array>()
  const primary = topLevel.map((role) => ({ role, ...tufKey(input.signers[role].publicKey) }))
  const secondary = delegated.map((role) => ({ role, ...tufKey(input.signers[role].publicKey) }))
  const backup = tufKey(input.backupRootKey)
  const idsInUse = [backup, ...primary, ...secondary].map(({ id }) => id)
  if (new Set(idsInUse).size !== idsInUse.length) throw new Error("Expected separate keys for all Hub roles")

  const root = signed(
    {
      ...metadata("root", lifetimes.root, 1),
      consistent_snapshot: true,
      keys: Object.fromEntries([...primary, backup].map(({ id, key }) => [id, key])),
      roles: Object.fromEntries(
        primary.map(({ role, id }) => [role, { keyids: role === "root" ? [id, backup.id] : [id], threshold: 1 }]),
      ),
    },
    input.signers.root,
  )
  published.set("metadata/1.root.json", root)

  const snapshotMeta = new Map<string, object>()
  const writeRole = (role: "targets" | Role, data: object) => {
    const bytes = signed({ ...metadata("targets", lifetimes[role]), ...data }, input.signers[role])
    published.set(`metadata/${input.version}.${role}.json`, bytes)
    snapshotMeta.set(`${role}.json`, { version: input.version, ...measure(bytes) })
  }

  writeRole("targets", {
    targets: {},
    delegations: {
      keys: Object.fromEntries(secondary.map(({ id, key }) => [id, key])),
      roles: secondary.map(({ role, id }) => ({
        name: role,
        keyids: [id],
        threshold: 1,
        terminating: true,
        paths: [rolePaths[role]],
      })),
    },
  })

  const writeTarget = (path: string, bytes: Uint8Array) => {
    const file = measure(bytes)
    const split = path.lastIndexOf("/") + 1
    published.set(`targets/${path.slice(0, split)}${file.hashes.sha256}.${path.slice(split)}`, bytes)
    return file
  }
  const ids = new Map<string, ItemRole>()
  const paths = new Set<string>()
  for (const tier of itemRoles) {
    const targets = new Map<string, object>()
    for (const entry of input.entries.filter((entry) => entry.tier === tier)) {
      const files = Object.entries(entry.files)
      const inventory = files.map(([path, bytes]) => [path, sha256(bytes), bytes.byteLength] as const)
      const custom = readItem(tier, { ...entry.item, files: inventory, tree: treeDigest(inventory) })
      const path = itemPath(tier, custom)
      if (paths.has(path) || (ids.has(custom.id) && ids.get(custom.id) !== tier)) throw new Error("Duplicate Hub item")
      paths.add(path)
      ids.set(custom.id, tier)
      const zip = new ZipWriter(new Uint8ArrayWriter())
      for (const [file, bytes] of files) {
        await zip.add(file, new Uint8ArrayReader(new Uint8Array(bytes)), {
          level: 0,
          extendedTimestamp: false,
          lastModDate: new Date(2000, 0, 1),
        })
      }
      targets.set(path, { ...writeTarget(path, await zip.close()), custom })
    }
    writeRole(tier, { targets: Object.fromEntries(targets) })
  }
  const revoked = Schema.decodeUnknownSync(Revocations, { onExcessProperty: "error" })(input.revoked)
  writeRole("revocations", {
    targets: { "revoked.json": writeTarget("revoked.json", Buffer.from(JSON.stringify(revoked))) },
  })

  const snapshot = signed(
    { ...metadata("snapshot", lifetimes.snapshot), meta: Object.fromEntries(snapshotMeta) },
    input.signers.snapshot,
  )
  published.set(`metadata/${input.version}.snapshot.json`, snapshot)
  published.set(
    "metadata/timestamp.json",
    signed(
      {
        ...metadata("timestamp", lifetimes.timestamp),
        meta: { "snapshot.json": { version: input.version, ...measure(snapshot) } },
      },
      input.signers.timestamp,
    ),
  )
  return { root, files: published }
}

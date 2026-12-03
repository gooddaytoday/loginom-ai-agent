import { expect, test } from "bun:test"
import { generateKeyPairSync, sign } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildCatalog } from "../src/build"

type BuildInput = Parameters<typeof buildCatalog>[0]
type Entry = BuildInput["entries"][number]

function signer(onSign: () => void) {
  const keys = generateKeyPairSync("ed25519")
  return {
    publicKey: keys.publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("hex"),
    sign(bytes: Uint8Array) {
      onSign()
      return sign(null, bytes, keys.privateKey)
    },
  }
}

async function repository() {
  const directory = await mkdtemp(join(tmpdir(), "hub-build-"))
  let signatures = 0
  const key = () => signer(() => signatures++)
  const input = {
    signers: {
      root: key(),
      targets: key(),
      snapshot: key(),
      timestamp: key(),
      loginom: key(),
      verified: key(),
      community: key(),
      revocations: key(),
    },
    backupRootKey: key().publicKey,
    revoked: [],
    historyFile: join(directory, "versions.sqlite"),
  }
  return {
    build: (version: number, entries: readonly Entry[]) => buildCatalog({ ...input, version, entries }),
    signatures: () => signatures,
    [Symbol.asyncDispose]: () => rm(directory, { recursive: true, force: true }),
  }
}

function skill(body: string, version = "1.2.0"): Entry {
  return {
    tier: "community",
    item: {
      id: "check-sales",
      version,
      kind: "skill",
      title: "Check sales",
      summary: "Find missing rows.",
      description: "Compare sales records with the source.",
      publisher: "Report team",
      needs: { internet: false, loginom: false },
      requires: { agent: ">=0.5.0" },
    },
    files: { "SKILL.md": Buffer.from(body) },
  }
}

test("a later release may change a skill only under a new item version", async () => {
  await using hub = await repository()
  await hub.build(1, [skill("Check the original rows.")])
  const signatures = hub.signatures()

  await expect(hub.build(2, [skill("Changed instructions.")])).rejects.toThrow("check-sales@1.2.0")
  expect(hub.signatures()).toBe(signatures)
  const { files } = await hub.build(2, [skill("Changed instructions.", "1.2.1")])
  expect(
    [...files.keys()].some((path) => path.startsWith("targets/community/check-sales/") && path.endsWith(".1.2.1.zip")),
  ).toBe(true)
})

test("the history survives removal and permits promotion of identical files", async () => {
  await using hub = await repository()
  const original = skill("Check the original rows.")
  const reference = Buffer.from("The source defines the expected rows.")
  await hub.build(1, [{ ...original, files: { "reference.md": reference, ...original.files } }])
  await hub.build(2, [])
  const verified: Entry = {
    ...original,
    tier: "verified",
    item: {
      ...original.item,
      review: {
        permissions: true,
        visibleText: true,
        files: true,
        example: true,
        date: "2026-11-18",
        reviewer: "Report reviewer",
      },
    },
    files: { ...original.files, "reference.md": reference },
  }
  expect((await hub.build(3, [verified])).files.has("metadata/3.verified.json")).toBe(true)

  await expect(
    hub.build(4, [{ ...verified, item: { ...verified.item, summary: "Changed metadata." } }]),
  ).rejects.toThrow("check-sales@1.2.0")
  await expect(
    hub.build(4, [{ ...verified, files: { ...verified.files, "reference.md": Buffer.from("Different reference.") } }]),
  ).rejects.toThrow("check-sales@1.2.0")
})

test("concurrent builds cannot claim different contents for the same version", async () => {
  await using hub = await repository()
  await hub.build(1, [])

  const results = await Promise.allSettled([
    hub.build(2, [skill("Check the original rows.")]),
    hub.build(3, [skill("Changed instructions.")]),
  ])
  expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"])
})

test("a later release requires an existing publication history", async () => {
  await using hub = await repository()
  await expect(hub.build(2, [skill("Check the original rows.")])).rejects.toThrow()
  expect(hub.signatures()).toBe(0)
})

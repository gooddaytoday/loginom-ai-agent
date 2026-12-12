import { expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { verifyCleanupContents } from "./storage-inventory.mjs"

test("a replacement folder containing a different sales.csv does not authorize removal", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "studio-replaced-"))
  try {
    await writeFile(path.join(root, "sales.csv"), "order,amount\r\nreplacement,42\r\n")
    const original = Buffer.from("order,amount\r\nunique-attempt,42\r\n").toString("base64")
    const permitted = await verifyCleanupContents(
      [{ name: "sales.csv", type: 0 }],
      ["sales.csv", "sales — копия.csv"],
      original,
      async (name) => Buffer.from(await Bun.file(path.join(root, name)).arrayBuffer()).toString("base64"),
    )
    expect(permitted).toBe(false)
    expect(await Bun.file(path.join(root, "sales.csv")).text()).toContain("replacement")
  } finally {
    await rm(root, { force: true, recursive: true })
  }
})

test("allows the exact original and its exact copy, and rejects empty or foreign contents", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "studio-owned-"))
  try {
    const original = { name: "sales.csv", type: 0 }
    const copy = { name: "sales — копия.csv", type: 0 }
    const csv = Buffer.from("order,amount\r\nunique-attempt,42\r\n")
    await writeFile(path.join(root, original.name), csv)
    await writeFile(path.join(root, copy.name), csv)
    const verify = (entries) => verifyCleanupContents(
      entries,
      [original.name, copy.name],
      csv.toString("base64"),
      async (name) => Buffer.from(await Bun.file(path.join(root, name)).arrayBuffer()).toString("base64"),
    )
    expect(await verify([original])).toBe(true)
    expect(await verify([copy, original])).toBe(true)
    expect(await verify([])).toBe(false)
    expect(await verify([copy])).toBe(false)
    expect(await verify([original, { name: "foreign.csv", type: 0 }])).toBe(false)
    expect(await verify([original, { ...copy, type: 1 }])).toBe(false)
    expect(await verify([original, original])).toBe(false)
    await writeFile(path.join(root, copy.name), "unconfirmed bytes")
    expect(await verify([original, copy])).toBe(false)
  } finally {
    await rm(root, { force: true, recursive: true })
  }
})

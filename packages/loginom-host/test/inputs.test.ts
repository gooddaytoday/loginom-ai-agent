import { expect, test } from "bun:test"
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { inputGroupIssue, inputStore, LOGINOM_INPUT_MAX_FILES } from "../src/inputs"

test("attachment groups report the limit or a duplicate basename while the store rejects both", async () => {
  const root = await mkdtemp(join(tmpdir(), "loginom-input-group-"))
  try {
    const files = Array.from({ length: 9 }, (_, i) => ({ name: `file${i}.csv`, data: "YQ==" }))
    const duplicate = [{ name: "dirA/Café.csv", data: "YQ==" }, { name: "dirB\\CAFE\u0301.CSV", data: "Yg==" }]
    expect(LOGINOM_INPUT_MAX_FILES).toBe(8)
    expect(inputGroupIssue(files)).toEqual({ type: "too_many", actual: 9, limit: 8 })
    expect(inputGroupIssue(duplicate)).toEqual({ type: "duplicate_name", name: "CAFÉ.CSV" })
    const store = inputStore(root)
    for (const invalid of [files, duplicate])
      await expect(store.admit("chat", "original", invalid, "/user")).rejects.toThrow("LOGINOM_INPUT_INVALID")
    expect(await readdir(root)).toEqual([])
    expect(await store.admit("chat", "original", files.slice(0, 8), "/user")).toHaveLength(8)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("oversized attachments preserve exact byte limits without writing a snapshot; malformed inputs stay invalid", async () => {
  const root = await mkdtemp(join(tmpdir(), "loginom-input-limits-"))
  const store = inputStore(root)
  try {
    for (const size of [16 * 1024 * 1024 + 1, 20 * 1024 * 1024]) {
      const error = await store
        .admit("chat", "original", [{ name: "data.csv", data: Buffer.alloc(size).toString("base64") }], "/user")
        .catch((error: unknown) => error)
      expect(error).toMatchObject({
        message: "LOGINOM_FILE_TOO_LARGE",
        details: { actual: size, limit: 16 * 1024 * 1024 },
      })
      expect(await readdir(root)).toEqual([])
    }
    for (const data of ["broken?", "?".repeat(24 * 1024 * 1024 + 1)])
      await expect(store.admit("chat", "original", [{ name: "data.csv", data }], "/user")).rejects.toThrow(
        "LOGINOM_INPUT_INVALID",
      )
    const files = Array.from({ length: 5 }, (_, i) => ({
      name: `data${i}.csv`,
      data: Buffer.alloc(16 * 1024 * 1024).toString("base64"),
    }))
    await expect(store.admit("chat", "original", files, "/user")).rejects.toMatchObject({
      message: "LOGINOM_FILE_TOO_LARGE",
      details: { actual: 80 * 1024 * 1024, limit: 64 * 1024 * 1024 },
    })
    expect(await readdir(root)).toEqual([])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("server copy names satisfy upload, import and package path rules while preserving bytes and extensions", async () => {
  const root = await mkdtemp(join(tmpdir(), "loginom-input-names-"))
  try {
    const names = [
      "Скидка 10%.csv",
      "План #2.lgp",
      "sales:2026?.xlsx",
      "control\u0001.csv",
      "конец. ",
      "a".repeat(140) + ".xlsx",
    ]
    const copies = ["Скидка 10_.csv", "План _2.lgp", "sales_2026_.xlsx", "control_.csv", "конец_", "a".repeat(115) + ".xlsx"]
    const files = names.map((name, index) => ({ name, data: Buffer.from([0, 255, index]).toString("base64") }))
    const admitted = await inputStore(root).admit("chat", "original", files, "/user")
    for (const [index, file] of admitted.entries()) {
      expect(file.name).toEndWith("-" + copies[index])
      expect(file.name).not.toMatch(/[\\/:<>"|?*%#\x00-\x1f\x7f]|[. ]$/)
      expect(await readFile(file.sourcePath)).toEqual(Buffer.from([0, 255, index]))
      expect(file.upload).toEqual({ directory: "/user", overwrite: "reject" })
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("equal names in different chats bind different bytes and paths to the original user message", async () => {
  const root = await mkdtemp(join(tmpdir(), "loginom-input-"))
  const store = inputStore(root)
  const first = [{ name: "dataset.csv", data: Buffer.from("Alpha,35\nBeta,20").toString("base64") }]
  const second = [{ name: "dataset.csv", data: Buffer.from("Alpha,100\nBeta,1").toString("base64") }]
  try {
    const a = await store.admit("chat-a", "user-a", first, "/user")
    const b = await store.admit("chat-b", "user-b", second, "/user")
    expect(a[0].sourcePath).not.toBe(b[0].sourcePath)
    expect(a[0].sha256).not.toBe(b[0].sha256)
    expect(await readFile(a[0].sourcePath, "utf8")).toBe("Alpha,35\nBeta,20")
    expect(await store.admit("chat-a", "user-a", first, "/user")).toEqual(a)
    await expect(store.admit("chat-a", "user-a", second, "/user")).rejects.toThrow("LOGINOM_INPUT_IDENTITY_CONFLICT")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

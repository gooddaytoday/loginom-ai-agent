import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdtemp, open, rm, symlink, truncate, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ACCEPTED_FILE_EXTENSIONS } from "@opencode-ai/app/file-picker"
import {
  assertAttachmentBudget,
  describePickedFiles,
  createPickedFileAuthorizations,
  MAX_ATTACHMENT_BYTES,
  readAttachment,
} from "./attachment-picker"

describe("assertAttachmentBudget", () => {
  test("accepts selections within the media ingest limit", () => {
    expect(() =>
      assertAttachmentBudget([{ size: MAX_ATTACHMENT_BYTES / 2 }, { size: MAX_ATTACHMENT_BYTES / 2 }]),
    ).not.toThrow()
  })

  test("rejects the selection before files are read when its total exceeds the limit", () => {
    expect(() => assertAttachmentBudget([{ size: MAX_ATTACHMENT_BYTES }, { size: 1 }])).toThrow("20 MB limit")
  })
})

describe("readAttachment", () => {
  test("returns the exact bytes at the remaining budget and rejects a smaller budget", async () => {
    const directory = await mkdtemp(join(tmpdir(), "opencode-attachment-"))
    const file = join(directory, "example.bin")
    const bytes = Uint8Array.of(0, 255, 128, 10)
    try {
      await writeFile(file, bytes)
      expect(new Uint8Array(await readAttachment(file, bytes.length))).toEqual(bytes)
      await expect(readAttachment(file, bytes.length - 1)).rejects.toThrow("20 MB limit")
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  test("rejects an oversized file before allocating its contents", async () => {
    const directory = await mkdtemp(join(tmpdir(), "opencode-attachment-"))
    const file = join(directory, "oversized.txt")
    try {
      await writeFile(file, "")
      await truncate(file, MAX_ATTACHMENT_BYTES + 1)
      await expect(readAttachment(file)).rejects.toThrow("20 MB limit")
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  test("rejects a directory and reports a missing file without exposing its path", async () => {
    const directory = await mkdtemp(join(tmpdir(), "opencode-attachment-"))
    try {
      await expect(readAttachment(directory)).rejects.toMatchObject({ message: "LOGINOM_FILE_NOT_REGULAR" })
      await expect(readAttachment(join(directory, "missing.txt"))).rejects.toMatchObject({
        message: "LOGINOM_FILE_NOT_FOUND",
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  test.skipIf(process.platform === "win32")("rejects a FIFO without waiting for a writer", async () => {
    const directory = await mkdtemp(join(tmpdir(), "opencode-attachment-"))
    try {
      const fifo = join(directory, "input.fifo")
      const link = join(directory, "link.txt")
      expect(spawnSync("mkfifo", [fifo]).status).toBe(0)
      await symlink(fifo, link)

      // Run in a child so a blocking open cannot strand the test runner.
      const result = spawnSync(
        process.execPath,
        [
          "-e",
          `import { readAttachment } from "./src/main/attachment-picker";
          for (const path of process.argv.slice(1)) {
            const result = await readAttachment(path).catch((error) => error.message);
            if (result !== "LOGINOM_FILE_NOT_REGULAR") process.exit(1);
          }`,
          "--",
          fifo,
          link,
        ],
        { cwd: join(import.meta.dir, "../.."), timeout: 3000 },
      )
      expect(result.error).toBeUndefined()
      expect(result.status).toBe(0)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  const initialMtime = 1_700_000_000
  test.each([
    { name: "early EOF", stopAfter: 2 },
    {
      name: "size change",
      async change(path: string) {
        await truncate(path, 8)
        await utimes(path, initialMtime, initialMtime)
      },
    },
    { name: "mtime change", change: (path: string) => utimes(path, initialMtime, initialMtime + 1) },
  ])("rejects $name during a read", async ({ stopAfter, change }) => {
    const directory = await mkdtemp(join(tmpdir(), "opencode-attachment-"))
    const path = join(directory, "changing.bin")
    try {
      await writeFile(path, Uint8Array.of(0, 1, 2, 3))
      await utimes(path, initialMtime, initialMtime)
      const openFile: typeof open = async (path, flags) => {
        const file = await open(path, flags)
        const read = file.read.bind(file)
        return Object.assign(file, {
          async read(buffer: Buffer, offset: number, length: number, position: number) {
            const count = stopAfter === undefined ? length : Math.min(length, stopAfter - offset)
            const result = await read(buffer, offset, count, position)
            await change?.(path)
            return result
          },
        })
      }

      await expect(readAttachment(path, MAX_ATTACHMENT_BYTES, openFile)).rejects.toMatchObject({
        message: "LOGINOM_FILE_CHANGED",
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})

describe("picked file authorizations", () => {
  const read = async (path: string) => new TextEncoder().encode(path).buffer

  test("keeps concurrent picker selections isolated", async () => {
    const authorizations = createPickedFileAuthorizations(read)
    const first = authorizations.add(1, ["a.txt", "b.txt"])
    const second = authorizations.add(1, ["c.txt"])

    expect(new TextDecoder().decode(await authorizations.read(1, first, "a.txt"))).toBe("a.txt")
    expect(new TextDecoder().decode(await authorizations.read(1, second, "c.txt"))).toBe("c.txt")
    expect(new TextDecoder().decode(await authorizations.read(1, first, "b.txt"))).toBe("b.txt")
  })

  test("releases unread files for one picker without affecting another", async () => {
    const authorizations = createPickedFileAuthorizations(read)
    const first = authorizations.add(1, ["a.txt"])
    const second = authorizations.add(1, ["b.txt"])
    authorizations.release(1, first)

    await expect(authorizations.read(1, first, "a.txt")).rejects.toThrow("not selected")
    expect(new TextDecoder().decode(await authorizations.read(1, second, "b.txt"))).toBe("b.txt")
  })

  test("keeps picker tokens scoped to their renderer", async () => {
    const authorizations = createPickedFileAuthorizations(read)
    const token = authorizations.add(1, ["a.txt"])

    await expect(authorizations.read(2, token, "a.txt")).rejects.toThrow("not selected")
  })

  test("charges actual reads against the selection budget", async () => {
    const authorizations = createPickedFileAuthorizations(async (_path, maxBytes) => {
      if (6 > maxBytes) throw new Error("budget exceeded")
      return new ArrayBuffer(6)
    }, 10)
    const token = authorizations.add(1, ["a.txt", "b.txt"])

    await authorizations.read(1, token, "a.txt")
    await expect(authorizations.read(1, token, "b.txt")).rejects.toThrow("budget exceeded")
  })
})

test("large picker files return references before reading and do not consume inline budget", async () => {
  const directory = await mkdtemp(join(tmpdir(), "large-picker-"))
  const file = join(directory, "sales.csv")
  try {
    await writeFile(file, "")
    await truncate(file, 5 * 1024 ** 3)
    const files = await describePickedFiles([file])
    expect(files[0]).toMatchObject({ kind: "local_reference", sourcePath: file, size: 5 * 1024 ** 3 })
    expect(() => assertAttachmentBudget([...files, { size: MAX_ATTACHMENT_BYTES }])).not.toThrow()
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test.each([
  ["sales.DB", "application/octet-stream"],
  ["data.lgd", "application/octet-stream"],
  ["legacy.xls", "application/vnd.ms-excel"],
])("small native picker file %s returns a binary reference", async (name, mime) => {
  expect(ACCEPTED_FILE_EXTENSIONS).toContain(name.split(".")[1]!.toLowerCase())
  const directory = await mkdtemp(join(tmpdir(), "binary-picker-"))
  const file = join(directory, name)
  try {
    await writeFile(file, Buffer.from([0, 255, 1, 2]))
    const files = await describePickedFiles([file])
    expect(files[0]).toMatchObject({ kind: "local_reference", sourcePath: file, filename: name, size: 4, mime })
    expect(() => assertAttachmentBudget([...files, { size: MAX_ATTACHMENT_BYTES }])).not.toThrow()
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

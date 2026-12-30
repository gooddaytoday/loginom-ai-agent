import { expect, test } from "bun:test"
import { documentKind, documentSize, watchDocuments } from "./project-documents-list"

test("a document's kind comes from its extension", () => {
  expect(["a.docx", "a.PDF", "a.xlsx", "api.json", "a.lgp", "README"].map(documentKind)).toEqual([
    "Word",
    "PDF",
    "Excel",
    "JSON",
    "LGP",
    undefined,
  ])
})

test("a size is told in the unit that fits it", () => {
  expect([512, 20_480, 3_500_000].map((bytes) => documentSize(bytes, "en-US"))).toEqual(["512 byte", "20 kB", "3.3 MB"])
})

const preparing = { name: "a.pdf", size: 1, text: { status: "preparing" } } as const

const ready = { name: "a.pdf", size: 1, text: { status: "ready" } } as const

test("the list is asked again while a document is being prepared", async () => {
  const answers = [[preparing], [preparing], [ready], [preparing]]
  const published: unknown[] = []

  await watchDocuments({
    list: async () => answers.shift() ?? [],
    publish: (documents) => published.push(documents),
    signal: new AbortController().signal,
    interval: 0,
  })

  expect(published).toEqual([[preparing], [preparing], [ready]])
})

test("asking stops at the limit and when the page closes", async () => {
  let asked = 0
  const list = async () => {
    asked++

    return [preparing]
  }

  await watchDocuments({ list, publish: () => {}, signal: new AbortController().signal, interval: 5, limit: 20 })
  expect(asked).toBeGreaterThan(1)
  expect(asked).toBeLessThan(8)

  const closed = new AbortController()
  asked = 0
  await watchDocuments({ list, publish: () => closed.abort(), signal: closed.signal, interval: 0 })
  expect(asked).toBe(1)
})

test("a server that is not ready for the folder yet is asked again", async () => {
  let asked = 0
  const published: unknown[] = []

  await watchDocuments({
    list: async () => {
      if (++asked < 3) throw new Error("RPC is unavailable")

      return [ready]
    },
    publish: (documents) => published.push(documents),
    signal: new AbortController().signal,
    interval: 0,
  })

  expect(published).toEqual([[ready]])
})

test("a list that still fails after the grace time is an error", async () => {
  let asked = 0

  await expect(
    watchDocuments({
      list: async () => {
        asked++
        throw new Error("RPC is unavailable")
      },
      publish: () => {},
      signal: new AbortController().signal,
      interval: 5,
      grace: 20,
    }),
  ).rejects.toThrow("RPC is unavailable")
  expect(asked).toBeGreaterThan(1)
})

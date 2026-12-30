import { expect, test } from "bun:test"
import { OpenCode } from "@opencode/client/promise"
import { readPackageFile } from "./local-package"

test.each([
  { path: "/Sales\\West/demo.lgp", directory: "/Sales\\West/", filename: "demo.lgp" },
  { path: "/Sales/West\\demo.lgp", directory: "/Sales/", filename: "West\\demo.lgp" },
  { path: "C:\\Sales/West\\demo.lgp", directory: "C:\\Sales/West\\", filename: "demo.lgp" },
  { path: "C:\\demo.lgp", directory: "C:\\", filename: "demo.lgp" },
  { path: "\\\\host\\share\\demo.lgp", directory: "\\\\host\\share\\", filename: "demo.lgp" },
])("reads the exact file at $path", async (entry) => {
  const requests: URL[] = []

  const client = OpenCode.make({
    baseUrl: "http://localhost",
    fetch: Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push(new URL(new Request(input, init).url))

        return new Response(new Uint8Array([5]))
      },
      { preconnect() {} },
    ),
  })

  const file = await readPackageFile(client, entry, new AbortController().signal)

  expect(file?.name).toBe(entry.filename)
  expect(requests.map((url) => ({
    path: decodeURIComponent(url.pathname),
    directory: url.searchParams.get("location[directory]"),
  }))).toEqual([{ path: `/api/fs/read/${entry.filename}`, directory: entry.directory }])
})

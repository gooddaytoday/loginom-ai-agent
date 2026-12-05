import { expect, test } from "bun:test"
import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"
import { readHubBundle } from "../src/bundle"

test("reads the archive as a repository and never extracts files to disk", async () => {
  const zip = new ZipWriter(new Uint8ArrayWriter())
  await zip.add("bundle.json", new TextReader(JSON.stringify({ name: "Team catalog" })), { level: 0 })
  await zip.add("metadata/timestamp.json", new TextReader("{}"), { level: 0 })
  await zip.add("targets/revoked.json", new TextReader("[]"), { level: 0 })
  await zip.add("targets/loginom/column-totals/1.0.0.zip", new TextReader("skill archive"), { level: 0 })

  const bundle = await readHubBundle(await zip.close())
  expect(bundle.name).toBe("Team catalog")
  expect([...bundle.targets]).toEqual(["revoked.json", "loginom/column-totals/1.0.0.zip"])
  expect(new TextDecoder().decode(await bundle.read("metadata/timestamp.json", 10))).toBe("{}")
  expect(await bundle.read("metadata/2.root.json", 10)).toBeUndefined()
  bundle.close()
})

test.each([
  "targets/../revoked.json",
  "/targets/community/skill/1.0.0.zip",
  "metadata/extra/targets.json",
  "targets/community/skill/another/1.0.0.zip",
  "targets/REVOKED.JSON",
  "targets/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.revoked.json",
])("rejects unexpected or duplicate repository members: %s", async (path) => {
  const zip = new ZipWriter(new Uint8ArrayWriter())
  const options = { level: 0, useWebWorkers: false }
  await zip.add("bundle.json", new TextReader('{"name":"Team catalog"}'), options)
  await zip.add("metadata/timestamp.json", new TextReader("{}"), options)
  await zip.add("targets/revoked.json", new TextReader("[]"), options)
  await zip.add(path, new TextReader("[]"), options)
  await expect(readHubBundle(await zip.close())).rejects.toThrow()
})

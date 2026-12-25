import { strict as assert } from "node:assert"
import { createHash } from "node:crypto"
import { test } from "node:test"
import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"
import { reviewGraphs } from "../src/package-docs/extract-bytes.ts"
import { refreshPackageReview } from "../src/package-review-project"
import { replacementFingerprint } from "../../loginom-runtime/src/package-copy-source.mjs"

test("saved review digests match Node SHA-256 for the same UTF-8 bytes", async () => {
  const file = "данные/Продажи 📊.csv"
  const field = '<Field Value="Итог"/>'
  const binding = '<Item PropertyPath="FileName" VariableName="источник"/>'
  const zip = new ZipWriter(new Uint8ArrayWriter())
  await zip.add("Unit_0/Unit.xml", new TextReader(`
    <Unit><WorkFlow><Nodes><Item Guid="import"><Component>
      <Engine type="TBGImportTextFile" FileName="${file}">${field}</Engine>
      <PropBinder><PropertyBindSavers>${binding}</PropertyBindSavers></PropBinder>
    </Component><OutputPorts><Item Guid="out" Name="Результат"/></OutputPorts></Item></Nodes></WorkFlow></Unit>
  `), { useWebWorkers: false })

  const [graph] = await reviewGraphs([await zip.close()])
  const node = graph?.nodes.get("import")
  assert.ok(node)
  assert.equal(node.fileFingerprint, createHash("sha256").update(file, "utf8").digest("hex"))
  assert.equal(
    node.settings,
    createHash("sha256")
      .update(JSON.stringify([[null, "FileName", file], [null, "type", "TBGImportTextFile"]]), "utf8")
      .update(field, "utf8")
      .update(JSON.stringify([binding]), "utf8")
      .update(JSON.stringify([null, [{ guid: "out", name: "Результат", direction: "output" }]]), "utf8")
      .digest("hex"),
  )
})

test("the saved draft is compared against its original and never reuses the earlier execution check", async () => {
  async function archive(file: string) {
    const zip = new ZipWriter(new Uint8ArrayWriter())
    await zip.add("Unit_0/Unit.xml", new TextReader(`<Unit><WorkFlow><Nodes><Item Guid="import"><Component>
      <Engine type="TBGImportTextFile" FileName="${file}"/>
      </Component></Item></Nodes></WorkFlow></Unit>`), { useWebWorkers: false })
    return Buffer.from(await zip.close())
  }

  const originalPath = "/analyst/Продажи.lgp"
  const copyPath = "/analyst/Копии агента/Продажи — правка агента.lgp"
  const [original, agent, manual] = await Promise.all([archive("original.csv"), archive("agent.csv"), archive("manual.csv")])
  const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")
  const originalHash = hash(original)
  const reviewID = "1".repeat(64)
  const fingerprint = (copy: Buffer) => replacementFingerprint({ originalPath, copyPath, originalHash, copyHash: hash(copy), reviewID })
  const revision = fingerprint(agent)
  const journal = { copy: { original: originalPath, path: copyPath, baseline: originalHash, reviewID, review: revision } }
  const files = new Map([[originalPath, original], [copyPath, agent]])
  const read = async (path: string) => files.get(path) ?? null

  assert.equal(await refreshPackageReview(copyPath, revision, journal, read), undefined)
  files.set(copyPath, manual)
  const actual = await refreshPackageReview(copyPath, revision, journal, read)
  assert.ok(actual?.kind === "changed")
  assert.equal(actual.value.revision, fingerprint(manual))
  assert.equal(actual.value.schemas?.before.nodes[0]?.text_import?.file_or_url, "original.csv")
  assert.equal(actual.value.schemas?.after.nodes[0]?.text_import?.file_or_url, "manual.csv")
  assert.equal(actual.value.comparison, undefined)

  files.set(copyPath, original)
  const reverted = await refreshPackageReview(copyPath, revision, journal, read)
  assert.ok(reverted?.kind === "changed")
  assert.deepEqual(reverted.value.edits, [])
  files.set(originalPath, manual)
  assert.deepEqual(await refreshPackageReview(copyPath, revision, journal, read), { kind: "unavailable" })
})

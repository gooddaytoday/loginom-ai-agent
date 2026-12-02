import { strict as assert } from "node:assert"
import { createHash } from "node:crypto"
import { test } from "node:test"
import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"
import { reviewGraph } from "../src/package-docs/extract-bytes.ts"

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

  const { nodes } = await reviewGraph(await zip.close())
  const node = nodes.get("import")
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

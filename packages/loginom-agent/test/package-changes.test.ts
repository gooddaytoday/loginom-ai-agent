import { expect, test } from "bun:test"
import { TextReader, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from "@zip.js/zip.js"
import { projectPackageReview } from "@loginom-ai-agent/loginom-host/package-review-project"
import { dockToolResult } from "../src/dock"

async function packageFile(nodes: string, output?: string) {
  const zip = new ZipWriter(new Uint8ArrayWriter())
  const links = output ? `<Links><Item><SourcePort NodeGuid="import" PortGuid="${output}"/><TargetPort NodeGuid="filter" PortGuid="in"/></Item></Links>` : ""
  await zip.add(
    "Unit_0/Unit.xml",
    new TextReader(
      `<Unit><WorkFlow><Nodes>${nodes}</Nodes>${links}</WorkFlow></Unit>`,
    ),
    { useWebWorkers: false },
  )
  return Buffer.from(await zip.close()).toString("base64")
}

test("publishes the confirmed Save's package diff as history metadata, not model output", async () => {
  const imported = '<Item Guid="import" DisplayName="Импорт"/>'
  const original = await packageFile(
    imported +
      '<Item Guid="filter" DisplayName="Фильтр"><Component><Engine Condition="old"/></Component><Position Left="30" Top="50"/></Item>' +
      '<Item Guid="old" DisplayName="Выгрузка"/>',
    "old",
  )
  const copy = await packageFile(
    imported +
      '<Item Guid="filter" DisplayName="Фильтр дат"><Component><Engine Condition="new"/></Component><Position Left="10" Top="50"/></Item>' +
      '<Item Guid="new" DisplayName="Проверка"/>',
    "new",
  )
  const revision = "b".repeat(64)
  const copyPath = "/user/Копии агента/Продажи.lgp"
  const originalPath = "/user/Продажи.lgp"
  const packageCopyReview = { original, copy, revision, originalPath, copyPath }
  const context = { toolCallId: "call_save", packageReview: { sessionID: "ses_sales", turnID: "msg_save" } }
  const reply = await dockToolResult(
    {
      content: [{ type: "text", text: "Save complete" }],
      _meta: { packageCopyReview: await projectPackageReview(packageCopyReview) },
    },
    1,
    context,
  )

  expect(reply.content).toBe("Save complete")
  expect(reply.metadata?.loginomPackageChanges).toEqual({
    v: 1,
    sessionID: "ses_sales",
    turnID: "msg_save",
    packageName: "Продажи.lgp",
    copyPath,
    originalPath,
    revision,
    edits: [
      { kind: "node_renamed", guid: "filter", from: "Фильтр", to: "Фильтр дат" },
      { kind: "node_moved", guid: "filter", label: "Фильтр дат", from: { x: 30, y: 50 }, to: { x: 10, y: 50 } },
      { kind: "node_configured", guid: "filter", label: "Фильтр дат" },
      { kind: "node_added", node: { guid: "new", label: "Проверка" } },
      { kind: "node_removed", node: { guid: "old", label: "Выгрузка" } },
      {
        kind: "link_removed",
        link: { source: "import", target: "filter", output: "old", input: "in" },
        sourceLabel: "Импорт",
        targetLabel: "Фильтр дат",
      },
      {
        kind: "link_added",
        link: { source: "import", target: "filter", output: "new", input: "in" },
        sourceLabel: "Импорт",
        targetLabel: "Фильтр дат",
      },
    ],
  })
  expect(JSON.stringify(reply)).not.toContain(original)
  expect(JSON.stringify(reply)).not.toContain(copy)
  const unchanged = await dockToolResult(
    {
      content: [{ type: "text", text: "Saved again" }],
      _meta: { packageCopyReview: await projectPackageReview({ ...packageCopyReview, copy: original }) },
    },
    1,
    context,
  )
  expect(unchanged.metadata?.loginomPackageChanges).toBeUndefined()
})

test("publishes the review for the pair of archives that exceeded the MCP response budget", async () => {
  const [original, copy] = await Promise.all(
    ["analytic-detailed/weighted-latency-quantiles-detailed", "analytic/zscore-anomaly-check"].map(async (task) => {
      const file = Bun.file(new URL(`../../../evals/tasks/${task}/reference.lgp`, import.meta.url))
      return Buffer.from(await file.arrayBuffer()).toString("base64")
    }),
  )
  const revision = "a".repeat(64)
  const diff = await projectPackageReview({
    original,
    copy,
    revision,
    originalPath: "/user/original.lgp",
    copyPath: "/user/agent/copy.lgp",
  })
  const reply = await dockToolResult(
    { content: [{ type: "text", text: "Save complete" }], _meta: { packageCopyReview: diff } },
    1,
    { toolCallId: "call_save", packageReview: { sessionID: "ses_review", turnID: "msg_save" } },
  )

  expect(reply.content).toBe("Save complete")
  expect(reply.metadata?.loginomPackageChanges).toMatchObject({ revision })
  expect(diff?.edits.length).toBeGreaterThan(50)
  expect(Buffer.byteLength(JSON.stringify(reply.metadata))).toBeLessThan(32 * 1024)
})

const reviewTarget = { originalPath: "/user/original.lgp", copyPath: "/user/agent/copy.lgp", revision: "c".repeat(64) }

async function campaignCopy(original: Uint8Array, update: (xml: string) => string) {
  const zip = new ZipReader(new Uint8ArrayReader(new Uint8Array(original)), { useWebWorkers: false })
  const copy = new ZipWriter(new Uint8ArrayWriter())
  try {
    for (const entry of await zip.getEntries()) {
      if (entry.directory || !entry.getData) continue
      const bytes = await entry.getData(new Uint8ArrayWriter())
      const data = entry.filename === "Unit_0/Unit.xml"
        ? new TextReader(update(new TextDecoder().decode(bytes)))
        : new Uint8ArrayReader(bytes)
      await copy.add(entry.filename, data, { useWebWorkers: false })
    }
    return Buffer.from(await copy.close()).toString("base64")
  } finally {
    await zip.close()
  }
}

test("publishes an ordinary rename from a saved Loginom package with a service node link", async () => {
  const bytes = Buffer.from(await Bun.file(new URL("../../../dashboard/fixture/campaign.lgp", import.meta.url)).arrayBuffer())
  const copy = await campaignCopy(bytes, (xml) => {
    expect(xml).toContain('DisplayName="Импорт кампаний"')
    return xml.replace('DisplayName="Импорт кампаний"', 'DisplayName="Импорт рекламных кампаний"')
  })
  const diff = await projectPackageReview({ ...reviewTarget, original: bytes.toString("base64"), copy })
  const result = await dockToolResult(
    { content: [{ type: "text", text: "Save complete" }], _meta: { packageCopyReview: diff } },
    1,
    { toolCallId: "call_save", packageReview: { sessionID: "ses_review", turnID: "msg_save" } },
  )

  expect(result.content).toBe("Save complete")
  expect(result.metadata?.loginomPackageChanges).toMatchObject({
    ...reviewTarget,
    edits: [{ kind: "node_renamed", guid: "14fcb00b-979e-4a46-8e21-c23d7390e522",
      from: "Импорт кампаний", to: "Импорт рекламных кампаний" }],
  })
})

test("reports the label and port when a real service node link is removed", async () => {
  const bytes = Buffer.from(await Bun.file(new URL("../../../dashboard/fixture/campaign.lgp", import.meta.url)).arrayBuffer())
  const copy = await campaignCopy(bytes, (xml) => {
    const updated = xml.replace(/<Item Guid="22d61a26-fef8-4501-add4-02c40a70c5ae">[\s\S]*?<\/Item>/, "")
    expect(updated).not.toBe(xml)
    return updated
  })
  const diff = await projectPackageReview({ ...reviewTarget, original: bytes.toString("base64"), copy })

  expect(diff?.edits).toEqual([{
    kind: "link_removed",
    link: {
      source: "6620f9de-e585-39c7-88a9-35255088ebb7", output: "8f72d2e6-ba56-3732-b12e-98badbeafe47",
      target: "3ddde215-467c-423c-bead-76beb7e610b7", input: "455b65c3-0587-3a9c-b47e-9b0d285bff3c",
    },
    sourceLabel: "Переменные сценария",
    targetLabel: "Порог бюджета",
  }])
})

test("publishes a settings change when only the export variable binding differs", async () => {
  const file = (name: string) => packageFile(
    `<Item Guid="export" DisplayName="Выгрузка"><Component><Engine FileName="fixed.csv"/><PropBinder><PropertyBindSavers><Item PropertyPath="FileName" VariableName="${name}"/></PropertyBindSavers></PropBinder></Component></Item>`,
  )
  const [original, copy] = await Promise.all([file("privatePathA"), file("privatePathB")])
  const diff = await projectPackageReview({ ...reviewTarget, original, copy })

  expect(diff?.edits).toEqual([{ kind: "node_configured", guid: "export", label: "Выгрузка" }])
  expect(JSON.stringify(diff)).not.toContain("privatePath")
})

test.each([100, 150, 1601])("publishes every row for %i renames", async (count) => {
  const file = (label: string) => packageFile(Array.from({ length: count }, (_, index) =>
    `<Item Guid="node-${index}" DisplayName="${label.repeat(110)} ${index}"/>`,
  ).join(""))
  const [original, copy] = await Promise.all([file("a"), file("b")])
  const diff = await projectPackageReview({ ...reviewTarget, original, copy })
  const reply = await dockToolResult(
    { content: [{ type: "text", text: "Save complete" }], _meta: { packageCopyReview: diff } },
    1,
    { toolCallId: "call_save", packageReview: { sessionID: "ses_review", turnID: "msg_save" } },
  )

  expect(reply.content).toBe("Save complete")
  expect(reply.metadata?.loginomPackageChanges).toMatchObject(reviewTarget)
  expect(diff?.edits).toHaveLength(count)
  expect(diff?.edits.at(-1)).toMatchObject({ kind: "node_renamed", guid: `node-${count - 1}` })
  expect(diff).not.toHaveProperty("summary")
})

test.each([200, 201])("publishes a single rename in a graph of %i nodes", async (count) => {
  const file = (label: string) => packageFile(Array.from({ length: count }, (_, index) =>
    `<Item Guid="node-${index}" DisplayName="${index === count - 1 ? label : `Узел ${index}`}"/>`,
  ).join(""))
  const [original, copy] = await Promise.all([file("До"), file("После")])
  const diff = await projectPackageReview({ ...reviewTarget, original, copy })

  expect(diff).toMatchObject(reviewTarget)
  expect(diff?.edits).toEqual([{ kind: "node_renamed", guid: `node-${count - 1}`, from: "До", to: "После" }])
})

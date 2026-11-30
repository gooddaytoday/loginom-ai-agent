import { expect, test } from "bun:test"
import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"
import { projectPackageReview } from "@loginom-ai-agent/loginom-host/package-review-project"
import { dockToolResult } from "../src/dock"

async function packageFile(nodes: string, output: string) {
  const zip = new ZipWriter(new Uint8ArrayWriter())
  await zip.add(
    "Unit_0/Unit.xml",
    new TextReader(
      `<Unit><WorkFlow><Nodes>${nodes}</Nodes><Links><Item><SourcePort NodeGuid="import" PortGuid="${output}"/><TargetPort NodeGuid="filter" PortGuid="in"/></Item></Links></WorkFlow></Unit>`,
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

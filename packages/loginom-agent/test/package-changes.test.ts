import { expect, test } from "bun:test"
import { projectPackageReview } from "@loginom-ai-agent/loginom-host/package-review-project"
import { dockToolResult } from "../src/dock"
import { publishPackagePair, publishReviewFixture, reviewPackageFile } from "./fixture/package-review"

async function packageFile(nodes: string, output: string) {
  return reviewPackageFile(
    nodes,
    `<Item><SourcePort NodeGuid="import" PortGuid="${output}"/><TargetPort NodeGuid="filter" PortGuid="in"/></Item>`,
  )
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
  expect(reply.metadata?.loginomPackageChanges).toMatchObject({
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
        targetLabel: "Фильтр",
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
  expect(Buffer.byteLength(JSON.stringify(diff?.edits))).toBeLessThan(32 * 1024)
})

test("publishes only the changed import and its connected port from a large saved package", async () => {
  const reply = await publishReviewFixture("setting", "ses_sales", "msg_save")
  const review = reply.metadata?.loginomPackageChanges
  expect(reply.content).toBe("Save complete")
  expect(review?.edits).toEqual([{ kind: "node_configured", guid: "import", label: "Импорт продаж" }])

  for (const [side, separator] of [
    ["before", ";"],
    ["after", ","],
  ] as const) {
    expect(review?.schemas?.[side]).toMatchObject({
      nodes: [
        {
          guid: "import",
          text_import: { file_or_url: "продажи.csv|https://example.test/sales.csv", column_separator: separator },
        },
        { guid: "filter", label: "Фильтр по дате", ports: [{ guid: "filter-in", name: "Входной источник данных" }] },
      ],
    })
    expect(review?.schemas?.[side].nodes).toHaveLength(2)
  }

  const history = JSON.stringify(reply.metadata)
  for (const value of [
    "demoUser",
    "examplePass",
    "stubQueryValue",
    "stubQueryTail",
    "stubFragment",
    "stubFragmentTail",
  ])
    expect(history).not.toContain(value)
})

test("marks a hidden URL change without recording the old or new hidden text", async () => {
  const reply = await publishReviewFixture("hidden", "ses_sales", "msg_save")
  const review = reply.metadata?.loginomPackageChanges
  expect(review?.edits).toEqual([{ kind: "node_configured", guid: "import", label: "Импорт продаж" }])
  expect(review?.schemas?.before.nodes[0]?.text_import).toEqual({
    file_or_url: "продажи.csv|https://example.test/sales.csv",
    column_separator: ";",
  })
  expect(review?.schemas?.after.nodes[0]?.text_import).toEqual({
    file_or_url: "продажи.csv|https://example.test/sales.csv",
    column_separator: ";",
    hidden_source_changed: true,
  })
  const history = JSON.stringify(reply.metadata)
  for (const value of ["stubQueryValue", "stubChangedValue", "stubQueryTail"]) expect(history).not.toContain(value)
})

test("omits a source whose authority crosses an ambiguous pipe", async () => {
  const file = (separator: string) =>
    reviewPackageFile(
      `<Item Guid="import" DisplayName="Импорт"><Component><Engine xsi:type="TBGImportTextFile" FileName="https://stubPrefix|fragment@stubTail" DelimiterChar="${separator}"/></Component></Item>`,
      "",
    )
  const review = await projectPackageReview({
    original: await file(";"),
    copy: await file(","),
    revision: "a".repeat(64),
    originalPath: "/user/original.lgp",
    copyPath: "/user/copy.lgp",
  })
  expect(review?.schemas?.before.nodes[0]?.text_import).toEqual({ file_or_url: "", column_separator: ";" })
  expect(review?.schemas?.after.nodes[0]?.text_import).toEqual({ file_or_url: "", column_separator: "," })
  const history = JSON.stringify(review)
  for (const value of ["stubPrefix", "fragment", "stubTail"]) expect(history).not.toContain(value)
})

test("redacts filter operands before storing the confirmed Save in history", async () => {
  const filtered = (authorization: string, literal: string) =>
    reviewPackageFile(
      `<Item Guid="filter" DisplayName="Фильтр"><Component><Engine xsi:type="TBGFilterDataEngine"><Filter>
      <Item Name="Authorization" RelationType="frtEqual"><CompareValue>${authorization}</CompareValue></Item>
      <Item Name="Note" RelationType="frtEqual" CompareValue="${literal}"/>
    </Filter></Engine></Component></Item>`,
      "",
    )
  const original = await filtered("Bearer stubHistoryTokenBefore", "ordinary")
  const copy = await filtered("stubHistoryTokenAfter", "Bearer stubHistoryTokenInNote")
  const reply = await publishPackagePair(original, copy, "ses_filter", "msg_save")
  const review = reply.metadata?.loginomPackageChanges
  expect(review?.schemas?.before.nodes[0]?.filter_conditions).toMatchObject([
    { field: "Authorization", value: "[redacted]" },
    { field: "Note", value: "ordinary" },
  ])
  expect(review?.schemas?.after.nodes[0]?.filter_conditions).toMatchObject([
    { field: "Authorization", value: "[redacted]" },
    { field: "Note", value: "[redacted]" },
  ])
  expect(JSON.stringify(reply)).not.toContain("stubHistoryToken")
})

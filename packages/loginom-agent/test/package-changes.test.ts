import { expect, test } from "bun:test"
import { dockToolResult } from "../src/dock"
import { publishReviewFixture, reviewPackageFile } from "./fixture/package-review"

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
      _meta: { packageCopyReview },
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
      _meta: { packageCopyReview: { ...packageCopyReview, copy: original } },
    },
    1,
    context,
  )
  expect(unchanged.metadata?.loginomPackageChanges).toBeUndefined()
})

test("publishes settings-only changes with sanitized before and after values in history", async () => {
  const reply = await publishReviewFixture("setting", "ses_sales", "msg_save")
  const packageChanges = reply.metadata?.loginomPackageChanges
  expect(reply.content).toBe("Save complete")
  expect(packageChanges?.edits).toEqual([{ kind: "node_configured", guid: "import", label: "Импорт продаж" }])
  for (const [side, separator] of [
    ["before", ";"],
    ["after", ","],
  ] as const) {
    expect(packageChanges?.schemas?.[side]).toMatchObject({
      workflows: [
        {
          nodes: expect.arrayContaining([
            expect.objectContaining({
              guid: "import",
              text_import: {
                file_or_url: "https://example.test/sales.csv|продажи.csv",
                column_separator: separator,
              },
            }),
          ]),
        },
      ],
    })
  }
  const recorded = JSON.stringify(reply.metadata)
  for (const value of ["demoUser", "examplePass", "stubQueryValue", "stubFragment"]) {
    expect(recorded).not.toContain(value)
  }
})

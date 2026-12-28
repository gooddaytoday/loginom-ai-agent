import { expect, test } from "bun:test"
import { TextReader, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from "@zip.js/zip.js"
import { projectPackageReview } from "@loginom-ai-agent/loginom-host/package-review-project"
import { dockToolResult } from "../src/dock"
import { Option } from "effect"
import { decodePackageChanges, nodeRows } from "../../gui-plugins/src/loginom-gui/package-changes-data"
import { publishPackagePair, publishReviewFixture, reviewPackageFile } from "./fixture/package-review"

async function packageFile(nodes: string, output?: string) {
  return reviewPackageFile(
    nodes,
    output ? `<Item><SourcePort NodeGuid="import" PortGuid="${output}"/><TargetPort NodeGuid="filter" PortGuid="in"/></Item>` : "",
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
  // Compared and equal is not the same as not compared: a fix that changed nothing is told by it.
  expect(unchanged.metadata?.loginomPackageUnchanged).toBeUndefined()
  expect(unchanged.metadata?.loginomCopyReviewSkipped).toBeUndefined()
  expect((await projectPackageReview({ ...packageCopyReview, copy: original }, true))?.edits).toEqual([])
  const equal = await dockToolResult(
    { content: [{ type: "text", text: "Saved again" }], _meta: { packageCopyUnchanged: true } },
    1,
    context,
  )
  expect(equal.metadata).toMatchObject({ loginomPackageUnchanged: true })
  expect(equal.metadata?.loginomPackageChanges).toBeUndefined()
})

test("keeps the comparison deadline notice on a confirmed Save in the timeline", async () => {
  const receipt = { operation_id: "save-copy", status: "SUCCEEDED" }
  const reply = await dockToolResult(
    { content: [{ type: "text", text: JSON.stringify(receipt) }], _meta: { loginomCopyReviewDeferred: true } },
    1,
    { toolCallId: "call_save", packageReview: { sessionID: "ses_review", turnID: "msg_save" } },
  )

  expect(reply.content).toBe(JSON.stringify(receipt))
  expect(reply.metadata?.loginomCopyReviewDeferred).toBe(true)
  expect(reply.metadata?.loginomPackageChanges).toBeUndefined()
})

test("a saved copy leaves exactly one answer about its comparison on the step", async () => {
  const review = {
    packageName: "Продажи.lgp", copyPath: "/user/Продажи — правка агента.lgp", originalPath: "/user/Продажи.lgp",
    revision: "c".repeat(64), edits: [{ kind: "node_configured", guid: "filter", label: "Фильтр" }],
  }
  const answer = async (_meta: Record<string, unknown>) => {
    const { metadata } = await dockToolResult(
      { content: [{ type: "text", text: JSON.stringify({ operation_id: "save-copy", status: "SUCCEEDED" }) }], _meta },
      1,
      { toolCallId: "call_save", packageReview: { sessionID: "ses_review", turnID: "msg_save" } },
    )
    const { generation, loginom, ...rest } = metadata ?? {}
    return rest
  }

  expect(Object.keys(await answer({ packageCopyReview: review }))).toEqual(["loginomPackageChanges"])
  // The Host's record that this version cannot read is a lost comparison too.
  expect(await answer({ packageCopyReview: { ...review, edits: [{ kind: "node_split", guid: "filter" }] } }))
    .toEqual({ loginomCopyReviewSkipped: "unreadable" })
  expect(await answer({ packageCopyReview: null })).toEqual({ loginomCopyReviewSkipped: "unreadable" })
  expect(await answer({ packageCopyUnchanged: true })).toEqual({ loginomPackageUnchanged: true })
  expect(await answer({ loginomCopyReviewSkipped: "unchanged" })).toEqual({ loginomPackageUnchanged: true })
  expect(await answer({ loginomCopyReviewDeferred: true })).toEqual({ loginomCopyReviewDeferred: true })
  for (const reason of ["original_changed", "copy_unsaved", "copy_not_open", "too_large", "unreadable"])
    expect(await answer({ loginomCopyReviewSkipped: reason })).toEqual({ loginomCopyReviewSkipped: reason })
  // A reason of another runtime version is still a missing comparison.
  expect(await answer({ loginomCopyReviewSkipped: "moon_phase" })).toEqual({ loginomCopyReviewSkipped: "failed" })
  // The card from before an undone save still stands, and the step says nothing.
  expect(await answer({})).toEqual({})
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
  expect(review?.schemaPair).toMatchObject({
    revision: review?.revision,
    before: { packagePath: review?.originalPath, complete: true, workflows: [{ nodes: [
      { guid: "import", text_import: { file_or_url: "продажи.csv|https://example.test/sales.csv" } },
      { guid: "filter" }, { guid: "revenue" }, { guid: "old" },
    ] }] },
    after: { packagePath: review?.copyPath, complete: true, workflows: [{ nodes: [
      { guid: "import", text_import: { hidden_source_changed: true } },
      { guid: "filter" }, { guid: "revenue" }, { guid: "old" },
    ] }] },
  })
  const history = JSON.stringify(reply.metadata)
  for (const value of ["stubQueryValue", "stubChangedValue", "stubQueryTail"]) expect(history).not.toContain(value)
})

test("keeps the changed separator after 320 other edits exceed the snapshot budget", async () => {
  const reply = await publishReviewFixture("large-setting", "ses_sales", "msg_save")
  const review = reply.metadata?.loginomPackageChanges
  expect(review?.edits).toHaveLength(321)
  expect(review?.schemas?.scope).toBe("changed_settings")
  expect(review?.schemas?.before.nodes).toEqual([
    { guid: "import", label: "Импорт продаж", component: "TBGImportTextFile", ports: [], text_import: { column_separator: ";" } },
  ])
  expect(review?.schemas?.after.nodes).toEqual([
    { guid: "import", label: "Импорт продаж", component: "TBGImportTextFile", ports: [], text_import: { column_separator: "," } },
  ])
})

test("keeps settings of the added and removed imports after 320 other edits", async () => {
  const reply = await publishReviewFixture("large-replaced-import", "ses_sales", "msg_save")
  const review = reply.metadata?.loginomPackageChanges
  expect(review?.edits).toHaveLength(322)
  expect(review?.schemas?.scope).toBe("changed_settings")
  expect(review?.schemas?.before.nodes).toMatchObject([
    { guid: "old-import", ports: [], text_import: { file_or_url: "старый.csv", column_separator: ";" } },
  ])
  expect(review?.schemas?.after.nodes).toMatchObject([
    { guid: "new-import", ports: [], text_import: { file_or_url: "новый.csv", column_separator: "," } },
  ])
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

test("publishes only the fact that hidden filter values changed", async () => {
  const reply = await publishReviewFixture("credentials", "ses_filter", "msg_save")
  const review = reply.metadata?.loginomPackageChanges
  expect(review?.edits).toEqual([{ kind: "node_configured", guid: "access", label: "Фильтр доступа" }])

  const before = review?.schemas?.before.nodes[0]
  const after = review?.schemas?.after.nodes[0]
  expect(before?.filter_conditions).toMatchObject([
    { field: "Authorization", value: "[redacted]" },
    { field: "Пароль", value: "[redacted]" },
    { field: "Ключ доступа", value: "[redacted]" },
    { field: "Ключ API", value: "[redacted]" },
    { field: "Секретный ключ", value: "[redacted]" },
    { field: "Access Token", value: "[redacted]" },
    { field: "Access Token", value: null, lower_bound: "[redacted]", upper_bound: "[redacted]" },
  ])
  expect(after?.filter_conditions).toEqual(before?.filter_conditions)
  expect(before?.hidden_filter_changed).toBeUndefined()
  expect(after?.hidden_filter_changed).toBe(true)
  expect(review?.schemaPair?.after).toMatchObject({
    workflows: [{ nodes: [{ guid: "access", hidden_filter_changed: true, filter_conditions: after?.filter_conditions }] }],
  })
  expect(JSON.stringify(reply)).not.toMatch(/sample(?:Authorization|Password|Access|Russian|Lower|Upper)/)
})

test("publishes the two output names for a rewire with 320 other changes and no snapshots", async () => {
  const reply = await publishReviewFixture("large-ports", "ses_filter", "msg_save")
  const review = reply.metadata?.loginomPackageChanges
  expect(review?.schemas).toBeUndefined()
  expect(review?.edits).toHaveLength(322)
  expect(review?.edits.slice(-2)).toMatchObject([
    {
      kind: "link_removed",
      link: { output: "filter-out", input: "revenue-in" },
      sourcePortName: "Соответствуют условию",
      targetPortName: "Входной источник данных",
      soleInputLink: true,
    },
    {
      kind: "link_added",
      link: { output: "filter-else", input: "revenue-in" },
      sourcePortName: "Не соответствуют условию",
      targetPortName: "Входной источник данных",
      soleInputLink: true,
    },
  ])
})

test("retains link additions after the snapshot pair exceeds the history budget", async () => {
  const reply = await publishReviewFixture("fanout", "ses_filter", "msg_save")
  const review = reply.metadata?.loginomPackageChanges
  expect(review?.schemas).toBeUndefined()
  expect(review?.edits).toEqual([{
    kind: "link_added",
    link: { source: "import", output: "import-out", target: "missing", input: "missing-in" },
    sourceLabel: "Импорт продаж",
    targetLabel: "Проверка пустых значений",
    sourcePortName: "Выходной набор данных",
    targetPortName: "Входной источник данных",
    soleInputLink: true,
  }])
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
    sourcePortName: "Переменные пользователя",
    targetPortName: "Управляющие переменные",
    soleInputLink: true,
  }])
})

test.each([
  ["a cross table", "paired-change-dispersion-business", 'AggregationTypes="ctatCount ctatAvg ctatStdDev"', 'AggregationTypes="ctatMax"'],
  ["field parameters", "wilson-conversion-interval-business", 'DataType="dtInteger" ChangedInfo="fpDataType"', 'DataType="dtString" ChangedInfo="fpDataType"'],
  ["missing values", "wilson-conversion-interval-business", 'ActionNull="anZeroValue"', 'ActionNull="anMean"'],
  ["an output field", "wilson-conversion-interval-business", '<Item Name="trials" DataType="dtFloat" DataKind="dkContinuous" OriginType="iotCustom">', '<Item Name="attempts" DataType="dtFloat" DataKind="dkContinuous" OriginType="iotCustom">'],
])("the card says that %s changed when it has no words for the setting", async (_, task, from, to) => {
  const bytes = await Bun.file(new URL(`../../../evals/tasks/analytic-business/${task}/reference.lgp`, import.meta.url)).bytes()
  const copy = await campaignCopy(bytes, (xml) => xml.replace(from, to))
  const reply = await publishPackagePair(Buffer.from(bytes).toString("base64"), copy, "ses_review", "msg_save")
  const rows = nodeRows(Option.getOrThrow(decodePackageChanges(reply.metadata)).loginomPackageChanges, (key) => key)

  expect(rows).toMatchObject([{ kind: "changed", reasons: [{ kind: "configured" }], settingsUnavailable: true }])
  expect(rows[0].facts.filter((fact) => !fact.same)).toEqual([])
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

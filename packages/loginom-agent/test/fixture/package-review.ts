import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"
import { projectPackageReview } from "@loginom-ai-agent/loginom-host/package-review-project"
import { dockToolResult } from "../../src/dock"

export async function reviewPackageFile(nodes: string, links: string) {
  const zip = new ZipWriter(new Uint8ArrayWriter())
  await zip.add(
    "Unit_0/Unit.xml",
    new TextReader(
      `<Unit xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><WorkFlow><Nodes>${nodes}</Nodes><Links>${links}</Links></WorkFlow></Unit>`,
    ),
    { useWebWorkers: false },
  )
  return Buffer.from(await zip.close()).toString("base64")
}

type Scenario = "changes" | "setting" | "hidden" | "ports"
const source =
  "продажи.csv|https://demoUser:examplePass@example.test/sales.csv?token=stubQueryValue|stubQueryTail#stubFragment|stubFragmentTail"

export async function publishReviewFixture(scenario: Scenario, sessionID: string, turnID: string) {
  const imported = (separator: string, file = source) =>
    `<Item Guid="import" DisplayName="Импорт продаж"><Component><Engine xsi:type="TBGImportTextFile" FileName="${file}" DelimiterChar="${separator}"/></Component><OutputPorts><Item Guid="import-out" DisplayName="Выходной набор данных"/></OutputPorts></Item>`
  const input = (guid: string) =>
    `<InputPorts><Item Guid="${guid}" DisplayName="Входной источник данных"/></InputPorts>`
  const connection = (from: string, to: string, port = `${from}-out`) =>
    `<Item><SourcePort NodeGuid="${from}" PortGuid="${port}"/><TargetPort NodeGuid="${to}" PortGuid="${to}-in"/></Item>`
  const filter = `<Item Guid="filter" DisplayName="Фильтр по дате">${input("filter-in")}
    <OutputPorts><Item Guid="filter-out" DisplayName="Соответствуют условию"/><Item Guid="filter-else" DisplayName="Не соответствуют условию"/></OutputPorts>
    <Component><Engine xsi:type="TBGFilterDataEngine"/></Component></Item>`
  const revenue = `<Item Guid="revenue" DisplayName="Выручка по регионам">${input("revenue-in")}<Component>
    <Engine xsi:type="TBGGroupDataEngine"/><InputSockets><Item><Socket><DataSource><ColumnDefs>
      <Item Name="Регион" UsageType="utGroup"/>
      <Item Name="Выручка" UsageType="utValue"><Extensions><Item><Extension xsi:type="TBGGroupDataColumnDefExtension" GroupFunctions="gdSum"/></Item></Extensions></Item>
    </ColumnDefs></DataSource></Socket></Item></InputSockets></Component></Item>`
  const removed = `<Item Guid="old" DisplayName="Промежуточная выгрузка">${input("old-in")}</Item>`
  const added = `<Item Guid="missing" DisplayName="Проверка пустых значений">${input("missing-in")}
    <OutputPorts><Item Guid="missing-out" DisplayName="Соответствуют условию"/><Item Guid="rejected-out" DisplayName="Не соответствуют условию"/></OutputPorts>
    <Component><Engine xsi:type="TBGFilterDataEngine"><Filter><Item Name="Цена" RelationType="frtIsNotNull"/></Filter></Engine></Component></Item>`

  const oldLinks = connection("import", "filter") + connection("filter", "revenue")
  const unrelated =
    scenario === "setting"
      ? Array.from(
          { length: 49 },
          (_, index) =>
            `<Item Guid="unrelated-${index}"><Component><Engine xsi:type="TBGImportTextFile" FileName="${"a".repeat(900)}.csv"/></Component></Item>`,
        ).join("")
      : ""
  const original = await reviewPackageFile(imported(";") + filter + revenue + removed + unrelated, oldLinks)
  let newImport = imported(",")
  let newLinks = oldLinks
  if (scenario === "hidden") newImport = imported(";", source.replace("stubQueryValue", "stubChangedValue"))
  if (scenario === "ports") {
    newImport = imported(";")
    newLinks = connection("import", "filter") + connection("filter", "revenue", "filter-else")
  }
  if (scenario === "changes")
    newLinks = connection("import", "filter") + connection("filter", "missing") + connection("missing", "revenue")
  const copy = await reviewPackageFile(
    newImport + filter + revenue + (scenario === "changes" ? added : removed) + unrelated,
    newLinks,
  )

  const review = await projectPackageReview({
    original,
    copy,
    revision: "9".repeat(64),
    originalPath: "/analyst/Продажи.lgp",
    copyPath: "/analyst/Копии агента/Продажи — правка агента.lgp",
  })
  return dockToolResult(
    {
      content: [{ type: "text", text: "Save complete" }],
      _meta: { packageCopyReview: review },
    },
    1,
    { toolCallId: "call_save", packageReview: { sessionID, turnID } },
  )
}

if (import.meta.main) {
  const [scenario, sessionID, turnID] = process.argv.slice(2)
  if (
    (scenario !== "changes" && scenario !== "setting" && scenario !== "hidden" && scenario !== "ports") ||
    !sessionID ||
    !turnID
  ) {
    throw Error("Expected scenario, session ID and turn ID")
  }
  const result = await publishReviewFixture(scenario, sessionID, turnID)
  process.stdout.write(JSON.stringify(result))
}

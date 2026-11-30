import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"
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

type Scenario = "changes" | "setting" | "unchanged"
const source = "https://demoUser:examplePass@example.test/sales.csv?token=stubQueryValue#stubFragment|продажи.csv"

export async function publishReviewFixture(scenario: Scenario, sessionID: string, turnID: string) {
  const imported = (separator: string) =>
    `<Item Guid="import" DisplayName="Импорт продаж"><Component><Engine xsi:type="TBGImportTextFile" FileName="${source}" DelimiterChar="${separator}"/></Component><OutputPorts><Item Guid="import-out" DisplayName="Выходной набор данных"/></OutputPorts></Item>`
  const input = (guid: string) =>
    `<InputPorts><Item Guid="${guid}" DisplayName="Входной источник данных"/></InputPorts>`
  const output = (guid: string) =>
    `<OutputPorts><Item Guid="${guid}" DisplayName="Соответствуют условию"/></OutputPorts>`
  const connection = (from: string, to: string) =>
    `<Item><SourcePort NodeGuid="${from}" PortGuid="${from}-out"/><TargetPort NodeGuid="${to}" PortGuid="${to}-in"/></Item>`
  const filter = `<Item Guid="filter" DisplayName="Фильтр по дате">${input("filter-in")}${output("filter-out")}</Item>`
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
  const original = await reviewPackageFile(imported(";") + filter + revenue + removed, oldLinks)
  const copy =
    scenario === "unchanged"
      ? original
      : await reviewPackageFile(
          imported(",") + filter + revenue + (scenario === "changes" ? added : removed),
          scenario === "changes"
            ? connection("import", "filter") + connection("filter", "missing") + connection("missing", "revenue")
            : oldLinks,
        )

  return dockToolResult(
    {
      content: [{ type: "text", text: "Save complete" }],
      _meta: {
        packageCopyReview: {
          original,
          copy,
          revision: "9".repeat(64),
          originalPath: "/analyst/Продажи.lgp",
          copyPath: "/analyst/Копии агента/Продажи — правка агента.lgp",
        },
      },
    },
    1,
    { toolCallId: "call_save", packageReview: { sessionID, turnID } },
  )
}

if (import.meta.main) {
  const [scenario, sessionID, turnID] = process.argv.slice(2)
  if ((scenario !== "changes" && scenario !== "setting" && scenario !== "unchanged") || !sessionID || !turnID) {
    throw Error("Expected scenario, session ID and turn ID")
  }
  const result = await publishReviewFixture(scenario, sessionID, turnID)
  process.stdout.write(JSON.stringify(result))
}

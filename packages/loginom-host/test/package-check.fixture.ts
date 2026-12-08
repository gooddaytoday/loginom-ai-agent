import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"

export const salesCheckNodes = {
  source: "e404d0d4-161e-4647-991b-4a2118a03931",
  regionFilter: "c53cb64f-ccd5-4c40-ae93-b83d7194c5dc",
  cityFilter: "7b06b4a1-e7ef-4489-acdc-b286f0646c6d",
  region: "2b49005d-25e8-4072-95f1-b6360d07a909",
  city: "dc800aa3-b973-4b79-bc1a-0e91c83b3e8b",
}
const input = "4ba0e2c2-69ad-3a32-bbdc-75714efe7a51"
const output = "58f7e6c3-511e-39d7-8853-036e0a1a7612"

function node(guid: string, label: string, x: number, y: number, engine: string, sockets = "") {
  return `<Item Guid="${guid}" DisplayName="${label}"><Position Left="${x}" Top="${y}"/>
    <InputPorts><Item Guid="${input}"/></InputPorts><OutputPorts><Item Guid="${output}"/></OutputPorts>
    <Component>${engine}${sockets}</Component></Item>`
}

const filter = `<Engine xsi:type="TBGFilterDataEngine"><Filter>
  <Item Name="Дата" RelationType="frtGreaterEqual" ConcatenationType="ctAnd"><CompareValue>2026-10-01</CompareValue></Item>
  </Filter></Engine>`
const group = (dimension: string) => `<InputSockets><Item><Socket><DataSource><ColumnDefs>
    <Item Name="${dimension}" UsageType="utGroup"/>
    <Item Name="Цена" UsageType="utValue"><Extensions><Item>
      <Extension xsi:type="TBGGroupDataColumnDefExtension" GroupFunctions="gfSum"/>
    </Item></Extensions></Item>
  </ColumnDefs></DataSource></Socket></Item></InputSockets>`
const groupEngine = '<Engine xsi:type="TBGGroupDataEngine"/>'
const link = (from: string, to: string) =>
  `<Item><SourcePort NodeGuid="${from}" PortGuid="${output}"/><TargetPort NodeGuid="${to}" PortGuid="${input}"/></Item>`

export async function savedCheckFixture(variant: "original" | "clean" | "improved" | "renamed" | "replacement" = "original") {
  const clean = variant === "clean"
  const improved = variant === "improved"
  const missing = "6a71ef36-8bb4-4af6-8936-73a8d7eabaac"
  const ids = salesCheckNodes
  const source = node(
    ids.source,
    "Строки продаж",
    20,
    200,
    '<Engine xsi:type="TBGImportTextFile" FileName="sales.csv"/>',
  )
  const rows = clean
    ? [source]
    : [
        source,
        node(ids.regionFilter, improved ? "Общий фильтр по дате" : "Фильтр по дате · Регионы", 300, 30, filter),
        ...(improved
          ? [node(missing, "Проверка пустых значений", 430, 200, '<Engine xsi:type="TBGFilterDataEngine"/>')]
          : [node(ids.cityFilter, "Фильтр по дате · Города", 300, 370, filter)]),
        node(ids.region, "Выручка по регионам", 580, 30, groupEngine, group("Регион")),
        node(ids.city, improved || variant === "renamed" ? "Выручка по городам" : "Узел14", 580, 370, groupEngine, group("Город")),
      ]
  const links = clean
    ? []
    : improved
      ? [link(ids.source, ids.regionFilter), link(ids.regionFilter, missing), link(missing, ids.region), link(missing, ids.city)]
      : [
        link(ids.source, ids.regionFilter),
        link(ids.source, ids.cityFilter),
        link(ids.regionFilter, ids.region),
        link(ids.cityFilter, ids.city),
      ]
  const zip = new ZipWriter(new Uint8ArrayWriter())
  await zip.add(
    "PackageInfo.xml",
    new TextReader(`<PackageInfo Name="Продажи" Guid="${variant === "replacement"
      ? "c70d7509-a2f4-4a40-9be3-f8904d99a881"
      : "b43585d0-468c-4c0f-b7a5-232d7ddc0d10"}"/>`),
  )
  await zip.add(
    "Unit_0/Info.xml",
    new TextReader('<Info Name="Sales" DisplayName="Продажи" Guid="07497644-9159-4c93-99b4-e82f71824b14"/>'),
  )
  await zip.add(
    "Unit_0/Unit.xml",
    new TextReader(`
    <Unit xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
      <WorkFlow><Nodes>${rows.join("")}</Nodes><Links>${links.join("")}</Links></WorkFlow>
    </Unit>`),
  )

  return Buffer.from(await zip.close())
}

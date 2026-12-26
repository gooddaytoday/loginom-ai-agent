import { TextReader, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from "@zip.js/zip.js"
import { projectPackageReview } from "@loginom-ai-agent/loginom-host/package-review-project"
import type { PackageRun } from "@loginom-ai-agent/loginom-host/package-review"
import { dockToolResult } from "../../src/dock"
import { collapsedPair } from "./collapsed-package"

export async function reviewPackageFile(nodes: string, links: string) {
  const zip = new ZipWriter(new Uint8ArrayWriter())
  await zip.add("PackageInfo.xml", new TextReader('<PackageInfo Name="Продажи"/>'), { useWebWorkers: false })
  await zip.add(
    "Unit_0/Unit.xml",
    new TextReader(
      `<Unit xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><WorkFlow><Nodes>${nodes}</Nodes><Links>${links}</Links></WorkFlow></Unit>`,
    ),
    { useWebWorkers: false },
  )
  return Buffer.from(await zip.close()).toString("base64")
}

const scenarios = [
  "changes", "setting", "large-setting", "oversize-setting", "replaced-import", "large-replaced-import",
  "oversize-replaced-import", "hidden", "ports", "large-ports", "range", "union", "credentials", "fanout", "encoding",
  "empty-copy", "collapsed", "expanded",
] as const
type Scenario = (typeof scenarios)[number]
const source =
  "продажи.csv|https://demoUser:examplePass@example.test/sales.csv?token=stubQueryValue|stubQueryTail#stubFragment|stubFragmentTail"

export async function publishReviewFixture(scenario: Scenario, sessionID: string, turnID: string) {
  if (scenario === "collapsed" || scenario === "expanded") {
    const [flat, grouped] = await collapsedPair()
    const [original, copy] = scenario === "collapsed" ? [flat, grouped] : [grouped, flat]
    return publishPackagePair(original, copy, sessionID, turnID)
  }
  if (scenario === "encoding") {
    const csv = (codePage: number) => reviewPackageFile(
      `<Item Guid="{FC23EE66-98EB-4909-97F6-EC3CF3CCB07D}" DisplayName="Импорт продаж">
        <Component><Engine xsi:type="TBGImportTextFile" FileName="sales.csv" CodePage="${codePage}"/></Component>
      </Item>`,
      "",
    )
    return publishPackagePair(await csv(65001), await csv(1251), sessionID, turnID)
  }
  if (scenario === "range") {
    const [original, copy] = await editReferencePackage(
      "observed-purchase-cohort-retention-business",
      '<CompareValueUpperBound VarType="vrtInt64">2</CompareValueUpperBound>',
      '<CompareValueUpperBound VarType="vrtInt64">3</CompareValueUpperBound>',
    )
    return publishPackagePair(original, copy, sessionID, turnID)
  }
  if (scenario === "union") {
    const [original, copy] = await editReferencePackage(
      "retail-customer-readiness-business",
      'DisplayName="Все товарные строки"',
      'DisplayName="Товарные строки"',
    )
    return publishPackagePair(original, copy, sessionID, turnID)
  }
  if (scenario === "credentials") {
    const filter = (value: string) => reviewPackageFile(
      `<Item Guid="access" DisplayName="Фильтр доступа"><Component><Engine xsi:type="TBGFilterDataEngine"><Filter>
        <Item Name="Authorization" RelationType="frtEqual"><CompareValue>sampleAuthorization-${value}</CompareValue></Item>
        <Item Name="Пароль" RelationType="frtEqual" CompareValue="samplePassword-${value}"/>
        <Item Name="Ключ доступа" RelationType="frtEqual" CompareValue="sampleRussianAccess-${value}"/>
        <Item Name="Ключ API" RelationType="frtEqual"><CompareValue>sampleRussianApi-${value}</CompareValue></Item>
        <Item Name="Секретный ключ" RelationType="frtEqual"><CompareValue>sampleRussianSecret-${value}</CompareValue></Item>
        <Item Name="Access Token" RelationType="frtEqual" CompareValue="sampleAccess-${value}"/>
        <Item Name="Access Token" RelationType="frtBetween" CompareValueLowerBound="sampleLower-${value}">
          <CompareValueUpperBound>sampleUpper-${value}</CompareValueUpperBound>
        </Item>
      </Filter></Engine></Component></Item>`,
      "",
    )
    return publishPackagePair(await filter("before"), await filter("after"), sessionID, turnID)
  }
  const imported = (separator: string, file = source, guid = "import", label = "Импорт продаж") =>
    `<Item Guid="${guid}" DisplayName="${label}"><Component><Engine xsi:type="TBGImportTextFile" FileName="${file}" DelimiterChar="${separator}"/></Component><OutputPorts><Item Guid="${guid}-out" DisplayName="Выходной набор данных"/></OutputPorts></Item>`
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
  if (scenario === "oversize-setting") {
    const original = await reviewPackageFile(imported(";", "а".repeat(34 * 1024) + ".csv"), "")
    const copy = await reviewPackageFile(imported(";", "б".repeat(34 * 1024) + ".csv"), "")
    return publishPackagePair(original, copy, sessionID, turnID)
  }
  const renamed = (label: string) => Array.from({ length: 320 }, (_, index) =>
    `<Item Guid="renamed-${index}" DisplayName="${label.repeat(112)} ${index}"/>`,
  ).join("")
  if (scenario === "replaced-import" || scenario === "large-replaced-import" || scenario === "oversize-replaced-import") {
    const large = scenario === "large-replaced-import"
    const file = (label: string) => (scenario === "oversize-replaced-import" ? label.repeat(34 * 1024) : label) + ".csv"
    const original = await reviewPackageFile(
      imported(";", file("старый"), "old-import", "Прежний импорт CSV") + (large ? renamed("а") : ""),
      "",
    )
    const copy = await reviewPackageFile(
      imported(",", file("новый"), "new-import", "Новый импорт CSV") + (large ? renamed("б") : ""),
      "",
    )
    return publishPackagePair(original, copy, sessionID, turnID)
  }
  if (scenario === "large-setting") {
    const original = await reviewPackageFile(renamed("а") + imported(";"), "")
    const copy = await reviewPackageFile(renamed("б") + imported(","), "")
    return publishPackagePair(original, copy, sessionID, turnID)
  }
  if (scenario === "large-ports") {
    const nodes = (label: string) => filter + revenue + renamed(label)
    const original = await reviewPackageFile(nodes("а"), connection("filter", "revenue"))
    const copy = await reviewPackageFile(nodes("б"), connection("filter", "revenue", "filter-else"))
    return publishPackagePair(original, copy, sessionID, turnID)
  }
  if (scenario === "fanout") {
    const nodes = imported(";", "a".repeat(34 * 1024) + ".csv") + filter + added
    const original = await reviewPackageFile(nodes, connection("import", "filter"))
    const copy = await reviewPackageFile(nodes, connection("import", "filter") + connection("import", "missing"))
    return publishPackagePair(original, copy, sessionID, turnID)
  }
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

  const run = (executionId: string, rowCount: number): typeof PackageRun.Type => ({
    run: { kind: "executed", scope: "workspace", executionId },
    table: { kind: "tableRead", executionId, rowCount },
  })

  return publishPackagePair(original, copy, sessionID, turnID, scenario === "changes" ? {
    original: run("original-execution", 120),
    copy: run("copy-execution", 108),
    output: { node: "FILTER", port: "{FILTER-OUT}" },
  } : scenario === "empty-copy" ? {
    original: run("original-run", 120),
    copy: run("copy-run", 0),
  } : undefined)
}

async function editReferencePackage(task: string, before: string, after: string) {
  const file = Bun.file(new URL(`../../../../evals/tasks/analytic-business/${task}/reference.lgp`, import.meta.url))
  const bytes = new Uint8Array(await file.arrayBuffer())
  const input = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false })
  const output = new ZipWriter(new Uint8ArrayWriter())
  let edited = false
  try {
    for (const entry of await input.getEntries()) {
      if (entry.directory) continue
      if (!entry.getData) throw Error("Expected readable data in the reference package")
      const data = await entry.getData(new Uint8ArrayWriter(), { checkSignature: true })
      if (entry.filename === "Unit_0/Unit.xml") {
        const xml = new TextDecoder().decode(data)
        if (xml.split(before).length !== 2) throw Error("Expected exactly one setting in the reference package")
        await output.add(entry.filename, new TextReader(xml.replace(before, after)), { useWebWorkers: false })
        edited = true
      } else {
        await output.add(entry.filename, new Uint8ArrayReader(data), { useWebWorkers: false })
      }
    }
    if (!edited) throw Error("Expected the reference package workflow")
    return [Buffer.from(bytes).toString("base64"), Buffer.from(await output.close()).toString("base64")] as const
  } finally {
    await input.close()
  }
}

export async function publishPackagePair(
  original: string, copy: string, sessionID: string, turnID: string,
  comparison?: { original: typeof PackageRun.Type; copy: typeof PackageRun.Type; output?: { node: string; port: string } },
) {
  const review = await projectPackageReview({
    original,
    copy,
    revision: "9".repeat(64),
    originalPath: "/analyst/Продажи.lgp",
    copyPath: "/analyst/Копии агента/Продажи — правка агента.lgp",
    ...(comparison ? { comparison } : {}),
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
  const [name, sessionID, turnID] = process.argv.slice(2)
  const scenario = scenarios.find((value) => value === name)
  if (!scenario || !sessionID || !turnID) {
    throw Error("Expected scenario, session ID and turn ID")
  }
  const result = await publishReviewFixture(scenario, sessionID, turnID)
  process.stdout.write(JSON.stringify(result))
}

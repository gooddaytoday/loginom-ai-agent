import { savedPackage } from "../../../loginom-host/test/fixture/text-import-package"

// Loginom gives these three the same GUID in every workflow of every package.
const variables = "6620f9de-e585-39c7-88a9-35255088ebb7"

const input = "da493381-d79a-3458-8192-b3fa1602118b"

const output = "0227b0f2-f56a-3ccd-9002-2addf19da5bb"

/** Two connections of the module: they feed a step through a service link and are not nodes of the workflow. */
const outside = { Подключение: "00000000-0000-4000-8000-0000000000c1", Замена: "00000000-0000-4000-8000-0000000000c2" }

const names = ["Продажи", "Сумма", "Отбор", "Группы", "Итог", "Проверка", "Подготовка продаж", "Расчёт"] as const

type Name = (typeof names)[number]

export const guid = (name: string) => `00000000-0000-4000-8000-${String(names.findIndex((entry) => entry === name) + 1).padStart(12, "0")}`

const engines: Partial<Record<Name, string>> = {
  Продажи: "TBGImportTextFile", Отбор: "TBGFilterDataEngine", Группы: "TBGGroupDataEngine",
}

const port = (name: string) => `<Item Guid="${name}" DisplayName="${name}"/>`

/** A step with one input and one output; its formula is the setting that a test can change. */
export const step = (name: Name, { formula = "a", x = 0 } = {}) =>
  `<Item Guid="${guid(name)}" DisplayName="${name}"><InputPorts>${port("in")}</InputPorts><OutputPorts>${port("out")}</OutputPorts>
    <Component><Engine xsi:type="${engines[name] ?? "TBGCalcData"}"><Expressions><Item Name="Value" Expression="${formula}"/></Expressions></Engine></Component>
    <Position Left="${x}" Top="0"/></Item>`

const service = (id: string, label: string, ports = "") => `<Item Guid="${id}" DisplayName="${label}">${ports}</Item>`

/** «Продажи.out → Сумма.in»; the ports default to the ones of a step. */
const link = (path: string) => {
  const [from, to] = path.split(" → ").map((end) => {
    const [name, port] = end.split(".")
    const id = { Вход: input, Выход: output, Переменные: variables, ...outside }[name] ?? guid(name)

    return { id, port }
  })

  return `<Item><SourcePort NodeGuid="${from.id}" PortGuid="${from.port ?? "out"}"/><TargetPort NodeGuid="${to.id}" PortGuid="${to.port ?? "in"}"/></Item>`
}

export const workflow = (nodes: string[], links: string[], own = "") => {
  const isOutside = (path: string) => path.split(" → ")[0] in outside

  return `<WorkFlow><Nodes>${nodes.join("")}</Nodes><Links>${links.filter((path) => !isOutside(path)).map(link).join("")}</Links>
    <ServiceNodes>${service(variables, "Переменные сценария")}${own}</ServiceNodes><ServiceLinks>${links.filter(isOutside).map(link).join("")}</ServiceLinks></WorkFlow>`
}

/** Each port of a submodel is also, under the same GUID, a port of the boundary node inside. */
export const submodel = (name: Name, { in: inputs = [], out: outputs = [], x = 0 }: { in?: string[]; out?: string[]; x?: number }, nodes: string[], links: string[]) => {
  const own = service(input, "Входной узел", `<OutputPorts>${inputs.map(port).join("")}</OutputPorts>`) +
    service(output, "Выходной узел", `<InputPorts>${outputs.map(port).join("")}</InputPorts>`)

  return `<Item Guid="${guid(name)}" DisplayName="${name}"><InputPorts>${inputs.map(port).join("")}</InputPorts><OutputPorts>${outputs.map(port).join("")}</OutputPorts>
    <Component><Engine xsi:type="TBGModelGenericComponentEngine"><ModelUnit>${workflow(nodes, links, own)}</ModelUnit></Engine></Component>
    <Position Left="${x}" Top="0"/></Item>`
}

export const packageFile = async (xml: string) => Buffer.from(await savedPackage(xml)).toString("base64")

/** A chain whose three steps Loginom collapsed into «Подготовка продаж»; the agent also changed the formula of «Сумма». */
export const collapsedPair = () => {
  const steps = (formula?: string) => [step("Сумма", { x: 220, formula }), step("Отбор", { x: 440 }), step("Проверка", { x: 660 })]
  const own = ["Сумма → Отбор", "Отбор → Проверка"]
  const totals = [step("Группы", { x: 880 }), step("Итог", { x: 1100 })]
  const block = submodel("Подготовка продаж", { in: ["p"], out: ["q"], x: 440 }, steps("Amount * Price"), ["Вход.p → Сумма", ...own, "Проверка → Выход.q"])

  return Promise.all([
    workflow([step("Продажи"), ...steps("Amount"), ...totals], ["Продажи → Сумма", ...own, "Проверка → Группы", "Группы → Итог"]),
    workflow([step("Продажи"), block, ...totals], ["Продажи → Подготовка продаж.p", "Подготовка продаж.q → Группы", "Группы → Итог"]),
  ].map(packageFile))
}

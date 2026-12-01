import { expect, test } from "bun:test"
import { Schema } from "effect"
import ru from "./i18n/ru"
import { componentName } from "./package-schema/graph"
import { settings } from "./package-schema/settings"

const help = new URL("../../../product/help/loginom-help/data/", import.meta.url)

// The runtime's handler catalog, read as data: its declaration file does not describe icons and help pages.
const runtime: unknown = await import(
  new URL("../../../loginom-runtime/client/lib/node-contracts.mjs", import.meta.url).href
)

const handlers = Schema.decodeUnknownSync(
  Schema.Struct({
    NODE_TYPES: Schema.Record(
      Schema.String,
      Schema.Struct({
        type: Schema.String,
        icon_class: Schema.String,
        sources: Schema.Struct({ help_path: Schema.String }),
      }),
    ),
  }),
)(runtime).NODE_TYPES


const label = (type: string) => ru[componentName({ guid: null, label: "", type, position: null, ports: [] })]

async function heading(path: string) {
  const page = path.replace(/^data\//, "").replace(/(?:\/index)?\.html$/, (suffix) => (suffix === ".html" ? ".md" : "/README.md"))

  return (await Bun.file(new URL(page, help)).text()).split("\n", 1)[0].replace(/^# /, "")
}

test("every component the Loginom runtime handles is named as in Loginom help, by handler id and by window icon", async () => {
  // The data quality handler points at its help section, and the submodel output is a boundary of the submodel page.
  const names = new Map([
    ["research.quality", "Качество данных"],
    ["control.supernode_output", "Выход подмодели"],
  ])

  for (const handler of Object.values(handlers)) {
    const name = names.get(handler.type) ?? (await heading(handler.sources.help_path))

    expect([handler.type, label(handler.type)]).toEqual([handler.type, name])
    expect([handler.icon_class, label(handler.icon_class)]).toEqual([handler.icon_class, name])
  }
})

test("a saved package names each engine class found in the repository's packages like its window component", () => {
  const engines = [
    ["TBGExportTextFile", "exports.text"],
    ["TBGImportTextFile", "imports.text"],
    ["TBGSortingEngine", "transform.sorting"],
    ["TBGCalcData", "transform.calculator"],
    ["TBGGroupDataEngine", "transform.group_data"],
    ["TBGReformColumnsEngine", "transform.reform_columns"],
    ["TBGJoinDataEngine", "transform.join_data"],
    ["TBGFilterDataEngine", "transform.filter_data"],
    ["TBGCrossTabEngine", "transform.cross_table"],
    ["TBGDataRecoveryEngine", "preprocessing.data_recovery"],
    ["TBGImportNative", "imports.lgd"],
    ["TBGJavaScriptEngine", "programming.javascript"],
    ["TBGJavaScript", "programming.javascript"],
    ["TBGColumnFlippingEngine", "transform.collapse_columns"],
    ["TBGCalcVariables", "variables.calculator"],
    ["TBGUnionDataEngine", "transform.union_data"],
    ["TBGModelGenericComponentEngine", "control.supernode"],
    ["TBGPython", "programming.python"],
    ["TBGLinRegressionEngine", "datamining.lin_regression"],
    ["TBGClusterizationEngine", "datamining.clustering"],
    ["TBGJSONToTreeEngine", "trees.from_json"],
    ["TBGDateReformEngine", "transform.date_time"],
  ] as const

  for (const [engine, handler] of engines) expect([engine, label(engine)]).toEqual([engine, label(handler)])

  expect(label("TBGJoinDataEngine")).toBe("Слияние")
  expect(label("TBGUnionDataEngine")).toBe("Объединение")
})

test("a component without a help name shows a neutral label, never its code", () => {
  // `TBGCustomModelComponentEngine` serves several variable components, told apart only by the vendor.
  for (const type of ["TBGCustomModelComponentEngine", "TBGDerivedReference", "bg-vendor-icon-unknown", "vendor.mystery", ""])
    expect([type, label(type)]).toEqual([type, "Компонент Loginom"])
})

test("the package documentation demo's source and calculator show their help names", () => {
  // `packages/loginom-host/test/fixtures/package-docs/demo.lgp`: «Источник» and «Калькулятор».
  expect([label("TBGImportNative"), label("TBGCalcData")]).toEqual(["Импорт из LGD-файла", "Калькулятор"])
})

test("a filter shows the cohort package's interval and prefix conditions in words, never by their codes", () => {
  // `evals/tasks/analytic-business/observed-purchase-cohort-retention-business/reference.lgp`
  const node = {
    guid: null,
    label: "Filter",
    type: "TBGFilterDataEngine",
    position: null,
    ports: [],
    filter_conditions: [
      { field: "invoice_id", relation: "frtNotStartingWith", join: "ctAnd", value: "C" },
      { field: "age_month", relation: "frtBetween", join: "ctAnd", value: null, lower_bound: "0", upper_bound: "2" },
      { field: "qty", relation: "frtGreater", join: "ctAnd", value: "0" },
      { field: "note", relation: "frtSomethingNew", join: "ctOr", value: "x" },
    ],
  }

  const dictionary = new Map(Object.entries(ru))

  const translate = (key: string, params?: Record<string, string | number | boolean>) =>
    (dictionary.get(key) ?? key).replace(/{{(\w+)}}/g, (_, name: string) => String(params?.[name]))

  expect(settings(node, translate)).toEqual([
    {
      label: "Условие",
      value: "invoice_id не начинается с C И age_month в интервале от 0 до 2 И qty > 0 ИЛИ note условие Loginom x",
    },
  ])
})

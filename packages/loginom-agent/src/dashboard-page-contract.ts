import { Option, Schema } from "effect"

export const dashboardPageTool = "dashboard_page"
export const dashboardPageMarker = "loginomDashboardPage"
/** The inert `<template>` of a page that holds its description and every shown number with its Loginom cell. */
export const dashboardPageData = "loginom-dashboard"

// Models send null for a field they leave out, and the schema they are shown allows it.
const optional = <S extends Schema.Constraint>(schema: S) => Schema.optional(Schema.NullOr(schema))
const text = (description: string) => Schema.String.check(Schema.isPattern(/\S/)).annotate({ description })
const source = {
  source: text("operation_id of a successful Loginom operation of this conversation whose reply returned the rows."),
  port: optional(
    Schema.Int.annotate({ description: "Output port, only when that operation returned several tables." }),
  ),
}
const unit = optional(
  Schema.String.annotate({
    description: "Unit of the values, such as ₽, шт. or %. Only one the data or the user gives.",
  }),
)

const Kpi = Schema.Struct({
  label: text("What the number means, in the user's words."),
  ...source,
  column: text("Column or variable name exactly as in the reply."),
  take: optional(
    Schema.Literals(["only", "first", "last", "sum"]).annotate({
      description:
        "only (default): the single row or the variable. first / last: the row with the first / last date or year, or the first / last row of a table without them. sum: the sum of the column over all rows, only for amounts and counts, never for averages, rates or shares.",
    }),
  ),
  unit,
})

const Chart = Schema.Struct({
  title: text("What the chart shows."),
  kind: Schema.Literals(["bars", "line", "share"]).annotate({
    description:
      "bars: compare categories. line: change over dates or periods. share: parts of one whole with percentages, one non-negative column of amounts or counts.",
  }),
  ...source,
  category: text("Column with the categories or dates; each value occurs once."),
  values: Schema.Array(text("Numeric column name.")).check(Schema.isMinLength(1), Schema.isMaxLength(4)).annotate({
    description:
      "Numeric columns of the same unit: they share one axis. Put measures of different units in separate charts.",
  }),
  order: optional(
    Schema.Literals(["value", "source"]).annotate({
      description:
        "Order of bars and shares. value: largest first, the default for text categories. source: as in the table, for categories with their own order such as weekdays or age groups.",
    }),
  ),
  top: optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 })).annotate({
      description: "How many bars to show, 12 by default. The rest stay under the chart.",
    }),
  ),
  unit,
})

export const DashboardPageInput = Schema.Struct({
  page: optional(
    Schema.String.annotate({
      description:
        "File name of the page to change, as this tool returned it. Send the whole description again with the change. Omit for a new page.",
    }),
  ),
  title: text("Title of the dashboard."),
  subtitle: optional(Schema.String.annotate({ description: "Period, package or filter the numbers cover." })),
  kpis: optional(Schema.Array(Kpi).check(Schema.isMaxLength(6)).annotate({ description: "2–4 main numbers." })),
  charts: optional(Schema.Array(Chart).check(Schema.isMaxLength(4)).annotate({ description: "1–3 charts." })),
  table: optional(
    Schema.Struct({
      title: optional(Schema.String),
      ...source,
      columns: optional(
        Schema.Array(Schema.String).annotate({ description: "Column names in the wanted order. Omit for all." }),
      ),
      order: optional(
        Schema.Struct({
          column: text("Column to order the rows by."),
          direction: optional(Schema.Literals(["desc", "asc"]).annotate({ description: "desc by default: largest first." })),
        }).annotate({ description: "Order of the rows. Omit to keep the order of the table." }),
      ),
    }),
  ),
  conclusions: optional(
    Schema.Array(Schema.String).check(Schema.isMaxLength(5)).annotate({
      description:
        "Only when the user asks for conclusions: 2–3 short ones under the title, only what the read rows show. No numbers of your own, in digits or in words; for a figure write the label of a main number in braces, «За год заработали {Выручка}», and the tool puts its value there.",
    }),
  ),
  whole_numbers: optional(
    Schema.Boolean.annotate({
      description: "true: amounts are shown without digits after the comma, for «без копеек»; percents and rates keep theirs. Loginom is not needed.",
    }),
  ),
  labels: optional(
    Schema.Array(
      Schema.Struct({
        column: text("Column name exactly as in the reply."),
        label: text("What the page shows instead."),
        source: optional(Schema.String.annotate({ description: "operation_id, only when several tables have such a column." })),
      }),
    ).annotate({ description: "Other names for columns in charts and the table. Renaming here changes nothing in Loginom." }),
  ),
  notes: optional(
    Schema.Array(Schema.String).check(Schema.isMaxLength(3)).annotate({
      description: "Short remarks on how the numbers were calculated. No numbers here.",
    }),
  ),
})
export type DashboardPageInput = typeof DashboardPageInput.Type

export const DashboardPageRecord = Schema.Struct({
  version: Schema.Literal(1),
  /** File name in the conversation's folder; an edit keeps it. The call's `createdFiles` says whether it is new. */
  path: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  /** The table shows only some of the rows; numbers and charts are always complete. */
  partial: Schema.Boolean,
})
export type DashboardPageRecord = typeof DashboardPageRecord.Type

const decodeRecord = Schema.decodeUnknownOption(DashboardPageRecord)

/** The page a completed `dashboard_page` call wrote, from its metadata. */
export function readDashboardPage(metadata: Readonly<Record<string, unknown>> | undefined) {
  return Option.getOrUndefined(decodeRecord(metadata?.[dashboardPageMarker]))
}

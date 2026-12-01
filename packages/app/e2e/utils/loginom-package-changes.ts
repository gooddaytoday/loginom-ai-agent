import { Predicate } from "effect"
import type { JsonValue } from "@opencode/client/promise"
import type { Page } from "@playwright/test"
import { packageSchemaDiffFixture } from "./loginom-schema"
import { MockRpcError } from "./mock-api"
import {
  assistantID,
  assistantMessage,
  setupTimeline,
  sessionID,
  textPart,
  toolPart,
  userMessage,
  userText,
} from "./timeline"

const original = "/analyst/Продажи.lgp"

const copy = "/analyst/Копии агента/Продажи — правка агента.lgp"

const version = "/analyst/Продажи — v2.lgp"

const backup = "/analyst/Продажи — до правки.lgp"

const revision = "ab".repeat(32)

const fingerprint = "cd".repeat(32)

const schemaUrl = "https://loginom.example/agent-copy/schema"

type DiagramFixture = boolean | "unrelated" | "missing-lineage" | "different-revision" | "different-path" | "incomplete"

const evidence = (executionId: string, rowCount: number) => ({
  run: { kind: "executed", scope: "workspace", executionId },
  table: { kind: "tableRead", executionId, rowCount },
})

function changeFacts(projection: true | "changed_settings") {
  const port = (guid: string, direction: "input" | "output", name: string, index = 0) => ({
    guid,
    direction,
    name,
    kind: "workflow",
    index,
  })

  const inputName = "Входной источник данных"
  const outputName = "Соответствуют условию"

  const importer = {
    guid: "import",
    label: "Импорт продаж",
    ports: [port("import-out", "output", "Выходной набор данных")],
    text_import: { file_or_url: "продажи.csv", column_separator: ";" },
  }

  const filter = {
    guid: "filter",
    label: "Фильтр по дате",
    ports: [port("filter-in", "input", inputName), port("filter-out", "output", outputName)],
  }

  const revenue = {
    guid: "revenue",
    label: "Выручка по регионам",
    ports: [port("revenue-in", "input", inputName)],
    grouping_fields: [
      { field: "Регион", role: "group", functions: null },
      { field: "Выручка", role: "measure", functions: "gdSum" },
    ],
  }

  const removed = {
    guid: "old",
    label: "Промежуточная выгрузка",
    ports: [port("old-in", "input", inputName)],
  }

  const added = {
    guid: "missing",
    label: "Проверка пустых значений",
    ports: [
      port("missing-in", "input", inputName),
      port("missing-out", "output", outputName),
      port("rejected-out", "output", "Не соответствуют условию", 1),
    ],
    filter_conditions: [{ field: "Цена", relation: "frtIsNotNull", join: "ctAnd", value: null }],
  }

  const toFilter = { source: importer.guid, output: "import-out", target: filter.guid, input: "filter-in" }
  const oldInput = { source: filter.guid, output: "filter-out", target: revenue.guid, input: "revenue-in" }
  const newInput = { ...oldInput, source: added.guid, output: "missing-out" }
  const toAdded = { ...oldInput, target: added.guid, input: "missing-in" }

  const snapshot = (nodes: JsonValue[], links: (typeof oldInput)[]): JsonValue => ({
    nodes,
    links: links.map((link) => ({
      source: { node_guid: link.source, port_guid: link.output },
      target: { node_guid: link.target, port_guid: link.input },
    })),
  })

  if (projection === "changed_settings") {
    const source = (column_separator: string) => ({
      guid: importer.guid,
      label: importer.label,
      ports: [],
      text_import: { column_separator },
    })

    const condition = {
      guid: filter.guid,
      label: filter.label,
      ports: [],
      filter_conditions: [{ field: "Authorization", relation: "frtEqual", join: null, value: "[redacted]" }],
    }

    const groupInput = {
      sourceLabel: filter.label,
      targetLabel: revenue.label,
      targetPortName: inputName,
    }

    return {
      edits: [
        { kind: "node_configured", guid: importer.guid, label: importer.label },
        { kind: "node_configured", guid: filter.guid, label: filter.label },
        { kind: "link_removed", link: toFilter, sourceLabel: importer.label, targetLabel: filter.label },
        { kind: "link_removed", link: oldInput, ...groupInput, sourcePortName: outputName },
        {
          kind: "link_added",
          link: { ...oldInput, output: "filter-else" },
          ...groupInput,
          sourcePortName: "Не соответствуют условию",
        },
      ],
      schemas: {
        scope: projection,
        before: snapshot([source(";"), condition], []),
        after: snapshot([source(","), { ...condition, hidden_filter_changed: true }], []),
      },
    } satisfies Record<string, JsonValue>
  }

  return {
    edits: [
      { kind: "node_added", node: { guid: added.guid, label: added.label } },
      { kind: "node_removed", node: { guid: removed.guid, label: removed.label } },
      { kind: "link_removed", link: oldInput, sourceLabel: filter.label, targetLabel: revenue.label },
      { kind: "link_added", link: toAdded, sourceLabel: filter.label, targetLabel: added.label },
      { kind: "link_added", link: newInput, sourceLabel: added.label, targetLabel: revenue.label },
    ],
    schemas: {
      scope: "changed_nodes",
      before: snapshot([importer, filter, revenue, removed], [toFilter, oldInput]),
      after: snapshot(
        [{ ...importer, text_import: { ...importer.text_import, column_separator: "," } }, filter, added, revenue],
        [toFilter, toAdded, newInput],
      ),
    },
  } satisfies Record<string, JsonValue>
}

export async function setupPackageChanges(
  page: Page,
  options: {
    width?: number
    busy?: boolean
    stale?: boolean
    schema?: boolean
    facts?: true | "changed_settings"
    renameCount?: number
    diagram?: DiagramFixture
  } = {},
) {
  const calls: { method: string; input: unknown }[] = []
  const oldLink = { source: "import", output: "old", target: "filter", input: "in" }

  const edits: JsonValue[] = [
    { kind: "node_added", node: { guid: "missing", label: "Проверка пустых значений" } },
    { kind: "node_removed", node: { guid: "old", label: "Промежуточная выгрузка" } },
    {
      kind: "node_moved",
      guid: "filter",
      label: "Фильтр по дате",
      from: { x: 300, y: 50 },
      to: { x: 75, y: 50 },
    },
    { kind: "node_renamed", guid: "summary", from: "Группировка", to: "Итоги продаж" },
    { kind: "link_removed", link: oldLink, sourceLabel: "Импорт продаж", targetLabel: "Фильтр по дате" },
    {
      kind: "link_added",
      link: { ...oldLink, output: "new" },
      sourceLabel: "Импорт продаж",
      targetLabel: "Фильтр по дате",
    },
  ]

  const changes = {
    v: 1,
    sessionID,
    turnID: assistantID,
    packageName: "Продажи.lgp",
    copyPath: copy,
    originalPath: original,
    revision,
    comparison: { original: evidence("original-run", 120), copy: evidence("copy-run", 120) },
    edits: options.renameCount
      ? Array.from({ length: options.renameCount }, (_, index) => ({
          kind: "node_renamed",
          guid: `node-${index}`,
          from: `Исходный узел ${index + 1}`,
          to: `Новый узел ${index + 1}`,
        }))
      : edits,
  } satisfies Record<string, JsonValue>

  if (options.facts) Object.assign(changes, changeFacts(options.facts))

  if (options.diagram) {
    const { before, after } = packageSchemaDiffFixture()
    const captures = {
      before: { ...before, packagePath: options.diagram === "unrelated" ? "/other/Продажи.lgp" : original },
      after: {
        ...after,
        complete: options.diagram !== "incomplete",
        packagePath: options.diagram === "different-path" ? "/other/Продажи.lgp" : copy,
      },
    }

    Object.assign(changes, {
      edits:
        options.diagram === true
          ? []
          : [{ kind: "node_renamed", guid: "manual", from: "Вручную", to: "Ручная правка" }],
    })

    if (options.diagram === "unrelated" || options.diagram === "missing-lineage") {
      Object.assign(changes, { schemas: captures })
    } else {
      Object.assign(changes, {
        schemaPair: { ...captures, revision: options.diagram === "different-revision" ? "ef".repeat(32) : revision },
      })
    }
  }

  if (options.schema) Object.assign(changes, { schemaUrl })

  const loginom = { v: 1, operationId: "fixture-package-changes", state: "settled" } satisfies Record<string, JsonValue>

  if (options.diagram === "unrelated") Object.assign(loginom, { agentCopy: { originalPath: original, path: copy } })

  const metadata = { loginom, loginomPackageChanges: changes }

  const messages = [
    userMessage([userText("Внеси улучшения в сценарий продаж.")]),
    assistantMessage([
      textPart("prt_loginom_final", "Внёс изменения в копию пакета."),
      toolPart(
        "prt_loginom_save",
        "loginom_dock_action_run",
        "completed",
        { action_key: "package.save_checkpoint", operation_id: "fixture-package-changes" },
        {
          output: JSON.stringify({ status: "SUCCEEDED", action_key: "package.save_checkpoint" }),
          metadata,
        },
      ),
    ]),
    ...(options.stale ? [userMessage(undefined, { id: "msg_loginom_new_user", created: 1700000005000 })] : []),
  ]

  await page.context().route("https://loginom.example/**", (route) => route.fulfill({ body: "Пакет Loginom" }))
  await setupTimeline(page, {
    locale: "ru",
    viewport: { width: options.width ?? 1280, height: options.diagram ? (options.width === 390 ? 844 : 1024) : 900 },
    messages,
    onRpc({ rpcID, method, body }) {
      if (rpcID !== "loginom.package-copy") return
      calls.push({ method, input: Predicate.hasProperty(body, "input") ? body.input : undefined })

      if (method === "replace-original" && options.busy)
        return new MockRpcError({
          type: "package_busy",
          message: "Package busy",
          data: { packagePath: original, kind: "read_only", lockMarker: "unknown" },
        })

      if (method === "save-version") return { output: { path: version, name: "Продажи — v2.lgp", fingerprint } }

      if (method === "open") return { output: { path: copy } }

      if (method === "replace-original") return { output: { path: original, backupPath: backup } }

      if (method === "restore-previous") return { output: { path: original } }

      if (method === "undo-save" || method === "discard") return { output: {} }
    },
  })

  return {
    card: page.getByRole("region", { name: "Изменения пакета" }),
    calls,
    sessionID,
    version,
    backup,
    copy,
    revision,
    fingerprint,
    schemaUrl,
  }
}

import { Predicate } from "effect"
import type { Page } from "@playwright/test"
import type { SessionMessageInfo } from "@opencode/client/promise"
import { pageMessagesFrom, T0 } from "./app"
import { openSession } from "./workspace"

const id = (number: number) => `fca4ee21-7521-4b4b-b99f-${number.toString().padStart(12, "0")}`

const port = (number: number, direction: "input" | "output", index: number, name: string) => ({
  guid: id(number),
  direction,
  index,
  kind: "workflow",
  name,
})

const point = (x: number, y: number) => ({ x, y })

const end = (node: number, port: number) => ({ node_guid: id(node), port_guid: id(port) })

const link = (from: number, output: number, to: number, input: number) => ({
  source: end(from, output),
  target: end(to, input),
})

const startedAt = Date.UTC(2026, 10, 27, 14, 5)
const counted = { last_execution_row_count: 12_345, last_execution_started_at: startedAt }

function tablePorts<Node extends { ports: readonly ReturnType<typeof port>[] }>(node: Node) {
  return { ...node, ports: node.ports.map((port) => ({ ...port, kind: "data" })) }
}

const root = {
  label: "Сценарий продаж",
  key: [id(2)],
  nodes: [
    {
      guid: id(5),
      label: "Итоги по регионам",
      type: "TBGGroupDataEngine",
      position: point(540, 70),
      ports: [port(50, "input", 0, "Входной источник данных"), port(51, "output", 0, "Набор данных")],
      grouping_fields: [
        { field: "Регион", role: "group", functions: null },
        { field: "Выручка", role: "measure", functions: "gdSum" },
      ],
    },
    {
      guid: id(3),
      label: "CSV продаж",
      type: "TBGImportTextFile",
      position: point(70, 110),
      ports: [
        { ...port(32, "input", 0, "Подключение"), guid: "78ce58f4-e818-3754-bc2e-6af868677420" },
        { ...port(33, "input", 1, "Управляющие переменные"), guid: "455b65c3-0587-3a9c-b47e-9b0d285bff3c" },
        port(30, "output", 0, "Набор данных"),
      ],
      text_import: { file_or_url: "sales.csv", column_separator: ";" },
    },
    {
      guid: id(4),
      label: "Фильтр продаж",
      type: "TBGFilterDataEngine",
      position: point(305, 110),
      ports: [
        port(40, "input", 0, "Входной источник данных"),
        port(41, "output", 0, "Соответствуют условию"),
        port(42, "output", 1, "Не соответствуют условию"),
      ],
      filter_conditions: [{ field: "Выручка", relation: "frtGreater", value: "0", join: "ctAnd" }],
    },
    {
      guid: id(6),
      label: "Контроль качества",
      type: "TBGModelGenericComponentEngine",
      position: point(775, 70),
      ports: [port(60, "input", 0, "Продажи"), port(61, "output", 0, "Проверенные продажи")],
    },
    { guid: id(7), label: "Без координат", type: "TBGImportTextFile", position: null, ports: [] },
  ],
  links: [link(3, 30, 4, 40), link(4, 41, 5, 50), link(5, 51, 6, 60)],
  submodels: [
    {
      key: [id(2), id(6)],
      label: "Контроль качества",
      nodes: [
        {
          guid: id(8),
          label: "Внутренняя проверка",
          type: "TBGFilterDataEngine",
          position: point(140, 100),
          ports: [port(80, "input", 0, "Входной источник данных"), port(81, "output", 0, "Соответствуют условию")],
        },
      ],
      links: [link(6, 60, 8, 80), link(8, 81, 6, 61)],
      submodels: [],
    },
  ],
}

const saved = {
  source: "saved",
  scope: "package",
  complete: true,
  observed_at: new Date(T0).toISOString(),
  package: { name: "Продажи.lgp", guid: id(1) },
  workflows: [root],
}

const windowSnapshot = {
  source: "window",
  scope: "active_workflow",
  complete: false,
  limitations: ["active_workflow_only", "no_submodels", "no_node_settings"],
  observed_at: new Date(T0).toISOString(),
  package: { name: "Пакет из окна Loginom" },
  workflow: {
    document_id: "doc",
    workflow_id: "workflow",
    navigation_path: ["Модуль", "Сценарий"],
    nodes: [
      {
        guid: id(6),
        label: "Контроль качества",
        type: "control.supernode",
        position: point(0, 0),
        ports: [],
      },
    ],
    links: [],
  },
}

export const packageFinding = "Проверьте, куда попадают строки без выручки."

export function openLoginomSchemaConversation(
  page: Page,
  source: "saved" | "window" | "row-counts" | "tight" | "crossing",
) {
  const sessionID = "ses_schema"
  const finding = { text: packageFinding, package_guid: id(1), node_guids: [id(4), id(5)] }

  const messages: SessionMessageInfo[] = [
    { id: "msg_schema_user", type: "user", time: { created: T0 }, text: "Проверь сценарий продаж" },
    {
      id: "msg_schema_assistant",
      type: "assistant",
      time: { created: T0 + 1, completed: T0 + 2 },
      model: { id: "schema-fixture", providerID: "test" },
      agent: "build",
      cost: 0,
      tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
      finish: "stop",
      content: [
        { type: "text", text: ["\x60\x60\x60loginom-finding", JSON.stringify(finding), "\x60\x60\x60"].join("\n") },
      ],
    },
  ]

  return openSession(page, {
    name: "Schema",
    sessions: [{ id: sessionID, title: "Продажи" }],
    seed: { locale: "ru" },
    pageMessages: pageMessagesFrom({ [sessionID]: source === "saved" ? messages : messages.slice(0, 1) }),
    onRpc: ({ rpcID, method, body }) => {
      if (rpcID !== "loginom.package" || method !== "schema") return
      const requested = JSON.stringify(Predicate.hasProperty(body, "input") ? body.input : undefined)

      if (requested === JSON.stringify({ sessionID, source: "saved" })) return { output: { snapshot: saved } }

      if (requested === JSON.stringify({ sessionID })) {
        if (source === "tight" || source === "crossing") {
          const node = (number: number, label: string, x: number, y: number, direction: "input" | "output") => ({
            guid: id(number),
            label,
            type: "",
            position: point(x, y),
            ports: [{ ...port(number + 100, direction, 0, "Данные"), kind: "data" }],
          })
          const nodes = [node(11, "Источник А", 0, 0, "output"), node(12, "Приёмник А", 172, 0, "input")]
          const links = [{ ...link(11, 111, 12, 112), ...counted }]
          if (source === "crossing") {
            nodes[1] = node(12, "Приёмник А", 530, 220, "input")
            nodes.push(node(13, "Источник Б", 0, 220, "output"), node(14, "Приёмник Б", 530, 0, "input"))
            links.push({
              ...link(13, 113, 14, 114),
              ...counted,
              last_execution_row_count: 98_765,
              last_execution_started_at: startedAt + 60_000,
            })
          }
          return { output: { snapshot: { ...windowSnapshot, workflow: { ...windowSnapshot.workflow, nodes, links } } } }
        }
        if (source === "row-counts") {
          return {
            output: {
              snapshot: {
                ...windowSnapshot,
                workflow: {
                  ...windowSnapshot.workflow,
                  nodes: [
                    ...root.nodes
                      .slice(0, 3)
                      .map(tablePorts)
                      .map((node) =>
                        node.guid === id(5)
                          ? {
                              ...node,
                              ports: [...node.ports, { ...port(52, "input", 0, "Параметры"), kind: "variables" }],
                            }
                          : node,
                      ),
                    {
                      guid: id(36),
                      label: "Параметры",
                      type: "variables.set",
                      position: point(70, 250),
                      ports: [{ ...port(360, "output", 0, "Параметры"), kind: "variables" }],
                    },
                  ],
                  links: [
                    { ...link(3, 30, 4, 40), ...counted },
                    link(4, 41, 5, 50),
                    { ...link(36, 360, 5, 52), ...counted, last_execution_row_count: 98_765 },
                  ],
                },
              },
            },
          }
        }
        return { output: { snapshot: source === "window" ? windowSnapshot : saved } }
      }

      return { output: { snapshot: null } }
    },
  })
}

export function packageSchemaDiffFixture() {
  const nodes = root.nodes
    .map((node) => {
      if (node.guid === id(3)) {
        return {
          ...node,
          position: point(70, 45),
          text_import: {
            file_or_url:
              "https://demo-user:demo-pass@imports.example.invalid/sales.csv?download=fixture-query#fixture-fragment",
            column_separator: ";",
          },
        }
      }

      if (node.guid === id(5)) return { ...node, label: "Выручка по регионам", position: point(530, 45) }

      return { ...node, label: "Фильтр по дате", position: point(300, 225) }
    })
    .slice(0, 3)

  const added = {
    guid: id(14),
    label: "Проверка пустых значений",
    type: "TBGFilterDataEngine",
    position: point(300, 45),
    ports: [port(140, "input", 0, "Входной источник данных"), port(141, "output", 0, "Соответствуют условию")],
    filter_conditions: [{ field: "Выручка", relation: "frtIsNotNull", value: null, join: null }],
  }

  const removed = {
    guid: id(15),
    label: "Промежуточная выгрузка",
    type: "TBGExportExcel",
    position: point(530, 225),
    ports: [port(150, "input", 0, "Источник данных")],
  }

  return {
    before: {
      ...saved,
      workflows: [
        {
          ...root,
          nodes: [...nodes, removed].map(tablePorts),
          links: [link(3, 30, 5, 50), { ...link(3, 30, 4, 40), ...counted }, { ...link(4, 41, 15, 150), ...counted }],
          submodels: [],
        },
      ],
    },
    after: {
      ...saved,
      workflows: [
        {
          ...root,
          nodes: [
            ...nodes.map((node) =>
              node.guid === id(3)
                ? { ...node, text_import: { file_or_url: "Обновлённые продажи.csv", column_separator: ";" } }
                : node.guid === id(4)
                  ? {
                      ...node,
                      filter_conditions: [{ field: "Выручка", relation: "frtGreater", value: "100", join: "ctAnd" }],
                    }
                  : node,
            ),
            added,
          ].map(tablePorts),
          links: [link(3, 30, 14, 140), link(14, 141, 5, 50), { ...link(3, 30, 4, 40), ...counted }],
          submodels: [],
        },
      ],
    },
  }
}

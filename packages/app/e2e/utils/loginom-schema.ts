import { expect, type Page } from "@playwright/test"
import type { JsonValue, SessionMessageInfo } from "@opencode/client/promise"
import { pageMessagesFrom, T0 } from "./app"
import { loginomProductPlugin } from "./loginom-settings"
import type { MockServerConfig } from "./mock-server"
import { openSession } from "./workspace"

const id = (number: number) => `fca4ee21-7521-4b4b-b99f-${number.toString().padStart(12, "0")}`

export const packageNodeGuids = { filter: id(4), nested: id(8) }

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
        { field: "Выручка", role: "measure", functions: "gdSum, gdMin, gdMax, gdAvg" },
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
      guid: packageNodeGuids.filter,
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
          guid: packageNodeGuids.nested,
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

export const savedPackageFixture = {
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
  source: "saved" | "window" | "row-counts" | "tight" | "crossing" | "single-digits",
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

      const requested = JSON.stringify(body)

      if (requested === JSON.stringify({ input: { sessionID, source: "saved" } }))
        return { output: { snapshot: savedPackageFixture } }

      if (requested === JSON.stringify({ input: { sessionID } })) {
        if (source === "tight" || source === "crossing" || source === "single-digits") {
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

          if (source === "single-digits") {
            nodes[1] = node(12, "Приёмник А", 380, 0, "input")
            nodes.push(node(13, "Источник Б", 0, 156, "output"), node(14, "Приёмник Б", 380, 156, "input"))
            links[0] = { ...links[0], last_execution_row_count: 0 }
            links.push({ ...link(13, 113, 14, 114), ...counted, last_execution_row_count: 9 })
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
                    { ...link(4, 41, 5, 50), last_execution_row_count: 77 },
                    { ...link(36, 360, 5, 52), ...counted, last_execution_row_count: 98_765 },
                  ],
                },
              },
            },
          }
        }

        return { output: { snapshot: source === "window" ? windowSnapshot : savedPackageFixture } }
      }

      return { output: { snapshot: null } }
    },
  })
}

export type NodeLinksFixture = {
  packageState: "saved" | "draft" | "dirty" | "resaved"
  graph?: "submodel" | "parent" | "removed" | "savedRemoved" | "other"
  copyFromOtherPackage?: boolean
  legacyStepNode?: boolean
  newTimeline?: boolean
  onRpc?: MockServerConfig["onRpc"]
}

export async function openLoginomNodeConversation(page: Page, options: NodeLinksFixture) {
  const sessionID = "ses_schema"
  const node = root.submodels[0].nodes[0]
  const target = { document_id: "doc", workflow_id: "submodel", node_id: node.guid }
  let packageState = options.packageState
  let packageOpen = true
  let copyFromOtherPackage = options.copyFromOtherPackage
  let staleForSeconds: number | null = null
  const packageName = () => (packageState === "resaved" ? "Продажи — версия 2.lgp" : "Продажи.lgp")
  const branch = ["Сценарий продаж", "Контроль качества"]
  const stepNode = { ...target, label: ["Продажи.lgp", ...branch, node.label].join(" › ") }
  const selectedNode = { ...node, position: point(405, 100) }
  const sameName = { ...node, guid: id(9), position: point(25, 30) }
  const foreign = options.graph === "other"
  const parent = options.graph === "parent" || options.graph === "savedRemoved"

  const snapshot = {
    ...windowSnapshot,
    get package() {
      return { name: packageName() }
    },
    workflow: {
      ...windowSnapshot.workflow,
      document_id: target.document_id,
      workflow_id: foreign ? "other-workflow" : parent ? "parent" : target.workflow_id,
      navigation_path: parent ? branch.slice(0, 1) : branch,
      nodes: parent ? [sameName] : options.graph === "removed" ? [sameName] : [sameName, selectedNode],
    },
  }

  const loginom = { v: 1, operationId: "node-step", state: "settled", status: "SUCCEEDED", kind: "execute", node }

  const metadata: Record<string, JsonValue> = options.legacyStepNode
    ? { loginomNode: stepNode }
    : { loginom: { ...loginom, stepNode } }

  const messages: SessionMessageInfo[] = [
    { id: "msg_node_user", type: "user", time: { created: T0 }, text: "Выполни внутреннюю проверку" },
    {
      id: "msg_node_assistant",
      type: "assistant",
      time: { created: T0 + 1, completed: T0 + 2 },
      model: { id: "schema-fixture", providerID: "test" },
      agent: "build",
      cost: 0,
      tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
      finish: "stop",
      content: [
        {
          id: "tool_node",
          type: "tool",
          name: "loginom_dock_node_apply",
          time: { created: T0 + 1, completed: T0 + 2 },
          state: {
            status: "completed",
            input: {},
            content: [{ type: "text", text: "Результат выполнения" }],
            metadata,
          },
        },
      ],
    },
  ]

  const conversation = await openSession(page, {
    name: "Schema",
    sessions: [{ id: sessionID, title: "Продажи" }],
    seed: { locale: "ru", settings: { newTimeline: options.newTimeline ?? true } },
    pageMessages: pageMessagesFrom({ [sessionID]: messages }),
    ...(options.onRpc && { plugins: [loginomProductPlugin] }),
    async onRpc(request) {
      const { rpcID, method, body } = request
      const current = JSON.stringify(body) === JSON.stringify({ input: { sessionID } })

      if (rpcID === "loginom.package" && method === "schema") {
        const binding = { document_id: target.document_id, workflow_id: target.workflow_id }
        const step = JSON.stringify(body) === JSON.stringify({ input: { sessionID, target: binding } })

        if (step && parent) {
          if (packageState === "dirty") return { output: { snapshot: null, reason: "saveRequired" } }

          const workflow = {
            ...root,
            nodes: [...root.nodes, sameName],
            submodels: options.graph === "savedRemoved"
              ? root.submodels.map((model) => ({ ...model, nodes: model.nodes.filter((entry) => entry.guid !== node.guid) }))
              : root.submodels,
          }

          return { output: { snapshot: { ...savedPackageFixture, workflows: [workflow], target: binding } } }
        }

        if (current || step) return { output: { snapshot } }
      }

      if (current && rpcID === "loginom.package-state" && method === "snapshot") {
        const dirty = packageState === "dirty"
        const draft = packageState === "draft"
        const path = draft ? null : `/analyst/Пакеты/${staleForSeconds === null ? packageName() : "Продажи.lgp"}`
        const workflowID = copyFromOtherPackage ? "other-package" : snapshot.workflow.workflow_id

        return {
          output: {
            open: packageOpen,
            path: packageOpen ? path : null,
            modified: packageOpen ? dirty || draft : null,
            modifiedDetectedAt: packageOpen && (dirty || draft) ? T0 : null,
            staleForSeconds,
            lastSave: path ? { path: "/analyst/Пакеты/Продажи.lgp", confirmedAt: T0 - 10_000 } : null,
            copy: path
              ? {
                  document_id: target.document_id,
                  workflow_id: workflowID,
                  workflow_ids: parent && !copyFromOtherPackage ? [target.workflow_id, workflowID] : [workflowID],
                  path,
                  lastSave: dirty || !packageOpen,
                }
              : null,
          },
        }
      }

      return options.onRpc?.(request)
    },
  })

  // A completed turn starts collapsed into its summary (C3.19); most step actions belong to the expanded steps.
  const summary = page.getByRole("button", { name: /^Готово за / })
  await summary.click()
  await expect(summary).toHaveAttribute("aria-expanded", "true")

  return {
    ...conversation,
    resave(busy = false) {
      packageState = "resaved"
      staleForSeconds = busy ? 0 : null
    },
    settleRuntime() {
      staleForSeconds = null
    },
    closePackage() {
      packageOpen = false
    },
    switchCopyPackage() {
      copyFromOtherPackage = true
    },
  }
}

/** The package line above the chat: opening it shows the path and its copy button. */
export async function openPackageStrip(page: Page) {
  const strip = page.getByRole("status", { name: "Рабочий пакет" })
  await strip.click()

  return strip.locator("xpath=ancestor::details")
}

export async function openConversationDiagram(page: Page) {
  await page.getByRole("button", { name: "Schema", exact: true }).click()
  await page.getByRole("menuitem", { name: "Схема разговора" }).click()
}

import type { Page } from "@playwright/test"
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
const revision = "9".repeat(64)
const savedFingerprint = "a".repeat(64)
const schemaUrl = "https://loginom.example/agent-copy/schema"
export const finalMessageID = "msg_loginom_final"
export const finalPartID = "prt_loginom_final"

const evidence = (executionId: string, rowCount: number) => ({
  run: { kind: "executed", scope: "workspace", executionId },
  table: { kind: "tableRead", executionId, rowCount },
})

export async function setupPackageChanges(
  page: Page,
  options: {
    width?: number
    busy?: boolean
    stale?: boolean
    changed?: boolean
    schema?: boolean
    interrupted?: "saved" | "draft"
    interruptedDiscard?: boolean
    interruptedUndo?: boolean
    interruptedReplace?: boolean
    interruptedRestore?: boolean
    truncated?: boolean
    renames?: number
    newTimeline?: boolean
  } = {},
) {
  const calls: { method: string; input: unknown }[] = []
  let statusReads = 0
  let outcome: {
    kind: string; action?: string; path?: string; name?: string; backupPath?: string; fingerprint?: string; sourcePath?: string
  } = { kind: "draft" }
  const oldLink = { source: "import", output: "old", target: "filter", input: "in" }
  const messages = [
    userMessage([userText("Внеси улучшения в сценарий продаж.")]),
    assistantMessage([
      toolPart(
        "prt_loginom_package_changes",
        "loginom_dock_action_run",
        "completed",
        { action_key: "package.save_checkpoint", parameters: { path: copy } },
        {
          output: "",
          metadata: {
            loginomPackageChanges: {
              v: 1,
              sessionID,
              turnID: assistantID,
              packageName: "Продажи.lgp",
              copyPath: copy,
              originalPath: original,
              revision,
              ...(options.schema ? { schemaUrl } : {}),
              ...(options.truncated ? { summary: { added: 1, changed: 148, removed: 1 } } : {}),
              edits: options.renames ? Array.from({ length: options.renames }, (_, index) => ({
                kind: "node_renamed",
                guid: `node-${index + 1}`,
                from: `Старое имя ${index + 1} ${"a".repeat(110)}`,
                to: `Узел ${index + 1} ${"b".repeat(110)}`,
              })) : [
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
              ],
              comparison: { original: evidence("original-run", 120), copy: evidence("copy-run", 120) },
            },
          },
        },
      ),
    ]),
    assistantMessage([textPart(finalPartID, "Внёс изменения в копию пакета.")], {
      id: finalMessageID,
      created: 1700000003000,
    }),
    ...(options.stale ? [userMessage(undefined, { id: "msg_loginom_new_user", created: 1700000005000 })] : []),
  ]

  await page.context().route("https://loginom.example/**", (route) => route.fulfill({ body: "Пакет Loginom" }))
  const timeline = await setupTimeline(page, {
    locale: "ru",
    viewport: { width: options.width ?? 1280, height: 900 },
    settings: { newTimeline: options.newTimeline ?? false },
    messages,
    onRpc({ rpcID, method, body }) {
      if (rpcID !== "loginom.package-copy") return
      const input = body && typeof body === "object" && "input" in body ? body.input : undefined
      if (method === "status") {
        statusReads++
        return { output: outcome }
      }
      calls.push({ method, input })
      if (method === "replace-original" && options.busy)
        return new MockRpcError({
          type: "package_busy",
          message: "Пакет занят.",
          data: { packagePath: original, kind: "other_loginom_session" },
        })
      if (method === "replace-original" && options.changed)
        return new MockRpcError({ type: "copy_changed", message: "Пакет изменился после сверки карточки.", data: {} })
      if (method === "open" && input && typeof input === "object" && "path" in input)
        return { output: { path: input.path } }
      if (method === "save-version" && options.interrupted) {
        outcome = { kind: "pending", action: "save-version" }
        return new MockRpcError({ type: "state_check_required", message: "Подтверждение потеряно.", data: {} })
      }
      if (method === "check-save" && options.interrupted === "draft") {
        outcome = { kind: "draft" }
        return { output: outcome }
      }
      if (method === "save-version" || method === "check-save") {
        const output = { path: version, name: "Продажи — v2.lgp", fingerprint: savedFingerprint }
        outcome = { kind: "saved", ...output }
        return { output: method === "check-save" ? outcome : output }
      }
      if (method === "replace-original") {
        if (options.interruptedReplace && (outcome.kind === "draft" || outcome.kind === "saved")) {
          outcome = {
            kind: "pending",
            action: "replace-original",
            sourcePath: outcome.path ?? copy,
            fingerprint: outcome.fingerprint ?? revision,
          }
          return new MockRpcError({ type: "state_check_required", message: "Подтверждение потеряно.", data: {} })
        }
        const output = { path: original, backupPath: backup }
        outcome = { kind: "replaced", ...output }
        return { output }
      }
      if (method === "restore-previous") {
        if (options.interruptedRestore && outcome.kind === "replaced") {
          outcome = { kind: "pending", action: "restore-previous", backupPath: backup }
          return new MockRpcError({ type: "state_check_required", message: "Подтверждение потеряно.", data: {} })
        }
        outcome = { kind: "restored", path: original }
        return { output: { path: original } }
      }
      if (method === "discard" && options.interruptedDiscard && outcome.kind === "draft") {
        outcome = { kind: "pending", action: "discard" }
        return new MockRpcError({ type: "state_check_required", message: "Подтверждение потеряно.", data: {} })
      }
      if (method === "undo-save" && options.interruptedUndo && outcome.kind === "saved") {
        outcome = { kind: "pending", action: "undo-save", path: version }
        return new MockRpcError({ type: "state_check_required", message: "Подтверждение потеряно.", data: {} })
      }
      if (method === "undo-save" || method === "discard") {
        outcome = { kind: method === "undo-save" ? "draft" : "discarded" }
        return { output: {} }
      }
    },
  })

  return {
    card: page.getByRole("region", { name: "Изменения пакета" }),
    calls,
    statusReads: () => statusReads,
    timeline,
    sessionID,
    version,
    backup,
    copy,
    revision,
    savedFingerprint,
    schemaUrl,
  }
}

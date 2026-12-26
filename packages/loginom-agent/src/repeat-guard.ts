import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import type { Info, ToolContext, ToolDomain } from "@opencode/plugin/promise/tool"
import { Form } from "@opencode/schema/form"
import { Tool } from "@opencode/schema/tool"
import { isRecord } from "@opencode/util/record"
import { repeatQuestion as en } from "./en"
import { repeatQuestion as ru } from "./ru"

const stopped = "Остановлено: третий одинаковый вызов подряд. Не повторяй его с теми же параметрами."

const stepNames = new Map<string, { ru: string; en: string }>([
  ["loginom_dock_action_run", { ru: "запуск операции Loginom", en: "“Run Loginom operation”" }],
  ["loginom_dock_artifact_deliver", { ru: "доставку файла в Loginom", en: "“Deliver file to Loginom”" }],
  ["loginom_dock_artifact_delivery_cancel", { ru: "отмену доставки файла", en: "“Cancel file delivery”" }],
  ["loginom_dock_artifact_delivery_resume", { ru: "возобновление доставки файла", en: "“Resume file delivery”" }],
  ["loginom_dock_artifact_upload", { ru: "загрузку файла в Loginom", en: "“Upload file to Loginom”" }],
  ["loginom_dock_browser_recovery", { ru: "восстановление в браузере", en: "“Recover in browser”" }],
  ["loginom_dock_clipboard_transfer", { ru: "копирование и вставку данных", en: "“Copy and paste data”" }],
  ["loginom_dock_node_apply", { ru: "применение настроек узла Loginom", en: "“Apply Loginom node settings”" }],
  ["loginom_dock_node_cancel", { ru: "отмену операции над узлом", en: "“Cancel node operation”" }],
  ["loginom_dock_node_delete", { ru: "удаление узла Loginom", en: "“Delete Loginom node”" }],
  ["loginom_dock_node_group", { ru: "сборку шагов в подмодель", en: "“Collapse nodes into a submodel”" }],
  ["loginom_dock_node_ungroup", { ru: "вынос шагов из подмодели", en: "“Expand a submodel”" }],
  ["loginom_dock_node_resume", { ru: "возобновление операции над узлом", en: "“Resume node operation”" }],
  ["loginom_dock_node_stop", { ru: "остановку выполнения узла", en: "“Stop node execution”" }],
  ["loginom_dock_operation_recover", { ru: "восстановление операции Loginom", en: "“Recover Loginom operation”" }],
  ["loginom_dock_ui_action", { ru: "действие в окне Loginom", en: "“Act in Loginom window”" }],
  ["loginom_browser_click", { ru: "нажатие на элемент в окне Loginom", en: "“Click Loginom element”" }],
  ["loginom_browser_mouse_click_xy", { ru: "нажатие в окне Loginom", en: "“Click in Loginom”" }],
  ["loginom_browser_drag", { ru: "перетаскивание элемента в окне Loginom", en: "“Drag Loginom element”" }],
  ["loginom_browser_mouse_drag_xy", { ru: "перетаскивание в окне Loginom", en: "“Drag in Loginom”" }],
  ["loginom_browser_type", { ru: "ввод текста в окне Loginom", en: "“Type in Loginom”" }],
  ["loginom_browser_press_key", { ru: "нажатие клавиши в окне Loginom", en: "“Press key in Loginom”" }],
  ["loginom_browser_fill_form", { ru: "заполнение формы в окне Loginom", en: "“Fill Loginom form”" }],
  ["loginom_browser_select_option", { ru: "выбор значения в окне Loginom", en: "“Select value in Loginom”" }],
  ["loginom_browser_handle_dialog", { ru: "ответ на диалог Loginom", en: "“Answer Loginom dialog”" }],
  ["loginom_file_admit", { ru: "регистрацию файла для доставки в Loginom", en: "“Register file for delivery to Loginom”" }],
])

const pollingTools = new Set([
  "loginom_dock_node_wait",
  "loginom_dock_node_status",
  "loginom_dock_artifact_delivery_status",
  "loginom_dock_storage_download_wait",
  "loginom_dock_storage_download_status",
])

// These tools take a new request identity. For recovery, resume, cancel and stop, operation_id names the target.
const newOperation = new Set([
  "loginom_dock_action_run",
  "loginom_dock_artifact_deliver",
  "loginom_dock_artifact_upload",
  "loginom_dock_node_apply",
  "loginom_dock_node_delete",
  "loginom_dock_node_group",
  "loginom_dock_node_ungroup",
  "loginom_dock_ui_action",
])

function comparable(name: string, input: unknown) {
  if (!isRecord(input)) return input
  return Object.fromEntries(
    Object.entries(input).filter(
      ([key]) =>
        key !== "host_context_token" &&
        !(key === "operation_id" && newOperation.has(name)) &&
        !(key === "recovery_operation_id" && name === "loginom_dock_operation_recover"),
    ),
  )
}

interface Streak {
  id: string
  name: string
  input: unknown
  messageID: ToolContext["messageID"]
  count: number
  inFlight: boolean
  parallel: boolean
  blockedBy?: Form.ID
}

export function repeatGuard(options: {
  ask: ToolDomain["ask"]
  interrupt: (sessionID: ToolContext["sessionID"]) => Promise<unknown>
}) {
  const recent = new Map<string, Streak>()
  const waiting = new Map<string, { streak: Streak; formID: Form.ID }>()

  return {
    before: (sessionID: string, tool: string) => {
      if (pollingTools.has(tool)) return
      if (recent.get(sessionID)?.name !== tool) recent.delete(sessionID)
    },
    reset: (sessionID: string) => recent.delete(sessionID),
    wrap(tool: Info): Info {
      const name = tool.name
      const action = stepNames.get(name)
      if (!action) return tool

      return {
        ...tool,
        async execute(input, call) {
          const session = call.sessionID
          const args = comparable(name, input)
          const matches = (group: Streak) => group.name === name && isDeepStrictEqual(group.input, args)
          const member = (group: Streak, formID?: Form.ID) => ({
            timelineGroup: { id: group.id, attempt: group.count, ...(formID && { formID }) },
          })
          const decision = waiting.get(session)
          if (decision) {
            const same = matches(decision.streak)
            if (same) decision.streak.count++
            throw new Tool.Error({
              message: "Повторный вызов уже обрабатывается.",
              ...(same && { metadata: member(decision.streak, decision.formID) }),
            })
          }

          const previous = recent.get(session)
          if (previous?.blockedBy && matches(previous)) {
            previous.count++
            throw new Tool.Error({ message: stopped, metadata: member(previous, previous.blockedBy) })
          }

          const parallel = !!previous && (previous.inFlight || previous.messageID === call.messageID)
          const streak =
            previous && !parallel && !previous.parallel && matches(previous)
              ? previous
              : {
                  id: randomUUID(),
                  name,
                  input: structuredClone(args),
                  count: 0,
                  parallel,
                  inFlight: false,
                  messageID: call.messageID,
                }
          streak.messageID = call.messageID
          streak.count++
          streak.inFlight = true
          recent.set(session, streak)

          let metadata: Tool.Metadata = member(streak)
          try {
            if (streak.count === 3) {
              const formID = Form.ID.create()
              // Only an explicit Continue releases this streak, including when opening the form fails.
              streak.blockedBy = formID
              const signal = call.signal
              signal.throwIfAborted()
              const group = {
                ...member(streak, formID).timelineGroup,
                summary: ru.summary.replace("{{action}}", action.ru),
              }
              metadata = {
                timelineGroup: { ...group, translations: { en: en.summary.replace("{{action}}", action.en) } },
              }
              waiting.set(session, { streak, formID })
              await call.progress(metadata)
              const reply = await options.ask(
                {
                  id: formID,
                  title: ru.title,
                  metadata: {
                    kind: "question",
                    loginomRepeat: true,
                    timelineGroup: group,
                    message: ru.message.replace("{{action}}", action.ru),
                    translations: {
                      en: {
                        title: en.title,
                        message: en.message.replace("{{action}}", action.en),
                        fields: {
                          decision: { options: { continue: en.continue, stop: en.stop, hint: en.hint } },
                          hint: { title: en.hintTitle },
                        },
                      },
                    },
                  },
                  fields: [
                    {
                      key: "decision",
                      type: "string",
                      required: true,
                      options: [
                        { value: "continue", label: ru.continue },
                        { value: "stop", label: ru.stop },
                        { value: "hint", label: ru.hint },
                      ],
                    },
                    {
                      key: "hint",
                      type: "string",
                      title: ru.hintTitle,
                    },
                  ],
                },
                call,
                signal,
              )
              signal.throwIfAborted()

              if (reply.status === "cancelled") {
                if (reply.message === undefined) await options.interrupt(session)
                throw new Tool.Error({ message: stopped })
              }
              if (reply.answer.decision === "stop") {
                await options.interrupt(session)
                throw new Tool.Error({ message: stopped })
              }
              if (reply.answer.decision !== "continue") {
                const hint = typeof reply.answer.hint === "string" ? reply.answer.hint.trim() : ""
                throw new Tool.Error({ message: hint ? `${stopped}\nПодсказка пользователя: ${hint}` : stopped })
              }
              // Continue runs this call and starts a new streak for later identical calls.
              if (recent.get(session) === streak) recent.delete(session)
            }

            if (streak.count < 3) await call.progress(metadata)
            const result = await tool.execute(input, {
              sessionID: call.sessionID,
              messageID: call.messageID,
              id: call.id,
              agent: call.agent,
              get signal() {
                return call.signal
              },
              progress: (update) => call.progress({ ...update, ...metadata }),
            })
            return { ...result, metadata: { ...result.metadata, ...metadata } }
          } catch (error) {
            if (error instanceof Tool.Error)
              throw new Tool.Error({
                message: error.message,
                error: error.error,
                metadata: { ...error.metadata, ...metadata },
              })
            throw error
          } finally {
            if (waiting.get(session)?.streak === streak) waiting.delete(session)
            streak.inFlight = false
          }
        },
      }
    },
  }
}

import { expect, test } from "bun:test"
import { callActivity, type ActivityCall } from "@loginom-ai-agent/loginom-agent/activity"
import { activity as english } from "@loginom-ai-agent/loginom-agent/en"
import { activity as russian } from "@loginom-ai-agent/loginom-agent/ru"
import { dict as chatEnglish } from "./i18n/en"
import { dict as chatRussian } from "./i18n/ru"
import { stepActivity } from "./step-activity"

const copy = (messages: Partial<Record<string, string>>) => ({
  t: (key: string, params?: Record<string, string | number>) =>
    (messages[key] ?? key).replace(/{{(\w+)}}/g, (_, name: string) => String(params?.[name] ?? "")),
})

const receipt = (fields: ActivityCall["metadata"]) => ({
  loginom: { v: 1, operationId: "operation", state: "settled", status: "SUCCEEDED", ...fields },
})

const calls: (Pick<ActivityCall, "tool"> & Partial<Pick<ActivityCall, "input" | "metadata">>)[] = [
  { tool: "loginom_dock_prepare" },
  { tool: "loginom_dock_node_apply", input: { target: { type: "imports.text" }, parameters: { settings: { source: { source_path: "/user/sales.csv" } } } } },
  { tool: "loginom_dock_node_apply", input: { target: { type: "transform.group_data", label: "Итоги" } } },
  { tool: "loginom_dock_node_apply", metadata: receipt({ kind: "configure", node: { guid: "n", label: "Соединение", type: "transform.join_data" } }) },
  { tool: "loginom_dock_node_wait", metadata: receipt({ kind: "execute", node: { guid: "n", label: "Итоги", type: "transform.group_data" } }) },
  { tool: "loginom_dock_action_run", input: { action_key: "package.save_checkpoint" } },
  { tool: "loginom_dock_action_run", metadata: receipt({ kind: "save", evidence: [{ kind: "saved", path: "/user/Продажи.lgp" }] }) },
  { tool: "loginom_dock_artifact_deliver", input: { path: "/data/sales.csv" } },
  { tool: "loginom_file_profile", input: { path: "/data/sales.csv" } },
  { tool: "loginom_dock_workspace_observe" },
  { tool: "loginom_something_new" },
]

test.each([
  { language: "Russian", chat: chatRussian, window: russian },
  { language: "English", chat: chatEnglish, window: english },
])("the chat and the Loginom window name the same call the same way in $language", ({ chat, window }) => {
  for (const { tool, input = {}, metadata = {} } of calls)
    for (const running of [true, false]) {
      const call = { tool, input, metadata, running }
      const said = stepActivity(copy(chat), call)?.text

      expect(said, tool).toBeTruthy()
      expect(said, tool).not.toMatch(/^(?:activity|step|kind)\./)
      expect(callActivity(copy(window), call)?.text, tool).toBe(said)
    }
})

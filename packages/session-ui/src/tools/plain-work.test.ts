import type { SessionMessageAssistantTool } from "@opencode/client/promise"
import { expect, test } from "bun:test"
import type { ToolRenderers } from "../context/data"
import { plainWork } from "./plain-work"

const tool = (id: string, name: string, status: "running" | "completed" | "error" = "completed") =>
  ({
    type: "tool",
    id,
    name,
    time: { created: 0 },
    state:
      status === "error"
        ? { status, input: {}, content: [{ type: "text", text: "" }], error: { type: "unknown", message: "No Execute was sent." } }
        : { status, input: {}, content: [{ type: "text", text: "" }] },
  }) as SessionMessageAssistantTool

const thought = { type: "reasoning" as const, id: "thought", text: "hm", time: { created: 0 } }

const activity: NonNullable<ToolRenderers["activity"]> = (call) => {
  if (call.tool === "loginom_look") return { text: "Осматриваю сценарий", minor: true }

  if (call.tool === "loginom_join") return { text: call.running ? "Соединяю таблицы" : "Соединил таблицы" }
}

const t = (key: string) => key

const work = (parts: Parameters<typeof plainWork>[0], busy = false) => plainWork(parts, busy, activity, t)

test("names the step under way, whatever it is", () => {
  expect(work([tool("1", "loginom_join"), tool("2", "loginom_look", "running")], true).title).toBe(
    "Осматриваю сценарий",
  )
})

test("names a finished stretch by its last real work, not by the looking around", () => {
  expect(work([tool("1", "loginom_join"), tool("2", "loginom_look")]).title).toBe("Соединил таблицы")
})

test("never names a tool the host does not know", () => {
  expect(work([tool("1", "shell")]).title).toBe("ui.timeline.plain.worked")
  expect(work([tool("1", "read")], true).title).toBe("ui.timeline.plain.reading")
})

test("thoughts alone read as thinking while live and as nothing afterwards", () => {
  expect(work([thought], true).title).toBe("ui.timeline.plain.thinking")
  expect(work([thought]).title).toBeUndefined()
})

test("lists each step once in a row and keeps every failure", () => {
  const lines = work([
    tool("1", "loginom_look"),
    tool("2", "loginom_look"),
    tool("3", "loginom_join", "error"),
    tool("4", "loginom_join"),
  ]).lines

  expect(lines.map((line) => [line.text, line.error])).toEqual([
    ["Осматриваю сценарий", undefined],
    ["Соединяю таблицы", "No Execute was sent."],
    ["Соединил таблицы", undefined],
  ])
})

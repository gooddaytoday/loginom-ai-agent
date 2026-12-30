import { expect, test } from "bun:test"
import { setImmediate } from "node:timers/promises"
import { OpenCode } from "@opencode/client/promise"
import { createData } from "@opencode/client/solid"
import type { JsonValue } from "@opencode/client/promise"
import type { TurnPresentation, TurnPresentationFooterProps } from "@opencode/plugin/gui/builtin"
import { Schema } from "effect"
import { createRoot, createSignal } from "solid-js"
import setup from "./turn-presentation"

const decodeRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ input: Schema.Struct({ messageID: Schema.String }) })),
)

test("reads a turn summary once for equivalent rows and again when the turn or prompts change", async () => {
  const reads: string[] = []

  const client = OpenCode.make({
    baseUrl: "http://opencode.local/api",
    fetch: Object.assign(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        expect(String(url)).toEndWith("/loginom.exports/turn")
        const { input } = decodeRequest(init?.body)
        reads.push(input.messageID)

        return Response.json({ output: { files: [] } })
      },
      { preconnect: () => {} },
    ),
  })

  const [row, setRow] = createSignal<TurnPresentationFooterProps>({
    serverID: "server",
    sessionID: "session",
    messageID: "footer",
    promptIDs: ["prompt"],
    messages: [],
  })

  const dispose = createRoot((dispose) => {
    const data = createData({
      api: () => client,
      directory: "/project",
      event: { on: () => () => {}, listen: () => () => {} },
    })

    const server = {
      id: "server",
      name: "test",
      url: "http://opencode.local",
      client,
      data,
      local: true,
      builtin: true,
      compatible: true,
      connected: true,
    }

    let presentation: TurnPresentation | undefined
    setup(
      {
        add: (_, value) => (presentation = value),
        servers: { get: () => server, list: () => [server.id] },
        locale: { locale: () => "en", direction: () => "ltr" },
        t: (key, params) => `${key} ${params?.names ?? ""}`,
        plural: (key) => key,
      },
    )

    const value = presentation?.describe({
      sessionKey: "server\nsession",
      phase: "completed",
      messages: [],
      durationMs: 0,
    })

    if (value?.kind !== "summary" || !value.footer) throw new Error("Missing turn footer")

    value.footer({
      serverID: "server",
      sessionID: "session",
      get messageID() {
        return row().messageID
      },
      get promptIDs() {
        return row().promptIDs
      },
      get messages() {
        return row().messages
      },
    })

    return dispose
  })

  try {
    await setImmediate()
    expect(reads).toEqual(["prompt"])

    setRow((current) => ({ ...current, promptIDs: [...current.promptIDs], messages: [...current.messages] }))
    await setImmediate()
    expect(reads).toEqual(["prompt"])

    setRow((current) => ({ ...current, messageID: "different-footer" }))
    await setImmediate()
    expect(reads).toEqual(["prompt", "prompt"])

    setRow((current) => ({ ...current, promptIDs: ["different-prompt"] }))
    await setImmediate()
    expect(reads).toEqual(["prompt", "prompt", "different-prompt"])
  } finally {
    dispose()
  }
})

test.each([
  { durationMs: 40_400, label: "turn.done.seconds:40" },
  { durationMs: 290_000, label: "turn.done.minutes:5" },
])("folds a finished turn into how long it took: $label", ({ durationMs, label }) => {
  let presentation: TurnPresentation | undefined
  setup(
    {
      add: (_, value) => (presentation = value),
      servers: { get: () => undefined, list: () => [] },
      locale: { locale: () => "en", direction: () => "ltr" },
      t: (key) => key,
      plural: (key, count) => `${key}:${count}`,
    },
  )

  const value = presentation?.describe({
    sessionKey: "server\nsession",
    phase: "completed",
    durationMs,
    messages: [
      {
        id: "work",
        type: "assistant",
        agent: "build",
        model: { id: "fixture", providerID: "test" },
        time: { created: 1, completed: 2 },
        content: [
          {
            type: "tool",
            id: "call",
            name: "loginom_dock_node_apply",
            time: { created: 1 },
            state: { status: "completed", input: {}, content: [{ type: "text", text: "" }] },
          },
        ],
      },
    ],
  })

  expect(value?.kind === "summary" && value.label).toBe(label)
})

function describeCompleted(content: { name: string; metadata?: Record<string, JsonValue>; error?: string }[]) {
  let presentation: TurnPresentation | undefined
  setup(
    {
      add: (_, value) => (presentation = value),
      servers: { get: () => undefined, list: () => [] },
      locale: { locale: () => "en", direction: () => "ltr" },
      t: (key) => key,
      plural: (key, count) => `${key}:${count}`,
    },
  )

  const value = presentation?.describe({
    sessionKey: "server\nsession",
    phase: "completed",
    durationMs: 1_000,
    messages: [
      {
        id: "work",
        type: "assistant",
        agent: "build",
        model: { id: "fixture", providerID: "test" },
        time: { created: 1, completed: 2 },
        content: content.map(({ name, metadata, error }) => ({
          type: "tool" as const,
          id: name,
          name,
          time: { created: 1 },
          state: error
            ? { status: "error" as const, input: {}, error: { type: "tool.error" as const, message: error }, metadata }
            : {
                status: "completed" as const,
                input: {},
                content: [{ type: "text" as const, text: "" }] as [{ type: "text"; text: string }],
                metadata,
              },
        })),
      },
    ],
  })

  if (value?.kind !== "summary") throw new Error("a finished turn has a summary")

  return value
}

test("a turn without Loginom has no finished line, so none of its calls is folded away", () => {
  const value = describeCompleted([{ name: "shell" }, { name: "read" }])

  expect(value.label).toBeUndefined()
  expect(value.summarizedParts).toEqual([])
})

test("the card that asks to connect Loginom stays in sight after the turn", () => {
  const value = describeCompleted([
    { name: "loginom_find" },
    { name: "loginom_connection_required", metadata: { connectionRequired: true } },
  ])

  expect(value.summarizedParts.map((part) => part.partID)).toEqual(["loginom_find"])
  expect(value.visibleToolIDs).toContain("loginom_connection_required")
})

test("the card with the way to Permissions stays in sight when the settings forbid saving packages", () => {
  const refused = (permissionRefusal: string) =>
    describeCompleted([
      { name: "loginom_dock_prepare", error: "DENIED", metadata: { permissionDenied: true, permissionRefusal } },
    ]).visibleToolIDs

  expect(refused("denied")).toEqual(["loginom_dock_prepare"])
  // The person's own «Decline» has no card to act on.
  expect(refused("declined")).toEqual([])
})

test("after the answer only open problems, exports and notices stay outside the finished line", () => {
  let presentation: TurnPresentation | undefined
  setup(
    {
      add: (_, value) => (presentation = value),
      servers: { get: () => undefined, list: () => [] },
      locale: { locale: () => "en", direction: () => "ltr" },
      t: (key) => key,
      plural: (key, count) => `${key}:${count}`,
    },
  )

  const done = (id: string, name: string, loginom: Record<string, JsonValue> = {}, input: Record<string, JsonValue> = {}) => ({
    type: "tool" as const,
    id,
    name,
    time: { created: 1 },
    state: {
      status: "completed" as const,
      input,
      content: [{ type: "text" as const, text: "" }] as [{ type: "text"; text: string }],
      metadata: { loginom: { v: 1, operationId: id, state: "settled", ...loginom } },
    },
  })
  const failed = (id: string, step: string) => ({
    type: "tool" as const,
    id,
    name: "loginom_dock_node_apply",
    time: { created: 1 },
    state: {
      status: "error" as const,
      input: {},
      error: { type: "tool.error" as const, message: "FAILED" },
      metadata: {
        loginom: {
          v: 1,
          operationId: id,
          state: "settled",
          status: "FAILED",
          step: { outcome: step, retryAvailable: false, persistence: "unknown", save: null },
        },
      },
    },
  })

  const value = presentation?.describe({
    sessionKey: "server\nsession",
    phase: "completed",
    durationMs: 1_000,
    messages: [
      {
        id: "work",
        type: "assistant",
        agent: "build",
        model: { id: "fixture", providerID: "test" },
        time: { created: 1, completed: 2 },
        content: [
          done("skill", "skill"),
          done("upload", "loginom_dock_artifact_upload", {
            status: "SUCCEEDED",
            upload: { name: "sales.csv", folder: "/demo", destination: "/demo/sales.csv", operationId: "upload" },
          }),
          done("plain", "loginom_dock_node_apply", { status: "SUCCEEDED" }),
          failed("passed", "not_applied"),
          failed("unknown", "check_required"),
          failed("released", "check_required"),
          done("recover", "loginom_dock_operation_recover", { status: "SUCCEEDED" }, { operation_id: "released" }),
        ],
      },
    ],
  })

  if (value?.kind !== "summary") throw new Error("Missing summary")
  expect(value.summarizedParts.map((part) => part.partID)).toEqual(["skill", "upload", "plain", "passed", "released", "recover"])
  expect(value.visibleToolIDs).toEqual(["unknown"])
})

test("steps the person agreed on stay in sight, titled and with their states in words", () => {
  let presentation: TurnPresentation | undefined
  setup({
    add: (_, value) => (presentation = value),
    servers: { get: () => undefined, list: () => [] },
    locale: { locale: () => "en", direction: () => "ltr" },
    t: (key) => key,
    plural: (key) => key,
  })

  const todos = [
    { content: "Загрузить файл", status: "completed" as const },
    { content: "Убрать возвраты", status: "completed" as const },
    { content: "Сложить продажи", status: "in_progress" as const },
    { content: "Построить график", status: "cancelled" as const },
    { content: "Проверить суммы", status: "pending" as const },
    { content: "Сохранить пакет", status: "pending" as const },
  ]
  const describe = (planned: boolean) =>
    presentation?.describe({ sessionKey: "server\nsession", phase: "working", messages: [], todos, planned })

  expect(describe(true)).toEqual({
    kind: "plan",
    titled: true,
    label: "turn.building",
    items: [
      { text: "Загрузить файл", status: "completed", statusLabel: "turn.building.completed" },
      { text: "Убрать возвраты", status: "completed", statusLabel: "turn.building.completed" },
      { text: "Сложить продажи", status: "in_progress", statusLabel: "turn.building.in_progress" },
      { text: "Проверить суммы", status: "pending", statusLabel: "turn.building.pending" },
      { text: "Сохранить пакет", status: "pending", statusLabel: "turn.building.pending" },
    ],
  })
  // The agent's own list keeps its short window around the current step.
  const own = describe(false)
  expect(own?.kind === "plan" && [own.titled, own.items.map((item) => item.text)]).toEqual([
    undefined,
    ["Убрать возвраты", "Сложить продажи", "Проверить суммы"],
  ])
})

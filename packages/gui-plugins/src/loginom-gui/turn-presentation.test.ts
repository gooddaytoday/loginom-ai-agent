import { expect, test } from "bun:test"
import { setImmediate } from "node:timers/promises"
import { OpenCode } from "@opencode/client/promise"
import { createData } from "@opencode/client/solid"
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
      },
      () => false,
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

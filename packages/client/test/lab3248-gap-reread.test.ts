import { expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { unwrap } from "solid-js/store"
import { createData, type CreateDataInput } from "../src/solid"
import { OpenCode, type OpenCodeEvent, type SessionMessageAssistant } from "../src/promise"

const sessionID = "ses_review_gap"
const location = { directory: "/project" }
const agent = "build"
const model = { providerID: "test", id: "gap" }
const tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
const first = { type: "text", text: "Visible first fragment." } as const
const empty = { type: "text", text: "" } as const
const recovered = { type: "text", text: "Recovered second fragment." } as const

function fixture(read: () => SessionMessageAssistant[] | Promise<SessionMessageAssistant[]>) {
  const listener = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const errors: unknown[] = []
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async (request) => {
      expect(new URL(request instanceof Request ? request.url : request).pathname).toBe(
        `/api/session/${sessionID}/message`,
      )
      return Response.json({ data: (await read()).toReversed(), cursor: {} })
    },
  })
  return createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: location.directory,
      onError: (error) => errors.push(error),
      event: {
        on: () => () => {},
        listen(handler) {
          listener.add(handler)
          return () => listener.delete(handler)
        },
      },
    }),
    emit: (event: OpenCodeEvent) => listener.forEach((handler) => handler({ name: event.type, details: event })),
    dispose,
    errors,
  }))
}

function step(n: number) {
  const id = `msg_review_${n}`
  const data = { sessionID, assistantMessageID: id }
  const created = 10 * n
  return {
    id,
    open: {
      id,
      type: "assistant",
      agent,
      model,
      time: { created },
      content: [first],
    } satisfies SessionMessageAssistant,
    delta: {
      id: `evt_review_${n}_delta`,
      type: "session.text.delta",
      created: created + 3,
      data: { ...data, ordinal: 1, delta: recovered.text },
    } satisfies OpenCodeEvent,
    end: {
      id: `evt_review_${n}_end`,
      type: "session.step.ended",
      created: created + 5,
      durable: { aggregateID: sessionID, seq: created + 5, version: 1 },
      data: { ...data, finish: "stop", cost: 0, tokens },
    } satisfies OpenCodeEvent,
    delayedStart: {
      id: `evt_review_${n}_start`,
      type: "session.text.started",
      created: created + 2,
      durable: { aggregateID: sessionID, seq: created + 2, version: 1 },
      data: { ...data, ordinal: 1 },
    } satisfies OpenCodeEvent,
  }
}

function gatedRead() {
  const arrived = Promise.withResolvers<void>()
  const response = Promise.withResolvers<SessionMessageAssistant[]>()
  return {
    arrived,
    response,
    read: () => {
      arrived.resolve()
      return response.promise
    },
  }
}

test.each(["in flight", "scheduled"] as const)(
  "recovers text when a step closes with the gap reread %s",
  async (phase) => {
    const message = step(1)
    let read: () => SessionMessageAssistant[] | Promise<SessionMessageAssistant[]> = () => [message.open]
    const setup = fixture(() => read())
    const transcript = setup.data.session.message
    const get = () => {
      const row = unwrap(transcript.get(sessionID, message.id))
      if (row?.type !== "assistant") throw new Error(`Missing assistant message ${message.id}`)
      return row
    }
    const gate = gatedRead()
    try {
      await transcript.sync(sessionID)
      read = gate.read
      setup.emit(message.delta)
      if (phase === "in flight") await gate.arrived.promise
      setup.emit(message.end)
      expect(get()).toMatchObject({ time: { completed: message.end.created }, content: [first] })
      await gate.arrived.promise
      const refresh = transcript.sync(sessionID)
      gate.response.resolve([{ ...message.open, content: [first, empty] }])
      await refresh
      setup.emit(message.delayedStart)
      setup.emit(message.delta)
      setup.emit(message.end)
      expect(get().content).toEqual([first, recovered])
      read = () => [
        {
          ...message.open,
          time: { ...message.open.time, completed: message.end.created },
          content: [first, recovered],
        },
      ]
      transcript.invalidate(sessionID)
      await transcript.sync(sessionID)
      expect(get().content).toEqual([first, recovered])
      expect(setup.errors).toEqual([])
    } finally {
      gate.response.resolve([])
      setup.dispose()
    }
  },
)

test.each([
  ["without a replacement", false],
  ["with a failed replacement", true],
] as const)("releases buffers for three closed steps after a failed gap read (%s)", async (_case, replacement) => {
  const opened: SessionMessageAssistant[] = []
  let read: () => SessionMessageAssistant[] | Promise<SessionMessageAssistant[]> = () => opened
  const setup = fixture(() => read())
  const transcript = setup.data.session.message
  const steps = [step(1), step(2), step(3)]
  try {
    await transcript.sync(sessionID)
    for (const [index, message] of steps.entries()) {
      opened.push(message.open)
      const created = message.open.time.created
      const data = { sessionID, assistantMessageID: message.id }
      const durable = (seq: number) => ({
        id: `evt_review_${seq}`,
        created: seq,
        durable: { aggregateID: sessionID, seq, version: 1 as const },
      })
      setup.emit({
        ...durable(created),
        type: "session.step.started",
        data: { ...data, agent, model, started: created },
      })
      setup.emit({ ...durable(created + 1), type: "session.text.started", data: { ...data, ordinal: 0 } })
      setup.emit({
        ...durable(created + 2),
        type: "session.text.ended",
        data: { ...data, ordinal: 0, text: first.text },
      })
      const gap = gatedRead()
      read = gap.read
      setup.emit(message.delta)
      await gap.arrived.promise
      const firstRead = transcript.sync(sessionID)
      setup.emit(message.end)
      expect(unwrap(transcript.get(sessionID, message.id))).toMatchObject({
        time: { completed: message.end.created },
        content: [first],
      })

      if (replacement) {
        const refresh = gatedRead()
        read = refresh.read
        transcript.invalidate(sessionID)
        const replacementRead = transcript.sync(sessionID)
        gap.response.reject(new Error("gap read failed"))
        await expect(firstRead).rejects.toThrow("gap read failed")
        await refresh.arrived.promise
        refresh.response.reject(new Error("replacement read failed"))
        await expect(replacementRead).rejects.toThrow("replacement read failed")
      } else {
        gap.response.reject(new Error("gap read failed"))
        await expect(firstRead).rejects.toThrow("gap read failed")
      }
      expect(setup.errors).toHaveLength(index + 1)
      expect(unwrap(transcript.get(sessionID, message.id))).toMatchObject({
        time: { completed: message.end.created },
        content: [first],
      })
    }

    read = () => opened.map((message) => ({ ...message, content: [first, empty] }))
    transcript.invalidate(sessionID)
    await transcript.sync(sessionID)
    const actual = steps.map(({ id }) => {
      const row = unwrap(transcript.get(sessionID, id))
      return row?.type === "assistant" ? row.content : undefined
    })
    expect(actual).toEqual(steps.map(() => [first, empty]))
  } finally {
    setup.dispose()
  }
})

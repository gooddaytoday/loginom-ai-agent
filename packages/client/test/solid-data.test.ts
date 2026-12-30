import { expect, test } from "bun:test"
import { getEventListeners } from "node:events"
import { createRoot, createSignal } from "solid-js"
import { unwrap } from "solid-js/store"
import { isServer } from "solid-js/web"
import { createData, type CreateDataInput } from "../src/solid"
import {
  OpenCode,
  type FormInfo,
  type ModelInfo,
  type OpenCodeEvent,
  type PermissionRequest,
  type Project,
  type SessionInfo,
  type SessionMessageAssistant,
} from "../src/promise"

const session = (viewed: number): SessionInfo => ({
  id: "ses_refresh",
  projectID: "project",
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  outcome: "succeeded",
  time: { created: 0, updated: 0, idle: 2, viewed },
  location: { directory: "/project" },
})

test.each(["form.created", "form.replied", "form.cancelled"] as const)(
  "keeps %s when a session form list finishes late",
  async (type) => {
    const sessionID = "ses_refresh"
    const location = { directory: "/project" }
    const existing: FormInfo = {
      id: "form_existing",
      sessionID,
      title: "Existing question",
      fields: [{ key: "answer", type: "string" }],
    }
    const changed = { ...existing, id: "form_changed", title: "Changed question" }
    const reading = Promise.withResolvers<void>()
    const snapshot = Promise.withResolvers<Response>()
    const api = OpenCode.make({
      baseUrl: "http://opencode.local",
      fetch: () => {
        reading.resolve()
        return snapshot.promise
      },
    })
    const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
    const setup = createRoot((dispose) => ({
      data: createData({
        api: () => api,
        directory: location.directory,
        event: {
          on: () => () => {},
          listen(handler) {
            listeners.add(handler)
            return () => listeners.delete(handler)
          },
        },
      }),
      dispose,
    }))

    try {
      const sync = setup.data.session.form.sync(sessionID)
      await reading.promise
      const base = { id: "evt_form", created: 1, location }
      const details: OpenCodeEvent =
        type === "form.created"
          ? { ...base, type, data: { form: changed } }
          : type === "form.replied"
            ? { ...base, type, data: { id: changed.id, sessionID, answer: { answer: "Yes" } } }
            : { ...base, type, data: { id: changed.id, sessionID } }
      listeners.forEach((handler) => handler({ name: details.type, details }))

      snapshot.resolve(Response.json({ data: type === "form.created" ? [existing] : [existing, changed] }))
      await sync

      expect(setup.data.session.form.list(sessionID)?.map((form) => form.id)).toEqual(
        type === "form.created" ? [existing.id, changed.id] : [existing.id],
      )
    } finally {
      setup.dispose()
    }
  },
)

function transcriptFixture(
  snapshot: () => SessionMessageAssistant[] | Promise<SessionMessageAssistant[]>,
  onError?: CreateDataInput["onError"],
) {
  return dataFixture(async () => Response.json({ data: (await snapshot()).toReversed(), cursor: {} }), onError)
}

function dataFixture(fetch: () => Promise<Response>, onError?: CreateDataInput["onError"]) {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const api = OpenCode.make({ baseUrl: "http://opencode.local", fetch })
  return createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      onError,
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
    }),
    emit: (event: OpenCodeEvent) => listeners.forEach((handler) => handler({ name: event.type, details: event })),
    dispose,
  }))
}

const copyPermission = {
  id: "per_copy",
  sessionID: "ses_refresh",
  action: "loginom_dock_prepare",
  resources: ["*"],
}
const savePermission = { ...copyPermission, id: "per_save", action: "loginom_dock_action_run" }

test("a permission list read before a new question cannot hide it", async () => {
  const response = Promise.withResolvers<Response>()
  const setup = dataFixture(() => response.promise)
  try {
    const loading = setup.data.session.permission.sync(savePermission.sessionID)
    setup.emit({ id: "evt_save_asked", created: 2, type: "permission.asked", data: savePermission })
    response.resolve(Response.json({ data: [] }))
    await loading

    expect(unwrap(setup.data.session.permission.list(savePermission.sessionID))).toEqual([savePermission])
  } finally {
    response.resolve(Response.json({ data: [] }))
    setup.dispose()
  }
})

test("a permission list read before a reply cannot reopen the answered question", async () => {
  const response = Promise.withResolvers<Response>()
  const setup = dataFixture(() => response.promise)
  try {
    const loading = setup.data.session.permission.sync(copyPermission.sessionID)
    setup.emit({
      id: "evt_copy_replied",
      created: 2,
      type: "permission.replied",
      data: { sessionID: copyPermission.sessionID, requestID: copyPermission.id, reply: "once" },
    })
    response.resolve(Response.json({ data: [copyPermission] }))
    await loading

    expect(unwrap(setup.data.session.permission.list(copyPermission.sessionID))).toEqual([])
  } finally {
    response.resolve(Response.json({ data: [] }))
    setup.dispose()
  }
})

test.skipIf(isServer)("reading the same permission retains the live request object", async () => {
  const setup = dataFixture(async () => Response.json({ data: [copyPermission] }))
  try {
    setup.emit({ id: "evt_copy_asked", created: 1, type: "permission.asked", data: copyPermission })
    const [live] = setup.data.session.permission.list(copyPermission.sessionID) ?? []
    expect(live?.id).toBe(copyPermission.id)

    await setup.data.session.permission.sync(copyPermission.sessionID)

    expect(setup.data.session.permission.list(copyPermission.sessionID)?.[0]).toBe(live)
  } finally {
    setup.dispose()
  }
})

test("keeps a single completed answer when its stream arrives after message sync", async () => {
  const sessionID = "ses_refresh"
  const assistantMessageID = "msg_answer"
  const text = "The answer is ready."
  const agent = "build"
  const model = { providerID: "test", id: "gate" }
  const tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
  const setup = transcriptFixture(() => [
    {
      id: assistantMessageID,
      type: "assistant",
      agent,
      model,
      time: { created: 1, completed: 6 },
      content: [{ type: "text", text }],
      finish: "stop",
      cost: 0,
      tokens,
    },
  ])
  const message = { sessionID, assistantMessageID }
  const durable = (seq: number, created = seq) => ({
    id: `evt_${seq}`,
    created,
    durable: { aggregateID: sessionID, seq, version: 1 as const },
  })
  const events: OpenCodeEvent[] = [
    {
      ...durable(1),
      type: "session.step.started",
      data: { ...message, agent, model, started: 1 },
    },
    { ...durable(2), type: "session.text.started", data: { ...message, ordinal: 0 } },
    {
      id: "evt_text_delta",
      created: 3,
      type: "session.text.delta",
      data: { ...message, ordinal: 0, delta: text },
    },
    { ...durable(3, 4), type: "session.text.ended", data: { ...message, ordinal: 0, text } },
    {
      ...durable(4, 6),
      type: "session.step.ended",
      data: { ...message, finish: "stop", cost: 0, tokens },
    },
  ]

  try {
    await setup.data.session.message.sync(sessionID)

    for (const event of events) {
      setup.emit(event)
      expect(unwrap(setup.data.session.message.get(sessionID, assistantMessageID))).toMatchObject({
        content: [{ type: "text", text }],
      })
    }
    expect(unwrap(setup.data.session.message.get(sessionID, assistantMessageID))).toMatchObject({
      time: { completed: 6 },
    })
  } finally {
    setup.dispose()
  }
})

test("merges replayed stream parts into an in-progress transcript without moving their content", async () => {
  const sessionID = "ses_refresh"
  const assistantMessageID = "msg_answer"
  const reasoning = { type: "reasoning" as const, text: "Check the data.", time: { created: 2, completed: 3 } }
  const tool = {
    type: "tool" as const,
    id: "call_check",
    name: "check",
    time: { created: 5, ran: 6, completed: 7 },
    state: { status: "completed" as const, input: {}, content: [{ type: "text" as const, text: "Passed." }] },
  }
  const setup = transcriptFixture(() => [
    {
      id: assistantMessageID,
      type: "assistant",
      agent: "build",
      model: { providerID: "test", id: "gate" },
      time: { created: 1 },
      content: [reasoning, { type: "text", text: "First." }, tool, { type: "text", text: "" }],
    },
  ])
  const message = { sessionID, assistantMessageID }
  const durable = (seq: number) => ({
    id: `evt_${seq}`,
    created: seq,
    durable: { aggregateID: sessionID, seq, version: 1 as const },
  })
  const events: OpenCodeEvent[] = [
    { ...durable(2), type: "session.reasoning.started", data: { ...message, ordinal: 0 } },
    {
      ...durable(3),
      type: "session.reasoning.ended",
      data: { ...message, ordinal: 0, text: reasoning.text },
    },
    { ...durable(4), type: "session.text.started", data: { ...message, ordinal: 0 } },
    { ...durable(5), type: "session.text.ended", data: { ...message, ordinal: 0, text: "First." } },
    {
      ...durable(6),
      type: "session.tool.input.started",
      data: { ...message, id: tool.id, name: tool.name },
    },
    { ...durable(7), type: "session.tool.called", data: { ...message, id: tool.id, input: {}, executed: false } },
    { ...durable(8), type: "session.text.started", data: { ...message, ordinal: 1 } },
    {
      id: "evt_second_delta",
      created: 9,
      type: "session.text.delta",
      data: { ...message, ordinal: 1, delta: "Second." },
    },
    { ...durable(10), type: "session.text.started", data: { ...message, ordinal: 2 } },
    { ...durable(11), type: "session.text.ended", data: { ...message, ordinal: 2, text: "First." } },
  ]

  try {
    await setup.data.session.message.sync(sessionID)
    for (const event of events) setup.emit(event)

    expect(unwrap(setup.data.session.message.get(sessionID, assistantMessageID))).toMatchObject({
      content: [
        reasoning,
        { type: "text", text: "First." },
        tool,
        { type: "text", text: "Second." },
        { type: "text", text: "First." },
      ],
    })
  } finally {
    setup.dispose()
  }
})

test.each([
  ["text", "opened step"],
  ["reasoning", "opened step"],
  ["text", "missing step"],
] as const)("keeps live %s parts with an older snapshot (%s)", async (kind, stepInSnapshot) => {
  const includesStep = stepInSnapshot === "opened step"
  const sessionID = "ses_refresh"
  const assistantMessageID = "msg_answer"
  const message = { sessionID, assistantMessageID }
  const agent = "build"
  const model = { providerID: "test", id: "gate" }
  const tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
  const readStarted = Promise.withResolvers<void>()
  const snapshot = Promise.withResolvers<SessionMessageAssistant[]>()
  let first = true
  const setup = transcriptFixture(() => {
    if (first) {
      first = false
      return []
    }
    readStarted.resolve()
    return snapshot.promise
  })
  const durable = (seq: number) => ({
    id: `evt_${seq}`,
    created: seq,
    durable: { aggregateID: sessionID, seq, version: 1 as const },
  })
  const tool = { ...message, id: "call_check" }
  const step: OpenCodeEvent = {
    ...durable(1),
    type: "session.step.started",
    data: { ...message, agent, model, started: 1 },
  }

  try {
    await setup.data.session.message.sync(sessionID)
    if (includesStep) setup.emit(step)
    setup.data.session.message.invalidate(sessionID)
    const syncing = setup.data.session.message.sync(sessionID)
    await readStarted.promise
    if (!includesStep) setup.emit(step)
    setup.emit({ ...durable(2), type: `session.${kind}.started`, data: { ...message, ordinal: 0 } })
    setup.emit({
      id: "evt_first_delta",
      created: 3,
      type: `session.${kind}.delta`,
      data: { ...message, ordinal: 0, delta: "First." },
    })
    snapshot.resolve(
      includesStep
        ? [
            {
              id: assistantMessageID,
              type: "assistant",
              agent,
              model,
              time: { created: 1 },
              content: [],
            },
          ]
        : [],
    )
    await syncing

    const events: OpenCodeEvent[] = [
      { ...durable(4), type: `session.${kind}.ended`, data: { ...message, ordinal: 0, text: "First." } },
      { ...durable(5), type: "session.tool.input.started", data: { ...tool, name: "check" } },
      { ...durable(6), type: "session.tool.called", data: { ...tool, input: {}, executed: false } },
      {
        ...durable(7),
        type: "session.tool.success",
        durable: { ...durable(7).durable, version: 2 },
        data: { ...tool, content: [{ type: "text", text: "Passed." }], executed: false },
      },
      { ...durable(8), type: `session.${kind}.started`, data: { ...message, ordinal: 1 } },
      {
        id: "evt_second_delta",
        created: 9,
        type: `session.${kind}.delta`,
        data: { ...message, ordinal: 1, delta: "Second." },
      },
      { ...durable(10), type: `session.${kind}.ended`, data: { ...message, ordinal: 1, text: "Second." } },
      { ...durable(11), type: "session.step.ended", data: { ...message, finish: "stop", cost: 0, tokens } },
      { ...durable(12), type: "session.execution.succeeded", data: { sessionID } },
    ]
    for (const event of events) setup.emit(event)

    expect(unwrap(setup.data.session.message.get(sessionID, assistantMessageID))).toMatchObject({
      content: [
        { type: kind, text: "First." },
        { type: "tool", id: tool.id, state: { status: "completed" } },
        { type: kind, text: "Second." },
      ],
      time: { completed: 11 },
    })
  } finally {
    snapshot.resolve([])
    setup.dispose()
  }
})

test.each(["tool start", "text start", "step end", "next step start"] as const)(
  "restores finalized parts when a reconnect read overlaps with %s",
  async (duringRead) => {
    const sessionID = "ses_refresh"
    const assistantMessageID = "msg_answer"
    const message = { sessionID, assistantMessageID }
    const agent = "build"
    const model = { providerID: "test", id: "gate" }
    const tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
    const first = { type: "text" as const, text: "Hello" }
    const second = { type: "text" as const, text: "Second." }
    const tool = { ...message, id: "call_check" }
    const completedTool = { type: "tool" as const, id: tool.id, state: { status: "completed" as const } }
    const readStarted = Promise.withResolvers<void>()
    const snapshot = Promise.withResolvers<SessionMessageAssistant[]>()
    let reads = 0
    const setup = transcriptFixture(() => {
      if (++reads === 1) return []
      readStarted.resolve()
      return snapshot.promise
    })
    const durable = (seq: number) => ({
      id: `evt_${seq}`,
      created: seq,
      durable: { aggregateID: sessionID, seq, version: 1 as const },
    })
    const start: OpenCodeEvent = {
      ...durable(1),
      type: "session.step.started",
      data: { ...message, agent, model, started: 1 },
    }
    const end: OpenCodeEvent = {
      ...durable(6),
      type: "session.step.ended",
      data: { ...message, finish: "stop", cost: 0, tokens },
    }

    try {
      await setup.data.session.message.sync(sessionID)
      setup.emit(start)
      setup.emit({ ...durable(2), type: "session.text.started", data: { ...message, ordinal: 0 } })
      setup.emit({
        id: "evt_delta",
        created: 3,
        type: "session.text.delta",
        data: { ...message, ordinal: 0, delta: "Hel" },
      })

      setup.data.session.message.invalidate(sessionID)
      const syncing = setup.data.session.message.sync(sessionID)
      await readStarted.promise
      if (duringRead === "tool start")
        setup.emit({ ...durable(4), type: "session.tool.input.started", data: { ...tool, name: "check" } })
      if (duringRead === "text start")
        setup.emit({ ...durable(4), type: "session.text.started", data: { ...message, ordinal: 1 } })
      if (duringRead === "step end") setup.emit(end)
      if (duringRead === "next step start")
        setup.emit({
          ...durable(6),
          type: "session.step.started",
          data: { sessionID, assistantMessageID: "msg_next", agent, model, started: 6 },
        })

      const content: SessionMessageAssistant["content"] = [first]
      if (duringRead === "step end" || duringRead === "next step start")
        content.push(
          {
            ...completedTool,
            name: "check",
            time: { created: 2, ran: 3, completed: 4 },
            state: { status: "completed", input: {}, content: [{ type: "text", text: "Passed." }] },
          },
          second,
        )
      snapshot.resolve([
        {
          id: assistantMessageID,
          type: "assistant",
          agent,
          model,
          time: { created: 1, firstToken: 2 },
          metadata: { instructionSources: ["project"] },
          content,
        },
      ])
      await syncing

      if (duringRead === "tool start") {
        setup.emit({ ...durable(5), type: "session.tool.called", data: { ...tool, input: {}, executed: false } })
        setup.emit({
          ...durable(7),
          type: "session.tool.success",
          durable: { ...durable(7).durable, version: 2 },
          data: { ...tool, content: [{ type: "text", text: "Passed." }], executed: false },
        })
      }
      if (duringRead === "text start")
        setup.emit({ ...durable(7), type: "session.text.ended", data: { ...message, ordinal: 1, text: second.text } })

      if (duringRead === "step end" || duringRead === "next step start") {
        expect(unwrap(setup.data.session.message.get(sessionID, assistantMessageID))).toMatchObject({
          time: { firstToken: 2, completed: 6 },
          metadata: { instructionSources: ["project"] },
          content: [first, completedTool, second],
        })
      } else {
        expect(unwrap(setup.data.session.message.get(sessionID, assistantMessageID))).toMatchObject({
          content: [first, duringRead === "tool start" ? completedTool : second],
        })
      }
      if (duringRead === "next step start")
        expect(unwrap(setup.data.session.message.get(sessionID, "msg_next"))).toMatchObject({
          type: "assistant",
          time: { created: 6 },
        })
      expect(reads).toBe(2)
    } finally {
      snapshot.resolve([])
      setup.dispose()
    }
  },
)

test.each(["open", "finalized"] as const)("reconciles delayed deltas with a recovered %s fragment", async (phase) => {
  const sessionID = "ses_refresh"
  const assistantMessageID = "msg_answer"
  const message = { sessionID, assistantMessageID }
  const content = [
    { type: "text" as const, text: "First." },
    { type: "text" as const, text: phase === "open" ? "" : "Second." },
  ]
  const recovering = Promise.withResolvers<void>()
  const snapshot = Promise.withResolvers<typeof content>()
  let fetched = 0
  const setup = transcriptFixture(async () => {
    if (++fetched > 1) recovering.resolve()
    return [
      {
        id: assistantMessageID,
        type: "assistant",
        agent: "build",
        model: { providerID: "test", id: "gate" },
        time: { created: 1 },
        content: fetched === 1 ? [] : await snapshot.promise,
      },
    ]
  })

  try {
    await setup.data.session.message.sync(sessionID)
    setup.emit({
      id: "evt_second_start",
      created: 4,
      type: "session.text.started",
      durable: { aggregateID: sessionID, seq: 4, version: 1 },
      data: { ...message, ordinal: 1 },
    })
    expect(unwrap(setup.data.session.message.get(sessionID, assistantMessageID))).toMatchObject({ content: [] })
    await recovering.promise
    for (const [i, delta] of ["Sec", "ond"].entries())
      setup.emit({
        id: `evt_delta_${i}`,
        created: 5 + i,
        type: "session.text.delta",
        data: { ...message, ordinal: 1, delta },
      })
    snapshot.resolve(content)
    await wait(() => {
      const answer = setup.data.session.message.get(sessionID, assistantMessageID)
      return answer?.type === "assistant" && answer.content.length === 2
    })
    setup.emit({
      id: "evt_period",
      created: 7,
      type: "session.text.delta",
      data: { ...message, ordinal: 1, delta: "." },
    })
    expect(unwrap(setup.data.session.message.get(sessionID, assistantMessageID))).toMatchObject({
      content: [
        { type: "text", text: "First." },
        { type: "text", text: "Second." },
      ],
    })
    expect(fetched).toBe(2)
  } finally {
    snapshot.resolve([])
    setup.dispose()
  }
})

test("keeps deltas across a stale transcript read until the missing fragment appears", async () => {
  const sessionID = "ses_refresh"
  const assistantMessageID = "msg_answer"
  let content: SessionMessageAssistant["content"] = []
  const setup = transcriptFixture(() => [
    {
      id: assistantMessageID,
      type: "assistant",
      agent: "build",
      model: { providerID: "test", id: "gate" },
      time: { created: 1 },
      content,
    },
  ])
  const transcript = setup.data.session.message
  const textDelta = (delta: string, created: number) =>
    setup.emit({
      id: `evt_delta_${created}`,
      created,
      type: "session.text.delta",
      data: { sessionID, assistantMessageID, ordinal: 0, delta },
    })
  const answer = () => {
    const message = transcript.get(sessionID, assistantMessageID)
    if (message?.type === "assistant") return unwrap(message.content)
  }

  try {
    await transcript.sync(sessionID)
    textDelta("Hel", 2)
    transcript.invalidate(sessionID)
    await transcript.sync(sessionID)
    expect(answer()).toEqual([])

    textDelta("lo", 3)
    content = [{ type: "text", text: "" }]
    transcript.invalidate(sessionID)
    await transcript.sync(sessionID)
    expect(answer()).toEqual([{ type: "text", text: "Hello" }])

    textDelta("!", 4)
    expect(answer()).toEqual([{ type: "text", text: "Hello!" }])
  } finally {
    setup.dispose()
  }
})

test.each([
  ["ended", "open snapshot"],
  ["failed", "open snapshot"],
  ["ended", "failed read"],
] as const)("reconciles an ordinal gap after the step has %s (%s)", async (status, outcome) => {
  const sessionID = "ses_refresh"
  const assistantMessageID = "msg_answer"
  const message = { sessionID, assistantMessageID }
  const first = { type: "text" as const, text: "First." }
  const opened: SessionMessageAssistant = {
    id: assistantMessageID,
    type: "assistant",
    agent: "build",
    model: { providerID: "test", id: "gate" },
    time: { created: 1 },
    content: [first],
  }
  const recovering = Promise.withResolvers<void>()
  const snapshot = Promise.withResolvers<SessionMessageAssistant[]>()
  const reportedError = Promise.withResolvers<unknown>()
  let read: () => SessionMessageAssistant[] | Promise<SessionMessageAssistant[]> = () => [opened]
  const setup = transcriptFixture(() => read(), reportedError.resolve)
  const transcript = setup.data.session.message
  const answer = () => unwrap(transcript.get(sessionID, assistantMessageID))
  const terminal = { id: "evt_step_closed", created: 6, durable: { aggregateID: sessionID, seq: 5, version: 1 } }
  const tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }

  try {
    await transcript.sync(sessionID)
    read = () => {
      recovering.resolve()
      return snapshot.promise
    }
    // The durable start for ordinal 1 was missed. Its live delta triggers the reread.
    setup.emit({
      id: "evt_second_delta",
      created: 4,
      type: "session.text.delta",
      data: { ...message, ordinal: 1, delta: "Second." },
    })
    await recovering.promise
    const refresh = transcript.sync(sessionID)
    setup.emit(
      status === "ended"
        ? { ...terminal, type: "session.step.ended", data: { ...message, finish: "stop", cost: 0, tokens } }
        : {
            ...terminal,
            type: "session.step.failed",
            data: { ...message, error: { type: "provider.rate-limit", message: "Rate limit." } },
          },
    )
    expect(answer()).toMatchObject({ time: { completed: 6 }, content: [first] })

    const openSnapshot: SessionMessageAssistant = { ...opened, content: [first, { type: "text", text: "" }] }
    if (outcome === "failed read") {
      snapshot.reject(new Error("Transcript read failed"))
      await expect(refresh).rejects.toThrow("Transcript read failed")
      expect(await reportedError.promise).toBeInstanceOf(Error)
      expect(answer()).toMatchObject({ time: { completed: 6 }, finish: "stop", content: [first] })

      read = () => [openSnapshot]
      transcript.invalidate(sessionID)
      await transcript.sync(sessionID)
    } else {
      snapshot.resolve([openSnapshot])
      await refresh
    }

    expect(answer()).toMatchObject({
      time: { completed: 6 },
      finish: status === "ended" ? "stop" : "error",
      content: [first, { type: "text", text: outcome === "failed read" ? "" : "Second." }],
    })

    read = () => [
      {
        ...opened,
        time: { created: 1, completed: 6 },
        finish: status === "ended" ? "stop" : "error",
        content: [first, { type: "text", text: "Second, in full." }],
      },
    ]
    transcript.invalidate(sessionID)
    await transcript.sync(sessionID)
    expect(answer()).toMatchObject({
      time: { completed: 6 },
      content: [first, { type: "text", text: "Second, in full." }],
    })
  } finally {
    snapshot.resolve([])
    setup.dispose()
  }
})

test("ignores late deltas for a text fragment already finalized in the snapshot", async () => {
  const sessionID = "ses_refresh"
  const assistantMessageID = "msg_answer"
  const message = { sessionID, assistantMessageID }
  const content = [
    { type: "reasoning" as const, text: "Think.", time: { created: 2, completed: 3 } },
    { type: "text" as const, text: "Hello world" },
  ]
  const setup = transcriptFixture(() => [
    {
      id: assistantMessageID,
      type: "assistant",
      agent: "build",
      model: { providerID: "test", id: "gate" },
      time: { created: 1 },
      content,
    },
  ])

  try {
    await setup.data.session.message.sync(sessionID)
    setup.emit({
      id: "evt_text_start",
      created: 4,
      type: "session.text.started",
      durable: { aggregateID: sessionID, seq: 4, version: 1 },
      data: { ...message, ordinal: 0 },
    })
    for (const [index, delta] of ["Hello ", "world"].entries()) {
      setup.emit({
        id: `evt_delta_${index}`,
        created: 5 + index,
        type: "session.text.delta",
        data: { ...message, ordinal: 0, delta },
      })
      expect(unwrap(setup.data.session.message.get(sessionID, assistantMessageID))).toMatchObject({ content })
    }
    setup.emit({
      id: "evt_text_end",
      created: 7,
      type: "session.text.ended",
      durable: { aggregateID: sessionID, seq: 7, version: 1 },
      data: { ...message, ordinal: 0, text: "Hello world" },
    })
    expect(unwrap(setup.data.session.message.get(sessionID, assistantMessageID))).toMatchObject({ content })
  } finally {
    setup.dispose()
  }
})

test.each(["completed", "in-progress"] as const)(
  "ignores a retry notification for a %s newer attempt",
  async (phase) => {
    const sessionID = "ses_refresh"
    const assistantMessageID = "msg_answer"
    const message = { sessionID, assistantMessageID }
    const model = { providerID: "test", id: "gate" }
    const agent = "build"
    const text = { type: "text" as const, text: "Done." }
    const tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
    const setup = transcriptFixture(() => [
      {
        id: assistantMessageID,
        type: "assistant",
        model,
        agent,
        time: { created: 80, completed: phase === "completed" ? 90 : undefined },
        content: phase === "completed" ? [text] : [],
      },
    ])
    const durable = (seq: number, created: number) => ({
      id: `evt_${seq}`,
      created,
      durable: { aggregateID: sessionID, seq, version: 1 as const },
    })

    try {
      await setup.data.session.message.sync(sessionID)
      setup.emit({
        ...durable(1, 60),
        type: "session.retry.scheduled",
        data: { ...message, attempt: 1, at: 80, error: { type: "provider.rate-limit", message: "Rate limit." } },
      })
      const current = setup.data.session.message.get(sessionID, assistantMessageID)
      expect(current?.type === "assistant" ? current.retry : "missing answer").toBeUndefined()
      const events: OpenCodeEvent[] = [
        { ...durable(2, 80), type: "session.step.started", data: { ...message, agent, model, started: 80 } },
        { ...durable(3, 83), type: "session.text.started", data: { ...message, ordinal: 0 } },
        { ...durable(4, 87), type: "session.text.ended", data: { ...message, ordinal: 0, text: text.text } },
        { ...durable(5, 90), type: "session.step.ended", data: { ...message, finish: "stop", cost: 0, tokens } },
        { ...durable(6, 91), type: "session.execution.succeeded", data: { sessionID } },
      ]
      for (const event of events) setup.emit(event)

      expect(unwrap(setup.data.session.message.get(sessionID, assistantMessageID))).toMatchObject({
        time: { completed: 90 },
        content: [text],
      })
    } finally {
      setup.dispose()
    }
  },
)

test("uses the configured initial window and retains normal cursor page sizes", async () => {
  const requests: { limit: string | null; cursor: string | null }[] = []
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async (input, init) => {
      const url = new URL((input instanceof Request ? input : new Request(input, init)).url)
      const cursor = url.searchParams.get("cursor")
      requests.push({ limit: url.searchParams.get("limit"), cursor })
      return Response.json({
        data: [{ id: cursor ? "msg_1" : "msg_2", type: "user", text: "History", time: { created: cursor ? 1 : 2 } }],
        cursor: cursor ? {} : { next: "older" },
      })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      initialMessageLimit: () => 40,
      event: { on: () => () => {}, listen: () => () => {} },
    }),
    dispose,
  }))
  try {
    await setup.data.session.message.sync("ses_refresh")
    await setup.data.session.message.sync("ses_refresh")
    expect(requests).toEqual([{ limit: "40", cursor: null }])
    await setup.data.session.message.loadMore("ses_refresh")
    expect(requests).toEqual([
      { limit: "40", cursor: null },
      { limit: "20", cursor: "older" },
    ])
    expect(setup.data.session.message.list("ses_refresh").map((message) => message.id)).toEqual(["msg_1", "msg_2"])
  } finally {
    setup.dispose()
  }
})

test("counts every subagent page in a root session's cost", async () => {
  const child = (index: number): SessionInfo => ({
    ...session(0),
    id: `ses_child_${index}`,
    parentID: "ses_root",
    cost: 1,
  })
  const requests: string[] = []
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async (input, init) => {
      const url = new URL((input instanceof Request ? input : new Request(input, init)).url)
      requests.push(`${url.pathname}?${url.searchParams}`)

      if (url.pathname === "/api/session/ses_root")
        return Response.json({ data: { ...session(0), id: "ses_root", cost: 0.5 } })

      if (url.searchParams.get("cursor") === "page_2")
        return Response.json({
          data: Array.from({ length: 50 }, (_, index) => child(200 + index)),
          cursor: { next: "page_3" },
        })

      return Response.json({
        data: Array.from({ length: 200 }, (_, index) => child(index)),
        cursor: { next: "page_2" },
      })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({ api: () => api, directory: "/project", event: { on: () => () => {}, listen: () => () => {} } }),
    dispose,
  }))

  try {
    await setup.data.session.sync("ses_root", { children: true })
    expect(setup.data.session.family("ses_root")).toHaveLength(251)
    expect(setup.data.session.cost("ses_root")).toBe(250.5)
    expect(requests.toSorted()).toEqual([
      "/api/session/ses_root?",
      "/api/session?limit=200&cursor=page_2",
      "/api/session?limit=200&order=desc&parentID=ses_root",
    ])
  } finally {
    setup.dispose()
  }
})

test("keeps the previous model in a live variant notice until the projected message arrives", async () => {
  const projected = Promise.withResolvers<void>()
  const previous = { providerID: "provider", id: "model", variant: "high" }
  const model = { providerID: "provider", id: "model" }
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const pathname = new URL(request.url).pathname
      if (pathname === "/api/session/ses_refresh/message") return Response.json({ data: [], cursor: {} })
      if (pathname === "/api/session/ses_refresh/message/msg_variant") {
        await projected.promise
        return Response.json({
          data: {
            id: "msg_variant",
            type: "model-switched",
            model,
            previous,
            metadata: { refetched: true },
            time: { created: 2 },
          },
        })
      }
      throw new Error(`Unexpected request: ${request.url}`)
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
    }),
    dispose,
  }))

  try {
    await setup.data.session.message.sync("ses_refresh")
    const event: OpenCodeEvent = {
      id: "evt_variant",
      created: 2,
      type: "session.model.selected",
      durable: { aggregateID: "ses_refresh", seq: 1, version: 1 },
      data: { sessionID: "ses_refresh", model, previous },
    }
    listeners.forEach((listener) => listener({ name: event.type, details: event }))
    expect(unwrap(setup.data.session.message.get("ses_refresh", "msg_variant"))).toMatchObject({
      type: "model-switched",
      model,
      previous,
    })
    projected.resolve()
    await wait(() => setup.data.session.message.get("ses_refresh", "msg_variant")?.metadata?.refetched === true)
  } finally {
    projected.resolve()
    setup.dispose()
  }
})

test("reconciles a stale running tool when execution settles", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  let completed = false
  let requests = 0
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async () => {
      requests++
      return Response.json({
        data: [
          {
            id: "msg_assistant",
            type: "assistant",
            agent: "build",
            model: { providerID: "provider", id: "model" },
            time: { created: 1, ...(completed ? { completed: 2 } : {}) },
            content: [
              {
                type: "tool",
                id: "call_execute",
                name: "execute",
                time: { created: 1, ran: 1, ...(completed ? { completed: 2 } : {}) },
                state: completed
                  ? { status: "completed", input: {}, metadata: {}, content: [] }
                  : { status: "running", input: {}, metadata: {} },
              },
            ],
          },
        ],
        cursor: {},
      })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
      connection: { status: () => "connected" },
    }),
    dispose,
  }))
  try {
    await setup.data.session.message.sync("ses_refresh")
    completed = true
    const interrupted: OpenCodeEvent = {
      id: "evt_interrupted",
      created: 3,
      type: "session.execution.interrupted",
      durable: { aggregateID: "ses_refresh", seq: 1, version: 1 },
      data: { sessionID: "ses_refresh", reason: "user" },
    }
    listeners.forEach((listener) => listener({ name: interrupted.type, details: interrupted }))

    await wait(
      () =>
        setup.data.session.message.get("ses_refresh", "msg_assistant")?.content[0]?.type === "tool" &&
        setup.data.session.message.get("ses_refresh", "msg_assistant")?.content[0]?.state.status === "completed",
    )
    expect(requests).toBe(2)
    expect(unwrap(setup.data.session.message.get("ses_refresh", "msg_assistant")?.content[0])).toMatchObject({
      state: { status: "completed" },
    })
  } finally {
    setup.dispose()
  }
})

test("omits inline tool-result file payloads from read and live tool results when asked", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const screenshot = `data:image/png;base64,${"A".repeat(4096)}`
  const tool = (id: string, state: object) => ({
    type: "tool",
    id,
    name: "execute",
    time: { created: 1, ran: 1 },
    state,
  })
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async () =>
      Response.json({
        data: [
          {
            id: "msg_assistant",
            type: "assistant",
            agent: "build",
            model: { providerID: "provider", id: "model" },
            time: { created: 1 },
            content: [
              tool("call_read", {
                status: "completed",
                input: {},
                content: [
                  { type: "text", text: "Took a screenshot" },
                  { type: "file", uri: screenshot, mime: "image/png", name: "page.png" },
                  { type: "file", uri: "file:///project/notes.md", mime: "text/markdown" },
                ],
              }),
              tool("call_live", { status: "running", input: {}, metadata: {} }),
            ],
          },
        ],
        cursor: {},
      }),
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      omitToolFileData: true,
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
    }),
    dispose,
  }))
  try {
    await setup.data.session.message.sync("ses_refresh")
    const success: OpenCodeEvent = {
      id: "evt_success",
      created: 2,
      type: "session.tool.success",
      durable: { aggregateID: "ses_refresh", seq: 1, version: 2 },
      data: {
        sessionID: "ses_refresh",
        assistantMessageID: "msg_assistant",
        id: "call_live",
        executed: true,
        content: [{ type: "file", uri: screenshot, mime: "image/png" }],
      },
    }
    listeners.forEach((listener) => listener({ name: success.type, details: success }))

    expect(unwrap(setup.data.session.message.get("ses_refresh", "msg_assistant"))).toMatchObject({
      content: [
        {
          state: {
            content: [
              { type: "text", text: "Took a screenshot" },
              { type: "file", uri: "data:image/png;base64,", mime: "image/png", name: "page.png" },
              { type: "file", uri: "file:///project/notes.md", mime: "text/markdown" },
            ],
          },
        },
        {
          state: { status: "completed", content: [{ type: "file", uri: "data:image/png;base64,", mime: "image/png" }] },
        },
      ],
    })
  } finally {
    setup.dispose()
  }
})

test("reads a function omitToolFileData for each live tool result", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const screenshot = `data:image/png;base64,${"A".repeat(4096)}`
  const running = (id: string) => ({
    type: "tool",
    id,
    name: "execute",
    time: { created: 1, ran: 1 },
    state: { status: "running", input: {}, metadata: {} },
  })
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async () =>
      Response.json({
        data: [
          {
            id: "msg_assistant",
            type: "assistant",
            agent: "build",
            model: { providerID: "provider", id: "model" },
            time: { created: 1 },
            content: [running("call_off"), running("call_on")],
          },
        ],
        cursor: {},
      }),
  })
  const [omit, setOmit] = createSignal(true)
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      omitToolFileData: omit,
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
    }),
    dispose,
  }))
  const succeed = (id: string, seq: number) => {
    const event: OpenCodeEvent = {
      id: `evt_${id}`,
      created: 2,
      type: "session.tool.success",
      durable: { aggregateID: "ses_toggle", seq, version: 2 },
      data: {
        sessionID: "ses_toggle",
        assistantMessageID: "msg_assistant",
        id,
        executed: true,
        content: [{ type: "file", uri: screenshot, mime: "image/png" }],
      },
    }
    listeners.forEach((listener) => listener({ name: event.type, details: event }))
  }
  try {
    await setup.data.session.message.sync("ses_toggle")
    succeed("call_off", 1)
    setOmit(false)
    succeed("call_on", 2)

    expect(unwrap(setup.data.session.message.get("ses_toggle", "msg_assistant"))).toMatchObject({
      content: [
        { state: { content: [{ type: "file", uri: "data:image/png;base64,", mime: "image/png" }] } },
        { state: { content: [{ type: "file", uri: screenshot, mime: "image/png" }] } },
      ],
    })
  } finally {
    setup.dispose()
  }
})

test("restores dropped tool files from the server once they are shown again", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const screenshot = `data:image/png;base64,${"A".repeat(4096)}`
  const assistant = (state: object) => ({
    id: "msg_assistant",
    type: "assistant",
    agent: "build",
    model: { providerID: "provider", id: "model" },
    time: { created: 1 },
    content: [{ type: "tool", id: "call_shot", name: "execute", time: { created: 1, ran: 1 }, state }],
  })
  const requests: string[] = []
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      requests.push(url.pathname)
      if (url.pathname.endsWith("/message/msg_assistant"))
        return Response.json({
          data: assistant({
            status: "completed",
            input: {},
            content: [{ type: "file", uri: screenshot, mime: "image/png" }],
          }),
        })
      return Response.json({ data: [assistant({ status: "running", input: {}, metadata: {} })], cursor: {} })
    },
  })
  const [omit, setOmit] = createSignal(true)
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      omitToolFileData: omit,
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
    }),
    dispose,
  }))
  try {
    await setup.data.session.message.sync("ses_restore")
    const success: OpenCodeEvent = {
      id: "evt_shot",
      created: 2,
      type: "session.tool.success",
      durable: { aggregateID: "ses_restore", seq: 1, version: 2 },
      data: {
        sessionID: "ses_restore",
        assistantMessageID: "msg_assistant",
        id: "call_shot",
        executed: true,
        content: [{ type: "file", uri: screenshot, mime: "image/png" }],
      },
    }
    listeners.forEach((listener) => listener({ name: success.type, details: success }))
    expect(unwrap(setup.data.session.message.get("ses_restore", "msg_assistant"))).toMatchObject({
      content: [{ state: { content: [{ uri: "data:image/png;base64," }] } }],
    })

    setOmit(false)
    await setup.data.session.message.restoreFiles()

    expect(requests.filter((path) => path.endsWith("/message/msg_assistant"))).toHaveLength(1)
    expect(unwrap(setup.data.session.message.get("ses_restore", "msg_assistant"))).toMatchObject({
      content: [{ state: { content: [{ type: "file", uri: screenshot, mime: "image/png" }] } }],
    })
    // Nothing is left to restore, so a second call reads nothing.
    await setup.data.session.message.restoreFiles()
    expect(requests.filter((path) => path.endsWith("/message/msg_assistant"))).toHaveLength(1)
  } finally {
    setup.dispose()
  }
})

test("restoring dropped tool files keeps live progress made while the server read was in flight", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const screenshot = `data:image/png;base64,${"A".repeat(4096)}`
  const tool = (id: string, state: object) => ({
    type: "tool",
    id,
    name: "execute",
    time: { created: 1, ran: 1 },
    state,
  })
  const running = { status: "running", input: {}, metadata: {} }
  const assistant = (content: object[]) => ({
    id: "msg_assistant",
    type: "assistant",
    agent: "build",
    model: { providerID: "provider", id: "model" },
    time: { created: 1 },
    content,
  })
  const read = Promise.withResolvers<Response>()
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.pathname.endsWith("/message/msg_assistant")) return read.promise
      return Response.json({ data: [assistant([tool("call_shot", running), tool("call_work", running)])], cursor: {} })
    },
  })
  const [omit, setOmit] = createSignal(true)
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      omitToolFileData: omit,
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
    }),
    dispose,
  }))
  const succeed = (
    id: string,
    seq: number,
    content: Extract<OpenCodeEvent, { type: "session.tool.success" }>["data"]["content"],
  ) => {
    const event: OpenCodeEvent = {
      id: `evt_${id}`,
      created: 2,
      type: "session.tool.success",
      durable: { aggregateID: "ses_inflight", seq, version: 2 },
      data: { sessionID: "ses_inflight", assistantMessageID: "msg_assistant", id, executed: true, content },
    }
    listeners.forEach((listener) => listener({ name: event.type, details: event }))
  }
  try {
    await setup.data.session.message.sync("ses_inflight")
    succeed("call_shot", 1, [{ type: "file", uri: screenshot, mime: "image/png" }])
    setOmit(false)
    const restoring = setup.data.session.message.restoreFiles()
    // The second tool finishes while the read is in flight; the server's snapshot predates it.
    succeed("call_work", 2, [{ type: "text", text: "done" }])
    read.resolve(
      Response.json({
        data: assistant([
          tool("call_shot", {
            status: "completed",
            input: {},
            content: [{ type: "file", uri: screenshot, mime: "image/png" }],
          }),
          tool("call_work", running),
        ]),
      }),
    )
    await restoring

    expect(unwrap(setup.data.session.message.get("ses_inflight", "msg_assistant"))).toMatchObject({
      content: [
        { id: "call_shot", state: { status: "completed", content: [{ type: "file", uri: screenshot }] } },
        { id: "call_work", state: { status: "completed", content: [{ type: "text", text: "done" }] } },
      ],
    })
  } finally {
    setup.dispose()
  }
})

test("refreshes a loaded session's execution start when it starts running", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      if (!request.url.endsWith("/api/session/ses_refresh")) throw new Error(`Unexpected request: ${request.url}`)
      return Response.json({ data: { ...session(2), time: { ...session(2).time, busy: 3 } } })
    },
  })
  const event: CreateDataInput["event"] = {
    on:
      <Type extends OpenCodeEvent["type"]>(
        _type: Type,
        _handler: (event: Extract<OpenCodeEvent, { type: Type }>) => void,
      ) =>
      () => {},
    listen(handler) {
      listeners.add(handler)
      return () => listeners.delete(handler)
    },
  }
  const setup = createRoot((dispose) => ({
    data: createData({ api: () => api, directory: "/project", event, connection: { status: () => "connected" } }),
    dispose,
  }))

  try {
    setup.data.session.remember(session(2))
    const started: OpenCodeEvent = {
      id: "evt_started",
      created: 3,
      type: "session.execution.started",
      durable: { aggregateID: "ses_refresh", seq: 1, version: 1 },
      data: { sessionID: "ses_refresh" },
    }
    listeners.forEach((listener) => listener({ name: started.type, details: started }))
    expect(setup.data.session.status("ses_refresh")).toBe("running")
    await wait(() => setup.data.session.get("ses_refresh")?.time.busy === 3)
  } finally {
    setup.dispose()
  }
})

test("revalidates after an event overtakes an active session read", async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  let requests = 0
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      if (!request.url.endsWith("/api/session/ses_refresh")) throw new Error(`Unexpected request: ${request.url}`)
      requests++
      if (requests === 1) {
        await gate
        return Response.json({ data: session(1) })
      }
      return Response.json({ data: session(2) })
    },
  })
  const event: CreateDataInput["event"] = {
    on:
      <Type extends OpenCodeEvent["type"]>(
        _type: Type,
        _handler: (event: Extract<OpenCodeEvent, { type: Type }>) => void,
      ) =>
      () => {},
    listen(handler) {
      listeners.add(handler)
      return () => listeners.delete(handler)
    },
  }
  const setup = createRoot((dispose) => ({
    data: createData({ api: () => api, directory: "/project", event, connection: { status: () => "connected" } }),
    dispose,
  }))

  try {
    setup.data.session.remember(session(1))
    setup.data.session.invalidate("ses_refresh")
    const initial = setup.data.session.sync("ses_refresh")
    await wait(() => requests === 1)

    const viewed: OpenCodeEvent = {
      id: "evt_viewed",
      created: 2,
      type: "session.viewed",
      durable: { aggregateID: "ses_refresh", seq: 1, version: 1 },
      data: { sessionID: "ses_refresh", idle: 2 },
    }
    listeners.forEach((listener) => listener({ name: viewed.type, details: viewed }))
    await Bun.sleep(20)
    release()
    await initial

    await wait(() => requests === 2 && setup.data.session.get("ses_refresh")?.time.viewed === 2)
  } finally {
    setup.dispose()
  }
})

test("preserves a live session rename across concurrent session and family reads", async () => {
  const family = Promise.withResolvers<void>()
  const renamed = Promise.withResolvers<void>()
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  let requests = 0
  const stale = { ...session(0), title: undefined }
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      if (!request.url.endsWith(`/api/session/${stale.id}`)) return Response.json({ data: [], cursor: {} })
      requests++
      await (requests === 1 ? family.promise : renamed.promise)
      return Response.json({ data: stale })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
    }),
    dispose,
  }))

  try {
    const initial = setup.data.session.sync(stale.id, { children: true })
    await wait(() => requests === 1)
    const event: OpenCodeEvent = {
      id: "evt_renamed",
      created: 1,
      type: "session.renamed",
      durable: { aggregateID: stale.id, seq: 1, version: 1 },
      data: { sessionID: stale.id, title: "Generated title" },
    }
    listeners.forEach((listener) => listener({ name: event.type, details: event }))
    await wait(() => requests === 2)
    renamed.resolve()
    await wait(() => setup.data.session.get(stale.id) !== undefined)
    family.resolve()
    await initial
    await Bun.sleep(0)

    expect(setup.data.session.get(stale.id)?.title).toBe("Generated title")
  } finally {
    family.resolve()
    renamed.resolve()
    setup.dispose()
  }
})

test("updates authoritative cached project metadata from live events", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const original: Project = {
    id: "project_renamed",
    canonical: "/projects/original",
    name: "Original custom name",
    time: { created: 1, updated: 1 },
    sandboxes: [],
  }
  const unrelated: Project = {
    id: "project_unrelated",
    canonical: "/projects/unrelated",
    name: "Unrelated project",
    time: { created: 1, updated: 1 },
    sandboxes: [],
  }
  let requests = 0
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      if (!request.url.endsWith("/api/experimental/project")) throw new Error(`Unexpected request: ${request.url}`)
      requests++
      return Response.json([original, unrelated])
    },
  })
  const event: CreateDataInput["event"] = {
    on: () => () => {},
    listen(handler) {
      listeners.add(handler)
      return () => listeners.delete(handler)
    },
  }
  const setup = createRoot((dispose) => ({
    data: createData({ api: () => api, directory: "/projects/original", event }),
    dispose,
  }))

  try {
    await setup.data.project.sync({ includeHidden: true })
    expect(setup.data.project.get(original.id)).toEqual(original)

    const updated: OpenCodeEvent = {
      id: "evt_project_renamed",
      created: 2,
      type: "project.updated",
      data: {
        ...original,
        canonical: "/projects/renamed",
        name: "Updated custom name",
        experimental: { hidden: true },
        time: { ...original.time, updated: 2 },
      },
    }
    listeners.forEach((listener) => listener({ name: updated.type, details: updated }))

    expect(setup.data.project.get(original.id)?.canonical).toBe("/projects/renamed")
    expect(setup.data.project.get(original.id)?.name).toBe("Updated custom name")
    expect(setup.data.project.list().map((project) => project.id)).toEqual([unrelated.id])
    expect(setup.data.project.list({ includeHidden: true })).toContainEqual(
      expect.objectContaining({ id: original.id, experimental: { hidden: true } }),
    )
    expect(setup.data.project.get(unrelated.id)).toEqual(unrelated)
    expect(requests).toBe(1)

    const reset: OpenCodeEvent = {
      id: "evt_project_name_reset",
      created: 3,
      type: "project.updated",
      data: {
        id: original.id,
        canonical: "/projects/renamed-again",
        time: { ...original.time, updated: 3 },
        sandboxes: [],
      },
    }
    listeners.forEach((listener) => listener({ name: reset.type, details: reset }))

    expect(setup.data.project.get(original.id)?.canonical).toBe("/projects/renamed-again")
    expect(setup.data.project.get(original.id)?.name).toBeUndefined()
    expect(setup.data.project.get(unrelated.id)).toEqual(unrelated)
    expect(requests).toBe(1)
  } finally {
    setup.dispose()
  }
})

test("adopts cached directory-project sessions when their repository is resolved", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const refreshed: SessionInfo = {
    ...session(0),
    id: "ses_uncached",
    projectID: "repository",
    location: { directory: "/unknown-alias" },
    subpath: "app",
  }
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      if (!request.url.endsWith("/api/session/ses_uncached")) throw new Error(`Unexpected request: ${request.url}`)
      return Response.json({ data: refreshed })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/repo",
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
    }),
    dispose,
  }))

  try {
    const sessions: SessionInfo[] = [
      { ...session(0), id: "ses_root", projectID: "directory-root", location: { directory: "/repo" } },
      { ...session(0), id: "ses_nested", projectID: "directory-nested", location: { directory: "/repo/app" } },
      {
        ...session(0),
        id: "ses_alias",
        projectID: "directory-nested",
        location: { directory: "/repo/alias/../app" },
      },
      { ...session(0), id: "ses_symlink", projectID: "directory-nested", location: { directory: "/shortcut" } },
      { ...refreshed, projectID: "directory-uncached" },
      { ...session(0), id: "ses_global", projectID: "global", location: { directory: "/repo/legacy" } },
      { ...session(0), id: "ses_escaped", projectID: "global", location: { directory: "/repo/../other" } },
      { ...session(0), id: "ses_other", projectID: "other-repository", location: { directory: "/repo/vendor" } },
      { ...session(0), id: "ses_sibling", projectID: "global", location: { directory: "/repo-other" } },
      {
        ...session(0),
        id: "ses_remote",
        projectID: "directory-root",
        location: { directory: "/repo" },
      },
    ]
    sessions.forEach((item) => setup.data.session.remember(item))
    for (const project of [
      { id: "directory-root", canonical: "/repo" },
      { id: "directory-nested", canonical: "/repo/app" },
    ]) {
      const updated: OpenCodeEvent = {
        id: `evt_${project.id}`,
        created: 0,
        type: "project.updated",
        data: { ...project, time: { created: 0, updated: 0 }, sandboxes: [] },
      }
      listeners.forEach((listener) => listener({ name: updated.type, details: updated }))
    }

    const resolved: OpenCodeEvent = {
      id: "evt_repository_resolved",
      created: 1,
      type: "worktree.resolved",
      durable: { aggregateID: "repository", seq: 0, version: 1 },
      data: {
        projectID: "repository",
        directory: "/repo",
        previous: "global",
        adopted: ["directory-root", "directory-nested", "directory-uncached"],
      },
    }
    listeners.forEach((listener) => listener({ name: resolved.type, details: resolved }))

    expect(setup.data.session.get("ses_root")?.projectID).toBe("repository")
    expect(setup.data.session.get("ses_root")?.subpath).toBeUndefined()
    expect(setup.data.session.get("ses_nested")).toMatchObject({ projectID: "repository", subpath: "app" })
    expect(setup.data.session.get("ses_alias")).toMatchObject({ projectID: "repository", subpath: "app" })
    expect(setup.data.session.get("ses_symlink")).toMatchObject({ projectID: "repository", subpath: "app" })
    expect(setup.data.session.get("ses_global")).toMatchObject({ projectID: "repository", subpath: "legacy" })
    expect(setup.data.session.get("ses_escaped")?.projectID).toBe("global")
    expect(setup.data.session.get("ses_other")?.projectID).toBe("other-repository")
    expect(setup.data.session.get("ses_sibling")?.projectID).toBe("global")
    expect(setup.data.session.get("ses_remote")?.projectID).toBe("repository")
    await wait(() => setup.data.session.get("ses_uncached")?.projectID === "repository")
    expect(setup.data.session.get("ses_uncached")?.subpath).toBe("app")
  } finally {
    setup.dispose()
  }
})

test("refreshes global credential events across every loaded location", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const requests: URL[] = []
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const url = new URL(request.url)
      requests.push(url)
      const directory = url.searchParams.get("location[directory]") ?? "/project"
      return Response.json({
        location: {
          directory,
          project: { id: "project", directory, canonical: directory },
        },
        data: [],
      })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
      connection: { status: () => "connected" },
    }),
    dispose,
  }))
  const locations = [{ directory: "/project" }, { directory: "/other" }]

  try {
    await Promise.all(
      locations.flatMap((location) => [
        setup.data.location.integration.sync(location),
        setup.data.location.model.sync(location),
        setup.data.location.provider.sync(location),
        setup.data.location.reference.sync(location),
      ]),
    )
    const references = locations.map((location) => setup.data.location.reference.list(location))
    requests.length = 0

    const updated: OpenCodeEvent = {
      id: "evt_credential.updated",
      created: 1,
      type: "credential.updated",
      data: {},
    }
    listeners.forEach((listener) => listener({ name: updated.type, details: updated }))
    await wait(() => requests.length === 2)
    expect(requests.map((url) => [url.pathname, url.searchParams.get("location[directory]")])).toEqual([
      ["/api/integration", "/project"],
      ["/api/integration", "/other"],
    ])
    requests.length = 0

    for (const credentialID of ["credential", null]) {
      const switched: OpenCodeEvent = {
        id: `evt_credential.switched.${credentialID}`,
        created: 2,
        type: "credential.switched",
        data: { credentialID, integrationID: "integration" },
      }
      listeners.forEach((listener) => listener({ name: switched.type, details: switched }))
      await wait(() => requests.length === 4)
      expect(requests.map((url) => [url.pathname, url.searchParams.get("location[directory]")])).toEqual(
        expect.arrayContaining([
          ["/api/model", "/project"],
          ["/api/provider", "/project"],
          ["/api/model", "/other"],
          ["/api/provider", "/other"],
        ]),
      )
      locations.forEach((location, index) =>
        expect(setup.data.location.reference.list(location)).toBe(references[index]),
      )
      requests.length = 0
    }
  } finally {
    setup.dispose()
  }
})

for (const resource of ["provider", "model"] as const) {
  test(`refreshes ${resource} values only at the location named by ${resource}.updated`, async () => {
    const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
    const requests: URL[] = []
    const current = { name: "Before" }
    const api = OpenCode.make({
      baseUrl: "http://opencode.local",
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init)
        const url = new URL(request.url)
        requests.push(url)
        const directory = url.searchParams.get("location[directory]") ?? "/project"
        if (url.pathname !== "/api/provider" && url.pathname !== "/api/model")
          throw new Error(`Unexpected request: ${request.url}`)
        return Response.json({
          location: { directory, project: { id: directory, directory, canonical: directory } },
          data:
            url.pathname === "/api/provider"
              ? [{ id: "company", name: current.name, activation: "enabled", package: "aisdk:@ai-sdk/openai" }]
              : [modelInfo(current.name)],
        })
      },
    })
    const setup = createRoot((dispose) => ({
      data: createData({
        api: () => api,
        directory: "/project",
        event: {
          on: () => () => {},
          listen(handler) {
            listeners.add(handler)
            return () => listeners.delete(handler)
          },
        },
        connection: { status: () => "connected" },
      }),
      dispose,
    }))
    const project = { directory: "/project" }
    const other = { directory: "/other" }
    const unaffected = resource === "provider" ? "model" : "provider"

    try {
      await Promise.all(
        [project, other].flatMap((location) => [
          setup.data.location.provider.sync(location),
          setup.data.location.model.sync(location),
        ]),
      )
      const untouchedResource = setup.data.location[unaffected].list(project)
      const untouchedLocation = setup.data.location[resource].list(other)
      requests.length = 0
      current.name = "After"
      const event: OpenCodeEvent = {
        id: `evt_${resource}_updated`,
        created: 1,
        type: `${resource}.updated`,
        location: project,
        data: {},
      }
      listeners.forEach((listener) => listener({ name: event.type, details: event }))

      await wait(() => setup.data.location[resource].list(project)?.[0]?.name === "After")
      expect(requests.map((url) => [url.pathname, url.searchParams.get("location[directory]")])).toEqual([
        [`/api/${resource}`, "/project"],
      ])
      expect(setup.data.location[unaffected].list(project)).toBe(untouchedResource)
      expect(setup.data.location[resource].list(other)).toBe(untouchedLocation)
      expect(setup.data.location[unaffected].list(project)?.[0]?.name).toBe("Before")
      expect(setup.data.location[resource].list(other)?.[0]?.name).toBe("Before")
    } finally {
      setup.dispose()
    }
  })
}

test("ignores catalog updates for unloaded locations while refreshing loaded locations", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const requests: Array<[string, string | null]> = []
  const current = { version: "v1" }
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const url = new URL(request.url)
      const directory = url.searchParams.get("location[directory]") ?? "/project"
      requests.push([url.pathname, directory])
      const location = { directory, project: { id: directory, directory, canonical: directory } }
      if (url.pathname === "/api/vcs")
        return Response.json({ location, data: { branch: { current: "main", default: "main" } } })
      if (url.pathname === "/api/provider")
        return Response.json({
          location,
          data: [{ id: "company", name: current.version, activation: "enabled", package: "aisdk:@ai-sdk/openai" }],
        })
      if (url.pathname === "/api/model") return Response.json({ location, data: [modelInfo(current.version)] })
      if (url.pathname === "/api/command")
        return Response.json({
          location,
          data: [{ name: current.version, source: "command", template: "run", hints: [] }],
        })
      if (url.pathname === "/api/agent")
        return Response.json({
          location,
          data: [
            {
              id: current.version,
              name: current.version,
              mode: "primary",
              hidden: false,
              request: { headers: {}, body: {} },
              permissions: [],
            },
          ],
        })
      throw new Error(`Unexpected request: ${request.url}`)
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
      connection: { status: () => "connected" },
    }),
    dispose,
  }))
  const emit = (details: OpenCodeEvent) => listeners.forEach((listener) => listener({ name: details.type, details }))
  const loaded = { directory: "/project" }
  const vcsOnly = { directory: "/vcs-only" }
  const unloaded = { directory: "/unloaded" }

  try {
    await Promise.all([
      setup.data.location.provider.sync(loaded),
      setup.data.location.model.sync(loaded),
      setup.data.location.command.sync(loaded),
      setup.data.location.agent.sync(loaded),
      setup.data.location.vcs.sync(vcsOnly),
    ])
    requests.length = 0
    current.version = "v2"

    for (const location of [vcsOnly, unloaded]) {
      for (const type of ["provider.updated", "model.updated", "command.updated", "agent.updated"] as const) {
        emit({ id: `evt_${type}_${location.directory}`, created: 1, type, location, data: {} })
      }
    }
    await Bun.sleep(20)
    expect(requests).toEqual([])

    for (const type of ["provider.updated", "model.updated", "command.updated", "agent.updated"] as const) {
      emit({ id: `evt_${type}_loaded`, created: 2, type, location: loaded, data: {} })
    }
    await wait(
      () =>
        setup.data.location.provider.list(loaded)?.[0]?.name === "v2" &&
        setup.data.location.model.list(loaded)?.[0]?.name === "v2" &&
        setup.data.location.command.list(loaded)?.[0]?.name === "v2" &&
        setup.data.location.agent.list(loaded)?.[0]?.id === "v2",
    )
    expect(requests).toEqual([
      ["/api/provider", "/project"],
      ["/api/model", "/project"],
      ["/api/command", "/project"],
      ["/api/agent", "/project"],
    ])
  } finally {
    setup.dispose()
  }
})

test("revalidates model discovery when an update overtakes an in-flight model list", async () => {
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  let requests = 0
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      if (new URL(request.url).pathname !== "/api/model") throw new Error(`Unexpected request: ${request.url}`)
      const initial = ++requests === 1
      if (initial) {
        started.resolve()
        await release.promise
      }
      return Response.json({
        location: { directory: "/project" },
        data: [modelInfo(initial ? "Before discovery" : "Discovered model")],
      })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
      connection: { status: () => "connected" },
    }),
    dispose,
  }))

  try {
    const initial = setup.data.location.model.sync()
    await started.promise
    const event: OpenCodeEvent = {
      id: "evt_models_discovered",
      created: 1,
      type: "model.updated",
      location: { directory: "/project" },
      data: {},
    }
    listeners.forEach((listener) => listener({ name: event.type, details: event }))
    release.resolve()
    await initial
    await wait(() => setup.data.location.model.list()?.[0]?.name === "Discovered model")
    expect(requests).toBe(2)
  } finally {
    release.resolve()
    setup.dispose()
  }
})

test("refreshes references for the location an update names", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const requests: URL[] = []
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const url = new URL(request.url)
      requests.push(url)
      const directory = url.searchParams.get("location[directory]") ?? "/project"
      return Response.json({
        location: {
          directory,
          project: { id: "project", directory, canonical: directory },
        },
        data: [],
      })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
      connection: { status: () => "connected" },
    }),
    dispose,
  }))
  const other = { directory: "/other" }

  try {
    await Promise.all([setup.data.location.reference.sync(), setup.data.location.reference.sync(other)])
    requests.length = 0

    const updated: OpenCodeEvent = {
      id: "evt_reference.updated",
      created: 1,
      type: "reference.updated",
      location: other,
      data: {},
    }
    listeners.forEach((listener) => listener({ name: updated.type, details: updated }))
    await wait(() => requests.length === 1)
    expect([requests[0]!.pathname, requests[0]!.searchParams.get("location[directory]")]).toEqual([
      "/api/reference",
      "/other",
    ])
  } finally {
    setup.dispose()
  }
})

test("reloads VCS info when the branch changes", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const location = { directory: "/worktree", project: { id: "project", directory: "/worktree", canonical: "/main" } }
  // A location's first read can land before its VCS provider loads, and so has no branches.
  const responses = [{ branch: {} }, { provider: "git", branch: { current: "feature", default: "dev" } }]
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async () => Response.json({ location, data: responses.shift() }),
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: location.directory,
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
      connection: { status: () => "connected" },
    }),
    dispose,
  }))

  try {
    await setup.data.location.vcs.sync()
    expect(setup.data.location.vcs.info()).toEqual({ branch: {} })

    const updated: OpenCodeEvent = {
      id: "evt_vcs.branch.updated",
      created: 1,
      type: "vcs.branch.updated",
      location: { directory: location.directory },
      data: { branch: "feature" },
    }
    listeners.forEach((listener) => listener({ name: updated.type, details: updated }))
    await wait(() => setup.data.location.vcs.info()?.provider === "git")
    expect(setup.data.location.vcs.info()).toEqual({ provider: "git", branch: { current: "feature", default: "dev" } })
  } finally {
    setup.dispose()
  }
})

test("preserves sibling catalogs through location preload, branch, shell, and websearch updates", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const location = { directory: "/project", project: { id: "project", directory: "/project", canonical: "/project" } }
  const requests: string[] = []
  let branch = "main"
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async (input, init) => {
      const pathname = new URL((input instanceof Request ? input : new Request(input, init)).url).pathname
      requests.push(pathname)
      if (pathname === "/api/session/active") return Response.json({})
      if (pathname === "/api/project") return Response.json([])
      if (pathname === "/api/location") return Response.json(location)
      if (pathname === "/api/vcs")
        return Response.json({ location, data: { branch: { current: branch, default: "main" } } })
      if (pathname === "/api/reference")
        return Response.json({
          location,
          data: [{ name: "docs", path: "/docs", source: { type: "local", path: "/docs" } }],
        })
      if (pathname === "/api/websearch/provider")
        return Response.json({ location, data: [{ id: "search", name: "Search" }] })
      throw new Error(`Unexpected request: ${pathname}`)
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: location.directory,
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
    }),
    dispose,
  }))
  const emit = (details: OpenCodeEvent) => listeners.forEach((listener) => listener({ name: details.type, details }))
  const shell = {
    id: "sh_first",
    status: "running" as const,
    command: "echo hello",
    cwd: location.directory,
    shell: "/bin/sh",
    file: "/shell-output",
    metadata: {},
    time: { started: 1 },
  }

  try {
    // A live event may arrive before any location reads have populated this key.
    emit({ type: "shell.created", location, data: { info: shell } })
    expect(setup.data.shell.get(shell.id)).toMatchObject(shell)
    const first = setup.data.shell.get(shell.id)
    await Promise.all([setup.data.location.reference.sync(), setup.data.location.vcs.sync()])
    const references = setup.data.location.reference.list()
    expect(references?.map((reference) => [reference.name, reference.path])).toEqual([["docs", "/docs"]])
    expect(setup.data.shell.get(shell.id)).toBe(first)

    branch = "feature"
    emit({ type: "vcs.branch.updated", location, data: { branch: "feature" } })
    await wait(() => setup.data.location.vcs.info()?.branch.current === "feature")
    expect(setup.data.location.vcs.info()?.branch).toEqual({ current: "feature", default: "main" })
    expect(setup.data.location.reference.list()).toBe(references)
    emit({ type: "shell.created", location, data: { info: { ...shell, id: "sh_second" } } })
    expect(setup.data.shell.list().map((shell) => shell.id)).toEqual(["sh_first", "sh_second"])
    expect(setup.data.location.reference.list()).toBe(references)
    emit({ type: "shell.deleted", location, data: { id: "sh_second" } })
    expect(setup.data.shell.list().map((shell) => shell.id)).toEqual(["sh_first"])
    expect(setup.data.shell.get(shell.id)).toBe(first)
    expect(setup.data.location.reference.list()).toBe(references)

    await setup.data.location.websearch.refresh()
    expect(setup.data.location.websearch.list()).toEqual([{ id: "search", name: "Search" }])
    expect(setup.data.location.reference.list()).toBe(references)
    emit({ type: "server.connected", data: {} })
    await wait(() => setup.data.location.info() !== undefined)
    expect(setup.data.location.info()).toMatchObject(location)
    expect(setup.data.location.reference.list()).toBe(references)
    expect(setup.data.shell.get(shell.id)).toBe(first)
    expect(setup.data.location.vcs.info()?.branch).toEqual({ current: "feature", default: "main" })
    expect(requests.toSorted()).toEqual([
      "/api/location",
      "/api/project",
      "/api/reference",
      "/api/session/active",
      // The branch update reloads VCS info.
      "/api/vcs",
      "/api/vcs",
      "/api/websearch/provider",
    ])
  } finally {
    setup.dispose()
  }
})

test("reports optimistic sessions as creating until the request settles", async () => {
  const release = Promise.withResolvers<void>()
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      if (!request.url.endsWith("/api/session")) throw new Error(`Unexpected request: ${request.url}`)
      await release.promise
      return Response.json({ data: session(0) })
    },
  })
  const event: CreateDataInput["event"] = {
    on: () => () => {},
    listen: () => () => {},
  }
  const setup = createRoot((dispose) => ({
    data: createData({ api: () => api, directory: "/project", event, connection: { status: () => "connected" } }),
    dispose,
  }))

  try {
    const created = setup.data.session.create({ id: "ses_refresh", location: { directory: "/project" } })
    expect(setup.data.session.creating(created.id)).toBe(true)
    release.resolve()
    await created.request
    expect(setup.data.session.creating(created.id)).toBe(false)
  } finally {
    setup.dispose()
  }
})

test("loads bounded message pages", async () => {
  const requests: URL[] = []
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const url = new URL(request.url)
      requests.push(url)
      return Response.json({ data: [], cursor: requests.length === 1 ? { next: "next" } : {} })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      event: { on: () => () => {}, listen: () => () => {} },
    }),
    dispose,
  }))

  try {
    await setup.data.session.message.sync("ses_refresh")
    await setup.data.session.message.loadMore("ses_refresh")

    expect(requests).toHaveLength(2)
    expect(Object.fromEntries(requests[0].searchParams)).toEqual({ limit: "20", order: "desc" })
    expect(Object.fromEntries(requests[1].searchParams)).toEqual({ cursor: "next", limit: "20" })
  } finally {
    setup.dispose()
  }
})

test.each(["success", "failure", "cancel", "cancel-retry", "cancel-page", "join-cancel", "join-failure"])(
  "bulk history (%s)",
  async (mode) => {
    const messages = [1, 2, 3].map((index) => ({
      id: `msg_${index}`,
      type: "user",
      text: `Message ${index}`,
      time: { created: index },
    }))
    const release = Promise.withResolvers<void>()
    const controller = new AbortController()
    const requests: URL[] = []
    const publications: string[][] = []
    const api = OpenCode.make({
      baseUrl: "http://opencode.local",
      fetch: async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input))
        requests.push(url)
        const cursor = url.searchParams.get("cursor")
        if (!cursor) return Response.json({ data: [messages[2]], cursor: { next: "recent" } })
        if (cursor === "recent") {
          if (mode.startsWith("join")) await release.promise
          if (mode === "join-failure") return Response.json({ message: "offline" }, { status: 503 })
          return Response.json({ data: [messages[2], messages[1]], cursor: { next: "oldest" } })
        }
        if (cursor === "oldest") return Response.json({ data: [messages[0]], cursor: { next: "empty" } })
        expect(init?.signal).toBe(requests.length === 4 ? controller.signal : undefined)
        await release.promise
        if (mode === "failure") return Response.json({ message: "offline" }, { status: 503 })
        return Response.json({ data: [], cursor: {} })
      },
    })
    const setup = createRoot((dispose) => {
      const data = createData({
        api: () => api,
        directory: "/project",
        event: { on: () => () => {}, listen: () => () => {} },
      })
      return { data, dispose }
    })

    try {
      await setup.data.session.message.sync("ses_refresh")
      const newest = setup.data.session.message.get("ses_refresh", "msg_3")
      const load = setup.data.session.message.loadMore(
        "ses_refresh",
        mode.startsWith("join")
          ? undefined
          : {
              all: true,
              signal: controller.signal,
              beforePublish: () => {
                publications.push(setup.data.session.message.list("ses_refresh").map((message) => message.id))
                expect(setup.data.session.message.get("ses_refresh", "msg_3")).toBe(newest)
              },
            },
      )
      const joined = setup.data.session.message.loadMore("ses_refresh", { all: true, signal: controller.signal })
      const settled = Promise.allSettled([load, joined])
      if (mode.startsWith("join")) {
        await wait(() => requests.length === 2)
        expect(getEventListeners(controller.signal, "abort")).toHaveLength(1)
        controller.abort()
        let cancelled = false
        void joined.then(() => {
          cancelled = true
        })
        await wait(() => cancelled)
        expect(setup.data.session.message.loading("ses_refresh")).toBe(true)
        expect(getEventListeners(controller.signal, "abort")).toHaveLength(0)
        release.resolve()
        expect((await settled).map((result) => result.status)).toEqual(
          mode === "join-failure" ? ["rejected", "fulfilled"] : ["fulfilled", "fulfilled"],
        )
        expect(requests.at(-1)?.searchParams.get("limit")).toBe("20")
        expect(requests).toHaveLength(2)
        expect(setup.data.session.message.more("ses_refresh")).toBe(true)
        expect(setup.data.session.message.list("ses_refresh").map((message) => message.id)).toEqual(
          mode === "join-failure" ? ["msg_3"] : ["msg_2", "msg_3"],
        )
        return
      }
      await wait(() => requests.length === 4)
      expect(setup.data.session.message.loading("ses_refresh")).toBe(true)
      expect(setup.data.session.message.list("ses_refresh").map((message) => message.id)).toEqual(["msg_3"])
      expect(requests.slice(1).map((url) => url.searchParams.get("limit"))).toEqual(["200", "200", "200"])
      if (mode.startsWith("cancel")) controller.abort()
      const retry =
        mode === "cancel-retry" || mode === "cancel-page"
          ? setup.data.session.message.loadMore("ses_refresh", mode === "cancel-retry" ? { all: true } : undefined)
          : undefined
      release.resolve()
      expect((await settled).map((result) => result.status)).toEqual(
        mode === "failure" ? ["rejected", "rejected"] : ["fulfilled", "fulfilled"],
      )
      await retry
      const success = mode === "success" || mode === "cancel-retry"
      expect(setup.data.session.message.loading("ses_refresh")).toBe(false)
      expect(setup.data.session.message.more("ses_refresh")).toBe(!success)
      expect(setup.data.session.message.list("ses_refresh").map((message) => message.id)).toEqual(
        success ? ["msg_1", "msg_2", "msg_3"] : mode === "cancel-page" ? ["msg_2", "msg_3"] : ["msg_3"],
      )
      expect(setup.data.session.message.get("ses_refresh", "msg_3")).toBe(newest)
      expect(requests).toHaveLength(mode === "cancel-retry" ? 7 : mode === "cancel-page" ? 5 : 4)
      if (mode === "cancel-page") expect(requests.at(-1)?.searchParams.get("limit")).toBe("20")
      expect(publications).toEqual(mode === "success" ? [["msg_3"]] : [])
      expect(getEventListeners(controller.signal, "abort")).toHaveLength(0)
    } finally {
      release.resolve()
      setup.dispose()
    }
  },
)

test.each([
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.execution.started",
  "session.deleted",
] as const)("preserves %s activity when an older snapshot arrives", async (type) => {
  const release = Promise.withResolvers<void>()
  const requested = Promise.withResolvers<void>()
  const setup = activityFixture(async () => {
    requested.resolve()
    await release.promise
    return Response.json({
      data: {
        ...(type === "session.execution.started" ? {} : { ses_refresh: { type: "running" } }),
        ses_hydrated: { type: "running" },
      },
    })
  })

  try {
    if (type !== "session.execution.started") setup.data.session.setStatus("ses_refresh", "running")
    setup.emit({ type: "server.connected", data: {} })
    await requested.promise
    setup.emit({
      id: "evt_activity",
      created: 2,
      type,
      durable: { aggregateID: "ses_refresh", seq: 2, version: 1 },
      data: {
        sessionID: "ses_refresh",
        reason: "user",
        ...(type === "session.execution.failed"
          ? { error: { type: "provider.no-route", message: "Model unavailable: opencode/gpt-5.2" } }
          : {}),
      },
    })
    expect(setup.data.session.status("ses_refresh")).toBe(type === "session.execution.started" ? "running" : "idle")
    if (type === "session.execution.failed") {
      expect(setup.data.session.message.list("ses_refresh").at(-1)).toEqual({
        id: "msg_activity",
        type: "idle",
        outcome: "failed",
        error: { type: "provider.no-route", message: "Model unavailable: opencode/gpt-5.2" },
        time: { created: 2 },
      })
    }
    release.resolve()
    await wait(() => setup.data.session.status("ses_hydrated") === "running")
    expect(setup.data.session.status("ses_refresh")).toBe(type === "session.execution.started" ? "running" : "idle")
  } finally {
    release.resolve()
    setup.dispose()
  }
})

test("adds running sessions created while disconnected to their family", async () => {
  const root = { ...session(0), id: "ses_root" }
  const child = { ...session(0), id: "ses_child", parentID: "ses_root" }
  const setup = activityFixture(() => Response.json({ data: { ses_child: { type: "running" } } }), [child])

  try {
    setup.data.session.remember(root)
    setup.emit({ type: "server.connected", data: {} })
    await wait(() => setup.data.session.family("ses_root").includes("ses_child"))
    expect(setup.data.session.status("ses_child")).toBe("running")
  } finally {
    setup.dispose()
  }
})

test("ignores activity snapshots from an older connection", async () => {
  const reads: ReturnType<typeof Promise.withResolvers<Response>>[] = []
  const setup = activityFixture(() => {
    const read = Promise.withResolvers<Response>()
    reads.push(read)
    return read.promise
  })

  try {
    setup.emit({ type: "server.connected", data: {} })
    await wait(() => reads.length === 1)
    setup.emit({ type: "server.connected", data: {} })
    await wait(() => reads.length === 2)
    reads[1]?.resolve(Response.json({ data: { ses_new: { type: "running" } } }))
    await wait(() => setup.data.session.status("ses_new") === "running")
    reads[0]?.resolve(Response.json({ data: { ses_old: { type: "running" } } }))
    await Bun.sleep(20)
    expect(setup.data.session.status("ses_new")).toBe("running")
    expect(setup.data.session.status("ses_old")).toBe("idle")
  } finally {
    reads.forEach((read) => read.resolve(Response.json({ data: {} })))
    setup.dispose()
  }
})

test("projects background user shell metadata from durable shell data", () => {
  const setup = activityFixture(() => Response.json({ data: {} }))
  try {
    setup.emit({
      id: "evt_user_shell",
      created: 1,
      type: "session.shell.started",
      durable: { aggregateID: "ses_refresh", seq: 1, version: 1 },
      data: {
        sessionID: "ses_refresh",
        shell: {
          id: "sh_user",
          status: "running",
          command: "pwd",
          cwd: "/project",
          shell: "/bin/sh",
          file: "/project/shell.out",
          metadata: { sessionID: "ses_refresh", background: true },
          time: { started: 1 },
        },
      },
    })
    expect(unwrap(setup.data.session.message.list("ses_refresh"))).toMatchObject([
      { type: "shell", shellID: "sh_user", status: "running", metadata: { background: true } },
    ])
  } finally {
    setup.dispose()
  }
})

function modelInfo(name: string): ModelInfo {
  return {
    id: "chat",
    modelID: "chat",
    providerID: "company",
    name,
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    variants: [],
    time: { released: 0 },
    cost: [],
    status: "active",
    enabled: true,
    limit: { context: 8192, output: 1024 },
  }
}

function activityFixture(read: () => Response | Promise<Response>, sessions: SessionInfo[] = []) {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === "/api/session/active") return read()
      const known = sessions.find((item) => path === `/api/session/${item.id}`)
      if (known) return Response.json({ data: known })
      if (path === "/api/project") return Response.json([])
      if (path === "/api/location") return Response.json({ directory: "/project" })
      return Response.json({ location: { directory: "/project" }, data: { branch: "main" } })
    },
  })
  return createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
    }),
    emit: (details: OpenCodeEvent) => listeners.forEach((listener) => listener({ name: details.type, details })),
    dispose,
  }))
}

const permission: PermissionRequest = {
  id: "per_report",
  sessionID: "ses_report",
  action: "write",
  resources: ["report.pdf"],
}

test.each([
  { type: "permission.asked", data: permission },
  {
    type: "permission.replied",
    data: { sessionID: permission.sessionID, requestID: permission.id, reply: "once" },
  },
] satisfies Pick<Extract<OpenCodeEvent, { type: `permission.${string}` }>, "type" | "data">[])(
  "preserves $type when an older permission list arrives",
  async (event) => {
    const other = { ...permission, id: "per_other", resources: ["report.docx"] }
    const asked = event.type === "permission.asked"
    const started = Promise.withResolvers<void>()
    const snapshot = Promise.withResolvers<Response>()
    const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
    const api = OpenCode.make({
      baseUrl: "http://opencode.local",
      fetch: () => {
        started.resolve()
        return snapshot.promise
      },
    })
    const setup = createRoot((dispose) => ({
      data: createData({
        api: () => api,
        directory: "/project",
        event: {
          on: () => () => {},
          listen(handler) {
            listeners.add(handler)
            return () => listeners.delete(handler)
          },
        },
      }),
      dispose,
    }))

    try {
      const reading = setup.data.session.permission.sync(permission.sessionID)
      await started.promise
      const details = { ...event, id: "evt_permission", created: 1, location: { directory: "/project" } }
      listeners.forEach((listener) => listener({ name: details.type, details }))

      snapshot.resolve(Response.json({ data: asked ? [other] : [other, permission] }))
      await reading

      expect(unwrap(setup.data.session.permission.list(permission.sessionID))).toEqual(
        asked ? [other, permission] : [other],
      )
    } finally {
      setup.dispose()
    }
  },
)

async function wait(check: () => boolean) {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > 2_000) throw new Error("Timed out waiting for condition")
    await Bun.sleep(10)
  }
}

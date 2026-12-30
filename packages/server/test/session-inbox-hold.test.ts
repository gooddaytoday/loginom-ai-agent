import { expect } from "bun:test"
import { llmClient } from "@opencode/core/effect/app-node-platform"
import { Session } from "@opencode/core/session"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { Location } from "@opencode/schema/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { Global } from "@opencode/util/global"
import { Context, Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { LanguageModel, LLMClient } from "../../ai/src/effect"
import { OpenAIChat } from "../../ai/src/protocols/openai-chat"
import { TestLLM } from "../../ai/src/testing"
import { tempGlobalLayer } from "../../core/test/fixture/global"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { serveRoutes } from "./fixture/routes"

const setup = Effect.gen(function* () {
  const project = yield* tmpdirScoped()
  const llm = yield* TestLLM.Test.pipe(Effect.provide(TestLLM.testLayer()))
  const model = SessionRunnerModel.resolved(
    LanguageModel.make({ id: "queue-model", provider: "test", route: OpenAIChat.route }),
    {
      capabilities: { tools: true, input: ["text"], output: ["text"] },
      cost: [],
      limit: { context: 100_000, output: 1_024 },
    },
  )
  const server = yield* serveRoutes(
    {
      app: { channel: "dev", version: "test" },
      database: { path: ":memory:" },
      config: { claude: false },
      models: { fetch: false, snapshot: false },
      fs: { filewatcher: false, fff: false },
    },
    [
      Global.node.replace(tempGlobalLayer),
      llmClient.replace(Layer.succeed(LLMClient.Service, llm)),
      SessionRunnerModel.node.replace(
        Layer.succeed(SessionRunnerModel.Service, { resolve: () => Effect.succeed(model) }),
      ),
    ],
  )
  const sessions = Context.get(server.context, Session.Service)
  const { id: sessionID } = yield* sessions.create({
    title: "Queue editor",
    model: model.ref,
    location: Location.Ref.make({ directory: AbsolutePath.make(project.path) }),
  })
  const request = (path: string, method: "POST" | "PUT", body: object, status = 204) =>
    Effect.promise(async () => {
      const response = await server.fetch(`http://test.local/api/${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
      expect(response.status).toBe(status)
    })
  const token = crypto.randomUUID()
  const hold = (active: boolean, options?: { token?: string; inboxID?: string; status?: number }) =>
    request(
      `experimental/session/${sessionID}/inbox/hold`,
      "POST",
      { token: options?.token ?? token, active, inboxID: options?.inboxID },
      options?.status,
    )
  const edit = (inboxID: string, text: string) => request(`session/${sessionID}/inbox/${inboxID}`, "PUT", { text })
  const nextTexts = llm
    .requests()
    .pipe(
      Effect.map((requests) =>
        requests.map((entry) =>
          entry.messages.flatMap((message) =>
            message.role === "user" ? message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])) : [],
          ),
        ),
      ),
    )

  yield* llm.push(TestLLM.stop(), TestLLM.stop(), TestLLM.stop())
  const gate = yield* llm.gate()
  yield* sessions.prompt({ sessionID, text: "Current turn" })
  yield* gate.started

  return { sessions, sessionID, llm, gate, edit, hold, nextTexts, inbox: sessions.inbox(sessionID) }
})

for (const close of ["save", "cancel", "expiry"] as const) {
  const test = close === "expiry" ? it.effect : it.live

  test(`resumes a held queue in order after editor ${close}`, () =>
    Effect.gen(function* () {
      const { sessions, sessionID, gate, edit, hold, nextTexts, inbox } = yield* setup
      const first = yield* sessions.prompt({ sessionID, text: "Original", delivery: "queue" })
      const second = yield* sessions.prompt({ sessionID, text: "Next", delivery: "queue" })

      yield* hold(true, { inboxID: first.id })
      yield* gate.release
      yield* sessions.wait(sessionID)

      expect(yield* nextTexts).toEqual([["Current turn"]])
      expect((yield* inbox).map((item) => item.id)).toEqual([first.id, second.id])

      if (close === "save") {
        const secondEditor = crypto.randomUUID()

        yield* hold(true, { token: secondEditor, inboxID: second.id })
        yield* hold(false)
        expect(yield* nextTexts).toEqual([["Current turn"]])
        yield* edit(first.id, "Edited")
        yield* hold(false, { token: secondEditor })
      } else if (close === "expiry") {
        yield* TestClock.adjust("25 seconds")
        yield* hold(true)
        yield* TestClock.adjust("5 seconds")
        expect(yield* nextTexts).toEqual([["Current turn"]])
        yield* TestClock.adjust("25 seconds")
      } else {
        yield* hold(false)
      }

      yield* sessions.wait(sessionID)
      const text = close === "save" ? "Edited" : "Original"

      expect(yield* nextTexts).toEqual([["Current turn"], ["Current turn", text], ["Current turn", text, "Next"]])
      expect(yield* inbox).toEqual([])
    }),
  )
}

it.live("allows a steer during an edit and keeps the queue parked after Stop", () =>
  Effect.gen(function* () {
    const { sessions, sessionID, llm, gate, hold, nextTexts, inbox } = yield* setup
    const queued = yield* sessions.prompt({ sessionID, text: "Park this", delivery: "queue" })

    yield* hold(true, { inboxID: queued.id })
    yield* gate.release
    yield* sessions.wait(sessionID)

    const steer = yield* llm.gate()

    yield* sessions.prompt({ sessionID, text: "Steer while editing" })
    yield* steer.started
    expect(yield* sessions.interrupt(sessionID)).toBe(true)
    yield* sessions.wait(sessionID)
    yield* hold(false)
    yield* sessions.wait(sessionID)

    expect(yield* nextTexts).toEqual([["Current turn"], ["Current turn", "Steer while editing"]])
    expect((yield* inbox).map((item) => item.id)).toEqual([queued.id])
  }),
)

it.live("rejects opening an edit for an already delivered row without holding the queue", () =>
  Effect.gen(function* () {
    const { sessions, sessionID, gate, hold, nextTexts } = yield* setup
    const original = yield* sessions.prompt({ sessionID, text: "Original", delivery: "queue" })

    yield* gate.release
    yield* sessions.wait(sessionID)

    expect(yield* nextTexts).toEqual([["Current turn"], ["Current turn", "Original"]])
    yield* hold(true, { inboxID: original.id, status: 409 })

    yield* sessions.prompt({ sessionID, text: "Next", delivery: "queue" })
    yield* sessions.wait(sessionID)

    expect(yield* nextTexts).toEqual([["Current turn"], ["Current turn", "Original"], ["Current turn", "Original", "Next"]])
  }),
)

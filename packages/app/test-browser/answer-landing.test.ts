import { expect, test } from "bun:test"
import type { SessionMessageInfo } from "@opencode/client/promise"
import { TimelineRow } from "@opencode/session-ui/timeline/projection"
import { createRoot, createSignal } from "solid-js"
import { answerAnchor, createAnswerLanding } from "../src/session/timeline/answer-landing"
import { createTimelineFollow } from "../src/session/timeline/follow"

const assistant = (id: string, content: object[], error?: object) =>
  [id, { type: "assistant", id, content, error } as unknown as SessionMessageInfo] as const

const part = (turn: string, messageID: string, partID: string) =>
  new TimelineRow.AssistantPart({
    userMessageID: turn,
    group: { key: `${messageID}:${partID}`, type: "part", ref: { messageID, partID } },
    previousAssistantPart: false,
    spacing: undefined,
  })

// The ids follow the projection: an assistant text is addressed by its message and its place in it.
const messages = new Map([
  assistant("a", [{ type: "text", text: "Looking" }]),
  assistant("b", [{ type: "text", text: "The total is 5" }]),
  assistant("c", [{ type: "text", text: "Next answer" }]),
])
const first = [part("one", "a", "a:text:0"), part("one", "b", "b:text:0")]
const second = [...first, part("two", "c", "c:text:0")]

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))

function landing(input: { working: boolean; enabled?: boolean; detached?: boolean; linked?: boolean }) {
  return createRoot((dispose) => {
    const [working, setWorking] = createSignal(input.working)
    const [rows, setRows] = createSignal<readonly TimelineRow.TimelineRow[]>(first)
    const follow = createTimelineFollow(() => "session")
    const [linked, setLinked] = createSignal(!!input.linked)
    const calls = { pin: 0, end: 0 }

    if (input.detached) follow.dispatch({ type: "detach" })
    createAnswerLanding({
      sessionKey: () => "session",
      enabled: () => input.enabled !== false,
      working,
      linked,
      ready: () => true,
      rows,
      messages: () => messages,
      follow,
      pin: () => calls.pin++,
      toEnd: () => calls.end++,
    })

    return { follow, calls, setWorking, setRows, setLinked, dispose }
  })
}

test("finds the last text of the last turn, and nothing for a failed one", () => {
  expect(answerAnchor(first, messages)?.partID).toBe("b:text:0")
  expect(answerAnchor(second, messages)?.partID).toBe("c:text:0")
  expect(answerAnchor([], messages)).toBeUndefined()
  expect(answerAnchor([...first, new TimelineRow.TurnDivider({ userMessageID: "one" })], messages)).toBeUndefined()
  expect(
    answerAnchor([part("one", "d", "d:text:0")], new Map([assistant("d", [{ type: "text", text: "x" }], {})])),
  ).toBeUndefined()
})

test("holds the start of the answer when the turn ends, and follows the next turn again", async () => {
  const view = landing({ working: true })

  await frame()
  expect(view.follow.following()).toBe(true)

  view.setWorking(false)
  await frame()
  expect(view.follow.anchor()).toMatchObject({ partID: "b:text:0", answer: true })
  expect(view.calls.pin).toBe(1)

  view.setWorking(true)
  expect(view.follow.following()).toBe(true)
  expect(view.calls.end).toBe(1)
  view.dispose()
})

test("opens a finished conversation at its answer, and moves on to a newer one that arrives", async () => {
  const view = landing({ working: false })

  await frame()
  expect(view.follow.anchor()?.partID).toBe("b:text:0")

  view.setRows(second)
  await frame()
  expect(view.follow.anchor()?.partID).toBe("c:text:0")
  view.dispose()
})

test.each([
  ["a reader who scrolled away", { detached: true }],
  ["another product", { enabled: false }],
])("leaves the view of %s alone", async (_, input) => {
  const view = landing({ working: true, ...input })
  const before = view.follow.peek()

  view.setWorking(false)
  await frame()
  expect(view.follow.peek()).toBe(before)
  expect(view.calls).toEqual({ pin: 0, end: 0 })
  view.dispose()
})

test("a turn that ends on a linked message does not land later, when the link is cleared", async () => {
  const view = landing({ working: true, linked: true })

  view.setWorking(false)
  await frame()
  view.setLinked(false)
  await frame()
  expect(view.follow.following()).toBe(true)
  view.dispose()
})

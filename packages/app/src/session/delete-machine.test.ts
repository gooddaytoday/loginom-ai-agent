import { expect, test } from "bun:test"
import {
  createSessionDeleteState,
  selectSessionDeleteView,
  transitionSessionDelete,
  type SessionDeleteEvent,
  type SessionDeleteState,
} from "./delete-machine"

const replay = (events: SessionDeleteEvent[], from = createSessionDeleteState("ses_a")) =>
  events.reduce((state: SessionDeleteState, event) => transitionSessionDelete(state, event).state, from)

// The session header reads where to go next; Home only removes the rows.
const header = { removedIDs: ["ses_a"], nextID: "ses_b" }

const home = { removedIDs: ["ses_a", "ses_a_child"] }

const remove = async () => {}

const checked = { type: "guard.checked", attempt: 1, remove } as const

const committing = { type: "guard.committing", attempt: 1 } as const

const afterApproval = (target: typeof header | typeof home) =>
  replay([{ type: "confirm.requested", target }, committing, checked])

test.each([
  ["session header", header],
  ["Home", home],
])("%s waits for the guard and only then claims one delete", (_name, target) => {
  const checking = transitionSessionDelete(createSessionDeleteState("ses_a"), { type: "confirm.requested", target })
  expect(checking.effects).toEqual([{ type: "guard.run", attempt: 1, sessionID: "ses_a" }])
  expect(selectSessionDeleteView(checking.state)).toMatchObject({ busy: true, canCancel: true })
  expect(transitionSessionDelete(checking.state, { type: "confirm.requested", target }).effects).toEqual([])

  const waiting = transitionSessionDelete(checking.state, committing).state
  expect(selectSessionDeleteView(waiting).canCancel).toBe(false)
  expect(transitionSessionDelete(waiting, { type: "cancel.requested" }).effects).toEqual([])
  expect(transitionSessionDelete(waiting, checked).effects).toEqual([
    { type: "delete.run", attempt: 1, remove, target },
    { type: "timer.start", attempt: 1 },
  ])
})

test("cancel or dismissal during package inspection prevents a late delete", () => {
  const checking = replay([{ type: "confirm.requested", target: header }])

  for (const event of [{ type: "cancel.requested" }, { type: "disposed" }] as const) {
    const cancelled = transitionSessionDelete(checking, event).state
    expect(replay([committing, checked], cancelled)).toBe(cancelled)
  }
})

test("a guard veto returns to confirmation and a late answer cannot authorize a retry", () => {
  const checking = replay([{ type: "confirm.requested", target: header }])
  const vetoed = replay([{ ...checked, remove: false }], checking)
  expect(vetoed.status).toBe("confirming")

  const retry = replay([{ type: "confirm.requested", target: header }], vetoed)
  expect(replay([committing, checked], retry)).toBe(retry)
})

test("a delete that fails or hangs returns to the confirmation", () => {
  const deleting = afterApproval(header)

  for (const event of [
    { type: "delete.failed", attempt: deleting.attempt, cause: new Error("no") },
    { type: "delete.timed-out", attempt: deleting.attempt },
  ] as const) {
    const next = transitionSessionDelete(deleting, event)

    expect(next.state.status).toBe("confirming")
    expect(selectSessionDeleteView(next.state).busy).toBe(false)
    expect(next.effects).toContainEqual(expect.objectContaining({ type: "toast.delete-failed" }))
  }
})

test("a delete closes the dialog and leaves the session, even when it lands after the dialog went", () => {
  const deleting = afterApproval(header)

  const done = transitionSessionDelete(deleting, {
    type: "delete.succeeded",
    attempt: deleting.attempt,
    target: header,
  })

  expect(done.effects).toEqual([
    { type: "timer.cancel" },
    { type: "dialog.close" },
    { type: "session.removed", sessionID: "ses_a", target: header },
  ])

  const disposed = transitionSessionDelete(deleting, { type: "disposed" })
  expect(
    transitionSessionDelete(disposed.state, { type: "delete.succeeded", attempt: deleting.attempt, target: header })
      .effects,
  ).toEqual([{ type: "session.removed", sessionID: "ses_a", target: header }])
})

test("confirming a session that is already gone closes the dialog", () => {
  const next = transitionSessionDelete(createSessionDeleteState("ses_a"), {
    type: "confirm.requested",
    target: undefined,
  })

  expect(next.state.status).toBe("closed")
  expect(next.effects).toEqual([{ type: "dialog.close" }])
})

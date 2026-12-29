import { expect, test } from "bun:test"
import type { SessionMessageAssistant, SessionMessageToolStateCompleted } from "@opencode/client/promise"
import { Option } from "effect"
import { decodePackageChanges, latestChanges } from "./package-changes-data"
import { copyGap, namesOutcome, silentCopy } from "./package-changes-gap"

type Metadata = SessionMessageToolStateCompleted["metadata"]

const session = { id: "ses_sales", key: "sidecar\nses_sales", directory: "/repo" }

const original = "/analyst/Продажи.lgp"

const copy = "/analyst/Продажи — правка агента.lgp"

const step = (id: string, metadata: Metadata, name = "loginom_dock_action_run") => ({
  id,
  type: "assistant",
  agent: "build",
  model: { id: "fixture", providerID: "test" },
  time: { created: 1, completed: 2 },
  content: [
    {
      type: "tool",
      id: `${id}-step`,
      name,
      time: { created: 1, ran: 1, completed: 2 },
      state: { status: "completed", input: {}, content: [{ type: "text", text: "Done" }], metadata },
    },
  ],
}) satisfies SessionMessageAssistant

const receipt = { v: 1, operationId: "operation", state: "settled", status: "SUCCEEDED" }

const saved = (path: string) => ({ loginom: { ...receipt, kind: "save", evidence: [{ kind: "saved", path }] } })

const prepared = (id: string, path = copy) =>
  step(id, { loginom: { ...receipt, kind: "read", agentCopy: { originalPath: original, path } } }, "loginom_dock_prepare")

const comparison = (id: string, copyPath = copy) => ({
  v: 1, sessionID: session.id, turnID: id, packageName: "Продажи.lgp", copyPath, originalPath: original, revision: "ab".repeat(32),
  edits: [{ kind: "node_configured", guid: "11111111-1111-4111-8111-111111111111", label: "Итоги" }],
})

const compared = (id: string, copyPath = copy) =>
  step(id, { ...saved(copyPath), loginomPackageChanges: comparison(id, copyPath) })

const skipped = (id: string, reason: string) => step(id, { ...saved(copy), loginomCopyReviewSkipped: reason })

const unchanged = (id: string) => step(id, { ...saved(copy), loginomPackageUnchanged: true })

const plain = (id: string, path = copy) => step(id, saved(path))

test("the newest word about the copy decides what stands above its card", () => {
  expect(copyGap([compared("msg_1")])?.reason).toBeUndefined()
  expect(copyGap([skipped("msg_1", "original_changed")])?.reason).toBe("original_changed")
  expect(copyGap([step("msg_1", { ...saved(copy), loginomCopyReviewDeferred: true })])?.reason).toBe("deferred")
  expect(copyGap([unchanged("msg_1")])?.reason).toBe("unchanged")
  expect(copyGap([skipped("msg_1", "busy"), compared("msg_2")])?.reason).toBeUndefined()
  expect(copyGap([compared("msg_1"), skipped("msg_2", "too_large")])?.reason).toBe("too_large")
  // A later version of the Host can name a reason that this one has no words for.
  expect(copyGap([skipped("msg_1", "moon_phase")])?.reason).toBe("failed")
  // The copy and the step: what a new comparison is asked and kept for.
  expect(copyGap([compared("msg_1"), skipped("msg_2", "too_large")]))
    .toEqual({ reason: "too_large", copyPath: copy, messageID: "msg_2", partID: "msg_2-step" })
})

test("a save that was not compared keeps the card before it, and one that made the copy equal takes it away", () => {
  const card = latestChanges(session, [compared("msg_1"), skipped("msg_2", "original_changed")])
  expect([card.review?.turnID, card.deferred]).toEqual(["msg_1", true])

  expect(latestChanges(session, [compared("msg_1"), unchanged("msg_2")])).toEqual({ deferred: false })
  expect(latestChanges(session, [compared("msg_1"), unchanged("msg_2"), skipped("msg_3", "busy")])).toEqual({ deferred: true })
  expect(latestChanges(session, [unchanged("msg_1"), compared("msg_2")]).review?.turnID).toBe("msg_2")
})

test("a copy saved by an earlier version, with no word about its comparison, is named", () => {
  const turn = [plain("msg_2")]

  expect(silentCopy([prepared("msg_1"), ...turn], turn)).toEqual({ copyPath: copy, messageID: "msg_2", partID: "msg_2-step", made: true })
  // The step that made it can be in older messages, still to be read.
  expect(silentCopy(turn, turn)).toMatchObject({ copyPath: copy, made: false })
  // The same turn can hold both, and what later turns say is about their own saves.
  const whole = [prepared("msg_1"), plain("msg_2")]
  expect(silentCopy([...whole, compared("msg_3")], whole)?.copyPath).toBe(copy)
  // Another copy was compared, this one was not.
  expect(silentCopy([compared("msg_0", "/analyst/Склад — правка агента.lgp"), ...whole], whole)?.copyPath).toBe(copy)
})

test("a save without a word that has its reason is no missing comparison", () => {
  const silent = (history: SessionMessageAssistant[], ...turn: SessionMessageAssistant[]) => silentCopy([...history, ...turn], turn)

  // A package that is no copy of the agent.
  expect(silent([], plain("msg_2", original))).toBeUndefined()
  expect(silent([prepared("msg_1")], plain("msg_2", "/analyst/Итог.lgp"))).toBeUndefined()
  // Such a name alone does not make it a copy.
  expect(silent([], plain("msg_2"))?.made).toBe(false)
  // After an undone save the card from before it still stands, in this turn or in an earlier one.
  expect(silent([prepared("msg_1"), compared("msg_2")], plain("msg_3"))).toBeUndefined()
  expect(silent([prepared("msg_1")], compared("msg_2"), plain("msg_3"))).toBeUndefined()
  expect(silent([prepared("msg_1"), skipped("msg_2", "busy")], plain("msg_3"))).toBeUndefined()
  // An autosave leaves no receipt of its own on the step after which it ran.
  expect(silent([prepared("msg_1")], step("msg_2", { loginom: { ...receipt, kind: "configure" } }, "loginom_dock_node_apply"))).toBeUndefined()
  // A repeated look at a save is no save.
  expect(silent([prepared("msg_1")], step("msg_2", saved(copy), "loginom_dock_operation_inspect"))).toBeUndefined()
  expect(silent([prepared("msg_1")], step("msg_2", { loginom: { ...saved(copy).loginom, status: "AMBIGUOUS" } }))).toBeUndefined()
})

test("an older page of the conversation tells whether this copy had an outcome", () => {
  expect(namesOutcome([compared("msg_1")], copy)).toBe(true)
  expect(namesOutcome([unchanged("msg_1")], copy)).toBe(true)
  expect(namesOutcome([compared("msg_1", "/analyst/Склад — правка агента.lgp"), plain("msg_2"), prepared("msg_3")], copy)).toBe(false)
  // Without a path the outcome can be of this copy.
  expect(namesOutcome([step("msg_1", { loginomCopyReviewDeferred: true })], copy)).toBe(true)
})

test("only the page can mark a comparison as made again", () => {
  const forged = { loginomPackageChanges: { ...comparison("msg_1"), again: { seen: "msg_9", viewOnly: true } } }

  expect(Option.getOrThrow(decodePackageChanges(forged)).loginomPackageChanges).not.toHaveProperty("again")
})

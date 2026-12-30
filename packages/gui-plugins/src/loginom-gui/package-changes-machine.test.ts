import { expect, test } from "bun:test"
import { canRecover, initial, loadedOutcome, transition, verifyViewer, type Outcome } from "./package-changes-machine"

const ready = (outcome: Outcome) => transition(initial, { kind: "loaded", outcome })

const version = "/user/Продажи — v2.lgp"

const backupPath = "/user/Продажи — до правки.lgp"

const versionID = "b".repeat(64)

const backupID = "c".repeat(64)

const replacement = { sourcePath: version, fingerprint: "a".repeat(64), recordID: versionID }

test("the viewer waits for the current snapshot and stays bound to its first connection", () => {
  const owner = 4
  const outcome = loadedOutcome({ kind: "saved", path: version, name: "Продажи — v2.lgp", recordID: versionID })
  const check = { owner, outcome }
  const bound = verifyViewer({ kind: "unbound" }, { kind: "bind", owner })
  expect(bound.kind).toBe("waiting")

  const checking = verifyViewer(bound, { kind: "check", check })
  expect(verifyViewer(checking, { kind: "bind", owner: 5 })).toBe(checking)
  expect(verifyViewer(checking, { kind: "checked", check, outcome: { kind: "unavailable" } }).kind).toBe("failed")

  const retry = { owner, outcome }
  const retrying = verifyViewer(checking, { kind: "check", check: retry })
  expect(verifyViewer(retrying, { kind: "checked", check, outcome })).toBe(retrying)
  const wrongPath = loadedOutcome({ kind: "saved", path: backupPath, name: "Другая версия.lgp", recordID: backupID })
  const failed = verifyViewer(retrying, { kind: "checked", check: retry, outcome: wrongPath })
  expect(failed.kind).toBe("failed")

  const finalCheck = { owner, outcome }
  const rechecking = verifyViewer(failed, { kind: "check", check: finalCheck })
  expect(verifyViewer(rechecking, { kind: "checked", check: finalCheck, outcome })).toEqual({ kind: "verified", owner })
})

// Every write of the card: where it starts, its exact retry, and the status a reload reads while it is pending.
const writes = [
  { action: "save", from: { kind: "draft" }, retry: "checkSave", status: { kind: "pending", action: "save-version" } },
  {
    action: "undo",
    from: { kind: "saved", path: version, name: "Продажи — v2.lgp", recordID: versionID },
    retry: "undo",
    status: { kind: "pending", action: "undo-save", path: version, recordID: versionID },
  },
  {
    action: "replace",
    from: { kind: "saved", path: version, name: "Продажи — v2.lgp", recordID: versionID, fingerprint: replacement.fingerprint },
    retry: "replace",
    status: { kind: "pending", action: "replace-original", ...replacement },
  },
  {
    action: "restore",
    from: { kind: "replaced", path: "/user/Продажи.lgp", backupPath, recordID: backupID },
    retry: "restore",
    status: { kind: "pending", action: "restore-previous", backupPath, recordID: backupID },
  },
  { action: "discard", from: { kind: "draft" }, retry: "discard", status: { kind: "pending", action: "discard" } },
] as const

test("the recovery table covers every write of the card", () => {
  expect(writes.map((write) => write.action).toSorted()).toEqual(["discard", "replace", "restore", "save", "undo"])
})

test.each(writes.filter(({ action }) => action !== "replace" && action !== "restore"))("a lost $action reply keeps its exact retry in the card and after a reload", (write) => {
  const started = transition(ready(write.from), { kind: "start", action: write.action })
  const working = started.kind === "confirming" ? transition(started, { kind: "confirmed" }) : started

  expect(working.kind).toBe("working")
  const lost = transition(working, { kind: "failure", failure: "unconfirmed" })
  expect(canRecover(lost.outcome, write.retry)).toBe(true)
  expect(transition(lost, { kind: "start", action: write.retry }).kind).toBe("working")
  expect(transition(lost, { kind: "refresh" })).toEqual(lost)

  const reloaded = ready(loadedOutcome(write.status))
  expect(reloaded.outcome).toEqual(lost.outcome.kind === "pendingDiscard" ? { kind: "pendingDiscard", recorded: true } : lost.outcome)
  expect(transition(reloaded, { kind: "refresh" })).toEqual(reloaded)
  const retrying = transition(reloaded, { kind: "start", action: write.retry })
  expect(retrying.kind).toBe("working")
  const lostAgain = transition(retrying, { kind: "failure", failure: "unconfirmed" })
  expect(canRecover(lostAgain.outcome, write.retry)).toBe(true)
})

test("refreshing a settled version waits for status and accepts a draft after external undo", () => {
  const saved = ready({ kind: "saved", path: version, name: "Продажи — v2.lgp", recordID: versionID })

  const refreshing = transition(saved, { kind: "refresh" })
  expect(refreshing.kind).toBe("loading")
  expect(transition(refreshing, { kind: "start", action: "undo" })).toEqual(refreshing)
  expect(transition(refreshing, { kind: "loaded", outcome: { kind: "draft" } })).toEqual(ready({ kind: "draft" }))
})

test("refreshing during a save checks status after its reply before offering any write", () => {
  const writing = transition(ready({ kind: "draft" }), { kind: "start", action: "save" })
  const waiting = transition(writing, { kind: "refresh" })

  expect(waiting.kind).toBe("working")
  expect(transition(waiting, { kind: "loaded", outcome: { kind: "draft" } })).toBe(waiting)

  const checking = transition(waiting, {
    kind: "success",
    outcome: { kind: "saved", path: version, name: "Продажи — v2.lgp", recordID: versionID },
  })

  expect(checking.kind).toBe("loading")
  expect(transition(checking, { kind: "start", action: "save" })).toBe(checking)
  expect(transition(checking, { kind: "start", action: "undo" })).toBe(checking)
  expect(transition(checking, { kind: "loaded", outcome: { kind: "draft" } })).toEqual(ready({ kind: "draft" }))
})

test("a remounted card with a lost save reply still requires checking the save", () => {
  const writing = transition(ready({ kind: "draft" }), { kind: "start", action: "save" })
  const waiting = transition(writing, { kind: "refresh" })
  const lost = transition(waiting, { kind: "failure", failure: "unconfirmed" })

  expect(lost.outcome).toEqual({ kind: "pendingSave" })
  expect(transition(lost, { kind: "refresh" })).toBe(lost)
  expect(transition(lost, { kind: "start", action: "save" })).toBe(lost)
  expect(transition(lost, { kind: "start", action: "checkSave" })).toMatchObject({ kind: "working", action: "checkSave" })
})

test("returning during Open keeps an unconfirmed write locked", () => {
  const confirming = transition(ready({ kind: "draft" }), { kind: "start", action: "replace" })
  const replacing = transition(confirming, { kind: "confirmed" })
  const uncertain = transition(replacing, { kind: "failure", failure: "unconfirmed" })
  const opening = transition(uncertain, { kind: "open" })
  const remounted = transition(opening, { kind: "refresh" })
  const opened = transition(remounted, { kind: "opened", ok: true })

  expect(opened).toMatchObject({ kind: "ready", outcome: { kind: "draft" }, failure: "unconfirmed" })
  expect(transition(opened, { kind: "start", action: "save" })).toBe(opened)
})

test("a known save denial leaves the draft available for a later authorized save", () => {
  const saving = transition(ready({ kind: "draft" }), { kind: "start", action: "save" })
  const denied = transition(saving, { kind: "failure", failure: "saveForbidden" })

  expect(denied).toMatchObject({ kind: "ready", outcome: { kind: "draft" }, failure: "saveForbidden" })
  expect(transition(denied, { kind: "start", action: "checkSave" })).toEqual(denied)
  expect(transition(denied, { kind: "start", action: "save" }).kind).toBe("working")
})

test.each(writes.filter(({ action }) => action === "replace" || action === "restore"))(
  "the $action journal entry allows the exact retry after a reload",
  (write) => {
    const reloaded = ready(loadedOutcome(write.status))

    expect(canRecover(reloaded.outcome, write.retry)).toBe(true)
    expect(transition(reloaded, { kind: "start", action: write.retry })).toMatchObject({
      kind: "working", action: write.retry, outcome: reloaded.outcome,
    })
  },
)

test.each(writes.filter((write) => write.action === "replace" || write.action === "restore"))(
  "$action waits for consent before applying and keeps the previous outcome on cancellation",
  (write) => {
    const before = ready(write.from)
    const waiting = transition(before, { kind: "start", action: write.action })

    expect(waiting).toMatchObject({ kind: "confirming", action: write.action, outcome: write.from })
    expect(transition(waiting, { kind: "open" })).toBe(waiting)
    expect(transition(waiting, { kind: "start", action: write.action })).toBe(waiting)
    expect(transition(waiting, { kind: "cancel" })).toEqual(before)
    expect(transition(waiting, { kind: "confirmed" })).toMatchObject({
      kind: "working",
      action: write.action,
      outcome: write.from,
    })
  },
)

test("a card shown anew forgets a refusal, and nothing that is still under way or in doubt", () => {
  const working = transition(ready({ kind: "draft" }), { kind: "start", action: "discard" })

  expect(transition(transition(working, { kind: "failure", failure: "stale" }), { kind: "shown" })).toEqual({ kind: "ready", outcome: { kind: "draft" } })
  expect(transition(working, { kind: "shown" })).toBe(working)

  const doubtful = transition(working, { kind: "failure", failure: "unconfirmed" })
  expect(transition(doubtful, { kind: "shown" })).toBe(doubtful)

  const confirming = transition(ready({ kind: "draft" }), { kind: "start", action: "replace" })
  expect(transition(confirming, { kind: "shown" })).toBe(confirming)
  expect(transition(initial, { kind: "shown" })).toBe(initial)
})

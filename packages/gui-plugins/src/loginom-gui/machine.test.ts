import { expect, test } from "bun:test"
import type { Status } from "@loginom-ai-agent/loginom-host/settings-rpc"
import type { RemotePackageSelection } from "./contract"
import {
  initial,
  initialPackageRestore,
  initialSidebarAction,
  initialVariables,
  packageRestoreView,
  transition,
  transitionPackageRestore,
  transitionSidebarAction,
  transitionVariables,
  view,
  type VariablesSnapshot,
} from "./machine"

const fresh = {
  revision: 0,
  generation: 0,
  url: "https://app.loginom.ai/",
  username: "user",
  folder: "/user",
  state: "unconfigured",
  hasPassword: false,
  failed: false,
  recoveryPending: false,
} satisfies Status

function form(status: Status & { reachable?: boolean } = fresh) {
  const loaded = transition(initial, { type: "target", available: true, now: 0 }).state

  return transition(loaded, { type: "status", now: 1000, attempt: loaded.attempt, result: { ok: true, value: status } })
    .state
}

function check(state = form()) {
  return transition(state, { type: "submit" })
}

test("the form opens with the administrator's Loginom and asks only for the sign-in", () => {
  const administratorAddress = "https://loginom.example/app/"
  const first = form({ ...fresh, administratorAddress, publicStandDisabled: true })
  expect(view(first).draft).toEqual({ url: administratorAddress, username: "", password: "", noPassword: false })
  const signed = { ...fresh, administratorAddress, url: administratorAddress, username: "analyst", hasPassword: true }
  expect(view(form(signed))).toMatchObject({ draft: { url: administratorAddress, username: "analyst" }, passwordSaved: true })
  // The service already names the address, and nobody has signed in there: a password is not ruled out.
  const named = form({ ...fresh, administratorAddress, url: administratorAddress, username: "" })
  expect(view(named).draft).toEqual({ url: administratorAddress, username: "", password: "", noPassword: false })
  // A sign-in to another server says nothing about this one.
  const moved = form({ ...signed, url: "https://old.example/app/" })
  expect(view(moved)).toMatchObject({ draft: { url: administratorAddress, username: "analyst" }, passwordSaved: false })
  const open = form({ ...signed, url: "https://old.example/app/", hasPassword: false })
  expect(view(open).draft).toMatchObject({ url: administratorAddress, noPassword: false })
  // The administrator can connect everybody to the public stand, which has a sign-in of its own.
  const stand = form({ ...fresh, administratorAddress: "https://app.loginom.ai/app/" })
  expect(view(stand).draft).toMatchObject({ url: fresh.url, username: "user", noPassword: true })
  // The server opened Loginom deeper than its name says, and the check saved that path.
  const root = form({ ...signed, administratorAddress: "https://loginom.example/" })
  expect(view(root)).toMatchObject({ draft: { url: signed.url }, passwordSaved: true })
  const beside = form({ ...signed, administratorAddress: "https://loginom.example/application/" })
  expect(view(beside).draft?.url).toBe("https://loginom.example/application/")
})

test("a refusal rereads the connection, so the form shows the address the administrator changed meanwhile", () => {
  const signed = { ...fresh, administratorAddress: "https://loginom.example/app/", publicStandDisabled: true } as const
  const typed = transition(form(signed), { type: "edit", patch: { username: "analyst", password: "secret" } }).state
  const checking = transition(typed, { type: "submit" }).state

  const refused = transition(checking, {
    type: "checked",
    attempt: checking.attempt,
    result: { ok: false, issue: "addressNotAllowed" },
  })

  expect(refused.effects).toEqual([{ type: "status", attempt: refused.state.attempt }])
  const next = "https://next.example/app/"

  const shown = transition(refused.state, {
    type: "status",
    attempt: refused.state.attempt,
    now: 1001,
    result: { ok: true, value: { ...signed, administratorAddress: next } },
  }).state

  expect(view(shown)).toMatchObject({
    draft: { url: next, username: "analyst", password: "secret" },
    fieldErrors: { url: "addressNotAllowed" },
    busy: false,
  })
})

test("a closed public stand is not offered as the address", () => {
  expect(view(form({ ...fresh, publicStandDisabled: true })).draft).toEqual({ url: "", username: "", password: "", noPassword: false })
  expect(view(form()).draft).toMatchObject({ url: fresh.url, username: "user" })
})

test("the connection indicator follows Loginom reachability while the host stays ready", () => {
  const ready: Status = { ...fresh, state: "ready", generation: 1 }
  const outage = form({ ...ready, reachable: false })

  expect(view(outage).status?.state).toBe("ready")
  expect(view(outage)).toMatchObject({ reachable: false })

  const checking = transition(outage, { type: "refresh", now: 2000, background: true }).state
  const value = { ...ready, reachable: true }

  const late = transition(checking, {
    type: "status", attempt: outage.attempt, now: 2001, result: { ok: true, value },
  }).state

  expect(view(late)).toMatchObject({ reachable: false })

  const restored = transition(checking, {
    type: "status", attempt: checking.attempt, now: 2002, result: { ok: true, value },
  }).state

  expect(view(restored)).toMatchObject({ reachable: true })
})

test("a status read replays the last return trigger once, including after a failed read", () => {
  const refreshing = transition(form(), { type: "refresh", now: 2000, background: true }).state
  const started = transition(refreshing, { type: "statusStarted", attempt: refreshing.attempt }).state
  const hidden = transition(started, { type: "refreshOnReturn", trigger: "visibility" })
  const focused = transition(hidden.state, { type: "refreshOnReturn", trigger: "focus" })

  expect(hidden.effects).toEqual([])
  expect(focused.effects).toEqual([])

  const reply = { type: "status", attempt: started.attempt, now: 2001, result: undefined } as const
  const settled = transition(focused.state, reply)

  expect(view(settled.state)).toMatchObject({ busy: false, issue: "unavailable" })
  expect(settled.effects).toEqual([{ type: "refreshOnReturn", attempt: settled.state.attempt, trigger: "focus" }])
  expect(transition(settled.state, reply).effects).toEqual([])
})

test("changing targets or disposing discards a return trigger from the old status read", () => {
  const loading = transition(initial, { type: "target", available: true, now: 0 }).state
  const started = transition(loading, { type: "statusStarted", attempt: loading.attempt }).state
  const pending = transition(started, { type: "refreshOnReturn", trigger: "visibility" }).state

  const reply = { type: "status", now: 1000, attempt: started.attempt, result: { ok: true, value: fresh } } as const
  const disposed = transition(pending, { type: "disposed" }).state
  expect(transition(disposed, reply)).toEqual({ state: disposed, effects: [] })

  const switched = transition(pending, { type: "target", available: true, now: 500 }).state
  const newRead = transition(switched, { type: "statusStarted", attempt: switched.attempt }).state
  expect(transition(newRead, reply)).toEqual({ state: newRead, effects: [] })
  expect(transition(newRead, { ...reply, attempt: newRead.attempt }).effects).toEqual([])
})

const validation = { ok: true, value: { validationId: "checked", expiresAt: 5000 } } as const

test("local package restoration only publishes the current read", () => {
  const first = new AbortController()
  const second = new AbortController()
  const file = new File(["package"], "current.lgp")
  const restoring = transitionPackageRestore(initialPackageRestore, { type: "start", attempt: first })
  expect(packageRestoreView(restoring)).toEqual({ emptyHint: "packages.localOpening" })

  const restarted = transitionPackageRestore(restoring, { type: "start", attempt: second })
  const stale = { type: "settled", attempt: first, file } as const
  expect(transitionPackageRestore(restarted, stale)).toBe(restarted)

  const restored = transitionPackageRestore(restarted, { type: "settled", attempt: second, file })
  expect(packageRestoreView(restored).selection).toEqual({ kind: "file", file })

  for (const type of ["reset", "disposed"] as const) {
    const cleared = transitionPackageRestore(restarted, { type })
    expect(packageRestoreView(cleared)).toEqual({ emptyHint: "packages.noSelection" })
    expect(transitionPackageRestore(cleared, { type: "settled", attempt: second, file })).toBe(cleared)
  }
})

test("a failed or empty local package read asks for a new selection", () => {
  const attempt = new AbortController()
  const restoring = transitionPackageRestore(initialPackageRestore, { type: "start", attempt })
  const missing = { emptyHint: "packages.localUnavailable" } as const
  expect(packageRestoreView(transitionPackageRestore(initialPackageRestore, { type: "unavailable" }))).toEqual(missing)

  for (const file of [undefined, new File([], "empty.lgp")]) {
    expect(packageRestoreView(transitionPackageRestore(restoring, { type: "settled", attempt, file }))).toEqual(missing)
  }
})

test("closing and reopening package variables discards the previous reply", () => {
  const entry = {
    kind: "loginom",
    package: { name: "Report.lgp", path: "/user/Report.lgp", folder: "/user", size: 12, modified: "2026-11-30" },
    connection: { server: "local", key: "account", generation: 1 },
  } satisfies RemotePackageSelection

  const snapshot = {
    source: "saved",
    definitionsCoverage: "complete",
    defaultsCoverage: "complete",
    usagesCoverage: "partial",
    definitions: [],
    defaults: [],
    usages: [],
    truncated: false,
  } satisfies VariablesSnapshot

  const first = new AbortController()
  const second = new AbortController()
  const started = transitionVariables(initialVariables, { type: "open", entry, attempt: first })
  const closed = transitionVariables(started, { type: "close" })
  const stale = { type: "settled", attempt: first, snapshot } as const

  expect(transitionVariables(closed, stale).kind).toBe("closed")
  const reopened = transitionVariables(closed, { type: "open", entry, attempt: second })

  expect(transitionVariables(reopened, stale).kind).toBe("loading")
  expect(transitionVariables(reopened, { type: "settled", attempt: second, snapshot })).toMatchObject({
    kind: "ready",
    snapshot,
  })
  expect(transitionVariables(reopened, { type: "settled", attempt: second, snapshot: null }).kind).toBe("unavailable")
})

test("an empty password belongs to the password field unless passwordless was selected", () => {
  const state = form()
  expect(view(state).draft?.noPassword).toBe(true)
  const changed = transition(state, { type: "edit", patch: { noPassword: false } }).state
  const failed = check(changed)
  expect(failed.effects).toEqual([])
  expect(view(failed.state).fieldErrors).toMatchObject({ password: "passwordRequired" })
  const passwordless = transition(failed.state, { type: "edit", patch: { noPassword: true } }).state
  expect(check(passwordless).effects).toMatchObject([{ type: "check", input: { password: { operation: "empty" } } }])
})

test("settings still ask for a new password after activation fails with a lost key", () => {
  const state = form({
    ...fresh,
    revision: 2,
    state: "recoverable-error",
    failed: true,
    secretServiceKeyMissing: true,
    pendingNotice: "failed-activation",
  })

  expect(view(state)).toMatchObject({ message: "secretServiceKeyMissing", draft: { password: "", noPassword: false } })
  const submitted = check(state)
  expect(submitted.effects).toEqual([])
  expect(view(submitted.state).fieldErrors.password).toBe("passwordRequired")
})

test("settings ask for a new password when the macOS Keychain key is missing", () => {
  const state = form({
    ...fresh,
    revision: 2,
    state: "recoverable-error",
    failed: true,
    keychainKeyMissing: true,
  })

  expect(view(state)).toMatchObject({
    message: "keychainKeyMissing",
    draft: { password: "", noPassword: false },
    retry: true,
  })
  const submitted = check(state)
  expect(submitted.effects).toEqual([])
  expect(view(submitted.state).fieldErrors.password).toBe("passwordRequired")
})

test("a rejected password stays on its field and allows another check", () => {
  const checking = check().state

  const rejected = transition(checking, {
    type: "checked",
    attempt: checking.attempt,
    result: { ok: false, issue: "credentialsRejected" },
  }).state

  expect(view(rejected)).toMatchObject({ fieldErrors: { password: "credentialsRejected" }, busy: false })
  expect(check(rejected).effects).toMatchObject([{ type: "check" }])
})

test("changes made during the check of Save discard its result", () => {
  const checking = check().state
  const edited = transition(checking, { type: "edit", patch: { username: "other" } })
  expect(edited.effects).toEqual([{ type: "cancel" }])
  expect(transition(edited.state, { type: "checked", attempt: checking.attempt, result: validation }).state).toBe(edited.state)
  expect(check(edited.state).effects).toMatchObject([{ type: "check", input: { username: "other" } }])
})

const analyst = {
  ...fresh,
  revision: 3,
  generation: 2,
  url: "https://loginom.example/app/",
  username: "analyst",
  folder: "/analyst",
  hasPassword: true,
  state: "ready",
} satisfies Status

const reviewer = { username: "reviewer", password: "secret" }

test("Save is offered only when there is something to save, and the form always says what is saved", () => {
  const saved = form(analyst)
  expect(view(saved)).toMatchObject({ dirty: false, canSave: false, summary: "connected" })

  const typed = transition(saved, { type: "edit", patch: reviewer }).state
  expect(view(typed)).toMatchObject({ dirty: true, canSave: true, summary: "unsaved" })
  // The same values, typed again, change nothing.
  const same = transition(saved, { type: "edit", patch: { url: "https://loginom.example/app/ ", username: " analyst" } })
  expect(view(same.state)).toMatchObject({ dirty: false, canSave: false, summary: "connected" })

  const discarded = transition(typed, { type: "discard" }).state
  expect(view(discarded)).toMatchObject({ dirty: false, summary: "connected", draft: { username: "analyst", password: "" } })
})

test("nobody has connected yet: the offered connection can be saved as it is, and an empty form has no changes", () => {
  expect(view(form())).toMatchObject({ dirty: false, canSave: true, summary: undefined })
  const blank = transition(form(), { type: "reset", blank: true }).state
  expect(view(blank)).toMatchObject({ dirty: false, draft: { url: "", username: "" } })
})

test("discarding later changes returns to the connection just saved, also while it is slow to start", () => {
  const typed = transition(form(analyst), { type: "edit", patch: reviewer }).state
  const checking = transition(typed, { type: "submit" }).state
  const saving = transition(checking, { type: "checked", attempt: checking.attempt, result: validation }).state
  const result = { ok: true, value: { ...analyst, revision: 4, state: "starting" } } as const
  const waiting = transition(saving, { type: "saved", now: 1000, attempt: saving.attempt, result }).state
  const slow = transition(waiting, { type: "status", now: 16_000, attempt: waiting.attempt, result }).state
  expect(view(slow)).toMatchObject({ busy: false, dirty: false, awaitingActivation: true })

  const edited = transition(slow, { type: "edit", patch: { username: "third", password: "next" } }).state
  expect(view(edited)).toMatchObject({ dirty: true, awaitingActivation: true })
  const discarded = transition(edited, { type: "discard" }).state
  expect(view(discarded)).toMatchObject({ dirty: false, awaitingActivation: true, draft: { username: "reviewer", password: "", noPassword: false } })

  // The service still finishes that Save, and the form reports it.
  const reading = transition(discarded, { type: "refresh", now: 17_000, background: true, preserveDraft: true }).state
  const applied = { ok: true, value: { ...analyst, revision: 4, generation: 3, username: "reviewer", folder: "/reviewer" } } as const
  const done = transition(reading, { type: "status", now: 17_000, attempt: reading.attempt, result: applied })
  expect(view(done.state)).toMatchObject({ dirty: false, summary: "saved", connected: { username: "reviewer" } })
  expect(done.effects).toMatchObject([{ type: "activated" }])
})

test("a form opened blank stays blank and unchanged when the person comes back with an address", () => {
  const value = { ...fresh, revision: 1, generation: 1, state: "ready" } as const
  let state = transition(form(value), { type: "reset", blank: true }).state

  for (const now of [2000, 3000]) {
    const reading = transition(state, { type: "refresh", now, background: true, preserveDraft: true }).state
    state = transition(reading, { type: "status", now, attempt: reading.attempt, result: { ok: true, value } }).state
    expect(view(state)).toMatchObject({ dirty: false, draft: { url: "", username: "" }, connected: { username: "user" } })
  }
})

test("clearing the fields of a saved connection is a change that can be taken back", () => {
  const cleared = transition(form(analyst), { type: "edit", patch: { url: "", username: "" } }).state
  expect(view(cleared)).toMatchObject({ dirty: true, canSave: true, summary: "unsaved", connected: { username: "analyst" } })
  expect(view(transition(cleared, { type: "discard" }).state)).toMatchObject({ dirty: false, draft: { username: "analyst" } })
  // The form that opens with no address to offer is as it was.
  expect(view(form({ ...fresh, publicStandDisabled: true }))).toMatchObject({ dirty: false, draft: { url: "" } })
})

test("Save reports the sign-in it checks, then that the connection is saved, until the next change", () => {
  const typed = transition(form(analyst), { type: "edit", patch: reviewer }).state
  const checking = transition(typed, { type: "submit" }).state
  expect(view(checking)).toMatchObject({ summary: "checking", canSave: false })
  // Stop returns to the same draft.
  const stopped = transition(checking, { type: "edit", patch: {} })
  expect(stopped.effects).toEqual([{ type: "cancel" }])
  expect(view(stopped.state)).toMatchObject({ summary: "unsaved", canSave: true, draft: reviewer })

  const saving = transition(checking, { type: "checked", attempt: checking.attempt, result: validation }).state
  expect(view(saving)).toMatchObject({ summary: "saving", canSave: false })
  const value = { ...analyst, revision: 4, generation: 3, username: "reviewer", folder: "/reviewer" }
  const done = transition(saving, { type: "saved", now: 1000, attempt: saving.attempt, result: { ok: true, value } }).state
  expect(view(done)).toMatchObject({ summary: "saved", dirty: false, canSave: false, connected: { username: "reviewer" } })

  expect(view(transition(done, { type: "edit", patch: { username: "next" } }).state).summary).toBe("unsaved")
  expect(view(transition(done, { type: "reset" }).state).summary).toBe("connected")
})

test.each(["credentialsRejected", "loginUnavailable", "checkFailed", "networkClosed"] as const)(
  "a refused sign-in (%s) says that nothing was saved",
  (issue) => {
    const checking = check(transition(form(analyst), { type: "edit", patch: reviewer }).state).state
    const refused = transition(checking, { type: "checked", attempt: checking.attempt, result: { ok: false, issue } }).state
    expect(view(refused)).toMatchObject({ summary: "refused", canSave: true, connected: { username: "analyst" } })
  },
)

test("a connection saved while the agent works is not called unsaved, and later changes are", () => {
  const typed = transition(form(analyst), { type: "edit", patch: { ...reviewer, url: "https://next.example/app/" } }).state
  const checking = transition(typed, { type: "submit" }).state
  const saving = transition(checking, { type: "checked", attempt: checking.attempt, result: validation }).state
  // Until the agent finishes, the service still names the connection it works with.
  const value = { ...analyst, revision: 4, state: "pending", application: { state: "pending", tasks: 1 } } as const
  const result = { ok: true, value } as const
  const waiting = transition(saving, { type: "saved", now: 1000, attempt: saving.attempt, result }).state
  const polled = transition(waiting, { type: "status", now: 2000, attempt: waiting.attempt, result }).state

  for (const state of [waiting, polled])
    expect(view(state)).toMatchObject({
      dirty: false, summary: undefined, waitingTasks: 1, draft: { url: "https://next.example/app/", username: "reviewer" },
    })

  const edited = transition(polled, { type: "edit", patch: { username: "third" } }).state
  expect(view(edited)).toMatchObject({ dirty: true, summary: "unsaved" })

  // A change taken back leaves the saved connection in the form, not the one that the agent still works with.
  const back = transition(edited, { type: "edit", patch: { username: "reviewer" } }).state
  const read = transition(back, { type: "status", now: 3000, attempt: back.attempt, result }).state
  expect(view(read)).toMatchObject({
    dirty: false, summary: undefined, waitingTasks: 1, draft: { url: "https://next.example/app/", username: "reviewer" },
  })
  const applied = { ok: true, value: { ...analyst, revision: 4, generation: 3, url: "https://next.example/app/", username: "reviewer", folder: "/reviewer" } } as const
  const done = transition(read, { type: "status", now: 4000, attempt: read.attempt, result: applied }).state
  expect(view(done)).toMatchObject({ dirty: false, summary: "saved", connected: { username: "reviewer" } })
})

test("a notice that could not be dismissed says nothing of the sign-in", () => {
  const noticed = form({ ...analyst, pendingOutcome: "pendingNotApplied", pendingNotice: "notice" })
  const dismissing = transition(noticed, { type: "acknowledge" }).state

  const kept = transition(dismissing, {
    type: "status", attempt: dismissing.attempt, now: 2000, result: { ok: false, issue: "acknowledgeFailed" },
  }).state

  expect(view(kept)).toMatchObject({ issue: "acknowledgeFailed", summary: "connected" })
})

test("a lost answer to Save does not claim that nothing was saved", () => {
  const typed = transition(form(analyst), { type: "edit", patch: reviewer }).state
  const checking = transition(typed, { type: "submit" }).state
  const saving = transition(checking, { type: "checked", attempt: checking.attempt, result: validation }).state
  const lost = { ok: false, issue: "saveFailed" } as const
  const refreshing = transition(saving, { type: "saved", attempt: saving.attempt, now: 2000, result: lost }).state

  const unknown = transition(refreshing, {
    type: "status", attempt: refreshing.attempt, now: 3000, result: { ok: false, issue: "unavailable" },
  }).state

  expect(view(unknown)).toMatchObject({ issue: "saveFailed", summary: undefined })
})

test("rereading the connection replaces a draft that nobody changed", () => {
  const refreshing = transition(form(analyst), { type: "refresh", now: 2000 }).state
  const value = { ...analyst, revision: 4, generation: 3, username: "reviewer" }
  const read = transition(refreshing, { type: "status", attempt: refreshing.attempt, now: 3000, result: { ok: true, value } })
  expect(view(read.state)).toMatchObject({ dirty: false, summary: "connected", draft: { username: "reviewer" } })
})

test("Save checks first and reports pending activation until the service applies the connection", () => {
  const checking = transition(form(), { type: "submit" }).state
  const saved = transition(checking, { type: "checked", attempt: checking.attempt, result: validation })
  expect(saved.effects).toMatchObject([{ type: "save", input: { validationId: "checked" } }])

  const pending = transition(saved.state, {
    type: "saved",
    now: 1000,
    attempt: saved.state.attempt,
    result: { ok: true, value: { ...fresh, revision: 1, state: "pending" } },
  })

  expect(view(pending.state)).toMatchObject({ message: "pending", readOnly: false })
  expect(pending.effects).toMatchObject([{ type: "status" }])

  const applied = transition(pending.state, {
    type: "status",
    now: 2000,
    attempt: pending.state.attempt,
    result: { ok: true, value: { ...fresh, revision: 1, generation: 1, state: "ready" } },
  }).state

  expect(view(applied)).toMatchObject({ connected: { username: "user", folder: "/user" }, readOnly: false })
})

test.each([
  { outcome: { pendingOutcome: "pendingCleanupFailed" }, message: "pendingCleanupFailed" },
  { outcome: { pendingOutcome: "pendingResumeFailed" }, message: "pendingResumeFailed" },
  { outcome: { pendingOutcome: "pendingNotApplied" }, message: "pendingNotApplied" },
  { outcome: {}, message: "activationFailed" },
] satisfies { outcome: Partial<Status>; message: string }[])(
  "settings show the original connection alongside $message",
  ({ outcome, message }) => {
    const state = form({ ...fresh, revision: 2, generation: 1, state: "ready", failed: true, ...outcome })
    expect(view(state)).toMatchObject({
      message,
      busy: false,
      connected: { generation: 1, username: fresh.username, folder: fresh.folder },
    })
  },
)

test("a saved warning stays visible while polling for the original connection and can be acknowledged when ready", () => {
  const warning = { ...fresh, revision: 2, generation: 1, failed: true, pendingOutcome: "pendingNotApplied", pendingNotice: "notice" } as const
  const starting = form({ ...warning, state: "starting" })
  expect(view(starting)).toMatchObject({ message: "pendingNotApplied", busy: true })

  const stillStarting = transition(starting, {
    type: "status", attempt: starting.attempt, now: 2_000,
    result: { ok: true, value: { ...warning, state: "starting" } },
  })

  expect(stillStarting.effects).toMatchObject([{ type: "status" }])

  const failure = { ok: false, issue: "unavailable" } as const

  const interrupted = transition(stillStarting.state, {
    type: "status", attempt: stillStarting.state.attempt, now: 3_000,
    result: failure,
  })

  expect(interrupted.effects).toMatchObject([{ type: "status", delay: 1000 }])
  expect(view(interrupted.state)).toMatchObject({ message: "pendingNotApplied", busy: true })

  const expired = transition(interrupted.state, {
    type: "status", attempt: interrupted.state.attempt, now: 180_100,
    result: failure,
  })

  expect(expired.effects).toEqual([])

  const refreshed = transition(expired.state, { type: "application", revision: 2, generation: 1, now: 181_000 })
  expect(refreshed.effects).toMatchObject([{ type: "cancel" }, { type: "status" }])

  const ready = transition(refreshed.state, {
    type: "status", attempt: refreshed.state.attempt, now: 181_000,
    result: { ok: true, value: { ...warning, state: "ready" } },
  }).state

  expect(view(ready)).toMatchObject({ connected: { generation: 1 }, message: "pendingNotApplied", canAcknowledge: true })
  expect(transition(ready, { type: "acknowledge" }).effects).toMatchObject([{ type: "acknowledge", id: "notice" }])
})

test("repeated startup replies for the retained connection time out and allow a retry", () => {
  const status = { ...fresh, state: "starting", failed: true, pendingOutcome: "pendingNotApplied" } satisfies Status
  const result = { ok: true, value: status } as const
  let state = form(status)

  for (const now of [2_000, 60_000, 120_000, 179_500]) {
    state = transition(state, { type: "status", attempt: state.attempt, now, result }).state
  }

  expect(view(state)).toMatchObject({ busy: true, issue: undefined })

  const expired = transition(state, { type: "status", attempt: state.attempt, now: 180_100, result })
  expect(expired.state.type).toBe("editing")
  expect(expired.effects).toEqual([])
  expect(view(expired.state)).toMatchObject({
    busy: false,
    issue: "restoreTimedOut",
    message: "pendingNotApplied",
    retry: true,
  })

  const retry = transition(expired.state, { type: "refresh", now: 181_000 })
  expect(retry.effects).toMatchObject([{ type: "status" }])
  const restarted = transition(retry.state, { type: "status", attempt: retry.state.attempt, now: 182_000, result })
  expect(view(restarted.state)).toMatchObject({ busy: true, issue: undefined })
})

test("the retained connection gets its own wait and can become ready without a timeout error", () => {
  const applying = form({ ...fresh, state: "pending" })
  const result = { ok: true, value: { ...fresh, state: "starting", failed: true } } as const
  const restoring = transition(applying, { type: "status", attempt: applying.attempt, now: 14_000, result }).state
  const starting = transition(restoring, { type: "status", attempt: restoring.attempt, now: 40_000, result }).state
  expect(view(starting)).toMatchObject({ busy: true, issue: undefined })

  const ready = transition(starting, {
    type: "status", attempt: starting.attempt, now: 60_000,
    result: { ok: true, value: { ...fresh, state: "ready" } },
  })

  expect(ready.state.type).toBe("editing")
  expect(ready.effects).toEqual([])
  expect(view(ready.state)).toMatchObject({ connected: { username: fresh.username }, busy: false, issue: undefined })
})

test("the form shows primary write and secondary cleanup failures together", () => {
  expect(view(form({
    ...fresh, state: "ready", generation: 1, failed: true,
    pendingOutcome: "pendingWriteFailed", pendingCleanupFailed: true,
  }))).toMatchObject({ message: "pendingWriteFailed", pendingCleanupFailed: true, connected: { generation: 1 } })
})

test("unavailable, changed targets and disposal ignore late completions", () => {
  const checking = check().state
  const result = { type: "checked", attempt: checking.attempt, result: validation } as const
  const gone = transition(checking, { type: "target", available: false, now: 0 }).state
  expect(view(gone)).toMatchObject({ message: "serviceUnavailable", retry: true })
  expect(transition(gone, result).state).toBe(gone)

  const loading = transition(gone, { type: "target", available: true, now: 0 }).state

  const refused = transition(loading, {
    type: "status",
    now: 2000,
    attempt: loading.attempt,
    result: { ok: false, issue: "unavailable", reason: "LOGINOM_HOST_CLOSED" },
  }).state

  expect(view(refused)).toMatchObject({ message: "serviceUnavailable", retry: true })
  const disposed = transition(loading, { type: "disposed" }).state
  expect(transition(disposed, result).state).toBe(disposed)
})

test("a connection that worked is not shown as working once its service is gone or starts again", () => {
  const works = form({ ...fresh, generation: 1, state: "ready", hasPassword: true })
  expect(view(works).connected).toBeDefined()
  const polled = transition(works, { type: "refresh", now: 5000, background: true }).state

  const reply = (result: Extract<Parameters<typeof transition>[1], { type: "status" }>["result"]) =>
    transition(polled, { type: "status", attempt: polled.attempt, now: 5001, result })

  const restarting = reply({ ok: true, state: "starting" })
  expect(view(restarting.state)).toMatchObject({ connected: undefined, message: "serviceStarting" })
  // It keeps asking, and the connection comes back by itself.
  expect(restarting.effects).toMatchObject([{ type: "status" }])

  const back = transition(restarting.state, {
    type: "status",
    attempt: restarting.state.attempt,
    now: 6000,
    result: { ok: true, value: { ...fresh, generation: 1, state: "ready", hasPassword: true } },
  }).state

  expect(view(back).connected).toBeDefined()

  const gone = reply({ ok: false, issue: "unavailable", reason: "LOGINOM_HOST_CLOSED" }).state
  expect(view(gone)).toMatchObject({ connected: undefined, message: "serviceUnavailable", retry: true })
  // One slow answer of a busy service says nothing about the connection.
  expect(view(reply({ ok: false, issue: "unavailable" }).state).connected).toBeDefined()

  // What a person is typing is not thrown away.
  const typed = transition(works, { type: "edit", patch: { username: "analyst2" } }).state
  const asked = transition(typed, { type: "refresh", now: 5000, background: true, preserveDraft: true }).state
  const kept = transition(asked, { type: "status", attempt: asked.attempt, now: 5001, result: { ok: true, state: "starting" } }).state
  expect(view(kept).draft?.username).toBe("analyst2")
})

test("the form displays the secure storage issue on startup and after Save", () => {
  for (const issue of ["secretServiceUnavailable", "keychainUnavailable"] as const) {
    const result = { ok: false, issue } as const
    const loading = transition(initial, { type: "target", available: true, now: 1000 }).state
    const failed = transition(loading, { type: "status", attempt: loading.attempt, now: 2000, result }).state
    expect(view(failed)).toMatchObject({ issue: result.issue, retry: true, loading: false })

    const checking = transition(form(), { type: "submit" }).state
    const saving = transition(checking, { type: "checked", attempt: checking.attempt, result: validation }).state
    const refused = transition(saving, { type: "saved", attempt: saving.attempt, now: 2000, result }).state
    expect(view(refused)).toMatchObject({ issue: result.issue, busy: false, connected: undefined })
  }
})

test("the saved password can only be reused for its own Loginom address and user", () => {
  const stored = form({ ...fresh, generation: 1, state: "ready", hasPassword: true })
  expect(check(stored).effects).toMatchObject([{ type: "check", input: { password: { operation: "preserve" } } }])
  const changed = transition(stored, { type: "edit", patch: { url: "https://other.example/" } }).state
  expect(view(check(changed).state).fieldErrors.password).toBe("passwordRequired")
})

test("a disconnected check preserves the address and username for a retry", () => {
  const draft = { url: "https://other.example/", username: "analyst" }
  const edited = transition(form(), { type: "edit", patch: draft }).state
  const checking = check(edited).state

  const failed = transition(checking, {
    type: "checked",
    attempt: checking.attempt,
    result: { ok: false, issue: "unavailable" },
  }).state

  expect(view(failed)).toMatchObject({ draft, issue: "unavailable", busy: false })
  expect(check(failed).effects).toMatchObject([{ type: "check", input: draft }])
})

test("a lost Save reply refreshes the revision before another check", () => {
  const checking = check().state
  const saving = transition(checking, { type: "checked", attempt: checking.attempt, result: validation }).state

  const refreshing = transition(saving, {
    type: "saved",
    attempt: saving.attempt,
    now: 4000,
    result: { ok: false, issue: "saveFailed" },
  })

  expect(refreshing.effects).toMatchObject([{ type: "status", attempt: refreshing.state.attempt }])
  expect(view(refreshing.state).issue).toBeUndefined()
  const edited = transition(refreshing.state, { type: "edit", patch: { username: "next-user" } }).state

  const current = transition(edited, {
    type: "status",
    attempt: refreshing.state.attempt,
    now: 5000,
    result: { ok: true, value: { ...fresh, revision: 1, generation: 1, state: "ready" } },
  }).state

  expect(view(current)).toMatchObject({
    issue: undefined,
    connected: { username: "user" },
    draft: { username: "next-user" },
  })
  expect(check(current).effects).toMatchObject([{ type: "check", input: { revision: 1, username: "next-user" } }])
})

test("confirmed recovery supersedes a background status read for the same revision", () => {
  const pending = { ...fresh, revision: 1, state: "recoverable-error", failed: true,
    recoveryPending: true, recoveryToken: "fixture-recovery" } satisfies Status

  const refreshing = transition(form(pending), { type: "refresh", now: 2000, background: true }).state
  const started = transition(refreshing, { type: "statusStarted", attempt: refreshing.attempt }).state

  const input = { revision: pending.revision, token: pending.recoveryToken }
  const stale = transition(started, { type: "recover", input: { ...input, token: "old-token" } })
  expect(stale.state).toBe(started)

  const recovering = transition(started, { type: "recover", input })
  expect(recovering.effects).toEqual([{ type: "cancel" }, { type: "recover", attempt: recovering.state.attempt, input }])
  expect(transition(recovering.state, {
    type: "status", attempt: started.attempt, now: 2001, result: { ok: true, value: pending },
  })).toEqual({ state: recovering.state, effects: [] })
})

test("ready cannot continue a recovery after its request failed or its revision changed", () => {
  const pending = { ...fresh, revision: 1, generation: 1, state: "recoverable-error", failed: true,
    recoveryPending: true, recoveryToken: "fixture-recovery" } satisfies Status

  const current = form(pending)
  const ready = { ...fresh, revision: 1, generation: 1, state: "ready" } satisfies Status
  const start = () => transition(current, { type: "recover", input: { revision: 1, token: "fixture-recovery" } }).state
  const recovering = start()

  const failed = transition(recovering, {
    type: "recovered", attempt: recovering.attempt, now: 1000, result: { ok: false, issue: "recoverFailed" },
  })

  expect(view(failed.state)).toMatchObject({ issue: "recoverFailed", awaitingActivation: false })
  expect(failed.effects).toEqual([])

  const refreshing = transition(failed.state, { type: "refresh", now: 2000, background: true }).state

  const connected = transition(refreshing, {
    type: "status", attempt: refreshing.attempt, now: 3000, result: { ok: true, value: ready },
  })

  expect(view(connected.state).connected).toEqual(ready)
  expect(connected.effects).toEqual([])

  const superseded = transition(start(), {
    type: "recovered", attempt: recovering.attempt, now: 1000, result: { ok: true, value: { ...ready, revision: 2 } },
  })

  expect(view(superseded.state)).toMatchObject({ awaitingActivation: false })
  expect(superseded.effects).toEqual([])
})

test("opening settings during connection activation keeps the form and application notice", () => {
  const applying = form({ ...fresh, revision: 1, state: "starting", application: { state: "pending", tasks: 0 } })

  expect(view(applying)).toMatchObject({
    message: "starting",
    readOnly: false,
    draft: { url: fresh.url, username: fresh.username },
  })
})

test.each([
  { ok: true, state: "starting" },
  { ok: true, value: { ...fresh, state: "ready" } },
] as const)("the startup deadline includes the first status request (%j)", (result) => {
  const openedAt = 1_000
  const loading = transition(initial, { type: "target", available: true, now: openedAt }).state

  const started = transition(loading, {
    type: "status",
    attempt: loading.attempt,
    now: openedAt + 11_000,
    result: { ok: true, state: "starting" },
  })

  expect(view(started.state).message).toBe("serviceStarting")

  const expiredAt = openedAt + 180_000
  const expired = transition(started.state, { type: "status", attempt: started.state.attempt, now: expiredAt, result })
  expect(view(expired.state)).toMatchObject({ message: "serviceUnavailable", retry: true })
  expect(expired.effects).toEqual([])

  const retried = transition(expired.state, { type: "refresh", now: expiredAt }).state
  const next = transition(retried, { type: "status", attempt: retried.attempt, now: expiredAt + 1_000, result })
  expect(view(next.state).message).not.toBe("serviceUnavailable")
})

test("an unavailable startup reply without a reason keeps polling until the deadline", () => {
  const loading = transition(initial, { type: "target", available: true, now: 0 }).state
  const result = { ok: false, issue: "unavailable" } as const
  const pending = transition(loading, { type: "status", attempt: loading.attempt, now: 1000, result })

  expect(view(pending.state)).toMatchObject({ message: "serviceStarting", retry: false })
  expect(pending.effects).toMatchObject([{ type: "status", attempt: pending.state.attempt }])

  const expired = transition(pending.state, { type: "status", attempt: pending.state.attempt, now: 180_000, result })
  expect(view(expired.state)).toMatchObject({ message: "serviceUnavailable", retry: true })
  expect(expired.effects).toEqual([])
})

test("polling is bounded and keeps edits made while the connection is pending", () => {
  const loading = transition(initial, { type: "target", available: true, now: 0 }).state
  const pending = { ok: true, value: { ...fresh, revision: 1, state: "pending" } } as const
  const applying = transition(loading, { type: "status", attempt: loading.attempt, now: 1000, result: pending }).state
  const edited = transition(applying, { type: "edit", patch: { username: "next-user" } }).state
  expect(view(edited)).toMatchObject({ message: "pending", readOnly: false, draft: { username: "next-user" } })
  const paused = transition(edited, { type: "status", attempt: edited.attempt, now: 16000, result: pending })
  expect(paused.effects).toEqual([])
  expect(view(paused.state)).toMatchObject({
    message: "applicationPaused",
    busy: false,
    retry: true,
    draft: { username: "next-user" },
  })
  expect(check(paused.state).effects).toMatchObject([{ type: "check", input: { revision: 1, username: "next-user" } }])
})

test.each([false, true])("a late ready status activates the saved connection unless explicitly reset (%s)", (reset) => {
  const checking = transition(form(), { type: "submit" }).state
  const saving = transition(checking, { type: "checked", attempt: checking.attempt, result: validation }).state
  const pending = { ok: true, value: { ...fresh, revision: 1, state: "pending" } } as const
  const applying = transition(saving, { type: "saved", attempt: saving.attempt, now: 1000, result: pending }).state
  const paused = transition(applying, { type: "status", attempt: applying.attempt, now: 16_000, result: pending })
  expect(view(paused.state)).toMatchObject({ busy: false, awaitingActivation: true })
  expect(paused.effects).toEqual([])

  const waiting = reset ? transition(paused.state, { type: "reset" }).state : paused.state
  const refresh = transition(waiting, { type: "refresh", now: 18_000, background: true }).state

  const failed = transition(refresh, {
    type: "status", attempt: refresh.attempt, now: 19_000, result: { ok: false, issue: "unavailable" },
  }).state

  const retry = transition(failed, { type: "refresh", now: 21_000, background: true }).state
  const ready = { ...fresh, revision: 1, generation: 1, state: "ready" } as const
  const applied = transition(retry, { type: "status", attempt: retry.attempt, now: 22_000, result: { ok: true, value: ready } })
  expect(view(applied.state)).toMatchObject({ connected: ready, awaitingActivation: false })
  expect(applied.effects).toEqual(reset ? [] : [{ type: "activated", status: ready }])
})

test("a temporary status failure retries and refreshes the pending task count", () => {
  const pending = { ...fresh, revision: 1, state: "pending", application: { state: "pending", tasks: 2 } } as const
  const applying = form(pending)
  expect(view(applying).waitingTasks).toBe(2)

  const failedPoll = transition(applying, {
    type: "status",
    attempt: applying.attempt,
    now: 2000,
    result: { ok: false, issue: "unavailable" },
  })

  expect(failedPoll.effects).toMatchObject([{ type: "status", delay: 1000 }])

  const updated = transition(failedPoll.state, {
    type: "status",
    attempt: failedPoll.state.attempt,
    now: 3000,
    result: { ok: true, value: { ...pending, application: { state: "pending", tasks: 1 } } },
  })

  expect(view(updated.state)).toMatchObject({ waitingTasks: 1, issue: undefined })
})

test("the last task count disappears when status polling runs out of time", () => {
  const applying = form({ ...fresh, revision: 1, state: "pending", application: { state: "pending", tasks: 2 } })

  const expired = transition(applying, {
    type: "status",
    attempt: applying.attempt,
    now: 16000,
    result: { ok: false, issue: "unavailable" },
  })

  expect(expired.effects).toEqual([])
  expect(view(expired.state)).toMatchObject({ waitingTasks: 0, retry: true })
})

test("ignores an obsolete file count after another conversation is selected", () => {
  const first = transitionSidebarAction(initialSidebarAction, {
    type: "ask",
    prompt: { type: "deleteConversation", id: "first", title: "Первый" },
  })

  const second = transitionSidebarAction(first.state, {
    type: "ask",
    prompt: { type: "deleteConversation", id: "second", title: "Второй" },
  })

  const late = transitionSidebarAction(second.state, { type: "counted", attempt: first.state.attempt, count: 12 })

  expect(late.state).toEqual(second.state)
  expect(transitionSidebarAction(late.state, { type: "submit", value: "", files: true }).effects).toEqual([])
  const ready = transitionSidebarAction(second.state, { type: "counted", attempt: second.state.attempt, count: 1 })
  const saving = transitionSidebarAction(ready.state, { type: "submit", value: "", files: true })

  expect(saving.effects).toEqual([
    {
      type: "execute",
      attempt: saving.state.attempt,
      action: { type: "deleteConversation", id: "second", files: true },
    },
  ])
  expect(transitionSidebarAction(saving.state, { type: "submit", value: "", files: true }).effects).toEqual([])
  expect(transitionSidebarAction(saving.state, { type: "cancel" }).state).toEqual(saving.state)
  expect(transitionSidebarAction(saving.state, { type: "completed", attempt: saving.state.attempt }).state.type).toBe(
    "closed",
  )
})

test("presents a failed project move in the form or as a notification", () => {
  const prompt = { type: "moveNew", id: "chat", title: "Отчёт" } as const
  const editing = transitionSidebarAction(initialSidebarAction, { type: "ask", prompt }).state
  const saving = transitionSidebarAction(editing, { type: "submit", value: "План", files: false }).state

  const failed = transitionSidebarAction(saving, {
    type: "completed",
    attempt: saving.attempt,
    issue: "actionUnavailable",
  })

  expect(failed.state).toMatchObject({ type: "editing", dialog: { prompt, issue: "actionUnavailable" } })

  const moving = transitionSidebarAction(initialSidebarAction, {
    type: "run",
    action: { type: "move", id: "chat", target: { type: "project", id: "reports" } },
  }).state

  expect(
    transitionSidebarAction(moving, { type: "completed", attempt: moving.attempt, issue: "actionFilesBusy" }),
  ).toMatchObject({ state: { type: "closed" }, effects: [{ type: "notify", issue: "actionFilesBusy" }] })
})

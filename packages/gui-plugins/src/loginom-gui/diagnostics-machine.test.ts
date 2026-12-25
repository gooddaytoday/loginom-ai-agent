import { expect, test } from "bun:test"
import type { DiagnosticsStatus } from "@loginom-ai-agent/loginom-host/diagnostics-rpc"
import { initial, transition, view } from "./diagnostics-machine"
import { diagnosticsRows } from "./diagnostics-rows"

const operational: DiagnosticsStatus = {
  loginom: "ready",
  address: "http://127.0.0.1:8080/",
  model: { id: "test/model", available: true },
  help: true,
  catalog: { bundled: true, source: "notConnected" },
  policy: { state: "absent" },
  policyFile: "policy.json",
  network: "online",
}

test("diagnostics reports all eight rows and points to settings or administrator action", () => {
  expect(diagnosticsRows(operational)).toEqual([
    { id: "loginom", ok: true, tab: "loginom" },
    { id: "model", ok: true, tab: "models" },
    { id: "help", ok: true, tab: "about" },
    { id: "catalog", ok: false, tab: "catalog" },
    { id: "policy", ok: true, tab: undefined },
    { id: "network", ok: true, tab: "network" },
    { id: "service", ok: true, tab: "servers" },
    { id: "journal", ok: null, tab: undefined },
  ])

  // No outside catalog exists for the closed network, so the bundled one is all there is to check.
  const closed = { ...operational, network: "closed" } as const
  expect(diagnosticsRows(closed).find((row) => row.id === "catalog")?.ok).toBe(true)
  expect(diagnosticsRows({ ...closed, catalog: { ...closed.catalog, bundled: false } })[3].ok).toBe(false)

  // A service that has just started has checked nothing: that is not a problem. A lost connection is.
  const loginom = (state: DiagnosticsStatus["loginom"]) => diagnosticsRows({ ...operational, loginom: state })[0].ok
  expect([loginom("starting"), loginom("unchecked"), loginom("unavailable")]).toEqual([null, null, false])

  const issues = diagnosticsRows({
    ...operational,
    loginom: "failed",
    model: { id: "test/disabled", available: false },
    help: false,
    policy: { state: "invalid", issue: "syntax" },
  })

  expect(issues.filter((row) => row.ok === false).map((row) => row.id)).toEqual([
    "loginom",
    "model",
    "help",
    "catalog",
    "policy",
    "network",
  ])
})

test("an unavailable agent service never reports stale healthy rows", () => {
  const available = open()
  const checking = transition(available, { type: "check" }).state
  const failed = transition(checking, { type: "status", attempt: checking.attempt, status: undefined }).state
  const result = view(failed, true)
  expect(result.rows).toHaveLength(8)
  expect(result.problems).toHaveLength(7)
  expect(result.problems).toContainEqual({ id: "service", ok: false, tab: "servers" })
  expect(result.canSave).toBe(false)
  expect(result.canCheck).toBe(true)
})

function open() {
  const loading = transition(initial, { type: "target", available: true }).state

  return transition(loading, { type: "status", attempt: loading.attempt, status: operational }).state
}

test("a completed check includes the disconnected catalog in the summary", () => {
  const checking = transition(open(), { type: "check" }).state
  expect(view(checking, true)).toMatchObject({ problems: undefined, canCheck: false, canSave: false })

  const checked = transition(checking, { type: "status", attempt: checking.attempt, status: operational }).state
  expect(view(checked, true)).toMatchObject({
    problems: [{ id: "catalog", ok: false, tab: "catalog" }],
    canCheck: true,
    canSave: true,
  })
})

test("a save blocks duplicate work and settles whether it writes, is cancelled or fails", () => {
  const ready = open()
  expect(view(ready, false).canSave).toBe(false)
  expect(transition(ready, { type: "save", available: false }).state).toBe(ready)

  const saving = transition(ready, { type: "save", available: true }).state
  expect(transition(saving, { type: "save", available: true }).state).toBe(saving)
  expect(transition(saving, { type: "check" }).state).toBe(saving)

  for (const report of [{ type: "saved", path: "report.json" }, undefined, { type: "failed" }] as const) {
    const completed = transition(saving, { type: "report", attempt: saving.attempt, report }).state
    expect(view(completed, true)).toMatchObject({ canSave: true, saving: false, report })
  }
})

test("target changes and disposal ignore reports and status from older attempts", () => {
  const saving = transition(open(), { type: "save", available: true }).state
  const reloading = transition(saving, { type: "target", available: true }).state
  const lateSave = { type: "report", attempt: saving.attempt, report: { type: "saved", path: "old.json" } } as const
  expect(transition(reloading, lateSave).state).toBe(reloading)

  const oldStatus = { type: "status", attempt: reloading.attempt, status: operational } as const
  const nextTarget = transition(reloading, { type: "target", available: true }).state
  expect(transition(nextTarget, oldStatus).state).toBe(nextTarget)

  const disposed = transition(nextTarget, { type: "disposed" }).state
  expect(transition(disposed, { ...oldStatus, attempt: nextTarget.attempt }).state).toBe(disposed)
})

import { expect, test } from "bun:test"
import type { Status } from "@loginom-ai-agent/loginom-host/network-settings-rpc"
import { initial, transition } from "./machine"

const status = {
  proxy: { source: "none", hosts: [] },
  port: { current: 28288, saved: 28288, editable: true, maximum: 32767 },
} satisfies Status

function saving() {
  const loading = transition(initial, { type: "target", available: true }).state
  const ready = transition(loading, { type: "loaded", attempt: loading.attempt, status }).state
  const draft = transition(ready, { type: "edit", draft: "28290" }).state

  return transition(draft, { type: "save" }).state
}

test("a timed-out save reloads status and confirms an already saved port", () => {
  const pending = saving()
  const check = transition(pending, { type: "saved", attempt: pending.attempt })

  expect(check.command).toEqual({ type: "status", attempt: check.state.attempt })
  expect(transition(check.state, { type: "save" }).command).toBeUndefined()

  const saved = { ...status, port: { ...status.port, saved: 28290 } }
  const result = transition(check.state, { type: "loaded", attempt: check.state.attempt, status: saved })

  expect(result.state).toEqual({ type: "ready", attempt: check.state.attempt, draft: "28290", status: saved })
  expect(transition(result.state, { type: "save" }).command).toBeUndefined()
})

test.each([status, undefined])("an unconfirmed save keeps the draft available for retry", (observed) => {
  const pending = saving()
  const check = transition(pending, { type: "saved", attempt: pending.attempt }).state
  const result = transition(check, { type: "loaded", attempt: check.attempt, status: observed })

  expect(result.state).toMatchObject({ type: "ready", draft: "28290", issue: "unconfirmed", status })
  expect(transition(result.state, { type: "save" }).command).toMatchObject({ type: "save", port: 28290 })
})

test("a status reply from the previous server cannot confirm the save", () => {
  const pending = saving()
  const check = transition(pending, { type: "saved", attempt: pending.attempt }).state
  const switched = transition(check, { type: "target", available: true }).state

  expect(transition(switched, { type: "loaded", attempt: check.attempt, status }).state).toBe(switched)
})

const unlocked = { ...status, network: { mode: "online", preference: "online", locked: false } } satisfies Status

function modeReady(status: Status) {
  const loading = transition(initial, { type: "target", available: true }).state

  return transition(loading, { type: "loaded", attempt: loading.attempt, status }).state
}

test("a lost mode reply is reconciled with the service while the port draft stays intact", () => {
  const ready = transition(modeReady(unlocked), { type: "edit", draft: "28290" }).state
  const started = transition(ready, { type: "save-mode", mode: "device" })
  const observed = { ...unlocked, network: { ...unlocked.network, preference: "device" } } satisfies Status

  expect(started.command).toMatchObject({ type: "save-mode", mode: "device" })
  expect(transition(started.state, { type: "save" }).command).toBeUndefined()
  const check = transition(started.state, { type: "mode-saved", attempt: started.state.attempt })
  expect(check.command).toMatchObject({ type: "status" })
  expect(
    transition(check.state, { type: "loaded", attempt: check.state.attempt, status: observed }).state,
  ).toMatchObject({
    type: "ready",
    draft: "28290",
    status: observed,
  })
})

test("a locked mode issues no write and a late save can't change the new target", () => {
  const locked = modeReady({ ...unlocked, network: { mode: "device", locked: true } })
  expect(transition(locked, { type: "save-mode", mode: "online" }).command).toBeUndefined()

  const started = transition(modeReady(unlocked), { type: "save-mode", mode: "intranet" }).state
  const switched = transition(started, { type: "target", available: true }).state
  expect(transition(switched, { type: "mode-saved", attempt: started.attempt, result: "saved" }).state).toBe(switched)
})

test("saving a mode updates the effective mode and a managed reply refreshes the lock", () => {
  const started = transition(modeReady(unlocked), { type: "save-mode", mode: "intranet" }).state
  const saved = transition(started, { type: "mode-saved", attempt: started.attempt, result: "saved" })
  expect(saved.state).toMatchObject({ status: { network: { mode: "intranet", preference: "intranet" } } })

  const managed = transition(started, { type: "mode-saved", attempt: started.attempt, result: "managed" })
  expect(managed.command).toMatchObject({ type: "status" })
  const locked = { ...unlocked, network: { mode: "device", locked: true } } satisfies Status
  expect(transition(managed.state, { type: "loaded", attempt: managed.state.attempt, status: locked }).state)
    .toMatchObject({ status: locked, modeIssue: "managed" })
})

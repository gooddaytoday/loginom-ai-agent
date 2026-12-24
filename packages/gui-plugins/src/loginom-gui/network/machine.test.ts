import { expect, test } from "bun:test"
import type { Network, Status } from "@loginom-ai-agent/loginom-host/network-settings-rpc"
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

const network = {
  mode: "online",
  saved: "online",
  allowed: ["https://loginom.example"],
  managed: false,
  selectable: true,
  policyFile: "/etc/loginom-ai-agent/policy.json",
} satisfies Network

function choosing(offered: Network = network) {
  const loading = transition(initial, { type: "target", available: true }).state
  const ready = transition(loading, { type: "loaded", attempt: loading.attempt, status: { ...status, network: offered } })
  const draft = transition(ready.state, { type: "edit", draft: "28290" }).state

  return { ready: draft, ...transition(draft, { type: "choose", mode: "closed" }) }
}

test("a chosen mode counts once the service's status shows it, and an unsaved port stays in the form", () => {
  const { state, command } = choosing()
  expect(command).toEqual({ type: "save-mode", attempt: state.attempt, mode: "closed" })
  expect(transition(state, { type: "choose", mode: "closed" }).command).toBeUndefined()

  const reading = transition(state, { type: "mode-saved", attempt: state.attempt })
  expect(reading.command).toEqual({ type: "status", attempt: reading.state.attempt })

  const closed = { ...status, network: { ...network, mode: "closed", saved: "closed" } } satisfies Status
  const result = transition(reading.state, { type: "loaded", attempt: reading.state.attempt, status: closed })
  expect(result.state).toEqual({ type: "ready", attempt: reading.state.attempt, status: closed, draft: "28290" })
})

test.each([
  ["unavailable", undefined],
  ["unavailable", network],
  ["managed", { ...network, managed: true }],
] as const)("a mode that was not saved says why: %s", (modeIssue, observed) => {
  const { state } = choosing()
  const reading = transition(state, { type: "mode-saved", attempt: state.attempt }).state

  const result = transition(reading, {
    type: "loaded",
    attempt: reading.attempt,
    status: observed && { ...status, network: observed },
  })

  expect(result.state).toMatchObject({ type: "ready", modeIssue, draft: "28290" })
})

test.each([
  { ...network, selectable: false },
  { ...network, managed: true },
])("neither a hidden nor an administrator's mode can be changed", (offered) => {
  const { ready, state, command } = choosing(offered)
  expect(state).toBe(ready)
  expect(command).toBeUndefined()
})

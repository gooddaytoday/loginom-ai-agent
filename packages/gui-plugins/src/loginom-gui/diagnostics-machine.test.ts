import { expect, test } from "bun:test"
import { diagnosticsView, transition, type Check, type State } from "./diagnostics-machine"

test("diagnostics claims a check and ignores another action and a stale completion", () => {
  const attempt = Symbol()
  const check = transition({ kind: "idle" }, { type: "start", action: "check", attempt })
  expect(diagnosticsView(check)).toMatchObject({ busy: true, checking: true })
  expect(transition(check, { type: "start", action: "save", attempt: Symbol() })).toBe(check)
  expect(transition(check, { type: "finish", attempt: Symbol() })).toBe(check)
  const checked: Check = {
    key: Symbol(),
    visit: Symbol(),
    reading: { network: { mode: "device", locked: true }, loginom: undefined },
  }
  expect(diagnosticsView(transition(check, { type: "finish", attempt, checked }))).toEqual({
    busy: false,
    checking: false,
    last: checked,
  })
})

test("closing a save dialog leaves the last completed check visible", () => {
  const last: Check = { key: Symbol(), visit: Symbol(), reading: { network: undefined, loginom: undefined } }
  const idle: State = { kind: "idle", last }
  const attempt = Symbol()
  const saving = transition(idle, { type: "start", action: "save", attempt })
  expect(diagnosticsView(saving)).toEqual({ busy: true, checking: false, last })
  expect(transition(saving, { type: "finish", attempt })).toEqual(idle)
})

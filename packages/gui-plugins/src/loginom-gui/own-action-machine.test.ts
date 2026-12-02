import { expect, test } from "bun:test"
import { initialSave, saveView, transitionSave } from "./own-action-machine"

test("the editor accepts one save, then allows a retry after failure", () => {
  const pending = transitionSave(initialSave, { type: "submit" }).state
  expect(saveView(pending)).toEqual({ canSubmit: false, saving: true, failed: false })
  expect(transitionSave(pending, { type: "submit" }).state).toBe(pending)

  const failed = transitionSave(pending, { type: "settled", saved: false })
  expect(failed.close).toBeUndefined()
  expect(saveView(failed.state)).toEqual({ canSubmit: true, saving: false, failed: true })

  const retry = transitionSave(failed.state, { type: "submit" }).state
  expect(saveView(retry).failed).toBe(false)
  expect(transitionSave(retry, { type: "settled", saved: true }).close).toBe(true)
})

test("a save that finishes after the editor closes has no effect", () => {
  const pending = transitionSave(initialSave, { type: "submit" }).state
  const disposed = transitionSave(pending, { type: "dispose" }).state
  expect(transitionSave(disposed, { type: "settled", saved: true })).toEqual({ state: disposed })
  expect(transitionSave(disposed, { type: "settled", saved: false })).toEqual({ state: disposed })
})

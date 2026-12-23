import { describe, expect, test } from "bun:test"
import { modelTrouble } from "./field"

describe("when the model comes back to the message field", () => {
  const model = { id: "alpha", providerID: "opencode" }
  const answered = { type: "assistant", model }
  const failed = { type: "assistant", model, error: { type: "provider.transport" } }

  test.each([
    { name: "stays in the menu while all is well", input: { current: model, messages: [answered] }, trouble: false },
    { name: "while the models load", input: { loading: true, messages: [] }, trouble: false },
    { name: "comes back with no model available", input: { messages: [] }, trouble: true },
    { name: "comes back with a usage limit", input: { current: model, limited: true, messages: [] }, trouble: true },
    { name: "comes back after the model failed to answer", input: { current: model, messages: [failed] }, trouble: true },
    {
      name: "stays away once another model is chosen",
      input: { current: { id: "beta", providerID: "opencode" }, messages: [failed] },
      trouble: false,
    },
    {
      name: "stays away once the person writes again",
      input: { current: model, messages: [failed, { type: "user" }] },
      trouble: false,
    },
    {
      name: "stays away when the model declined the request",
      input: { current: model, messages: [{ ...failed, error: { type: "provider.content-filter" } }] },
      trouble: false,
    },
  ])("$name", (row) => {
    expect(modelTrouble({ loading: false, limited: false, current: undefined, ...row.input })).toBe(row.trouble)
  })
})

import test from "node:test"
import assert from "node:assert/strict"
import { checkedNodeActions, verifyCheckedSettings } from "../lib/package-check-actions.mjs"

test("only grounded, supported changes are offered for a saved filter", () => {
  const filter = {
    type: "TBGFilterDataEngine",
    filter_conditions: [{ field: "Age", relation: "frtLess", value: "17" }],
  }
  assert.ok(checkedNodeActions(filter).modes.includes("conditions"))
  assert.ok(
    !checkedNodeActions({
      ...filter,
      filter_conditions: [{ field: "", relation: "frtLessOrEqual", value: "7" }],
    }).modes.includes("conditions"),
  )
  const parameters = {
    groups: [[{ field: { kind: "input_field", name: "Age" }, type: "integer", operator: "<", value: 18 }]],
  }
  assert.doesNotThrow(() => verifyCheckedSettings(filter, "conditions", parameters))
  assert.throws(() =>
    verifyCheckedSettings(filter, "conditions", {
      groups: [[{ ...parameters.groups[0][0], field: { kind: "row_number" } }]],
    }),
  )
  assert.throws(() =>
    verifyCheckedSettings(filter, "conditions", { groups: [[{ ...parameters.groups[0][0], type: "unknown" }]] }),
  )
  assert.throws(() =>
    verifyCheckedSettings(filter, "conditions", { groups: [[{ ...parameters.groups[0][0], value: 17 }]] }),
  )
})

test("sorting plans validate native settings and bind observed fields", () => {
  const sorting = { type: "TBGSortingEngine", sorting_keys: [{ field: "Order", direction: "ascending" }] }
  const keys = [{ field: { kind: "input_field", name: "Order" }, direction: "DESC" }]
  assert.ok(checkedNodeActions(sorting).modes.includes("keys"))
  assert.doesNotThrow(() => verifyCheckedSettings(sorting, "keys", { keys }))
  assert.throws(() => verifyCheckedSettings(sorting, "keys", { keys, compare_with_locale: true }))
  assert.throws(() => verifyCheckedSettings(sorting, "keys", { keys: [{ ...keys[0], direction: "ASC" }] }))
  assert.equal(checkedNodeActions({ type: "TBGUnknownEngine" }), undefined)
})

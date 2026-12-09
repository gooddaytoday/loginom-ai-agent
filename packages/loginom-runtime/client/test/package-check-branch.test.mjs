import assert from "node:assert/strict"
import test from "node:test"
import { describeCheckedBranchNodeTypes, prepareCheckedBranch } from "../lib/package-check-branch.mjs"

const moduleGuid = "ca2e8ded-5638-49f2-85fc-8fd6a51f0316"
const source = {
  guid: "0e5f1870-1df0-4ec3-8b48-89cd298c05c9",
  label: "Orders",
  type: "TBGImportTextFileEngine",
  ports: [{ kind: "workflow", direction: "output", index: 0, guid: "cc87f869-469b-47c8-bd85-bc64c446328d" }],
}
const workflow = { key: [moduleGuid], nodes: [source], links: [] }
const entries = [{ workflow }]
const proposal = {
  mode: "branch",
  title: "Totals independent of the number of groups",
  steps: [
    {
      key: "totals",
      label: "Aggregate total number of orders",
      nodeType: "variables.from_table",
      operation: "aggregate",
      parameters: { fields: [{ field: { kind: "input_field", name: "order_id" }, aggregations: ["count"] }] },
      inputs: [{ kind: "existing", ref: source.guid, input: 0, output: 0, port: "data" }],
    },
    {
      key: "list",
      label: "Totals rows",
      nodeType: "variables.to_table",
      operation: "rows",
      parameters: {},
      inputs: [{ kind: "step", ref: "totals", input: 0, output: 0, port: "variables" }],
    },
  ],
  verify: { step: "list", rows: 1, columns: ["Name", "DisplayName", "Value"] },
}

test("a checked branch binds exact existing and planned ports to one saved module", () => {
  const checked = prepareCheckedBranch(proposal, entries)

  assert.equal(checked.moduleGuid, moduleGuid)
  assert.deepEqual(checked.steps[0].inputs[0], {
    ...proposal.steps[0].inputs[0],
    sourceLabel: source.label,
    sourceType: "imports.text",
    sourcePortGuid: source.ports[0].guid,
  })
  assert.deepEqual(checked.steps[1].inputs[0], {
    ...proposal.steps[1].inputs[0],
    sourceLabel: proposal.steps[0].label,
    sourceType: "variables.from_table",
  })
  assert.deepEqual(checked.verify, proposal.verify)
  assert.equal(describeCheckedBranchNodeTypes().some((node) => node.parameters !== undefined), false)
  assert.equal(describeCheckedBranchNodeTypes(["variables.from_table"])[0].parameters.type, "object")
})

test("a checked branch refuses unsafe saved ancestors and duplicate or cross-module source identities", () => {
  const upstream = { ...source, guid: "08a17d97-7af9-4683-b28e-be94d7067ff3", type: "programming.javascript" }
  const link = { source: { node_guid: upstream.guid }, target: { node_guid: source.guid } }

  assert.throws(() => prepareCheckedBranch(proposal, [{ workflow: { ...workflow, nodes: [source, upstream], links: [link] } }]),
    /PACKAGE_CHECK_TRIAL_EXTERNAL_OPERATION/)
  assert.throws(() => prepareCheckedBranch(proposal, [...entries, { workflow: { ...workflow, key: [upstream.guid] } }]),
    /one top-level module/)
  assert.throws(() => prepareCheckedBranch(proposal, [{ workflow: { ...workflow, key: [moduleGuid, upstream.guid] } }]),
    /one top-level module/)
  assert.throws(() => prepareCheckedBranch(proposal, [{ workflow: { ...workflow, nodes: [{ ...source, ports: [] }] } }]),
    /observed saved table output/)
})

test("unsupported actions and disconnected steps are refused before they can enter a plan", () => {
  const first = proposal.steps[0]
  const last = proposal.steps[1]
  const additional = { ...first, label: "Unused", key: "unused" }

  assert.throws(() => prepareCheckedBranch({ ...proposal, steps: [{ ...first, nodeType: "exports.text" }, last] }, entries),
    /supported branch operation/)
  assert.throws(() => prepareCheckedBranch({ ...proposal, steps: [first, additional, last] }, entries),
    /every step must contribute/)
  assert.throws(() => prepareCheckedBranch({ ...proposal, steps: [first, { ...last, inputs: [{ ...last.inputs[0], ref: "list" }] }] }, entries),
    /earlier step/)
  assert.throws(() => prepareCheckedBranch({ ...proposal, steps: [{ ...first, parameters: {} }, last] }, entries),
    /requires fields/)
})

const trial = {
  status: "completed", nodeGuid: source.guid, executionID: "verified-execution",
  columns: [{ name: "order_id", type: "integer" }],
}

test("recognizes the separately stored scenario variable source without treating unknown links as safe", () => {
  const variablesGuid = "08a17d97-7af9-4683-b28e-be94d7067ff3"
  const input = { source: { node_guid: variablesGuid }, target: { node_guid: source.guid } }
  const saved = { ...workflow, variable_source_guid: variablesGuid, links: [input] }

  assert.deepEqual(prepareCheckedBranch(proposal, [{ workflow: saved }], [trial]).verify, proposal.verify)
  assert.throws(() => prepareCheckedBranch(proposal, [{ workflow: { ...saved, variable_source_guid: null } }], [trial]),
    /LOGINOM_EXPORT_PLAN_UNAVAILABLE/)
  assert.throws(() => prepareCheckedBranch(proposal, [{ workflow: { ...saved, links: [input, {
    source: { node_guid: source.guid }, target: { node_guid: variablesGuid },
  }] } }], [trial]), /variable source cannot have upstream links/)
})

test("checks precisely named fields and types against the executed source table", () => {
  assert.deepEqual(prepareCheckedBranch(proposal, entries, [trial]).verify, proposal.verify)
  assert.throws(() => prepareCheckedBranch(proposal, entries, [{ ...trial, columns: [{ name: "other_id", type: "integer" }] }]),
    /input field is missing: order_id/)

  const first = proposal.steps[0]
  const totals = { ...proposal, steps: [{
    ...first,
    parameters: { fields: [{ field: { kind: "input_field", name: "order_id" }, aggregations: ["sum"] }] },
  }, proposal.steps[1]] }

  assert.throws(() => prepareCheckedBranch(totals, entries, [{ ...trial, columns: [{ name: "order_id", type: "string" }] }]),
    /does not support sum/)
})

test("filtering, sorting, and grouping each reject unobserved field names when the source schema is known", () => {
  const field = { kind: "input_field", name: "not_in_table" }
  const operations = [
    ["transform.filter_data", "conditions", { groups: [[{ field, operator: ">", type: "integer", value: 0 }]] }],
    ["transform.sorting", "keys", { keys: [{ field, direction: "ASC" }] }],
    ["transform.group_data", "aggregate", { group_by: [field], measures: [] }],
  ]
  for (const [nodeType, operation, parameters] of operations) {
    const step = { ...proposal.steps[0], nodeType, operation, parameters }
    const edit = { ...proposal, steps: [step], verify: { step: step.key, rows: 1, columns: ["order_id"] } }

    assert.throws(() => prepareCheckedBranch(edit, entries, [trial]), /input field(?: is missing)?: not_in_table/)
  }
})

test("does not use another node's or another port's trial schema as source evidence", () => {
  const columns = [{ name: "unrelated", type: "string" }]
  assert.doesNotThrow(() => prepareCheckedBranch(proposal, entries, [{ ...trial, nodeGuid: moduleGuid, columns }]))
  assert.doesNotThrow(() => prepareCheckedBranch(proposal, entries, [{ ...trial, status: "unconfirmed", columns }]))

  const filteredSource = { ...source, type: "transform.filter_data", ports: [...source.ports, {
    ...source.ports[0], index: 1, guid: "43222774-703d-4c3e-915e-a9cf195f3289",
  }] }
  const right = { ...proposal, steps: [{ ...proposal.steps[0], inputs: [{ ...proposal.steps[0].inputs[0], output: 1 }] }, proposal.steps[1]] }
  assert.doesNotThrow(() => prepareCheckedBranch(right, [{ workflow: { ...workflow, nodes: [filteredSource] } }], [{ ...trial, columns }]))
})

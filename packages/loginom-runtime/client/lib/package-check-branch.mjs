import { calculatorParametersSchema, filterParametersSchema, groupingParametersSchema,
  sortingParametersSchema, unionParametersSchema } from "./node-api.mjs"
import { validateCalculatorParameters } from "./calculator-parameters.mjs"
import { isFilterVariable, resolveFilterConditions, validateFilterConditions } from "./filter-parameters.mjs"
import { resolveGroupingParameters, validateGroupingParameters } from "./grouping-parameters.mjs"
import { NODE_TYPES } from "./node-contracts.mjs"
import { nodeReadExports } from "./node-read-exports.mjs"
import { resolveSortingParameters, validateSortingParameters } from "./sorting-parameters.mjs"
import { validateUnionParameters } from "./union-parameters.mjs"
import { validateVariablesCalculatorParameters } from "./variables-calculator-parameters.mjs"
import { variablesCalculatorParametersSchema } from "./variables-calculator-schema.mjs"
import { dataToVarParametersSchema, resolveDataToVarParameters, validateDataToVarParameters } from "./variables-datatovar-parameters.mjs"
import { validateVariablesToTableParameters, variablesToTableParametersSchema } from "./variables-vartodata-parameters.mjs"

const guid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const cardByEngine = new Map(Object.values(NODE_TYPES).map((card) => [
  card.icon_class.slice("bg-vendor-icon-".length),
  card,
]))

// These operations configure new nodes with Done and leave execution to the final tabular read.
const actions = new Map(Object.entries({
  "transform.calculator": {
    modes: ["expression"], parameters: calculatorParametersSchema, table: "0", variables: "0 optional",
    validate: (parameters, mode, request) => {
      requireBranch(parameters.syntax !== "javascript", "use native Loginom expressions")
      validateCalculatorParameters(parameters, mode, request)
    },
  },
  "transform.group_data": {
    modes: ["aggregate"], parameters: groupingParametersSchema, table: "0", validate: validateGroupingParameters,
    resolve: resolveGroupingParameters,
  },
  "transform.filter_data": {
    modes: ["conditions"], parameters: filterParametersSchema, table: "0",
    validate: (parameters, _mode, request) => {
      requireBranch(request.inputs.length === 1 && request.inputs[0].input === 0, "new filter requires table input 0")
      validateFilterConditions(parameters)
      requireBranch(!parameters.groups.flat().some((condition) => isFilterVariable(condition.value ?? condition.values)),
        "filter variables require a control connection")
    },
    resolve: (parameters, columns) => {
      if (parameters.groups.some((group) => group.some((condition) => condition.field.kind === "input_field")))
        resolveFilterConditions(parameters, columns)
    },
  },
  "transform.sorting": {
    modes: ["keys"], parameters: sortingParametersSchema, table: "0", validate: validateSortingParameters,
    resolve: resolveSortingParameters,
  },
  "transform.union_data": {
    modes: ["append_all"], parameters: unionParametersSchema, table: "0..14", validate: validateUnionParameters,
  },
  "variables.from_table": {
    modes: ["aggregate"], parameters: dataToVarParametersSchema, table: "0", validate: validateDataToVarParameters,
    resolve: resolveDataToVarParameters,
  },
  "variables.calculator": {
    modes: ["expression"], parameters: variablesCalculatorParametersSchema, variables: "0",
    validate: validateVariablesCalculatorParameters,
  },
  "variables.to_table": {
    modes: ["columns", "rows"], parameters: variablesToTableParametersSchema, variables: "0",
    validate: validateVariablesToTableParameters,
  },
}))

export function describeCheckedBranchNodeTypes(nodeTypes) {
  return [...actions].flatMap(([nodeType, action]) => {
    if (nodeTypes && !nodeTypes.includes(nodeType)) return []
    const card = NODE_TYPES[nodeType]
    return [{
      nodeType, title: card.title, operations: action.modes,
      tableInputs: action.table ?? "none",
      variableInputs: action.variables ?? "none",
      tableOutputs: card.tabular_outputs,
      variableOutputs: card.variable_outputs ?? 0,
      ...(nodeTypes && { parameters: action.parameters }),
    }]
  })
}

export function prepareCheckedBranch(edit, entries, trials = []) {
  requireBranch(edit.title.trim(), "give the branch a title")
  requireBranch(JSON.stringify(edit).length <= 24_000, "branch exceeds the size limit")
  const existing = edit.steps.flatMap((step) => step.inputs.filter((input) => input.kind === "existing"))
  const sourceRefs = new Set(existing.map((input) => input.ref))
  requireBranch(sourceRefs.size > 0, "connect the branch to a saved table")
  const candidates = entries.filter(({ workflow }) => workflow.nodes.some((node) => sourceRefs.has(node.guid)))
  requireBranch(candidates.length === 1 && candidates[0].workflow.key.length === 1 && guid.test(candidates[0].workflow.key[0]),
    "all saved sources must belong to one top-level module")
  const workflow = candidates[0].workflow
  const nodes = new Map(workflow.nodes.filter((node) => node.guid).map((node) => [node.guid, node]))
  requireBranch(nodes.size === workflow.nodes.length, "saved node identity is incomplete")
  const scenarioVariables = workflow.variable_source_guid
  const links = workflow.links.map((link) => ({ source: link.source.node_guid, target: link.target.node_guid }))
  const graphNodes = workflow.nodes.map((node) => ({ ...node, type: cardFromSaved(node)?.type }))
  // The saved reader lists the builtin variable source separately from the workflow's ordinary nodes.
  if (guid.test(scenarioVariables ?? "") && !nodes.has(scenarioVariables)) {
    requireBranch(!links.some((link) => link.target === scenarioVariables), "the scenario variable source cannot have upstream links")
    graphNodes.push({ guid: scenarioVariables, type: "variables.user" })
  }

  const graph = {
    nodes: graphNodes,
    links,
  }
  for (const ref of sourceRefs) {
    requireBranch(nodeReadExports(graph, ref, { diagnostic: true }).length === 0, "source can execute an export")
  }

  const captions = new Set(workflow.nodes.map((node) => node.label.trim().toLowerCase()))
  const seen = new Map()
  // A completed trial identifies output 0 only. Other ports and planned outputs are verified during application.
  const observed = new Map(trials.flatMap((trial) => trial.status === "completed" ? [[trial.nodeGuid, trial.columns]] : []))
  const steps = edit.steps.map((step) => {
    const action = actions.get(step.nodeType)
    requireBranch(action?.modes.includes(step.operation), "choose a supported branch operation")
    requireBranch(!captions.has(step.label.trim().toLowerCase()) && !seen.has(step.key), "use unique branch keys and node names")
    captions.add(step.label.trim().toLowerCase())
    const ports = new Set()
    const inputs = step.inputs.map((input) => {
      const port = input.port + ":" + input.input
      requireBranch(!ports.has(port), "connect each input once")
      ports.add(port)
      if (input.kind === "existing") {
        const node = nodes.get(input.ref)
        const card = node && cardFromSaved(node)
        const output = node?.ports.filter((port) =>
          port.direction === "output" && port.kind === "workflow" && port.index === input.output && guid.test(port.guid ?? ""))
        requireBranch(input.port === "data" && card?.tabular_outputs > input.output &&
          card.output_kinds?.[input.output] !== "tree" && output?.length === 1, "use an observed saved table output")
        return { ...input, sourceLabel: node.label, sourceType: card.type, sourcePortGuid: output[0].guid }
      }
      const previous = seen.get(input.ref)
      const card = previous && NODE_TYPES[previous.nodeType]
      requireBranch(card && (input.port === "data" ? card.tabular_outputs : card.variable_outputs) > input.output,
        "connect to a matching output of an earlier step")
      return { ...input, sourceLabel: previous.label, sourceType: card.type }
    })
    const table = inputs.filter((input) => input.port === "data")
    const variables = inputs.filter((input) => input.port === "variables")
    requireBranch(action.table ? table.length > 0 : table.length === 0, "table input does not match the selected operation")
    requireBranch(!action.variables ? variables.length === 0
      : (action.variables.endsWith("optional") && variables.length === 0) || variables.length === 1 && variables[0].input === 0,
    "variable input does not match the selected operation")
    const document_id = "review"
    const workflow_ref = { workflow_id: "review" }
    const connect = (input) => ({ source: { document_id, workflow_id: workflow_ref.workflow_id, node_id: input.ref },
      output: input.output, input: input.input })
    action.validate(step.parameters, step.operation, {
      target: { kind: "new" },
      document_id,
      workflow_ref,
      inputs: table.map(connect),
      variable_inputs: variables.map((input) => ({ ...connect(input), kind: "variables" })),
      mappings: [],
      finish: "done",
      read: { ports: [], variable_ports: [] },
    })
    const input = table.find((link) => link.input === 0 && link.kind === "existing" && link.output === 0)
    const columns = input && observed.get(input.ref)
    if (columns) action.resolve?.(step.parameters, columns)

    seen.set(step.key, step)
    return { ...step, inputs }
  })

  const terminal = steps.at(-1)
  requireBranch(terminal?.key === edit.verify.step && NODE_TYPES[terminal.nodeType].tabular_outputs > 0,
    "verify a tabular output of the last step")
  requireBranch(new Set(edit.verify.columns.map((name) => name.toLowerCase())).size === edit.verify.columns.length,
    "specify unique expected column names in order")
  const covered = new Set([terminal.key])
  for (const step of steps.toReversed()) {
    if (!covered.has(step.key)) continue
    for (const input of step.inputs) if (input.kind === "step") covered.add(input.ref)
  }
  requireBranch(covered.size === steps.length, "every step must contribute to the checked output")
  return { ...edit, moduleGuid: workflow.key[0], steps }
}

function cardFromSaved(node) {
  const stem = node.type.replace(/^bg-vendor-icon-/, "")
    .replace(/^TBG(.+?)(?:ComponentEngine|Engine|Component)?$/, "$1").toLowerCase()
  return Object.hasOwn(NODE_TYPES, node.type) ? NODE_TYPES[node.type] : cardByEngine.get(stem)
}

function requireBranch(condition, message) {
  if (!condition) throw Error("PACKAGE_CHECK_INVALID_BRANCH: " + message)
}

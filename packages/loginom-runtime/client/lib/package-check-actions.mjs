import { NODE_RENAME_MODE, NODE_TYPES } from "./node-contracts.mjs"
import { validateFilterConditions } from "./filter-parameters.mjs"
import { validateSortingParameters } from "./sorting-parameters.mjs"

const graphTypes = new Map(
  Object.values(NODE_TYPES).map((card) => [card.icon_class.slice("bg-vendor-icon-".length), card]),
)
const relations = {
  frtLess: "<",
  frtLessOrEqual: "<=",
  frtGreater: ">",
  frtGreaterOrEqual: ">=",
  frtEqual: "=",
  frtNotEqual: "<>",
}
const named = (field) => typeof field === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(field)
const distinct = (fields) => fields.length > 0 && fields.every(named) && new Set(fields).size === fields.length

// Only expose settings whose prior values the package reader can actually identify.
const settings = {
  "transform.filter_data": {
    mode: "conditions",
    available: (node) => {
      const [condition] = node.filter_conditions ?? []
      return (
        node.filter_conditions?.length === 1 &&
        (condition.field_kind === undefined || condition.field_kind === "input_field") &&
        named(condition.field) &&
        Object.hasOwn(relations, condition.relation) &&
        condition.value != null &&
        condition.value !== "" &&
        condition.lower_bound == null &&
        condition.upper_bound == null
      )
    },
  },
  "transform.sorting": {
    mode: "keys",
    available: (node) =>
      !!node.sorting_keys?.length &&
      distinct(node.sorting_keys.map((key) => key.field)) &&
      node.sorting_keys.every((key) => ["ascending", "descending"].includes(key.direction)),
  },
}

export function checkedNodeActions(node) {
  if (node.boundary_role) return
  const stem = node.type
    .replace(/^bg-vendor-icon-/, "")
    .replace(/^TBG(.+?)(?:ComponentEngine|Engine|Component)?$/, "$1")
    .toLowerCase()
  const card = graphTypes.get(stem) ?? (Object.hasOwn(NODE_TYPES, node.type) ? NODE_TYPES[node.type] : undefined)
  if (card?.graph_handler !== "node_target_v1" || card.target_modes?.includes("new") === false) return
  const contract = settings[card.type]
  const configuration = contract && card.modes.includes(contract.mode) && contract.available(node)
  return { type: card.type, modes: configuration ? [NODE_RENAME_MODE, contract.mode] : [NODE_RENAME_MODE] }
}

export function verifyCheckedSettings(node, mode, p) {
  if (!checkedNodeActions(node)?.modes.includes(mode) || JSON.stringify(p).length > 4096)
    throw Error("PACKAGE_CHECK_INVALID_EDIT")
  if (mode === "conditions") {
    validateFilterConditions(p)
    const [prior] = node.filter_conditions
    const next = p.groups[0][0]
    if (
      p.groups.length === 1 &&
      p.groups[0].length === 1 &&
      next.field.kind === "input_field" &&
      next.field.name === prior.field &&
      Object.values(relations).includes(next.operator) &&
      typeof next.value !== "object" &&
      (next.operator !== relations[prior.relation] || String(next.value) !== prior.value)
    )
      return
  }
  if (mode === "keys") {
    validateSortingParameters(p, mode, {
      target: { kind: "existing" },
      inputs: [],
      mappings: [],
      finish: "done",
      read: { ports: [] },
    })
    if (
      Object.keys(p).length === 1 &&
      Array.isArray(p.keys) &&
      p.keys.length === node.sorting_keys.length &&
      p.keys.every((k) => node.sorting_keys.some((old) => old.field === k.field.name)) &&
      p.keys.some(
        (k, i) =>
          k.field.name !== node.sorting_keys[i].field ||
          k.direction !== (node.sorting_keys[i].direction === "ascending" ? "ASC" : "DESC"),
      )
    )
      return
  }
  throw Error("PACKAGE_CHECK_INVALID_EDIT: settings must express a verified difference on the observed fields")
}

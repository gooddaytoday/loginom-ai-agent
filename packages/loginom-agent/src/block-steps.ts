// Which steps of a saved package can be gathered into a submodel. The model passes over them, or names steps that Loginom
// would not gather; the graph answers both. What is refused here is what the action refuses before it touches anything
// (planNodeGroup in loginom-runtime/client/lib/node-group.mjs).
import { PackageInspection } from "@loginom-ai-agent/loginom-host/package-inspect"
import { isRecord } from "@opencode/util/record"
import { Option, Schema } from "effect"
import { finalNodes } from "./final-nodes"
import {
  groupBlocksFindingId,
  type Inspecting,
  offeredBlocks,
  packageInspectTool,
  type PackageReviewReport,
  packageReviewReportTool,
} from "./package-review-contract"
import { facts, succeeded } from "./step-attempts"

type StepCall = Parameters<typeof succeeded>[0]
type Workflow = PackageInspection["modules"][number]["workflow"]
type Node = Workflow["nodes"][number]
type Link = Workflow["links"][number]
type Chain = { guid: string; label: string }[]
export type BlockChain = { module: string; steps: Chain }
export type LooseSteps = {
  chains: Chain[]
  gathered: number
  /** The steps were added to an opened package, whose other nodes are not the agent's to rearrange. */
  extended: boolean
}

const mostPorts = 8
// A source stays on the diagram, and so does what holds other steps, points at one, or acts outside the scenario.
const outside =
  /^(unknown|IBGImport\w+|IBGRESTClient|IBGReferenceNodeComponentEngine|IBGConditionComponentEngine|IBGLoopComponent|IBGModelGenericComponentEngine|IBGSQLScriptEngine)$/
const caption = (node: Node) => `«${node.label || node.name}»`
const portName = (node: Node | undefined, guid: string) =>
  [...(node?.outputPorts ?? []), ...(node?.serviceOutputPorts ?? [])].find((port) => port.guid === guid)?.name

function graphOf(workflow: Workflow) {
  const nodes = new Map(workflow.nodes.map((node) => [node.guid, node]))
  const ordered = workflow.serviceLinks.filter(
    (link) => portName(nodes.get(link.sourceNodeGuid), link.sourcePortGuid) === "SynchronizationOutputPort",
  )
  // «Узел-ссылка» and «Выполнение узла» are linked from the node they point at. It may move into a submodel, they stay.
  return { nodes, ordered, pointing: workflow.serviceLinks.filter((link) => !ordered.includes(link)) }
}

/** The steps a submodel can take, by GUID. */
function movable(inspection: Pick<PackageInspection, "modules">, workflow: Workflow) {
  const results = new Set(finalNodes(inspection).map((node) => node.guid))
  const { nodes, pointing } = graphOf(workflow)
  const found = workflow.nodes.filter(
    (node) =>
      !node.submodel &&
      !node.isExport &&
      ![node.engineKind, ...node.engineInterfaces].some((kind) => outside.test(kind)) &&
      !results.has(node.guid) &&
      workflow.links.some((link) => link.sourceNodeGuid === node.guid) &&
      !pointing.some((link) => link.targetNodeGuid === node.guid) &&
      // It is served by a connection, which cannot cross the border of a submodel.
      !workflow.links.some(
        (link) =>
          link.targetNodeGuid === node.guid && portName(nodes.get(link.sourceNodeGuid), link.sourcePortGuid) === "Connection",
      ),
  )
  return new Set(found.map((node) => node.guid))
}

/** These steps parted into linked groups of two and more: a block lies within one of them. */
function linked(ids: ReadonlySet<string>, links: readonly { from: string; to: string }[]): Set<string>[] {
  const left = new Set(ids)
  const groups: Set<string>[] = []
  for (const first of left) {
    const group = new Set([first])
    // A set visits what is added to it on the way.
    for (const id of group)
      for (const { from, to } of links) {
        if (from === id && left.has(to)) group.add(to)
        if (to === id && left.has(from)) group.add(from)
      }
    for (const id of group) left.delete(id)
    if (group.size > 1) groups.push(group)
  }
  return groups
}

/** The steps of a saved package that a submodel can take, in linked groups, without those that are `gone` into one since. */
export function blockChains(inspection: Pick<PackageInspection, "modules">, gone: ReadonlySet<string> = new Set()): BlockChain[] {
  return inspection.modules.flatMap(({ workflow, label, name }) => {
    const links = workflow.links.map((link) => ({ from: link.sourceNodeGuid, to: link.targetNodeGuid }))
    return linked(movable(inspection, workflow).difference(gone), links).map((chain) => ({
      module: label || name,
      steps: workflow.nodes.flatMap((node) => (chain.has(node.guid) ? [{ guid: node.guid, label: node.label || node.name }] : [])),
    }))
  })
}

const decodeInspection = Schema.decodeUnknownOption(Schema.fromJsonString(PackageInspection))
const inspectionOf = ({ name, state }: NonNullable<Inspecting["content"]>[number]) =>
  name === packageInspectTool && state?.status === "completed"
    ? Option.getOrUndefined(decodeInspection(state.content?.find((item) => item.type === "text")?.text))
    : undefined

// The palette groups whose nodes only work on data.
const processing = /^(transform|preprocessing|research|datamining)\./

const inputOf = (call: StepCall) => (call.state.status === "streaming" ? {} : call.state.input)
/** The input of the step an answer belongs to: a step that runs on is answered by the call that waits for it. */
const inputsOf = (calls: readonly StepCall[], tool: string) =>
  new Map(calls.flatMap((call) => (call.name === tool ? [[inputOf(call).operation_id, inputOf(call)] as const] : [])))

/** The steps these calls gathered into submodels. */
function gatheredSteps(calls: readonly StepCall[]) {
  const groups = inputsOf(calls, "loginom_dock_node_group")
  return new Set(
    calls.flatMap((call) => {
      const nodes = succeeded(call) ? groups.get(facts(call)?.operationId)?.nodes : undefined
      return Array.isArray(nodes) ? nodes.flatMap((node) => (isRecord(node) ? [String(node.node_id)] : [])) : []
    }),
  )
}

/** The nodes these calls set up, with their links: the calls name both, so the package need not be read for it. */
function drawn(calls: readonly StepCall[]) {
  const applies = inputsOf(calls, "loginom_dock_node_apply")
  const nodes = new Map<string, { type: string; label: string; done: boolean; added: boolean }>()
  const links: { from: string; to: string }[] = []
  for (const call of calls) {
    if (call.name === "loginom_dock_node_delete") {
      const { node } = inputOf(call)
      if (succeeded(call) && isRecord(node)) nodes.delete(String(node.node_id))
      continue
    }
    const { operationId, stepNode } = facts(call) ?? {}
    const apply = applies.get(operationId)
    if (!apply || !stepNode || !isRecord(apply.target)) continue
    // A step that failed may have left its node on the diagram, linked, for the next one to set up.
    const id = stepNode.node_id
    const known = nodes.get(id)
    nodes.set(id, {
      type: String(apply.target.type),
      label: String(apply.target.label ?? known?.label ?? ""),
      done: known?.done || succeeded(call),
      added: known?.added || apply.target.kind === "new",
    })
    for (const input of Array.isArray(apply.inputs) ? apply.inputs : [])
      if (isRecord(input) && isRecord(input.source)) links.push({ from: String(input.source.node_id), to: id })
  }
  return { nodes, links }
}

// So many new nodes in an opened package are a build of its own, and not a correction.
const manyAdded = 10
const size = (chains: readonly Chain[]) => chains.flat().length

/**
 * The linked steps these calls leave one by one on the diagram, and how many they gathered: of a scenario built from nothing
 * all of them, of an opened package what was added to it, or all of them when it was only gathered, as the person asked.
 * Once something is gathered, the rest counts only while it is a real part of the scheme: six steps make a block or two, and
 * a third of all is more than leftovers. Blocks that Loginom refused, or that were taken apart, are a decision already made.
 */
export function looseSteps(calls: readonly StepCall[]): LooseSteps | undefined {
  const gone = gatheredSteps(calls)
  const tried = calls.some((call) => call.name === "loginom_dock_node_group")
  if ((tried && !gone.size) || calls.some((call) => call.name === "loginom_dock_node_ungroup")) return
  const fresh = calls.some(
    (call) =>
      call.name === "loginom_dock_prepare" &&
      call.state.status === "completed" &&
      (inputOf(call).intent ?? "new_draft") === "new_draft",
  )
  const { nodes, links } = drawn(calls)
  const extended = !fresh && [...nodes.values()].filter((node) => node.added).length >= manyAdded
  if (!fresh && !extended && !tried) return
  const inspections = fresh ? [] : calls.flatMap((call) => inspectionOf(call) ?? [])
  const mainNodes = (inspection: PackageInspection) => inspection.modules.flatMap(({ workflow }) => workflow.nodes)
  // Submodels in a package mean that the person arranged it already; without an inspection nobody knows.
  if (extended && !tried && (!inspections.length || inspections.flatMap(mainNodes).some((node) => node.submodel))) return

  const built = (without: ReadonlySet<string>) => {
    const inner = [...nodes].filter(
      ([id, { type, done, added }]) =>
        done && (fresh || added) && !without.has(id) && processing.test(type) && links.some((link) => link.from === id && nodes.has(link.to)),
    )
    return linked(new Set(inner.map(([id]) => id)), links).map((chain) =>
      inner.flatMap(([guid, { label }]) => (chain.has(guid) ? [{ guid, label }] : [])),
    )
  }
  // The package as it was read before the first of these steps was gathered.
  const read = tried && inspections.findLast((found) => gone.isSubsetOf(new Set(mainNodes(found).map((node) => node.guid))))
  const chainsWithout = (without: ReadonlySet<string>) =>
    fresh || extended ? built(without) : read ? blockChains(read, without).map(({ steps }) => steps) : []

  const chains = chainsWithout(gone)
  const left = size(chains)
  if (!left || (tried && (left < 6 || left * 3 < size(chainsWithout(new Set()))))) return
  return { chains, gathered: gone.size, extended }
}

/** Why Loginom would not gather these blocks, one phrase for each. */
export function blockProblems(
  inspection: Pick<PackageInspection, "modules">,
  blocks: readonly { name: string; guids: readonly string[] }[],
): string[] {
  return blocks.flatMap(({ name, guids }) => {
    const workflow = inspection.modules.find((module) => module.workflow.nodes.some((node) => guids.includes(node.guid)))?.workflow
    if (!workflow) return [`«${name}»: its steps are not on the main diagram of a module; inside a submodel no other one can be made`]
    const { nodes, ordered, pointing } = graphOf(workflow)
    const inside = new Set(guids)
    const taken = workflow.nodes.filter((node) => inside.has(node.guid))
    const free = movable(inspection, workflow)
    const kept = taken.filter((node) => !free.has(node.guid))
    if (taken.length < inside.size) return [`«${name}»: a step of it is not on the same main diagram as the others`]
    if (kept.length) return [`«${name}»: ${kept.map(caption).join(", ")} stays outside of blocks`]

    const crosses = (link: Link) => inside.has(link.sourceNodeGuid) !== inside.has(link.targetNodeGuid)
    const order = ordered.find(crosses)
    if (order)
      return [
        `«${name}»: the execution order ${[order.sourceNodeGuid, order.targetNodeGuid].map((guid) => caption(nodes.get(guid)!)).join(" → ")} would cross its border`,
      ]
    const reach = (from: "sourceNodeGuid" | "targetNodeGuid", to: "sourceNodeGuid" | "targetNodeGuid") => {
      const seen = new Set(guids)
      for (const guid of seen)
        for (const link of [...workflow.links, ...ordered, ...pointing]) if (link[from] === guid) seen.add(link[to])
      return seen
    }
    const below = reach("sourceNodeGuid", "targetNodeGuid")
    const above = reach("targetNodeGuid", "sourceNodeGuid")
    const between = workflow.nodes.filter((node) => !inside.has(node.guid) && below.has(node.guid) && above.has(node.guid))
    if (between.some((node) => pointing.some((link) => link.targetNodeGuid === node.guid)))
      return [`«${name}»: ${between.map(caption).join(", ")} points at its step and feeds it, so the block would wait for itself`]
    if (between.length) return [`«${name}»: ${between.map(caption).join(", ")} stands between its steps, take it too or part the block`]

    // Loginom draws one port for each output that crosses the border.
    const ports = new Set(workflow.links.filter(crosses).map((link) => `${link.sourceNodeGuid} ${link.sourcePortGuid}`))
    return ports.size > mostPorts ? [`«${name}»: it would have ${ports.size} ports, more than ${mostPorts} are not supported`] : []
  })
}

const notConsidered = "Submodels are not considered yet: "

/**
 * What is wrong with the blocks of this report against the latest inspection of the package. A report that offers none while
 * the diagram has steps to gather comes back once: whether they give one result to name is for the model to say.
 */
export function blockRefusal(messages: readonly Inspecting[], report: PackageReviewReport): string | undefined {
  const calls = messages.flatMap(({ type, content }) =>
    type === "assistant" && content ? content.filter((part) => part.type === "tool") : [],
  )
  const inspections = calls.map(inspectionOf)
  const at = inspections.findLastIndex((found) => found?.path === report.packagePath)
  const inspection = inspections[at]
  if (!inspection) return
  const offer = report.findings.find((finding) => finding.id === groupBlocksFindingId)
  if (offer) {
    // The model may write a GUID in capitals.
    const known = new Map(inspection.modules.flatMap(({ workflow }) => workflow.nodes.map(({ guid }) => [guid.toLowerCase(), guid])))
    const problems = blockProblems(
      inspection,
      offeredBlocks(offer).map(({ name, own }) => ({
        name,
        guids: own.flatMap(({ guid }) => (guid ? [known.get(guid.toLowerCase()) ?? guid] : [])),
      })),
    )
    return problems.length
      ? `Finding ${offer.id}: Loginom would not gather these blocks. ${problems.join("; ")}. Take steps only from blockSteps of the inspection, repair or drop these blocks and send the whole report again.`
      : undefined
  }
  const chains = blockChains(inspection)
  const asked = calls
    .slice(at)
    .some(({ name, state }) => name === packageReviewReportTool && state?.error?.message.startsWith(notConsidered))
  if (!chains.length || asked) return
  const rows = chains.slice(0, 8).map(({ module, steps }) => {
    const names = steps.slice(0, 12).map((step) => `«${step.label}»`)
    return `${module}: ${names.join(", ")}${steps.length > names.length ? " …" : ""}`
  })
  return `${notConsidered}the report has no finding ${groupBlocksFindingId}, and these steps of the diagram are linked (blockSteps of the inspection): ${rows.join("; ")}. Go through each row: two or more linked steps that together give one result you can name in words of the business are a logical block. Add the finding ${groupBlocksFindingId} with every such block and send the whole report again. Only when no two of them give such a result, send the report as it was, now: it will be taken. The person sees no card until then.`
}

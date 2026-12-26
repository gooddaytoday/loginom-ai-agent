import { collapsedNodes } from "../collapsed-nodes"
import { overlayWorkflows, pathIn } from "../compare-schemas"
import type { ChangesWithSchema } from "../package-changes-data"
import { guid, type Finding, type Node, type SessionSnapshot, type Snapshot, type StepNode, type Workflow } from "./contract"

export type SessionTarget =
  | { finding: Finding; node?: never; targetGuid?: never }
  | { node: StepNode; finding?: never; targetGuid?: never }
  | { targetGuid: string; finding?: never; node?: never }
  | { finding?: never; node?: never; targetGuid?: never }

export type SessionRequest = { sessionID: string; serverID: string; directory: string; generation?: number } & SessionTarget

export type StoredRequest = { serverID: string; path: string; generation: number; returnSessionID?: string }

export type Request = SessionRequest | StoredRequest | { file: File }

type Comparison = {
  changes: ChangesWithSchema
  overlay: ChangesWithSchema["schemaDiff"]["after"]
  mode: "after" | "before"
}

export type State =
  | { status: "closed" }
  | { status: "loading" | "empty" | "failed"; request: Request }
  | { status: "missing"; request: Request; reason: "unavailable" | "otherSnapshot" | "saveRequired" | "removed" | "workspaceUnavailable" }
  | {
      status: "ready"
      request: Request
      snapshot: Snapshot
      path: readonly Workflow[]
      selected?: number
      comparison?: Comparison
      /** The step's node is not on this saved diagram, so nothing is selected. */
      absent?: true
    }

export type LoadResult = Omit<SessionSnapshot, "reason"> & { reason?: SessionSnapshot["reason"] | "workspaceUnavailable" }

export type Event =
  | { type: "open"; request: Request }
  | { type: "open-changes"; request: SessionRequest; changes: ChangesWithSchema }
  | { type: "mode"; mode: Comparison["mode"] }
  | ({ type: "loaded"; request: Request } & LoadResult)
  | { type: "failed"; request: Request }
  | ({ type: "refreshed"; request: Request } & LoadResult)
  | { type: "close" }
  | { type: "module"; workflow: Workflow }
  | { type: "select"; index: number }
  | { type: "focus"; guid: string }
  | { type: "enter"; workflow: Workflow }
  | { type: "leave" }

function* findNodes(
  workflows: readonly Workflow[],
  match: (node: Node) => boolean,
  parents: readonly Workflow[] = [],
): Generator<{ path: readonly Workflow[]; selected: number }, void> {
  for (const workflow of workflows) {
    const path = [...parents, workflow]

    for (const [selected, node] of workflow.nodes.entries()) {
      if (match(node)) yield { path, selected }
    }

    yield* findNodes(workflow.submodels, match, path)
  }
}

export function locateNode(snapshot: Snapshot, nodeGuid: string) {
  const target = guid(nodeGuid) ?? nodeGuid
  const match = (node: Node) => node.guid === target && !node.boundary_role

  if (snapshot.source === "window") {
    const selected = snapshot.workflow.nodes.findIndex(match)

    if (selected !== -1) return { path: [], selected }

    return
  }

  return findNodes(snapshot.workflows, match).next().value
}

export function locateSavedNode(snapshot: Snapshot, value: string) {
  if (snapshot.source !== "saved") return
  const target = guid(value) ?? value
  const [match, duplicate] = findNodes(snapshot.workflows, (node) => node.guid === target)

  if (!duplicate) return match
}

export function transition(state: State, event: Event): State {
  switch (event.type) {
    case "open-changes": {
      const { before, after } = event.changes.schemaDiff
      const { previous } = collapsedNodes(event.changes.schemaDiff)
      const overlay = { ...after, workflows: overlayWorkflows(before.workflows, after.workflows, previous) }

      return {
        status: "ready",
        request: event.request,
        snapshot: overlay,
        path: overlay.workflows.slice(0, 1),
        comparison: { changes: event.changes, overlay, mode: "after" },
      }
    }

    case "mode": {
      if (state.status !== "ready" || !state.comparison || state.comparison.mode === event.mode) return state
      const snapshot = event.mode === "before" ? state.comparison.changes.schemaDiff.before : state.comparison.overlay
      const path = pathIn(snapshot.workflows, state.path)
      const guid = state.path.at(-1)?.nodes[state.selected ?? -1]?.guid
      const index = guid ? path.at(-1)?.nodes.findIndex((node) => node.guid === guid && !node.boundary_role) : undefined

      return {
        ...state,
        snapshot,
        path,
        selected: index === -1 ? undefined : index,
        comparison: { ...state.comparison, mode: event.mode },
      }
    }

    case "open":
      return { status: "loading", request: event.request }
    case "close":
      return { status: "closed" }
    case "failed":
      return state.status === "loading" && state.request === event.request ? { ...state, status: "failed" } : state
    case "loaded": {
      if (state.status !== "loading" || state.request !== event.request) return state
      const snapshot = event.snapshot
      const { request } = state
      const session = "sessionID" in request ? request : undefined
      const { finding, node, targetGuid } = session ?? {}

      if (event.reason === "workspaceUnavailable") return { status: "missing", request, reason: event.reason }

      if (node) {
        if (!snapshot) return { status: "missing", request, reason: event.reason ?? "unavailable" }

        const owner = snapshot.source === "window" ? snapshot.workflow : snapshot.target

        if (owner?.document_id !== node.document_id || owner.workflow_id !== node.workflow_id)
          return { status: "missing", request, reason: "otherSnapshot" }

        if (snapshot.source === "saved") {
          const [match, duplicate] = findNodes(snapshot.workflows, (entry) => entry.guid === node.node_id)

          // The file may be older or newer than the step: show it and say the node is not there.
          if (!match) {
            return { status: "ready", request, snapshot, path: snapshot.workflows.slice(0, 1), absent: true }
          }

          if (duplicate) return { status: "missing", request, reason: "unavailable" }

          return { status: "ready", request, snapshot, ...match }
        }

        const nodes = snapshot.workflow.nodes
        const selected = nodes.findIndex((entry) => entry.guid === node.node_id)

        if (selected < 0) return { status: "missing", request, reason: "removed" }

        if (nodes.findLastIndex((entry) => entry.guid === node.node_id) !== selected)
          return { status: "missing", request, reason: "unavailable" }

        return { status: "ready", request, snapshot, path: [], selected }
      }

      if (!snapshot || (finding && (snapshot.source !== "saved" || snapshot.package.guid !== finding.packageGuid))) {
        return { ...state, status: "empty" }
      }

      if (!session && snapshot.source !== "saved") return { ...state, status: "empty" }

      if (snapshot.source === "saved" && finding) {
        for (const guid of finding.nodeGuids) {
          const [match] = findNodes(snapshot.workflows, (entry) => entry.guid === guid)

          if (match) return { status: "ready", request, snapshot, ...match }
        }

        return { ...state, status: "empty" }
      }

      if (targetGuid) {
        const match = locateNode(snapshot, targetGuid)

        return match ? { status: "ready", request, snapshot, ...match } : { ...state, status: "empty" }
      }

      const path = snapshot.source === "saved" ? snapshot.workflows.slice(0, 1) : []

      return { status: "ready", request: state.request, snapshot, path }
    }

    // A diagram already on screen is replaced only by a newer one, so it never blinks or disappears.
    case "refreshed": {
      if (state.status !== "ready" || state.request !== event.request || !event.snapshot) return state
      const snapshot = event.snapshot

      const guid = (state.path.at(-1) ?? (state.snapshot.source === "window" ? state.snapshot.workflow : undefined))
        ?.nodes[state.selected ?? -1]?.guid

      const kept = snapshot.source === "saved" ? pathIn(snapshot.workflows, state.path) : []
      const nodes = snapshot.source === "window" ? snapshot.workflow.nodes : (kept.at(-1)?.nodes ?? [])
      const index = guid ? nodes.findIndex((node) => node.guid === guid && !node.boundary_role) : -1

      return { ...state, snapshot, path: kept, selected: index === -1 ? undefined : index }
    }

    case "module":
      return state.status === "ready" ? { ...state, path: [event.workflow], selected: undefined } : state
    case "select":
      return state.status === "ready" ? { ...state, selected: event.index } : state
    case "focus": {
      if (state.status !== "ready") return state
      const match = locateSavedNode(state.snapshot, event.guid)

      return match ? { ...state, ...match } : state
    }

    case "enter":
      return state.status === "ready" ? { ...state, path: [...state.path, event.workflow], selected: undefined } : state
    case "leave": {
      if (state.status !== "ready" || state.path.length < 2) return state
      const child = state.path.at(-1)
      const path = state.path.slice(0, -1)
      const selected = path.at(-1)?.nodes.findIndex((node) => node.guid === child?.key.at(-1))

      return { ...state, path, selected: selected === -1 ? undefined : selected }
    }
  }
}

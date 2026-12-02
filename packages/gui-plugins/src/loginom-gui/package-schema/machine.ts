import type { LoginomMetadata } from "@loginom-ai-agent/loginom-agent/loginom-metadata"
import type { MountedSession } from "@opencode/plugin/gui"
import { guid, type Finding, type Graph, type Snapshot, type Workflow } from "./contract"

export type FailedNode = NonNullable<NonNullable<LoginomMetadata["error"]>["node"]>

export type SessionRequest = {
  sessionID: string
  serverID: string
  location: NonNullable<MountedSession["location"]>
  finding?: Finding
  failedNode?: FailedNode
}

export type StoredRequest = { serverID: string; path: string; generation: number }

export type Request = SessionRequest | StoredRequest | { file: File }

export type State =
  | { status: "closed" }
  | { status: "loading" | "empty" | "failed"; request: Request }
  | { status: "ready"; request: Request; snapshot: Snapshot; path: readonly Workflow[]; selected?: number }

export type Event =
  | { type: "open"; request: Request }
  | { type: "loaded"; request: Request; snapshot: Snapshot | null }
  | { type: "failed"; request: Request }
  | { type: "close" }
  | { type: "module"; workflow: Workflow }
  | { type: "select"; index: number }
  | { type: "enter"; workflow: Workflow }
  | { type: "leave" }

function findPath(workflows: readonly Workflow[], guid: string): readonly Workflow[] | undefined {
  for (const workflow of workflows) {
    if (workflow.nodes.some((node) => node.guid === guid)) return [workflow]
    const nested = findPath(workflow.submodels, guid)

    if (nested) return [workflow, ...nested]
  }
}

function* matchingNodes(graph: Graph, target: string) {
  for (const [index, node] of graph.nodes.entries()) {
    if (node.guid && guid(node.guid) === target) yield index
  }
}

function* savedMatches(workflows: readonly Workflow[], target: string, ancestors: readonly Workflow[] = []): Generator<{
  path: readonly Workflow[]
  selected: number
}> {
  for (const workflow of workflows) {
    const path = [...ancestors, workflow]

    for (const selected of matchingNodes(workflow, target)) yield { path, selected }
    yield* savedMatches(workflow.submodels, target, path)
  }
}

export function failedNodeSelection(snapshot: Snapshot | null, node: FailedNode) {
  const target = guid(node.node_id)

  if (!snapshot || !target) return
  const binding = snapshot.source === "window" ? snapshot.workflow : snapshot.windowBinding

  if (!binding || binding.document_id !== node.document_id || binding.workflow_id !== node.workflow_id) return

  const matches =
    snapshot.source === "window"
      ? Array.from(matchingNodes(snapshot.workflow, target), (selected) => ({ path: [], selected }))
      : Array.from(savedMatches(snapshot.workflows, target))

  if (matches.length === 1) return matches[0]
}

export function transition(state: State, event: Event): State {
  switch (event.type) {
    case "open":
      return { status: "loading", request: event.request }
    case "close":
      return { status: "closed" }
    case "failed":
      return state.status === "loading" && state.request === event.request ? { ...state, status: "failed" } : state
    case "loaded": {
      if (state.status !== "loading" || state.request !== event.request) return state
      const snapshot = event.snapshot
      const session = "sessionID" in state.request ? state.request : undefined
      const finding = session?.finding

      if (snapshot && session?.failedNode) {
        const selection = failedNodeSelection(snapshot, session.failedNode)

        if (selection) return { status: "ready", request: state.request, snapshot, ...selection }
        return { ...state, status: "empty" }
      }

      if (!snapshot || (finding && (snapshot.source !== "saved" || snapshot.package.guid !== finding.packageGuid))) {
        return { ...state, status: "empty" }
      }

      if (!("sessionID" in state.request) && snapshot.source !== "saved") return { ...state, status: "empty" }

      if (snapshot.source === "saved" && finding) {
        for (const guid of finding.nodeGuids) {
          const path = findPath(snapshot.workflows, guid)

          if (!path) continue
          const selected = path.at(-1)?.nodes.findIndex((node) => node.guid === guid)

          return { status: "ready", request: state.request, snapshot, path, selected }
        }

        return { ...state, status: "empty" }
      }

      const path = snapshot.source === "saved" ? snapshot.workflows.slice(0, 1) : []

      return { status: "ready", request: state.request, snapshot, path }
    }

    case "module":
      return state.status === "ready" ? { ...state, path: [event.workflow], selected: undefined } : state
    case "select":
      return state.status === "ready" ? { ...state, selected: event.index } : state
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

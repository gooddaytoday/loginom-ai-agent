import { normalizeGuid, type Finding, type Node, type Snapshot, type Workflow } from "./contract"

export type SessionRequest = {
  sessionID: string
  serverID: string
  directory: string
  finding?: Finding
  target?: { guid: string; snapshot: Snapshot }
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

function findPath(workflows: readonly Workflow[], match: (node: Node) => boolean): readonly Workflow[] | undefined {
  for (const workflow of workflows) {
    if (workflow.nodes.some(match)) return [workflow]
    const nested = findPath(workflow.submodels, match)

    if (nested) return [workflow, ...nested]
  }
}

export function locateNode(snapshot: Snapshot, guid: string) {
  const target = normalizeGuid(guid) ?? guid
  const match = (node: Node) => node.guid === target && !node.boundary_role

  if (snapshot.source === "window") {
    const selected = snapshot.workflow.nodes.findIndex(match)

    if (selected !== -1) return { path: [], selected }

    return
  }

  const path = findPath(snapshot.workflows, match)
  const selected = path?.at(-1)?.nodes.findIndex(match)

  if (path && selected !== undefined && selected !== -1) return { path, selected }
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
      const finding = "sessionID" in state.request ? state.request.finding : undefined

      if (!snapshot || (finding && (snapshot.source !== "saved" || snapshot.package.guid !== finding.packageGuid))) {
        return { ...state, status: "empty" }
      }

      if (!("sessionID" in state.request) && snapshot.source !== "saved") return { ...state, status: "empty" }

      if (snapshot.source === "saved" && finding) {
        for (const guid of finding.nodeGuids) {
          const path = findPath(snapshot.workflows, (node) => node.guid === guid)

          if (!path) continue
          const selected = path.at(-1)?.nodes.findIndex((node) => node.guid === guid)

          return { status: "ready", request: state.request, snapshot, path, selected }
        }

        return { ...state, status: "empty" }
      }

      const target = "sessionID" in state.request ? state.request.target : undefined

      if (target) {
        const node = locateNode(snapshot, target.guid)

        return node ? { status: "ready", request: state.request, snapshot, ...node } : { ...state, status: "empty" }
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

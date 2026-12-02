import { expect, test } from "bun:test"
import { PackageSchema, readFinding, type Snapshot } from "./contract"
import { failedNodeSelection, transition, type Request, type State } from "./machine"

const packageGuid = "28978996-a242-4ee9-9070-36c1cc0a4908"

const nodeGuid = "98c84fbe-ad51-491a-bc90-a8bbc87067f8"

const request = { sessionID: "ses_schema", serverID: "local", location: { directory: "/workspace" } }

test("only the current conversation's request can finish loading", () => {
  const replaced = { ...request, sessionID: "ses_other" }
  const loading = transition({ status: "closed" }, { type: "open", request })
  const current = transition(loading, { type: "open", request: replaced })

  expect(transition(current, { type: "loaded", request, snapshot: null })).toEqual(current)
  expect(transition(current, { type: "failed", request: replaced })).toEqual({ status: "failed", request: replaced })

  const closed = transition(current, { type: "close" })
  expect(transition(closed, { type: "failed", request: replaced })).toEqual({ status: "closed" })
  expect(transition(loading, { type: "loaded", request, snapshot: null })).toEqual({ status: "empty", request })
})

test("a finding opens its nested saved workflow, not an identically labelled node in another package", async () => {
  const finding = readFinding(
    JSON.stringify({
      text: "Check the input",
      package_guid: "{" + packageGuid.toUpperCase() + "}",
      node_guids: ["{" + nodeGuid.toUpperCase() + "}"],
    }),
  )

  expect(finding).toEqual({ text: "Check the input", packageGuid, nodeGuids: [nodeGuid] })
  const target: Request = { ...request, finding }
  const loading = transition({ status: "closed" }, { type: "open", request: target })

  const decoded = await PackageSchema.methods.schema.output["~standard"].validate({
    snapshot: {
      source: "saved",
      scope: "package",
      complete: true,
      observed_at: "2026-11-27T00:00:00.000Z",
      package: { name: "Sales", guid: packageGuid },
      workflows: [
        {
          key: ["module"],
          label: "Module",
          nodes: [],
          links: [],
          submodels: [
            {
              key: ["module", "child"],
              label: "Child",
              links: [],
              submodels: [],
              nodes: [{ guid: nodeGuid, label: "Check", position: null, type: "TBGFilterDataEngine", ports: [] }],
            },
          ],
        },
      ],
    },
  })

  if (decoded.issues) throw new Error("Invalid snapshot fixture")
  const snapshot = decoded.value.snapshot

  if (!snapshot || snapshot.source !== "saved") throw new Error("Expected a saved snapshot")
  const load = (value: Snapshot): State => transition(loading, { type: "loaded", request: target, snapshot: value })
  expect(load(snapshot)).toMatchObject({
    status: "ready",
    selected: 0,
    path: [{ label: "Module" }, { label: "Child" }],
  })
  expect(load({ ...snapshot, package: { ...snapshot.package, guid: "other-package" } })).toMatchObject({
    status: "empty",
  })
})

test("a failed node binds to one matching node in its observed workflow or verified saved package", () => {
  const target = { document_id: "document", workflow_id: "workflow", node_id: "{" + nodeGuid.toUpperCase() + "}" }
  const node = { guid: nodeGuid, label: "Filter", type: "TBGFilterDataEngine", ports: [], position: null }
  const observed = { document_id: target.document_id, workflow_id: target.workflow_id }
  const window = {
    source: "window",
    scope: "active_workflow",
    complete: false,
    observed_at: "2026-11-27T00:00:00.000Z",
    package: { name: "Sales" },
    workflow: { ...observed, navigation_path: [], nodes: [node], links: [] },
  } satisfies Snapshot
  const workflow = { key: ["workflow"], label: "Workflow", nodes: [node], links: [], submodels: [] }
  const saved = {
    source: "saved",
    scope: "package",
    complete: true,
    observed_at: window.observed_at,
    package: { name: "Sales", guid: packageGuid },
    workflows: [workflow],
  } satisfies Snapshot
  const bound = { ...saved, windowBinding: { source: "window" as const, generation: 1, ...observed } }

  expect(failedNodeSelection(window, target)).toEqual({ selected: 0, path: [] })
  expect(failedNodeSelection(bound, target)).toEqual({ selected: 0, path: [workflow] })
  expect(failedNodeSelection(saved, target)).toBeUndefined()
  expect(failedNodeSelection(window, { ...target, workflow_id: "other" })).toBeUndefined()
  expect(failedNodeSelection(bound, { ...target, document_id: "other" })).toBeUndefined()
  expect(failedNodeSelection({ ...bound, workflows: [workflow, workflow] }, target)).toBeUndefined()

  const opened = { ...request, failedNode: target }
  const loading = transition({ status: "closed" }, { type: "open", request: opened })
  expect(transition(loading, { type: "loaded", request: opened, snapshot: saved })).toEqual({
    status: "empty",
    request: opened,
  })
})

import { expect, test } from "bun:test"
import { PackageSchema, readFinding, type SchemaPair, type Snapshot } from "./contract"
import { transition, type Request, type State } from "./machine"

const packageGuid = "28978996-a242-4ee9-9070-36c1cc0a4908"

const nodeGuid = "98c84fbe-ad51-491a-bc90-a8bbc87067f8"

const request = { sessionID: "ses_schema", serverID: "local", directory: "/workspace" }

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

  if (!finding) throw new Error("Expected a finding")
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

test("a node reference binds to one matching node in its observed workflow or verified saved package", () => {
  const target = { document_id: "document", workflow_id: "workflow", node_id: nodeGuid }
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

  const bound = { ...saved, target: observed }
  const opened = { ...request, node: target }
  const loading = transition({ status: "closed" }, { type: "open", request: opened })
  const load = (snapshot: Snapshot) => transition(loading, { type: "loaded", request: opened, snapshot })

  expect(load(window)).toMatchObject({ status: "ready", selected: 0, path: [] })
  expect(load(bound)).toMatchObject({ status: "ready", selected: 0, path: [workflow] })
  expect(load(saved)).toMatchObject({ status: "missing", reason: "otherSnapshot" })
  expect(load({ ...window, workflow: { ...window.workflow, workflow_id: "other" } })).toMatchObject({
    status: "missing", reason: "otherSnapshot",
  })
  expect(load({ ...bound, target: { ...observed, document_id: "other" } })).toMatchObject({
    status: "missing", reason: "otherSnapshot",
  })
  expect(load({ ...bound, workflows: [workflow, workflow] })).toMatchObject({ status: "missing", reason: "unavailable" })
})

test("switches to the original workflow and keeps the selected node by GUID", () => {
  const original = { guid: nodeGuid, label: "Original", position: null, type: "TBGFilterDataEngine", ports: [] }
  const added = { ...original, guid: "added", label: "Added" }
  const workflow = { key: ["module"], label: "Module", links: [], submodels: [], nodes: [original] }

  const before = {
    source: "saved",
    packagePath: "/original.lgp",
    scope: "package",
    complete: true,
    observed_at: "2026-11-27T00:00:00.000Z",
    package: { name: "Sales", guid: packageGuid },
    workflows: [workflow],
  } satisfies SchemaPair["before"]

  const state = transition(
    { status: "closed" },
    {
      type: "open-changes",
      request,
      changes: {
        v: 1,
        sessionID: request.sessionID,
        turnID: "msg_changes",
        packageName: "Sales",
        originalPath: "/original.lgp",
        revision: "a".repeat(64),
        copyPath: "/Sales — agent copy.lgp",
        edits: [],
        schemaDiff: {
          before,
          after: { ...before, packagePath: "/Sales — agent copy.lgp", workflows: [{ ...workflow, nodes: [added, { ...original, label: "Renamed" }] }] },
        },
      },
    },
  )

  const showOriginal = (index: number) =>
    transition(transition(state, { type: "select", index }), { type: "mode", mode: "before" })

  expect(showOriginal(1)).toMatchObject({ status: "ready", path: [{ nodes: [original] }], selected: 0 })
  expect(showOriginal(0)).toMatchObject({ status: "ready", selected: undefined })
  expect(transition(showOriginal(1), { type: "mode", mode: "after" })).toMatchObject({ status: "ready", selected: 1 })
})

test("a diagram on screen is replaced by a newer read and survives an empty one", () => {
  const node = (guid: string) => ({ guid, label: guid, position: null, type: "", ports: [] })

  const saved = (guids: string[]) => ({
    source: "saved" as const,
    scope: "package" as const,
    complete: true as const,
    observed_at: "2026-11-27T00:00:00.000Z",
    package: { name: "Sales", guid: packageGuid },
    workflows: [{ key: ["module"], label: "Module", links: [], submodels: [], nodes: guids.map(node) }],
  })

  const loading = transition({ status: "closed" }, { type: "open", request })
  const ready = transition(loading, { type: "loaded", request, snapshot: saved(["a", "b"]) })
  const selected = transition(ready, { type: "select", index: 1 })

  expect(transition(selected, { type: "refreshed", request, snapshot: null })).toBe(selected)

  const next = transition(selected, { type: "refreshed", request, snapshot: saved(["new", "a", "b"]) })

  expect(next).toMatchObject({ status: "ready", selected: 2 })
  expect(next.status === "ready" && next.path[0]?.nodes.length).toBe(3)
})

test("a step's node the saved diagram no longer holds selects nothing, not a namesake", () => {
  const owner = { document_id: "document", workflow_id: "submodel" }
  const step: Request = { ...request, node: { ...owner, node_id: nodeGuid } }
  const loading = transition({ status: "closed" }, { type: "open", request: step })
  const namesake = { guid: packageGuid, label: "Check", position: null, type: "", ports: [] }
  const snapshot = {
    source: "saved" as const,
    scope: "package" as const,
    complete: true as const,
    observed_at: "2026-11-27T00:00:00.000Z",
    package: { name: "Sales", guid: packageGuid },
    target: owner,
    workflows: [{ key: ["module"], label: "Module", links: [], submodels: [], nodes: [namesake] }],
  }
  const shown = transition(loading, { type: "loaded", request: step, snapshot })

  expect(shown).toMatchObject({ status: "ready", absent: true })
  expect(shown.status === "ready" && shown.selected).toBeUndefined()
})

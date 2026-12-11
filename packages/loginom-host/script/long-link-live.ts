import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { supervise } from "../src/supervisor"
import { inputStore } from "../src/inputs"

// Live source acceptance for a replaced link whose ports cannot share the canvas
// even at the native minimum zoom (owner chat D7a9ad, Join input 0). Pad Imports
// widen the reachable canvas step by step (following the runtime's own
// reachable-position suggestion); then an Export input is replaced by an Import
// beyond the canvas. LONG_LINK_LAYOUT: right (target right of source), left
// (target left of source) or down (target below source). Public Dock tools
// through the private Host transport; no LLM, no Desktop profile.
const configPath = process.env.LOGINOM_AI_AGENT_TEST_CONFIG
const resourcesPath = process.env.LOGINOM_AI_AGENT_TEST_RESOURCES
assert.ok(configPath && resourcesPath, "Set LOGINOM_AI_AGENT_TEST_CONFIG and LOGINOM_AI_AGENT_TEST_RESOURCES")
const config = JSON.parse(await readFile(configPath, "utf8"))
const login = { api_key: config.api_key, url: config.loginom_url, username: config.workflow_profile?.loginom_user }
assert.ok(typeof login.api_key === "string" && login.api_key.length > 0, "Test credentials required")
const resources = resolve(resourcesPath)
const manifest = JSON.parse(await readFile(join(resources, "resource-manifest.json"), "utf8"))
const layout = process.env.LONG_LINK_LAYOUT ?? "right"
assert.ok(["right", "left", "down"].includes(layout), "LONG_LINK_LAYOUT: right, left or down")
const axis = layout === "down" ? "y" : "x"
// At 1280x800 the canvas is about 950x694px: beyond these model distances the
// pair cannot share it at 38.55%. Raise for wider headed windows.
const reach = Number(process.env.LONG_LINK_REACH ?? (axis === "y" ? 2000 : 2700))
const headless = process.env.LONG_LINK_HEADED !== "1"
const directory = await mkdtemp(join(tmpdir(), "loginom-long-link-"))
const csv = "Item,Qty\nA,5\nA,10\nB,25\n"
const chat = `long-link-${layout}-${randomUUID()}`
const packagePath = `/${login.username}/${chat}.lgp`
console.log(`Private acceptance evidence: ${directory}`)

const child = await supervise({
  node: join(resources, manifest.node),
  entry: join(resources, "runtime/src/managed-entry.mjs"),
  resources,
  stateDir: directory,
  generation: 1,
  chat,
  headless,
  actionManifestUri: manifest.actionManifestUri,
  actionManifestSha256: manifest.actionManifestSha256,
  connection: { apiKey: login.api_key, password: "", url: login.url, username: login.username },
  acceptanceCleanupPackage: packagePath,
})
const sequence = { value: 0 }
async function call(name: string, args: Record<string, unknown>) {
  const envelope = await child.request("call", { name, arguments: args })
  assert.ok(envelope && typeof envelope === "object" && "result" in envelope)
  const serialized = JSON.stringify(envelope.result)
  assert.equal(serialized.includes(login.api_key), false, "Secret in receipt")
  await writeFile(join(directory, `${++sequence.value}-${name}.json`), serialized + "\n", { mode: 0o600 })
  const reply = JSON.parse(serialized)
  const content = reply.content?.find((item: { type: string }) => item.type === "text")
  const body = content ? JSON.parse(content.text) : reply.structuredContent
  if (body.state !== "running")
    console.log(JSON.stringify({ tool: name, op: args.operation_id, status: body.status, error: body.error?.message?.slice(0, 400) }))
  return body
}
async function node(request: Record<string, unknown> & { operation_id: string }) {
  const started = await call("dock_node_apply", request)
  const deadline = Date.now() + 660000
  let current = started
  while (current.state === "running" && Date.now() < deadline)
    current = await call("dock_node_wait", { operation_id: request.operation_id, timeout_ms: 10000 })
  return current
}
// Follow the runtime's own reachable-position suggestion, as a model would.
async function placed(request: Record<string, unknown> & { operation_id: string }, position: { x: number; y: number }) {
  for (let attempt = 0; ; attempt++) {
    const result = await node({
      ...request,
      operation_id: `${request.operation_id}-${attempt}`,
      target: { ...(request.target as object), position },
    })
    const suggestion = /Repeat with target\.position=(\{[^}]+\})/.exec(result.error?.message ?? "")?.[1]
    if (!suggestion || attempt >= 3) {
      assert.equal(result.status, "SUCCEEDED", JSON.stringify(result))
      return { node: result.node, position }
    }
    position = JSON.parse(suggestion)
  }
}

let failed = false
const outcome = await (async () => {
  try {
    const files = await inputStore(join(directory, "inputs")).admit(
      chat,
      "original-attachment",
      [{ name: "sales.csv", data: Buffer.from(csv).toString("base64") }],
      `/${login.username}`,
    )
    await child.request("admit", { userMessage: "original-attachment", files })
    const prepared = await call("dock_prepare", { intent: "new_draft", operation_id: "prepare" })
    assert.equal(prepared.prepared, true)
    const artifact = prepared.input_artifacts[0]
    let delivery = await call("dock_artifact_deliver", {
      operation_id: "deliver",
      artifact_id: artifact.artifact_id,
      upload_grant_id: artifact.upload.grant_id,
      budget_ms: 120000,
    })
    while (delivery.state === "running") {
      await new Promise((done) => setTimeout(done, 250))
      delivery = await call("dock_artifact_delivery_status", { operation_id: "deliver" })
    }
    assert.equal(delivery.status, "SUCCEEDED", JSON.stringify(delivery))
    const identity = {
      contract_revision: "1.0.0",
      document_id: prepared.workspace.document_id,
      workflow_ref: { workflow_id: prepared.workspace.workflow_ref.workflow_id },
    }
    await call("dock_action_describe", { node_types: ["imports.text", "exports.text"], modes: ["delimited"] })
    const importAt = (label: string, position: { x: number; y: number }) =>
      placed(
        {
          ...identity,
          operation_id: `import-${label.toLowerCase().replace(/\s/g, "-")}`,
          target: { kind: "new", type: "imports.text", label },
          inputs: [],
          mode: "delimited",
          finish: "done",
          parameters: {
            source: { artifact_id: artifact.artifact_id, upload_operation_id: delivery.output.upload_operation_id },
            settings: { columns: [{ name: "Item", type: "string" }, { name: "Qty", type: "integer" }] },
          },
        },
        position,
      )
    const exportAt = (source: unknown, position: { x: number; y: number }) =>
      placed(
        {
          ...identity,
          operation_id: "export",
          target: { kind: "new", type: "exports.text", label: "Export" },
          inputs: [{ source, output: 0, input: 0 }],
          mode: "delimited",
          finish: "done",
          parameters: { destination: `/${login.username}/${chat}.csv`, delimiter: "," },
        },
        position,
      )
    const origin = await importAt("Origin", layout === "down" ? { x: 64, y: 64 } : { x: 64, y: 160 })
    const near = layout === "left" ? await importAt("Near", { x: 64, y: 400 }) : null
    const left = layout === "left" ? await exportAt(near!.node, { x: 320, y: 160 }) : null
    const pads: { x: number; y: number }[] = []
    let pad = origin
    while (pad.position[axis] < reach && pads.length < 8) {
      pad = await importAt(`Pad ${pads.length}`, axis === "y" ? { x: 400, y: 6000 } : { x: 6000, y: 400 })
      pads.push(pad.position)
    }
    // right/down: the far Export is fed by the last pad, then by Origin.
    // left: the near Export is fed by Near, then by the last (far) pad.
    const exported = left ?? (await exportAt(pad.node, axis === "y" ? { x: 64, y: 6000 } : { x: 6000, y: 160 }))
    const replacement = layout === "left" ? pad.node : origin.node
    const relinked = await node({
      ...identity,
      operation_id: "relink",
      target: { kind: "existing", type: "exports.text", ref: exported.node },
      inputs: [{ source: replacement, output: 0, input: 0, replace_existing: true }],
      mode: "delimited",
      finish: "execute",
      parameters: { destination: `/${login.username}/${chat}.csv`, delimiter: "," },
    })
    assert.equal(relinked.status, "SUCCEEDED", JSON.stringify(relinked))
    assert.equal(relinked.output?.file_artifacts?.[0]?.bytes, Buffer.byteLength(csv))
    const saved = await call("dock_action_run", {
      action_key: "package.save_checkpoint",
      operation_id: "save",
      parameters: { path: packagePath, conflict_policy: "fail" },
    })
    assert.equal(saved.status, "SUCCEEDED", JSON.stringify(saved))
    return { layout, headless, pads, export: exported.position, status: relinked.status }
  } catch (error) {
    failed = true
    throw error
  } finally {
    await child.close().catch((error) => {
      if (!failed) throw error
      console.error("Acceptance cleanup also failed:", error)
    })
  }
})()
const attempts = join(directory, "generations/1/chats", chat, "attempts")
const names = await readdir(attempts)
assert.equal(names.length, 1)
const cleanup = JSON.parse(await readFile(join(attempts, names[0], "package-cleanup.json"), "utf8"))
assert.equal(cleanup.status, "SUCCEEDED", JSON.stringify(cleanup))
assert.equal(cleanup.package_closed, true)
assert.equal(cleanup.logged_out, true)
const summary = { ...outcome, packagePath, cleanup: { package_closed: cleanup.package_closed, logged_out: cleanup.logged_out } }
await writeFile(join(directory, "summary.json"), JSON.stringify(summary, null, 2) + "\n", { mode: 0o600 })
console.log("SUMMARY " + JSON.stringify(summary))

import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { supervise } from "../src/supervisor"
import { inputStore } from "../src/inputs"

// Live source acceptance for a replaced link whose ports cannot share the canvas
// even at the native minimum zoom (owner chat D7a9ad, Join input 0). One headless
// session: pad Imports widen the reachable canvas step by step, an Export sits
// beyond them fed by the last pad, then its input is replaced with the leftmost
// Import. Public Dock tools through the private Host transport; no LLM.
const configPath = process.env.LOGINOM_AI_AGENT_TEST_CONFIG
const resourcesPath = process.env.LOGINOM_AI_AGENT_TEST_RESOURCES
assert.ok(configPath && resourcesPath, "Set LOGINOM_AI_AGENT_TEST_CONFIG and LOGINOM_AI_AGENT_TEST_RESOURCES")
const config = JSON.parse(await readFile(configPath, "utf8"))
const login = { api_key: config.api_key, url: config.loginom_url, username: config.workflow_profile?.loginom_user }
assert.ok(typeof login.api_key === "string" && login.api_key.length > 0, "Test credentials required")
const resources = resolve(resourcesPath)
const manifest = JSON.parse(await readFile(join(resources, "resource-manifest.json"), "utf8"))
// At 1280x800 the canvas is about 957px: beyond ~2600 model units the pair
// (source port near x=120) cannot share it at 38.55%.
const reach = Number(process.env.LONG_LINK_REACH ?? 2700)
const directory = await mkdtemp(join(tmpdir(), "loginom-long-link-"))
const csv = "Item,Qty\nA,5\nA,10\nB,25\n"
const chat = `long-link-${randomUUID()}`
console.log(`Private acceptance evidence: ${directory}`)

const child = await supervise({
  node: join(resources, manifest.node),
  entry: join(resources, "runtime/src/managed-entry.mjs"),
  resources,
  stateDir: directory,
  generation: 1,
  chat,
  headless: process.env.LONG_LINK_HEADED !== "1",
  actionManifestUri: manifest.actionManifestUri,
  actionManifestSha256: manifest.actionManifestSha256,
  connection: { apiKey: login.api_key, password: "", url: login.url, username: login.username },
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
    const result = await node({ ...request, operation_id: `${request.operation_id}-${attempt}`, target: { ...(request.target as object), position } })
    const suggestion = /Repeat with target\.position=(\{[^}]+\})/.exec(result.error?.message ?? "")?.[1]
    if (!suggestion || attempt >= 3) return { result, position }
    position = JSON.parse(suggestion)
  }
}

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
  const importRequest = (operation_id: string, label: string) => ({
    ...identity,
    operation_id,
    target: { kind: "new", type: "imports.text", label },
    inputs: [],
    mode: "delimited",
    finish: "done",
    parameters: {
      source: { artifact_id: artifact.artifact_id, upload_operation_id: delivery.output.upload_operation_id },
      settings: { columns: [{ name: "Item", type: "string" }, { name: "Qty", type: "integer" }] },
    },
  })
  const left = await node({ ...importRequest("import-left", "Left"), target: { kind: "new", type: "imports.text", label: "Left", position: { x: 64, y: 160 } } })
  assert.equal(left.status, "SUCCEEDED", JSON.stringify(left))
  const pads = []
  let pad = { result: left, position: { x: 64, y: 160 } }
  while (pad.position.x < reach && pads.length < 8) {
    pad = await placed(importRequest(`pad-${pads.length}`, `Pad ${pads.length}`), { x: 6000, y: 400 })
    assert.equal(pad.result.status, "SUCCEEDED", JSON.stringify(pad.result))
    pads.push(pad.position)
  }
  const exported = await placed(
    {
      ...identity,
      operation_id: "export",
      target: { kind: "new", type: "exports.text", label: "Far export" },
      inputs: [{ source: pad.result.node, output: 0, input: 0 }],
      mode: "delimited",
      finish: "done",
      parameters: { destination: `/${login.username}/${chat}.csv`, delimiter: "," },
    },
    { x: 6000, y: 160 },
  )
  assert.equal(exported.result.status, "SUCCEEDED", JSON.stringify(exported.result))
  const relinked = await node({
    ...identity,
    operation_id: "relink",
    target: { kind: "existing", type: "exports.text", ref: exported.result.node },
    inputs: [{ source: left.node, output: 0, input: 0, replace_existing: true }],
    mode: "delimited",
    finish: "execute",
    parameters: { destination: `/${login.username}/${chat}.csv`, delimiter: "," },
  })
  const summary = {
    pads,
    export: exported.position,
    status: relinked.status,
    state: relinked.state,
    error: relinked.error?.message ?? null,
    bytes: relinked.output?.file_artifacts?.[0]?.bytes ?? null,
  }
  await writeFile(join(directory, "summary.json"), JSON.stringify(summary, null, 2) + "\n", { mode: 0o600 })
  console.log("SUMMARY " + JSON.stringify(summary))
} finally {
  await child.close().catch((error) => console.error("Cleanup failed:", error))
}

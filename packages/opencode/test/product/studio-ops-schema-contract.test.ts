import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import type { Tool as AITool } from "ai"
import type { ListToolsResult } from "@modelcontextprotocol/sdk/types.js"
import { MessageID, SessionID } from "@/session/schema"
import type { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import { toolContributor, type ContributeInput } from "../../src/product/tool-contributor"
import { STUDIO_OPS } from "../../../loginom-runtime/client/lib/studio-ops/registry.mjs"
import { validateActionParameters } from "../../../loginom-runtime/client/lib/action-catalog.mjs"

const openaiModel = {
  providerID: "openai",
  api: { id: "gpt-4.1", npm: "@ai-sdk/openai" },
  capabilities: { input: { image: false } },
} as Provider.Model

const geminiModel = {
  providerID: "google",
  api: { id: "gemini-2.5-pro", npm: "@ai-sdk/google" },
  capabilities: { input: { image: false } },
} as Provider.Model

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

function walkSchema(node: unknown, path: string, visit: (current: Record<string, unknown>, path: string) => void) {
  if (!isRecord(node)) return
  visit(node, path)
  if (isRecord(node.properties)) {
    for (const [key, child] of Object.entries(node.properties)) walkSchema(child, `${path}.${key}`, visit)
  }
  if (isRecord(node.items)) walkSchema(node.items, `${path}[]`, visit)
  for (const combiner of ["oneOf", "anyOf", "allOf"]) {
    const branches = node[combiner]
    if (!Array.isArray(branches)) continue
    branches.forEach((branch, index) => walkSchema(branch, `${path}.${combiner}[${index}]`, visit))
  }
  for (const defs of ["$defs", "definitions"]) {
    const table = node[defs]
    if (!isRecord(table)) continue
    for (const [key, child] of Object.entries(table)) walkSchema(child, `${path}.${defs}.${key}`, visit)
  }
  if (isRecord(node.additionalProperties)) walkSchema(node.additionalProperties, `${path}.*`, visit)
}

function checkEnumRoundTrip(original: unknown, lowered: unknown, path: string) {
  if (!isRecord(original) || !isRecord(lowered)) return
  if (Array.isArray(lowered.enum)) {
    for (const value of lowered.enum) {
      expect(() => validateActionParameters(original, value, path)).not.toThrow()
    }
  }
  if (isRecord(original.properties) && isRecord(lowered.properties)) {
    for (const [key, child] of Object.entries(lowered.properties)) {
      checkEnumRoundTrip(original.properties[key], child, `${path}.${key}`)
    }
  }
  if (isRecord(original.items) && isRecord(lowered.items)) {
    checkEnumRoundTrip(original.items, lowered.items, `${path}[]`)
  }
  for (const combiner of ["oneOf", "anyOf", "allOf"]) {
    const originalBranches = original[combiner]
    const loweredBranches = lowered[combiner]
    if (!Array.isArray(originalBranches) || !Array.isArray(loweredBranches)) continue
    loweredBranches.forEach((branch, index) =>
      checkEnumRoundTrip(originalBranches[index], branch, `${path}.${combiner}[${index}]`),
    )
  }
}

function assertRootObjectSchema(schema: unknown, label: string) {
  expect(isRecord(schema), `${label} must be a schema object`).toBe(true)
  const record = schema as Record<string, unknown>
  expect(record.type, `${label} root type`).toBe("object")
  expect(record.oneOf, `${label} root oneOf`).toBeUndefined()
  expect(record.anyOf, `${label} root anyOf`).toBeUndefined()
  expect(record.allOf, `${label} root allOf`).toBeUndefined()
  expect(isRecord(record.properties) && Object.keys(record.properties).length > 0, `${label} non-empty properties`).toBe(
    true,
  )
}

async function contributeAll(model: Provider.Model) {
  const sessionID = SessionID.make("ses_studio_contract")
  const taskMessageID = MessageID.ascending()
  const tools: Record<string, AITool> = {}
  const catalog: ListToolsResult["tools"] = STUDIO_OPS.map((op) => ({
    name: op.tool.name,
    description: op.tool.description,
    inputSchema: op.tool.inputSchema as ListToolsResult["tools"][number]["inputSchema"],
  }))
  await Effect.runPromise(
    toolContributor.contribute({
      tools,
      loginom: {
        generation: 1,
        async tools() {
          return { tools: catalog }
        },
        async call() {
          return { content: [] }
        },
      },
      model,
      history: [],
      task: { sessionID, taskMessageID, profile: "loginom-automation" },
      profile: "loginom-automation",
      plugin: { trigger: () => Effect.void },
      run: { promise: Effect.runPromise },
      truncate: { output: (content: string) => Effect.succeed({ content, truncated: false }) },
      context: () => ({ sessionID, messageID: taskMessageID, callID: "contract", ask: () => Effect.void }),
      processor: { message: { id: taskMessageID } },
    } as unknown as ContributeInput),
  )
  return tools
}

describe("STUDIO_OPS Tier 0 schema contract", () => {
  test("all registered STUDIO_OPS survive OpenAI and Gemini lowering with no root combiners, empty nodes, or enum drift", () => {
    expect(STUDIO_OPS.length).toBeGreaterThanOrEqual(103)
    for (const op of STUDIO_OPS) {
      const name = op.tool.name
      const raw = op.tool.inputSchema
      assertRootObjectSchema(raw, `${name} (raw)`)
      walkSchema(raw, name, (node, path) => {
        if (!Array.isArray(node.enum)) return
        expect(node.enum.every((item) => typeof item === "string"), `${path} raw enum strings`).toBe(true)
      })
      for (const [provider, model] of [
        ["openai", openaiModel],
        ["gemini", geminiModel],
      ] as const) {
        const lowered = ProviderTransform.schema(model, raw as Parameters<typeof ProviderTransform.schema>[1])
        assertRootObjectSchema(lowered, `${name} (${provider})`)
        walkSchema(lowered, `${name} (${provider})`, (node, path) => {
          expect(Object.keys(node).length, `${path} must not collapse to {}`).toBeGreaterThan(0)
        })
        checkEnumRoundTrip(raw, lowered, `${name} (${provider})`)
      }
    }
  })

  test("all registered STUDIO_OPS remain root-object compliant after toolContributor.contribute", async () => {
    for (const [provider, model] of [
      ["openai", openaiModel],
      ["gemini", geminiModel],
    ] as const) {
      const tools = await contributeAll(model)
      expect(Object.keys(tools).length).toBe(STUDIO_OPS.length)
      for (const op of STUDIO_OPS) {
        const entry = tools[`loginom_${op.tool.name}`]
        expect(entry, `${provider} missing loginom_${op.tool.name}`).toBeDefined()
        const jsonSchema = (entry.inputSchema as { jsonSchema: unknown }).jsonSchema
        assertRootObjectSchema(jsonSchema, `loginom_${op.tool.name} (${provider})`)
      }
    }
  })
})

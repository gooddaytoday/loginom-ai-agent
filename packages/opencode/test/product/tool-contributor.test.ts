import { describe, expect, test } from "bun:test"
import { dockBootstrapTools } from "@loginom-ai-agent/loginom-host/dock-catalog"
import { Effect } from "effect"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import type { Tool as AITool } from "ai"
import type { ListToolsResult } from "@modelcontextprotocol/sdk/types.js"
import { MessageID, PartID, SessionID } from "@/session/schema"
import type { TaskScope } from "@/session/task-scope"
import type { Provider } from "@/provider/provider"
import { toolContributor } from "../../src/product/tool-contributor"
import type { ContributeInput } from "../../src/product/tool-contributor"

const sessionID = SessionID.make("ses_contributor")
const taskMessageID = MessageID.ascending()
const catalogOf = (names: string[]) =>
  names.map((name) => ({
    name,
    description: `${name} tool`,
    inputSchema: {
      type: "object" as const,
      properties: { host_context_token: { type: "string" }, path: { type: "string" } },
      required: ["host_context_token", "path"],
    },
  }))
const catalog = catalogOf(["find", "dock_prepare", "dock_run", "browser_take_screenshot"])
type Admissions = Parameters<NonNullable<ContributeInput["loginom"]>["call"]>[4]

function setup(options: {
  profile: TaskScope.Profile
  task?: boolean
  image?: boolean
  fail?: boolean
  catalog?: ListToolsResult["tools"]
  result?: { content: { type: "text"; text: string }[]; _meta?: Record<string, unknown> }
  history?: ContributeInput["history"]
}) {
  const requested: string[] = []
  const calls: { name: string; admissions: Admissions }[] = []
  const status: { failure?: string } = {}
  const tools: Record<string, AITool> = {}
  const task = options.task === false ? undefined : { sessionID, taskMessageID, profile: options.profile }
  const input = {
    tools,
    loginom: {
      generation: 3,
      async tools() {
        requested.push("catalog")
        if (options.fail) throw Error("LOGINOM_KNOWLEDGE_UNAVAILABLE")
        return { tools: options.catalog ?? catalog }
      },
      async call(name: string, _args: unknown, _task: unknown, _signal: unknown, admissions: Admissions) {
        calls.push({ name, admissions })
        return options.result
      },
    },
    loginomStatus: status,
    model: {
      api: { id: "m" },
      providerID: "test",
      capabilities: { input: { image: !!options.image } },
    } as Provider.Model,
    history: options.history ?? [],
    task,
    profile: options.profile,
    plugin: { trigger: () => Effect.void },
    run: { promise: Effect.runPromise },
    truncate: { output: (content: string) => Effect.succeed({ content, truncated: false }) },
    context: () => ({ sessionID, messageID: taskMessageID, callID: "export", ask: () => Effect.void }),
    processor: { message: { id: taskMessageID } },
  } as unknown as ContributeInput
  return { tools, status, requested, calls, run: () => Effect.runPromise(toolContributor.contribute(input)) }
}

const schemaOf = (tool: AITool) =>
  (tool.inputSchema as { jsonSchema: { properties: object; required?: string[] } }).jsonSchema

function messageWithAttachments(
  files: readonly { filename: string; mime?: string; url?: string }[],
): ContributeInput["history"][number] {
  const messageID = MessageID.ascending()
  return {
    info: {
      id: messageID,
      sessionID,
      role: "user",
      time: { created: 0 },
      agent: "build",
      model: { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("test") },
    },
    parts: files.map((file) => ({
      id: PartID.ascending(),
      sessionID,
      messageID,
      type: "file",
      filename: file.filename,
      mime: file.mime ?? "text/csv",
      url: file.url ?? "data:text/csv;base64,YQ==",
    })),
  }
}

describe("toolContributor", () => {
  const fileNames = Array.from({ length: 8 }, (_, i) => ({ filename: `data${i}.csv` }))

  test.each([
    { files: [...fileNames, { filename: "data8.csv" }], error: /9 > 8/ },
    { files: [{ filename: "dirA/Data.csv" }, { filename: "dirB/data.CSV" }], error: /same filename.*data\.csv/i },
  ])("diagnoses an invalid historical group and still runs local tools ($error)", async ({ files, error }) => {
    const message = messageWithAttachments(files)
    const run = setup({
      profile: "loginom-automation",
      history: [messageWithAttachments(fileNames), message],
      catalog: catalogOf(["dock_prepare", "dock_diagnostics", "find", "search"]),
      result: { content: [{ type: "text", text: "ready" }] },
    })
    await run.run()
    const options = { toolCallId: "export", messages: [] }
    const failure = await Promise.resolve(run.tools.loginom_dock_prepare.execute!({}, options)).catch(
      (error: unknown) => error,
    )
    expect(String(failure)).toContain(message.info.id)
    expect(String(failure)).toMatch(error)
    expect(String(failure)).toMatch(/remove or revert.*start a new chat/i)
    expect(run.calls).toEqual([])

    for (const name of ["dock_diagnostics", "find", "search"]) {
      const result = await run.tools[`loginom_${name}`].execute!({}, options)
      expect(result).toMatchObject({ output: "ready" })
      expect(run.calls.at(-1)).toEqual({ name, admissions: undefined })
    }
  })

  test("passes eight files to the host and keeps Loginom packages out of attachment groups", async () => {
    const message = messageWithAttachments([
      ...fileNames,
      { filename: "package.LGP" },
      { filename: "renamed.bin", mime: "Application/X-Loginom-Package;version=1" },
      { filename: "other.bin", url: "data:application/x-loginom-package;version=1;base64,YQ==" },
    ])
    const run = setup({
      profile: "loginom-automation",
      history: [message],
      result: { content: [{ type: "text", text: "ready" }] },
    })
    await run.run()
    await run.tools.loginom_dock_prepare.execute!({}, { toolCallId: "export", messages: [] })
    expect(run.calls).toEqual([
      {
        name: "dock_prepare",
        admissions: [{ userMessage: message.info.id, files: fileNames.map((file) => ({ name: file.filename, data: "YQ==" })) }],
      },
    ])
  })

  test("host outputFiles are private metadata while model-facing output stays byte-identical", async () => {
    const text =
      ' {"state":"settled","status":"SUCCEEDED","output":{"file_artifacts":[{"artifact_id":"csv-1","destination":"/server/result.csv"}]}}\n'
    const content = [{ type: "text" as const, text }]
    const files = [{ artifact_id: "csv-1", path: "/runtime/result.csv", name: "result.csv" }]
    const execute = async (outputFiles?: typeof files) => {
      const run = setup({
        profile: "loginom-automation",
        catalog: catalogOf(["dock_node_wait"]),
        result: { content, ...(outputFiles ? { _meta: { outputFiles } } : {}) },
      })
      await run.run()
      const tool = run.tools.loginom_dock_node_wait
      return (await tool.execute!(
        {},
        { toolCallId: "export", abortSignal: new AbortController().signal, messages: [] },
      )) as {
        output: string
        content: typeof content
        metadata: Record<string, unknown>
      }
    }
    const base = await execute()
    const result = await execute(files)
    expect(base.metadata.outputFiles).toBeUndefined()
    expect(result.metadata.outputFiles).toEqual(files)
    expect(result.output).toBe(text)
    expect(result.output).toBe(base.output)
    expect(JSON.stringify(result.content)).toBe(JSON.stringify(base.content))
    expect(result.output).not.toContain("/runtime/")
  })
  test("automation receives the whole catalog under the loginom_ prefix without the host token", async () => {
    const run = setup({ profile: "loginom-automation" })
    await run.run()
    expect(Object.keys(run.tools).toSorted()).toEqual(["loginom_dock_prepare", "loginom_dock_run", "loginom_find"])
    for (const [name, tool] of Object.entries(run.tools)) {
      expect(Object.keys(schemaOf(tool).properties)).toEqual(
        name === "loginom_dock_prepare" ? ["path", "local_package_path"] : ["path"],
      )
      expect(schemaOf(tool).required).toEqual(["path"])
    }
  })

  test("only automation receives local file tools alongside the Host Dock bootstrap catalog", async () => {
    const bootstrap = dockBootstrapTools(false)
    const automation = setup({ profile: "loginom-automation", catalog: bootstrap })
    await automation.run()
    expect(automation.tools.loginom_dock_action_describe).toBeDefined()
    const fileTools = Object.keys(automation.tools)
      .filter((name) => name.startsWith("loginom_file_"))
      .toSorted()
    expect(fileTools).toEqual(["loginom_file_admit", "loginom_file_profile", "loginom_file_sample", "loginom_file_scan"])
    const without = setup({ profile: "loginom-automation" })
    await without.run()
    expect(Object.keys(without.tools).some((name) => name.startsWith("loginom_file_"))).toBe(false)
    const ordinary = setup({ profile: "default", catalog: bootstrap })
    await ordinary.run()
    expect(Object.keys(ordinary.tools).some((name) => name.startsWith("loginom_file_"))).toBe(false)
  })

  test("the default profile receives only the read-only local tools", async () => {
    const run = setup({ profile: "default" })
    await run.run()
    expect(Object.keys(run.tools)).toEqual(["loginom_find"])
  })

  test("a screenshot tool is offered only to a model that accepts images", async () => {
    const text = setup({ profile: "loginom-automation" })
    await text.run()
    expect(text.tools.loginom_browser_take_screenshot).toBeUndefined()
    const vision = setup({ profile: "loginom-automation", image: true })
    await vision.run()
    expect(vision.tools.loginom_browser_take_screenshot).toBeDefined()
  })

  test("a failed catalog request adds nothing and records the failure", async () => {
    const run = setup({ profile: "loginom-automation", fail: true })
    await run.run()
    expect(run.tools).toEqual({})
    expect(run.status.failure).toBe("catalog: LOGINOM_KNOWLEDGE_UNAVAILABLE")
  })

  test("a turn without a task gets no Loginom tools", async () => {
    const run = setup({ profile: "loginom-automation", task: false })
    await run.run()
    expect(run.tools).toEqual({})
  })

  test.each([
    { name: "openai", model: { api: { id: "gpt-4.1", npm: "@ai-sdk/openai" }, providerID: "openai", capabilities: { input: { image: false } } } },
    { name: "gemini", model: { api: { id: "gemini-2.5-pro", npm: "@ai-sdk/google" }, providerID: "google", capabilities: { input: { image: false } } } },
    { name: "generic", model: { api: { id: "m" }, providerID: "test", capabilities: { input: { image: false } } } },
  ])("strips host_context_token without adding empty properties beside root oneOf ($name)", async ({ model }) => {
    const oneOfCatalog: ListToolsResult["tools"] = [
      {
        name: "dock_one_of_without_props",
        description: "oneOf without root properties",
        inputSchema: {
          type: "object",
          oneOf: [
            {
              type: "object",
              properties: { host_context_token: { type: "string" }, action: { const: "a" } },
              required: ["host_context_token", "action"],
            },
          ],
        } as ListToolsResult["tools"][number]["inputSchema"],
      },
      {
        name: "dock_one_of_with_token_only",
        description: "oneOf with only host_context_token at root",
        inputSchema: {
          type: "object",
          properties: { host_context_token: { type: "string" } },
          required: ["host_context_token"],
          oneOf: [
            {
              type: "object",
              properties: { host_context_token: { type: "string" }, action: { const: "b" } },
              required: ["host_context_token", "action"],
            },
          ],
        } as ListToolsResult["tools"][number]["inputSchema"],
      },
    ]
    const tools: Record<string, AITool> = {}
    await Effect.runPromise(
      toolContributor.contribute({
        tools,
        loginom: {
          generation: 1,
          async tools() {
            return { tools: oneOfCatalog }
          },
          async call() {
            return { content: [] }
          },
        },
        model: model as Provider.Model,
        history: [],
        task: { sessionID, taskMessageID, profile: "loginom-automation" },
        profile: "loginom-automation",
        plugin: { trigger: () => Effect.void },
        run: { promise: Effect.runPromise },
        truncate: { output: (content: string) => Effect.succeed({ content, truncated: false }) },
        context: () => ({ sessionID, messageID: taskMessageID, callID: "x", ask: () => Effect.void }),
        processor: { message: { id: taskMessageID } },
      } as unknown as ContributeInput),
    )
    for (const key of ["loginom_dock_one_of_without_props", "loginom_dock_one_of_with_token_only"]) {
      const lowered = (tools[key].inputSchema as unknown as { jsonSchema: Record<string, unknown> }).jsonSchema
      expect(Object.hasOwn(lowered, "properties")).toBe(false)
      expect(Object.hasOwn(lowered, "required")).toBe(false)
      const serialized = JSON.stringify(lowered)
      expect(serialized).not.toContain("host_context_token")
    }
  })

  test.each([
    { name: "anthropic", model: { api: { id: "claude-sonnet-4-5", npm: "@ai-sdk/anthropic" }, providerID: "anthropic", capabilities: { input: { image: false } } } },
    { name: "generic", model: { api: { id: "m" }, providerID: "test", capabilities: { input: { image: false } } } },
    { name: "openai", model: { api: { id: "gpt-4.1", npm: "@ai-sdk/openai" }, providerID: "openai", capabilities: { input: { image: false } } } },
    { name: "gemini", model: { api: { id: "gemini-2.5-pro", npm: "@ai-sdk/google" }, providerID: "google", capabilities: { input: { image: false } } } },
  ])("preserves properties: {} on dockBootstrapTools and plain object stubs without properties ($name)", async ({ model }) => {
    const stubs: ListToolsResult["tools"] = [
      ...dockBootstrapTools(true),
      { name: "dock_bare_object", description: "bare object", inputSchema: { type: "object" } },
    ]
    const tools: Record<string, AITool> = {}
    await Effect.runPromise(
      toolContributor.contribute({
        tools,
        loginom: {
          generation: 1,
          async tools() {
            return { tools: stubs }
          },
          async call() {
            return { content: [] }
          },
        },
        model: model as Provider.Model,
        history: [],
        task: { sessionID, taskMessageID, profile: "loginom-automation" },
        profile: "loginom-automation",
        plugin: { trigger: () => Effect.void },
        run: { promise: Effect.runPromise },
        truncate: { output: (content: string) => Effect.succeed({ content, truncated: false }) },
        context: () => ({ sessionID, messageID: taskMessageID, callID: "x", ask: () => Effect.void }),
        processor: { message: { id: taskMessageID } },
      } as unknown as ContributeInput),
    )
    for (const stub of stubs) {
      const lowered = (tools[`loginom_${stub.name}`].inputSchema as unknown as { jsonSchema: Record<string, unknown> })
        .jsonSchema
      expect(lowered.type).toBe("object")
      expect(lowered.properties).toEqual({})
    }
  })
})

import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { Agent } from "@opencode/core/agent"
import { Config } from "@opencode/core/config"
import { llmClient } from "@opencode/core/effect/app-node-platform"
import { Session } from "@opencode/core/session"
import { SessionRestart } from "@opencode/core/session/execution/restart"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { Location } from "@opencode/schema/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { Global } from "@opencode/util/global"
import { Context, Effect, Exit, Layer, Schema, Scope, Stream } from "effect"
import { AIError, LanguageModel, LLMClient, QuotaExceededError } from "../../../ai/src/effect"
import { OpenAIChat } from "../../../ai/src/protocols/openai-chat"
import { TestLLM } from "../../../ai/src/testing"
import { ServiceHost } from "../../../loginom-agent/src/host"
import { applyCheckedPlanTool } from "../../../loginom-agent/src/package-plan"
import { CheckedCopy } from "../../../loginom-host/src/package-check-rpc"
import { productSkills } from "../../../loginom-host/src/bundled-skills"
import { readSavedPackageFacts } from "../../../loginom-runtime/client/lib/saved-package-graph.mjs"
import { loginomSaveMetadata } from "../../../loginom-runtime/client/lib/user-results.mjs"
import { resourceInventory } from "../../../loginom-runtime/src/resource-inventory.mjs"
import { reservedSkillNames } from "../../../product/src/skills"
import { serverPackageCopyPermission } from "../../../product/src/permissions"
import { scriptedHost } from "./loginom-dock-host"
import { projectPackageReview } from "../../../loginom-host/src/package-review-project"
import { savedPackageSchema } from "../../../loginom-host/src/package-schema"
import { salesCheckNodes, savedCheckFixture } from "../../../loginom-host/test/package-check.fixture"
import { gateBranchRuntime } from "./loginom-branch-runtime"
import { checkModel, checkPackageName, cleanPackageName, reviewBranch } from "./loginom-check-model"
import { gateGraph } from "./loginom-gate-graph"
import { gateRuntime } from "./loginom-gate-runtime"
import { catalogSkill, gatePrompts, gateRestart, gateScenarios, gateSkill, modelCalls, packagePath, salesFile, uploadPath } from "./loginom-gate-scenarios"
import { serveRoutes } from "./routes"

const toolFailure = Schema.decodeUnknownSync(
  Schema.Struct({
    error: Schema.Struct({ message: Schema.String }),
  }),
)

const [scenario, root, appOrigin, modelRef, gatePolicy] = Bun.argv.slice(2)
assert(scenario === "7" || scenario === "7b" || scenario === "8" || scenario === "9" || scenario === "10" || scenario === "check")
assert(root && appOrigin && modelRef === "test/gate")
const browserOrigin = new URL(appOrigin).origin
assert.equal(browserOrigin, appOrigin)
assert.equal(new URL(browserOrigin).hostname, "127.0.0.1")

const modelName = scenario === "9" ? "Модель организации" : "Gate model"
const title = `Шлюз C · ${scenario}`
const turns = gateScenarios[scenario]
const graph = scenario === "10" ? gateGraph() : undefined
const resources = path.join(root, "resources")
const runtime = gateRuntime(resources, graph)
const expectedCalls = turns.flatMap((turn) => turn.calls)
const stepStarted = Promise.withResolvers<void>()
const stepReleased = Promise.withResolvers<void>()
let protectedOperation: string | undefined
let sessionID: string
let waitingWrite = false
let continuationChecks = 0
let continuations = 0
const openedAt = Date.now()
let received = 0
let outageModelRequests = 0
let checkRequests = 0
const storageCalls: string[] = []
const checkPath = "/user/" + checkPackageName
const improvedPath = "/user/Копии агента/Продажи — правка агента.lgp"
const diagnosticPath = "/user/Копии агента/Продажи — диагностика.lgp"
const prepareCopy = { intent: "open_package", copy_for_edit: true, package_path: checkPath }
const checkpoint = { action_key: "package.save_checkpoint", parameters: { path: improvedPath, conflict_policy: "replace" } }
const reply = (value: object) => ({ content: [{ type: "text", text: JSON.stringify(value) }] })
const copyCalls: string[] = []
const renameCheckedNode = {
  operation_id: "rename-city", document_id: "gate-doc", workflow_ref: { workflow_id: "gate-flow" },
  contract_revision: "1.0.0", mode: "rename_only", target: { kind: "existing", type: "transform.group_data",
    label: "Выручка по городам", ref: { document_id: "gate-doc", workflow_id: "gate-flow", node_id: salesCheckNodes.city } },
  parameters: {}, inputs: [], finish: "done",
}
let renameState: "running" | "verified" | undefined
const comparisonRead = { operation_id: "gate-comparison-read", source_operation_id: "gate-comparison-source", execution: "execute" }
const comparisonExports = [
  { guid: "export-cities", type: "exports.text", label: "Выгрузка городов" },
  { guid: "export-regions", type: "exports.text", label: "Выгрузка регионов" },
]
const exported = path.join(root, "comparison.csv")
const memo = "after-refusal.txt"
let compareWithExports = false
let holdCheckReply = false
let reuseOpenCopy = false
let checkUsername = "test"
let branchPlan = false
let branchTrial = false
let sourceReplaced = false

const host: ReturnType<typeof scriptedHost> = scriptedHost({
  catalog: () => runtime.catalog(scenario === "check" && compareWithExports),
  admit: runtime.admit,
  busy: () =>
    protectedOperation
      ? { version: 1, windowId: "bf00d662-05ae-4a05-acf4-4c67f36eef33", operationId: protectedOperation, active: true }
      : null,
  ...(scenario === "10" && { artifactUploadTarget: { name: salesFile, destination: uploadPath } }),
  planReadExports: (request) => {
    if (!compareWithExports) return []
    assert.equal(request.name, "dock_node_read")
    assert.deepEqual(request.args, comparisonRead)
    return comparisonExports
  },
  call: async (request) => {
    if (scenario === "check") {
      const checked = request.checkedCopy === undefined ? undefined : Schema.decodeUnknownSync(CheckedCopy)(request.checkedCopy)
      if (branchPlan && !["dock_action_describe", "dock_workspace_observe", "dock_node_wait"].includes(String(request.name))) {
        const operation = Schema.decodeUnknownSync(Schema.Struct({ operation_id: Schema.String }))(request.args).operation_id
        assert.equal(checked?.plan === true, !(branchTrial && operation.startsWith("trial-")))
      }

      if (checked) {
        assert.equal(checked.path, checkPath)
        if (await digest(serverCheck) !== checked.sha256)
          return { ...reply({ status: "NOT_APPLIED", error: { code: "checked_source_changed", message: "Проверьте пакет заново." } }), isError: true }
      }
      if (branchPlan) {
        const owner = host.requests("acquire").find((acquired) => acquired.run === request.run)?.session
        assert(typeof owner === "string")
        return branchRuntime.call(request, owner)
      }

      if (request.name === "dock_prepare") {
        assert.partialDeepStrictEqual(request.args, prepareCopy)
        if (!(await Bun.file(serverCopy).exists())) {
          await fs.mkdir(path.dirname(serverCopy), { recursive: true })
          await fs.copyFile(serverCheck, serverCopy)
        }
        renameState = undefined
        copyCalls.push("begin")
        return reply({ prepared: true, agent_copy: { path: improvedPath, originalPath: checkPath } })
      }

      if (request.name === "dock_node_apply") {
        assert.deepEqual(request.args, renameCheckedNode)
        assert.equal(renameState, undefined)
        renameState = "running"
        copyCalls.push("rename")
        return reply({ operation_id: renameCheckedNode.operation_id, state: "running" })
      }
      if (request.name === "dock_node_wait") {
        assert.partialDeepStrictEqual(request.args, { operation_id: renameCheckedNode.operation_id })
        assert.equal(renameState, "running")
        renameState = "verified"
        copyCalls.push("verify")
        return reply({ operation_id: renameCheckedNode.operation_id, state: "settled", status: "SUCCEEDED",
          package_saved: false, execution: { status: "not_requested" } })
      }
      if (request.name === "dock_node_read") {
        assert.deepEqual(request.args, comparisonRead)
        assert.deepEqual(request.approvedReadExports, comparisonExports)
        await Bun.write(exported, "Город;Выручка\nМосква;10\n")
        return reply({ status: "SUCCEEDED", row_count: 1 })
      }

      assert.equal(request.name, "dock_action_run")
      assert.partialDeepStrictEqual(request.args, checkpoint)
      await Bun.write(serverCopy, await savedCheckFixture(renameState === "verified" ? "renamed" : "improved"))
      copyCalls.push("checkpoint")
      const bytes = await fs.readFile(serverCopy)
      const review = await projectPackageReview({
        originalPath: checkPath, copyPath: improvedPath, revision: "a".repeat(64),
        original: (await fs.readFile(serverCheck)).toString("base64"),
        copy: bytes.toString("base64"),
      })
      assert(review)
      const { operation_id } = Schema.decodeUnknownSync(Schema.Struct({ operation_id: Schema.String }))(request.args)
      const receipt = { status: "SUCCEEDED", action_key: checkpoint.action_key, operation_id,
        output: { package_ref: { path: improvedPath, active_identity: improvedPath } } }
      const admission = { runtimeId: "bf00d662-05ae-4a05-acf4-4c67f36eef33", documentId: "gate-doc", startSequence: copyCalls.length }
      const savedFile = await readSavedPackageFacts({
        file: { fileExists: true, bytes, mtime: (await fs.stat(serverCopy)).mtime.toISOString() }, before: undefined,
      })
      const verification = {
        knownSecrets: [],
        receiptWindow: { ...admission, confirmedSequence: admission.startSequence + 1 },
        verificationRequest: { ...admission, kind: "save", original: true }, savedFile,
      }
      const loginom = loginomSaveMetadata(receipt, verification)
      return { ...reply(receipt), _meta: { packageCopyReview: review, loginom } }
    }
    const expected = expectedCalls[received]
    try {
      assert(expected, `Unexpected Loginom call: ${request.name}`)
      assert.equal(request.name, expected.name)
      assert.deepEqual(request.args, expected.input)
      received++
      if (expected.hold) {
        if (expected.hold === "protected") {
          assert(typeof expected.input.operation_id === "string")
          protectedOperation = expected.input.operation_id
        }
        stepStarted.resolve()
        await stepReleased.promise
        protectedOperation = undefined
      }
      assert(typeof request.name === "string" && request.args && typeof request.args === "object")
      const result = await runtime.call(request.name, request.args as Record<string, unknown>)
      if (expected.input.operation_id === gateRestart.pending) {
        waitingWrite = true
        return await new Promise<never>(() => {})
      }
      if (scenario === "10" && (request.name === "dock_prepare" || request.name === "dock_action_run")) {
        host.windowsChanged()
      }
      return result
    } catch (error) {
      console.error("Unexpected scripted Loginom request", error)
      throw error
    }
  },
})

const model = SessionRunnerModel.resolved(
  LanguageModel.make({ id: "gate", provider: "test", route: OpenAIChat.route }),
  {
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    cost: [],
    limit: { context: 200_000, output: 8_192 },
  },
)

const config = {
  model: modelRef,
  providers: {
    test: {
      name: modelName,
      package: "@opencode/ai/providers/openai-compatible",
      settings: { apiKey: "fixture", baseURL: "http://127.0.0.1:1" },
      models: { gate: { name: modelName } },
    },
    ...(scenario === "9"
      ? {
          public: {
            name: "Модель из интернета",
            package: "@opencode/ai/providers/openai-compatible",
            settings: { apiKey: "fixture", baseURL: "http://127.0.0.1:1" },
            models: { external: { name: "Модель из интернета" } },
          },
        }
      : {}),
  },
}
const system = path.join(root, "policy")
const configOptions = { project: false, claude: false, content: JSON.stringify(config), system }
const directory = gatePolicy === "dashboard"
  ? path.join(Global.Path.data, "dashboards", "gate", "work")
  : path.join(root, "workspace")
await Promise.all([directory, system].map((dir) => fs.mkdir(dir, { recursive: true })))
const localCheck = path.join(directory, checkPackageName)
const cleanCheck = path.join(directory, cleanPackageName)
const serverCheck = path.join(root, "stored", checkPath)
const serverCopy = path.join(root, "stored", improvedPath)
const branchRuntime = gateBranchRuntime({
  original: checkPath,
  draft: improvedPath,
  diagnostic: diagnosticPath,
  destination: serverCopy,
  calls: copyCalls,
  async copy() {
    assert.equal(await Bun.file(serverCopy).exists(), false)
    await fs.mkdir(path.dirname(serverCopy), { recursive: true })
    await fs.copyFile(serverCheck, serverCopy)
  },
})
const digest = async (file: string) => createHash("sha256").update(await fs.readFile(file)).digest("hex")
if (scenario === "check") {
  await fs.mkdir(path.dirname(serverCheck), { recursive: true })
  const sales = await savedCheckFixture()
  await Bun.write(localCheck, sales)
  await Bun.write(serverCheck, sales)
  await Bun.write(cleanCheck, await savedCheckFixture("clean"))
}
if (scenario === "9") {
  await Bun.write(
    path.join(system, "loginom-ai-agent.json"),
    JSON.stringify({
      policies: [
        { action: "integration.use", resource: "*", effect: "deny" },
        { action: "integration.use", resource: "test", effect: "allow" },
      ],
    }),
  )
}
if (gatePolicy === "deny-own-skills")
  await Bun.write(
    path.join(system, "loginom-ai-agent.json"),
    JSON.stringify({ policies: [{ action: "skill.use", resource: "*", effect: "deny" }] }),
  )
if (gatePolicy === "deny-copy")
  await Bun.write(
    path.join(system, "loginom-ai-agent.json"),
    JSON.stringify({
      policies: [{ action: "tool.use", resource: `${serverPackageCopyPermission.action}:*`, effect: "deny" }],
    }),
  )
if (gatePolicy === "deny-exports")
  await Bun.write(
    path.join(system, "loginom-ai-agent.json"),
    JSON.stringify({
      policies: [{ action: "tool.use", resource: "loginom_dock_node_apply:exports.*", effect: "deny" }],
    }),
  )
const automationSkill = "loginom-automation"
await fs.cp(
  new URL(`../../../product/skills/${automationSkill}/`, import.meta.url),
  path.join(resources, "skills", automationSkill),
  { recursive: true },
)
for (const skill of reservedSkillNames.filter((name) => name !== automationSkill)) {
  await Bun.write(
    path.join(resources, "skills", skill, "SKILL.md"),
    `---\nname: ${skill}\ndescription: Bundled ${skill}.\n---\n\nFixture for ${skill}.\n`,
  )
}
await Bun.write(
  path.join(resources, "resource-manifest.json"),
  JSON.stringify({ protocol: 1, files: await resourceInventory(resources) }),
)
await productSkills(resources)
process.env.LOGINOM_AI_AGENT_RESOURCES = resources

await Effect.runPromise(
  Effect.scoped(
    Effect.gen(function* () {
      yield* Effect.acquireRelease(
        Effect.promise(() =>
          ServiceHost.start({
            data: path.join(root, "data"),
            connect: async () => ({
              ...(await host.connect()),
              async request(method, input) {
                if (scenario === "check") {
                  if (method === "connection.status") return {
                    generation: 1, revision: 1, state: "ready", url: "http://127.0.0.1/",
                    username: checkUsername, folder: "/user", hasPassword: false,
                  }
                  if (method === "packages.list") {
                    assert.partialDeepStrictEqual(input, { generation: 1 })
                    assert(typeof input === "object" && input && "folder" in input)
                    const folder = input.folder
                    assert.equal(folder, "/user")
                    return { listings: [{ folder, entries: [{
                      kind: "package", name: checkPackageName, path: checkPath, modifiedAt: "", sizeBytes: (await fs.stat(serverCheck)).size,
                    }], slow: false }], skippedFolders: [], truncated: false }
                  }
                  if (method === "packages.schema") {
                    assert.deepEqual(input, { path: checkPath, generation: 1 })
                    return savedPackageSchema(checkPackageName, await fs.readFile(serverCheck))
                  }
                  if (method === "packages.download") {
                    assert.deepEqual(input, { path: checkPath, generation: 1 })
                    storageCalls.push(method)
                    return (await fs.readFile(serverCheck)).toString("base64")
                  }
                  if (method === "package-copy.status") {
                    assert.partialDeepStrictEqual(input, { copyPath: improvedPath })
                    return { kind: (await Bun.file(serverCopy).exists()) ? "draft" : "unavailable" }
                  }
                  if (method.startsWith("packages.")) storageCalls.push(method)
                }
                if (method === "connection.probe") return { reachable: runtime.reachable() }
                if (method === "package.state") return runtime.packageState()
                if (method === "windows.list") {
                  const current = runtime.packageState()
                  if (scenario !== "10" || !current.open) return []
                  return [{
                    sessionID,
                    generation: host.state.generation,
                    openedAt,
                    state: protectedOperation ? "busy" : "open",
                    package: { path: current.path, name: current.path && path.basename(current.path) },
                  }]
                }
                if (method === "package.recheck") {
                  assert.partialDeepStrictEqual(input, { packagePath })
                  return { kind: scenario === "8" ? "other_loginom_session" : "writable", packagePath }
                }
                if (method === "loginom.write-outcome.checkBeforeContinue") {
                  assert(scenario === "8" && waitingWrite)
                  assert.deepEqual(input, { sessionID })
                  if (++continuationChecks === 1) return { ready: false }
                  const result = await runtime.checkInterruptedSave(gateRestart.pending)
                  return { ready: result.status === "applied" }
                }
                if (method === "loginom.write-outcome.check") {
                  if (scenario === "10") {
                    assert.partialDeepStrictEqual(input, { sessionID, operationId: "gate-result-conflict" })
                    return runtime.checkGraphConflict()
                  }
                  assert.partialDeepStrictEqual(input, { sessionID, operationId: "gate-write" })
                  return runtime.checkInterruptedSave()
                }
                throw Error(`Unexpected Gate Host request: ${method}`)
              },
            }),
          }),
        ),
        () => Effect.promise(() => ServiceHost.close()),
      )
      const llm = yield* TestLLM.Test.pipe(Effect.provide(TestLLM.testLayer()))
      let trialReference: string | undefined
      yield* llm.serve((request) => {
        assert.equal(request.model.provider + "/" + request.model.id, modelRef)
        const user = request.messages.findLastIndex((message) => message.role === "user")
        const prompt = request.messages[user]?.content
          .flatMap((item) => (item.type === "text" ? [item.text] : []))
          .join("\n")
        if (scenario === "check" && prompt?.startsWith("Проверь сценарий") && request.tools.length) {
          checkRequests++
          const response = checkModel(request, prompt.includes(cleanPackageName), branchPlan, branchTrial)
          if (holdCheckReply && response.some((event) => event.type === "text-delta")) {
            stepStarted.resolve()
            return Stream.unwrap(Effect.promise(() => stepReleased.promise).pipe(
              Effect.as(Stream.fromIterable(response)),
            ))
          }
          return response
        }
        if (scenario === "check" && prompt === "Запиши примечание в рабочую папку." && request.tools.length) {
          const written = request.messages.slice(user + 1).some((message) =>
            message.role === "tool" && message.content.some((part) => part.name === "write" && part.result.type === "text"),
          )
          return written
            ? TestLLM.text("Примечание записано.", crypto.randomUUID())
            : TestLLM.toolCall(crypto.randomUUID(), "write", { path: memo, content: "После отказа." })
        }
        if (scenario === "check" && branchPlan && prompt === "Объясни план без изменений.") {
          assert(!request.tools.some((tool) => tool.name === applyCheckedPlanTool),
            "Replacing the queued approval must revoke access to branch execution")
          assert(!request.system.some((part) => part.text.includes("user approved the exact plan")))
          return TestLLM.text("Объяснил план. Пакет остался прежним.", "branch-edited")
        }
        if (scenario === "check" && prompt?.includes(JSON.stringify(checkPath)) && request.tools.length) {
          const answers = request.messages.slice(user + 1)
          if (branchPlan) {
            const result = answers.flatMap((message) => message.role === "tool" ? message.content : [])
              .find((part) => part.name === applyCheckedPlanTool)?.result
            if (!result) {
              assert(request.tools.some((tool) => tool.name === applyCheckedPlanTool), "The approved branch plan runner must be offered")
              return TestLLM.toolCall("apply-checked-branch", applyCheckedPlanTool, {})
            }

            assert.equal(result.type, "text")
            const receipt = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown))(result.value)
            if (sourceReplaced) {
              assert.partialDeepStrictEqual(receipt, {
                status: "incomplete", phase: "prepare", reason: "PACKAGE_CHECK_SOURCE_CHANGED",
                items: [{ title: reviewBranch.title, status: "pending" }, { title: "Выручка по городам", status: "pending" }],
              })
              return TestLLM.text("Исходный пакет изменился. План не применён.", "branch-source-changed")
            }

            assert.partialDeepStrictEqual(receipt, {
              status: "saved", copyPath: improvedPath,
              items: [
                { title: reviewBranch.title, status: "verified", output: { rows: 1, columns: ["Price"] } },
                { title: "Выручка по городам", status: "verified" },
              ],
            })
            return TestLLM.text("Проверены и сохранены обе правки.", "branch-done")
          }
          const dock = answers.flatMap((message) =>
            message.role === "tool" ? message.content.filter((part) => part.name.startsWith("loginom_dock_")) : [],
          )
          const copy = dock[0]
          if (!copy) {
            if (!request.tools.some((tool) => tool.name === "loginom_dock_prepare")) {
              assert.equal(answers.filter((message) => message.role === "assistant").length, 0)
              return TestLLM.toolCall(crypto.randomUUID(), "skill", { id: automationSkill })
            }
            return reuseOpenCopy
              ? TestLLM.toolCall(crypto.randomUUID(), "loginom_dock_action_run", { ...checkpoint, operation_id: crypto.randomUUID() })
              : TestLLM.toolCall(crypto.randomUUID(), "loginom_dock_prepare", { ...prepareCopy, operation_id: crypto.randomUUID() })
          }
          assert.equal(copy.name, reuseOpenCopy ? "loginom_dock_action_run" : "loginom_dock_prepare")
          if (copy.result.type === "error") {
            const error = JSON.stringify(copy.result.value)
            if (error.includes("Проверьте пакет заново"))
              return TestLLM.text("Проверьте пакет заново.", crypto.randomUUID())
            if (!error.includes("LOGINOM_PERMISSION_") && !error.includes("LOGINOM_POLICY_DENIED:"))
              return TestLLM.text("Копия не создана.", crypto.randomUUID())
            assert(error.includes("Предложите только проверку исходного пакета без правок."))
            const reason = error.includes("LOGINOM_PERMISSION_DECLINED:")
              ? "Вы отклонили создание копии."
              : error.includes("LOGINOM_POLICY_DENIED:")
                ? "Политика администратора запрещает создание копии."
                : "Запрещено в «Разрешениях». Чтобы изменить настройку, откройте «Разрешения»."
            return TestLLM.text(`${reason} Могу проверить исходный пакет без правок.`, crypto.randomUUID())
          }
          assert.equal(copy.result.type, "text")
          assert(typeof copy.result.value === "string" && copy.result.value.includes(improvedPath))
          if (reuseOpenCopy) return TestLLM.text("Внёс правки в рабочую копию.", crypto.randomUUID())
          if (compareWithExports && !dock[1])
            return TestLLM.toolCall(crypto.randomUUID(), "loginom_dock_node_read", comparisonRead)
          const checkedPlan = request.system.some((part) => part.text.includes("Approved edits:"))
          if (checkedPlan) {
            assert(request.system.some((part) => part.text.includes(JSON.stringify(salesCheckNodes.city))))
            if (!dock[1]) return TestLLM.toolCall(crypto.randomUUID(), "loginom_dock_node_apply", renameCheckedNode)
            assert.equal(dock[1].result.type, "text")
            if (!dock[2]) return TestLLM.toolCall(crypto.randomUUID(), "loginom_dock_node_wait", { operation_id: renameCheckedNode.operation_id })
            assert.equal(dock[2].result.type, "text")
          }
          const saved = dock[checkedPlan ? 3 : compareWithExports ? 2 : 1]
          if (!saved) return TestLLM.toolCall(crypto.randomUUID(), "loginom_dock_action_run", { ...checkpoint, operation_id: crypto.randomUUID() })
          assert.equal(saved.result.type, "text")
          if (compareWithExports && dock[1]?.result.type === "error") {
            const error = JSON.stringify(dock[1].result.value)
            assert(gatePolicy === "deny-exports"
              ? error.includes("LOGINOM_POLICY_DENIED:")
              : /LOGINOM_PERMISSION_(DECLINED|DENIED):/.test(error))
            return TestLLM.text("Сверка запуском не выполнена.", crypto.randomUUID())
          }
          return TestLLM.text("Внёс правки в рабочую копию.", crypto.randomUUID())
        }
        if (scenario === "8" && prompt?.startsWith(gateRestart.resume) && request.tools.length) {
          continuations++
          assert.equal(continuationChecks, 2)
          assert(
            request.messages.slice(0, user).some((message) =>
              message.role === "user" &&
              message.content.some((part) => part.type === "text" && part.text.includes(gateRestart.prompt)),
            ),
          )
          return TestLLM.text(gateRestart.reply, crypto.randomUUID())
        }
        const turn = turns.find((item) => prompt?.includes(item.prompt))
        if (!turn && request.tools.length === 0) return TestLLM.text(title, "title")
        if (scenario === "8" && prompt?.includes(gatePrompts.limit)) {
          return TestLLM.failAfter(
            new AIError({ reason: new QuotaExceededError({ message: "Daily limit reached", body: "FreeUsageLimitError" }) }),
          )
        }
        if (scenario === "7") {
          const guidance = request.system.map((part) => part.text).join("\n")
          const conversation = request.messages
            .flatMap((message) => message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])))
            .join("\n")
          if (prompt?.includes(catalogSkill.followUp)) {
            assert(conversation.includes(catalogSkill.tryReply))
            const leaked = conversation.includes(catalogSkill.instructions) || guidance.includes(catalogSkill.instructions)
            return TestLLM.text(
              leaked ? "Получил инструкции пробы в обычном запросе." : catalogSkill.followUpReply,
              crypto.randomUUID(),
            )
          }
          if (prompt?.includes(catalogSkill.enabled)) {
            assert(guidance.includes(catalogSkill.description))
            assert(!conversation.includes(catalogSkill.instructions))
            return TestLLM.text(catalogSkill.enabledReply, crypto.randomUUID())
          }
          if (prompt?.includes(catalogSkill.disabled)) {
            assert(!guidance.includes(catalogSkill.description))
            assert(!conversation.includes(catalogSkill.instructions))
            return TestLLM.text(catalogSkill.disabledReply, crypto.randomUUID())
          }
          if (prompt?.includes(catalogSkill.name)) {
            assert(!guidance.includes(catalogSkill.description))
            assert(conversation.includes(`<skill_content name="${catalogSkill.name}">`))
            assert(conversation.includes(catalogSkill.instructions))
            return TestLLM.text(catalogSkill.tryReply, crypto.randomUUID())
          }
          if (prompt?.includes(catalogSkill.imported) || prompt?.includes(catalogSkill.unrelatedRead)) {
            const trial = prompt.includes(catalogSkill.imported)
            if (trial) {
              assert(conversation.includes(`<skill_content name="${catalogSkill.imported}">`))
              assert(conversation.includes(catalogSkill.importedInstructions))
              assert(!conversation.includes("run.sh"))
              trialReference = /skill:\/\/file\.[a-f0-9-]+\/references\/rules\.md/u.exec(conversation)?.[0]
            }
            assert(trialReference)
            const read = request.messages
              .slice(user + 1)
              .flatMap((message) =>
                message.role === "tool" ? message.content.filter((part) => part.name === "read") : [],
              )[0]
            if (!read) {
              assert(request.tools.some((tool) => tool.name === "read"))
              return TestLLM.toolCall(crypto.randomUUID(), "read", { path: trialReference })
            }
            if (trial) {
              assert.notEqual(read.result.type, "error")
              assert(JSON.stringify(read.result).includes(catalogSkill.folderReference))
              return TestLLM.text(catalogSkill.folderReply, crypto.randomUUID())
            }
            assert.equal(read.result.type, "error")
            return TestLLM.text(catalogSkill.unrelatedReadReply, crypto.randomUUID())
          }
        }
        assert(turn, `Unexpected model input for scenario ${scenario}: ${prompt}`)
        const answer = request.messages.slice(user + 1)
        const results = answer.flatMap((message) =>
          message.role === "tool" ? message.content.filter((part) => part.name.startsWith("loginom_dock_")) : [],
        )
        if (turn.stopAfterReadRetry) {
          outageModelRequests++
          if (results.length) {
            assert.equal(results.length, 1, "The second failure must end the turn before another model request")
            const previous = results[0]?.result
            assert.equal(previous?.type, "error")
            assert(toolFailure(previous.value).error.message.includes("LOGINOM_UNAVAILABLE"))
          }
        }
        const uploadedPath = /Attached file: `([^`]+)`/.exec(prompt ?? "")?.[1]
        if (turn.admitUpload) {
          assert(uploadedPath && path.basename(uploadedPath) === salesFile)
          const relative = path.relative(path.join(root, "tmp", "uploads"), uploadedPath)
          assert(relative && !relative.startsWith("..") && !path.isAbsolute(relative))
        }
        const calls = modelCalls(turn, uploadedPath)
        const step = calls[answer.filter((message) => message.role === "assistant").length]
        if (turn.skillDraft) {
          const history = request.messages.slice(0, user)
          assert(
            history.some((message) => message.role === "assistant"
              && message.content.some((part) => part.type === "text" && part.text.includes(gateSkill.answer))),
            "The draft request must receive the earlier answer from the same conversation",
          )
          assert.deepEqual(request.tools.map((tool) => tool.name), ["own_skill_draft"])
          const retry = history.some((message) => message.role === "user"
            && message.content.some((part) => part.type === "text" && part.text.includes(turn.prompt)))
          if (!retry) return TestLLM.text("Черновик пока не получился.", crypto.randomUUID())
          if (!step)
            assert(answer.some((message) => message.role === "tool"
              && message.content.some((part) => part.name === "own_skill_draft" && part.result.type === "text")))
        }
        if (step) {
          assert(
            request.tools.some((tool) => tool.name === step.tool),
            `Model did not receive tool ${step.tool}`,
          )
          return TestLLM.toolCall(crypto.randomUUID(), step.tool, step.input)
        }
        assert(!turn.stopAfterReadRetry, "The second failed read must end the turn without another model response")
        assert(!turn.repeatStop, "Stopping the repeat must end the turn without another model response")
        assert.equal(results.length, turn.calls.length)
        for (const [index, call] of turn.calls.entries()) {
          const name = `loginom_${call.name}`
          const part = results[index]
          assert(part?.name === name, `Missing result for ${name}`)
          const result = part.result
          const failed = ["FAILED", "AMBIGUOUS", "NOT_APPLIED"].some((status) => status === call.expected.status)
          assert.equal(result.type, failed ? "error" : "text", JSON.stringify(result))
          const receipt = result.type === "error" ? toolFailure(result.value).error.message : result.value
          assert(typeof receipt === "string", JSON.stringify(result))
          const parts = receipt.split("\n\n")
          if (call.input.operation_id === "gate-result-conflict" && call.name === "dock_node_wait") {
            assert.equal(parts.shift(), "Учёл ваши правки в Loginom: переименовали «Импорт» → «Импорт вручную».")
          }
          assert.partialDeepStrictEqual(JSON.parse(parts[0]), call.expected)
        }
        return TestLLM.text(turn.reply, crypto.randomUUID())
      })

      const openRoutes = serveRoutes(
        {
          app: { channel: "dev", version: "test" },
          database: { path: scenario === "8" ? path.join(root, "data", "gate.db") : ":memory:" },
          resumeTurns: false,
          models: { fetch: false, snapshot: false },
          fs: { filewatcher: false, fff: false },
          pluginPackages: false,
          fetch: () => Promise.reject(new Error("Outbound HTTP disabled in gate fixture")),
        },
        [
          Config.node.replace(Config.configured(configOptions)),
          Global.node.replace(
            Global.layerWith({
              home: path.join(root, "home"),
              config: path.join(root, "config"),
              data: path.join(root, "data"),
              cache: path.join(root, "cache"),
              state: path.join(root, "state"),
              tmp: path.join(root, "tmp"),
              bin: path.join(root, "bin"),
              log: path.join(root, "log"),
              repos: path.join(root, "repos"),
            }),
          ),
          llmClient.replace(Layer.succeed(LLMClient.Service, llm)),
          SessionRunnerModel.node.replace(
            Layer.succeed(SessionRunnerModel.Service, {
              resolve: (session) => {
                assert.equal(session.model?.providerID + "/" + session.model?.id, modelRef)
                return Effect.succeed(model)
              },
            }),
          ),
        ],
      )
      const gateScope = yield* Effect.scope
      let routeScope = yield* Scope.fork(gateScope)
      let routes = yield* openRoutes.pipe(Effect.provideService(Scope.Scope, routeScope))
      yield* routes.pluginsLoaded(directory)
      const sessions = Context.get(routes.context, Session.Service)
      const session = yield* sessions.create({
        title,
        agent: Agent.ID.make("build"),
        model: model.ref,
        location: Location.Ref.make({ directory: AbsolutePath.make(directory) }),
      })
      sessionID = session.id
      yield* sessions.setPermissions({
        sessionID: session.id,
        permissions: [
          { action: "*", resource: "*", effect: "allow" },
          { action: "loginom_dock_artifact_deliver", resource: uploadPath, effect: "ask" },
        ],
      })

      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        idleTimeout: 0,
        async fetch(request) {
          const url = new URL(request.url)
          if (url.pathname === "/__gate" && request.method === "GET")
            return Response.json({
              waitingWrite,
              continuationChecks,
              continuations,
              saveBrowserCalls: runtime.saveBrowserCalls,
              outageModelRequests,
              calls: host.requests("call").map((call) => call.name),
              graph: graph?.snapshot(),
              ...(scenario === "check" && {
                ...(copyCalls.length && { improve: { calls: copyCalls, original: await digest(serverCheck), copy: await digest(serverCopy) } }),
                ...(branchTrial && { workspaces: branchRuntime.status() }),
                check: {
                  local: await digest(localCheck), remote: await digest(serverCheck), clean: await digest(cleanCheck),
                  storageCalls, modelRequests: checkRequests, hostAcquisitions: host.requests("acquire").length,
                  copyExists: await Bun.file(serverCopy).exists(),
                  comparisonExport: await Bun.file(exported).exists(),
                  memoWritten: await Bun.file(path.join(root, memo)).exists() || await Bun.file(path.join(directory, memo)).exists(),
                },
              }),
            })
          if (scenario === "check" && request.method === "POST") {
            if (url.pathname === "/__gate/check/branch" || url.pathname === "/__gate/check/branch-trial") {
              branchPlan = true
              branchTrial = url.pathname.endsWith("-trial")
              return new Response(null, { status: 204 })
            }
            if (url.pathname === "/__gate/check/hold") {
              holdCheckReply = true
              return new Response(null, { status: 204 })
            }
            if (url.pathname === "/__gate/check/compare-exports") {
              compareWithExports = true
              return new Response(null, { status: 204 })
            }
            if (url.pathname === "/__gate/check/change-package") {
              await Bun.write(serverCheck, await savedCheckFixture("replacement"))
              sourceReplaced = true
              return new Response(null, { status: 204 })
            }
            if (url.pathname === "/__gate/check/reuse-copy") {
              reuseOpenCopy = true
              return new Response(null, { status: 204 })
            }
            if (url.pathname === "/__gate/check/change-connection") {
              checkUsername = "another-user"
              return new Response(null, { status: 204 })
            }
          }
          if (url.pathname === "/__gate/step" && request.method === "GET") {
            await stepStarted.promise
            return new Response(null, { status: 204 })
          }
          if (url.pathname === "/__gate/release" && request.method === "POST") {
            stepReleased.resolve()
            return new Response(null, { status: 204 })
          }
          if (scenario === "check" && !url.pathname.startsWith("/api/"))
            return fetch(new URL(url.pathname + url.search, appOrigin), { signal: request.signal })
          if (scenario === "8" && url.pathname === "/__gate/restart" && request.method === "POST") {
            // Restart the application services at the same origin so the browser can reopen the same session.
            await Effect.runPromise(Scope.close(routeScope, Exit.void))
            routeScope = await Effect.runPromise(Scope.fork(gateScope))
            routes = await Effect.runPromise(openRoutes.pipe(Effect.provideService(Scope.Scope, routeScope)))
            await Effect.runPromise(Context.get(routes.context, SessionRestart.Service).resumeSuspendedSessions)
            return new Response(null, { status: 204 })
          }
          const headers = {
            "access-control-allow-origin": browserOrigin,
            "access-control-allow-methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
            "access-control-allow-headers": request.headers.get("access-control-request-headers") ?? "content-type",
            "access-control-expose-headers": "x-opencode-request-id",
          }
          const origin = request.headers.get("origin")
          if (origin && origin !== browserOrigin && (scenario !== "check" || origin !== url.origin))
            return new Response(null, { status: 403 })
          if (request.method === "OPTIONS") return new Response(null, { status: 204, headers })
          const result = await routes.handler(request)
          const response = new Response(result.body, result)
          for (const [key, value] of Object.entries(headers)) response.headers.set(key, value)
          return response
        },
      })
      yield* Effect.addFinalizer(() => Effect.promise(() => server.stop(true)))
      process.stdout.write(
        `GATE_READY ${JSON.stringify({ origin: server.url.origin, session: session.id, directory, title, modelName })}\n`,
      )
      yield* Effect.never
    }),
  ),
)

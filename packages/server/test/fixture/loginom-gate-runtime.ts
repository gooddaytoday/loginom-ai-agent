import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { savedGatePackage } from "../../../loginom-host/test/gate-saved-package.fixture"
import { assertActionOutcome, validateActionParameters } from "../../../loginom-runtime/client/lib/action-catalog.mjs"
import { createActionRuntime, executorTools } from "../../../loginom-runtime/client/lib/executor.mjs"
import { withLoginomMetadata } from "../../../loginom-runtime/client/lib/loginom-feed-metadata.mjs"
import { deliveryApiTools, dispatchNodeApi, nodeApiTools } from "../../../loginom-runtime/client/lib/node-api.mjs"
import { validateNodeApplyRequest } from "../../../loginom-runtime/client/lib/node-apply.mjs"
import { describeNodeTypes } from "../../../loginom-runtime/client/lib/node-contracts.mjs"
import { createNodeOperationRunner } from "../../../loginom-runtime/client/lib/node-operation-runner.mjs"
import { NODE_READ_MODE, planNodeRead } from "../../../loginom-runtime/client/lib/node-read-contract.mjs"
import { nodeResultReply } from "../../../loginom-runtime/client/lib/node-result-reply.mjs"
import { outcomeVerification } from "../../../loginom-runtime/client/lib/outcome-verification.mjs"
import { readSavedPackageFacts } from "../../../loginom-runtime/client/lib/saved-package-graph.mjs"
import { createCandidateNodeSupport } from "../../../loginom-runtime/client/lib/node-support.mjs"
import { createSkillLoader, prepareTool } from "../../../loginom-runtime/client/lib/skill.mjs"
import { createStorageBinding, requireStorageDestination } from "../../../loginom-runtime/client/lib/storage-policy.mjs"
import { verifyTextImportSource } from "../../../loginom-runtime/client/lib/text-import-node.mjs"
import { compactActionResult, loginomFeedMetadata, loginomSaveMetadata } from "../../../loginom-runtime/client/lib/user-results.mjs"
import {
  createUserWorkflowBindings,
  userActionInventory,
  userActionTool,
  userNodeTool,
} from "../../../loginom-runtime/client/lib/user-workflow.mjs"
import { parseWorkspacePreparation, workspaceObserveTool } from "../../../loginom-runtime/client/lib/workspace.mjs"
import actionCatalog from "../../../loginom-runtime/executor/catalog-releases/2026.11.16-rest-save-linux-candidate/actions.json"
import catalogManifest from "../../../loginom-runtime/executor/catalog-releases/2026.11.16-rest-save-linux-candidate/manifest.json"
import selectorCatalog from "../../../loginom-runtime/executor/catalog-releases/2026.11.16-rest-save-linux-candidate/selectors.json"
import { gateGraph, output } from "./loginom-gate-graph"
import {
  doc,
  gateRestart,
  nodeRef,
  packagePath,
  salesCsv,
  salesFile,
  uploadGrant,
  uploadOperation,
  uploadPath,
  workflowRef,
} from "./loginom-gate-scenarios"

const targetOrigin = "https://loginom.invalid"
const targetBuild = catalogManifest.compatibility.loginom_build
const storage = { packages: "/gate", inputs: "/gate", exports: "/gate" }
const actions = new Map(actionCatalog.actions.map((action) => [action.action_key, action]))
const selectors = new Map(selectorCatalog.selectors.map((selector) => [selector.symbol, selector]))
const nodeTools = ["dock_node_apply", "dock_node_read", "dock_node_wait"]
const fixtureTools = [
  prepareTool,
  workspaceObserveTool,
  ...executorTools
    .filter((tool) => ["dock_action_run", "dock_action_describe", "dock_operation_inspect"].includes(tool.name))
    .map(userActionTool),
  ...nodeApiTools.filter((tool) => nodeTools.includes(tool.name)).map(userNodeTool),
  ...deliveryApiTools.filter((tool) => tool.name === "dock_artifact_deliver"),
]
const jsonReply = (value: unknown) => ({ content: [{ type: "text", text: JSON.stringify(value) }] })
const success = (action_key: string, operation_id: string, output: object, phase = "verified", trace: object[] = []) => ({
  status: "SUCCEEDED",
  action_key,
  action_revision: "1",
  operation_id,
  phase,
  effect_possible: false,
  cleanup_complete: true,
  error: null,
  trace,
  output,
})
const saveBrowser = (action: (typeof actionCatalog.actions)[number], graph?: ReturnType<typeof gateGraph>) => {
  const calls: string[] = []
  const completed = new Map<string, ReturnType<typeof success>>()
  return {
    calls,
    async execute(code: string) {
      // The executor embeds the operation ID and phase in the browser request.
      const operation = /"operation_id":"([a-zA-Z0-9_.:-]+)"/.exec(code)?.[1]
      assert(operation, "The browser request must identify the Save operation")
      if (code.includes('"receipt_read":true')) {
        calls.push(`receipt:${operation}`)
        const receipt = completed.get(operation)
        return success(
          "operation.inspect",
          operation,
          receipt ? { state: "completed", receipt } : { state: "missing" },
          "observed",
        )
      }

      if (code.includes('"mode":"prepare"')) {
        calls.push(`prepare:${operation}`)
        return {
          ...success(action.action_key, operation, {}, "prepared"),
          action_revision: action.revision,
          status: "NOT_APPLIED",
          checkpoint: { workflow_ref: workflowRef, path: packagePath },
        }
      }

      assert(code.includes('"mode":"apply"'), "Expected the browser Save capability")
      calls.push(`apply:${operation}`)
      assert(!completed.has(operation), "Save may reach the browser only once")
      const signature = graph && {
        nodes: graph.nodes().map(({ id, label }) => `@${id}:${encodeURIComponent(label)}`).sort(),
        ports: [],
        links: graph.snapshot().links,
      }
      const trace = signature
        ? [
            {
              event: "reopened_package_observed",
              requested_path: packagePath,
              actual_path: packagePath,
              tab_caption: "Продажи.lgp",
              path_matches: true,
              graph_matches: true,
              graph: signature,
            },
            {
              event: "postcondition_verified",
              reopened: true,
              package_path: packagePath,
              tab_caption: "Продажи.lgp",
              graph: signature,
            },
          ]
        : []
      const outcome = {
        ...success(
          action.action_key,
          operation,
          {
            package_ref: { kind: "package", path: packagePath, active_identity: packagePath },
            reopened: !!graph,
            ...(!graph && { save_completed: true, workflow_preserved: true, persisted_content_verified: false }),
          },
          "verified",
          trace,
        ),
        action_revision: action.revision,
        effect_possible: true,
      }
      if (graph) {
        assert.equal(outcomeVerification(outcome, action).domain_effect.state, "verified")
        graph.reopenSaved()
      }
      completed.set(operation, outcome)
      if (operation === "gate-write" || operation === gateRestart.pending)
        throw Error("Browser transport disconnected after Save")
      return outcome
    },
  }
}

const admission = {
  artifact_id: "artifact-1",
  name: salesFile,
  bytes: Buffer.byteLength(salesCsv),
  sha256: createHash("sha256").update(salesCsv).digest("hex"),
  upload: { grant_id: uploadGrant, directory: "/gate/", overwrite: "reject", destination: uploadPath },
}

// Run the published user-v1 contracts over the actual calls. Only the Loginom
// workspace, file transfer and native node/action outcomes are simulated here.
export function gateRuntime(resources: string, graph?: ReturnType<typeof gateGraph>) {
  const workflows = createUserWorkflowBindings()
  const { nodeApplyHandlers } = createCandidateNodeSupport({ targetBuild, targetOrigin })
  const skill = createSkillLoader({ resources })
  assert("describeNodes" in skill && typeof skill.describeNodes === "function")
  const describeNodes = skill.describeNodes.bind(skill)
  let prepared = false
  let admitted = false
  let reads = 0
  let currentPath: string | null = null
  let lastSave: { path: string; confirmedAt: number } | null = null
  const saveAction = actions.get(graph ? "package.save_as" : "package.save_checkpoint")
  assert(saveAction)
  const browser = saveBrowser(saveAction, graph)
  const runtimeId = randomUUID()
  let sequence = 0
  const beginReceipt = () => ({ runtimeId, documentId: doc, startSequence: ++sequence })
  let resultSource: {
    parameters: Record<string, unknown>
    outcome: Awaited<ReturnType<ReturnType<typeof gateGraph>["apply"]>>
  } | undefined
  let verificationRun: {
    operationId: string
    executionId: string
    window: ReturnType<typeof beginReceipt> & { confirmedSequence: number }
  } | undefined
  const archiveIDs = new Map(graph?.nodes().map(({ id }) => [id, randomUUID()]))
  const saveRuntime = createActionRuntime({
    pinned: { actions, selectors, pins: {}, compatibility: catalogManifest.compatibility },
    execute: browser.execute,
    allowCandidate: true,
    targetOrigin,
    // @ts-expect-error The untyped executor infers its null callback default as the only return type.
    getStorageBinding: () =>
      createStorageBinding({
        sessionId: "gate-session",
        origin: targetOrigin,
        build: targetBuild,
        documentId: doc,
        account: "gate",
        directories: storage,
      }),
  })
  assert("run" in saveRuntime && typeof saveRuntime.run === "function")
  assert("inspect" in saveRuntime && typeof saveRuntime.inspect === "function")
  const { run, inspect } = saveRuntime
  const uploads: { operation_id: string; artifact: typeof admission; outcome: ReturnType<typeof success> }[] = []
  let graphConflictChecked = false
  const jobs = createNodeOperationRunner({
    validate: (request: Record<string, unknown>, { fresh }: { fresh: boolean }) =>
      validateNodeApplyRequest(request, nodeApplyHandlers, { fresh }).handler.revision,
    progress: () => null,
    admitResume: undefined,
    run: async (request: Record<string, unknown>) => {
      if (request.operation_id === "gate-import") {
        const proof = verifyTextImportSource(request.parameters, uploads, undefined, undefined)
        assert.partialDeepStrictEqual(proof, { verified: true, source: { destination: uploadPath } })
      }
      if (request.mode === NODE_READ_MODE) {
        assert(graph && typeof request.operation_id === "string")
        assert.partialDeepStrictEqual(request, {
          target: { ref: nodeRef("result") },
          finish: "execute",
          read: { ports: [0] },
        })
        const sampleRows = (request.read as { sample_rows: number }).sample_rows
        const start = beginReceipt()
        const outcome = graph.readReopenedResult(request.operation_id, sampleRows)
        verificationRun = {
          operationId: request.operation_id,
          executionId: outcome.output.execution.execution_id,
          window: { ...start, confirmedSequence: ++sequence },
        }
        return outcome
      }
      if (graph) {
        if (request.operation_id === "gate-result-relinked") assert(graphConflictChecked)
        const outcome = await graph.apply(request)
        if (request.operation_id === "gate-result-relinked") resultSource = { parameters: request, outcome }
        return outcome
      }
      assert.equal(request.operation_id, "gate-repeat")
      return output(request.operation_id, "filter", 8)
    },
  })
  const nodeRuntime = {
    tools: [...nodeApiTools, ...deliveryApiTools],
    startNodeApply: jobs.start,
    startNodeRead(args: Record<string, unknown>) {
      assert(graph && lastSave && resultSource && args.source_operation_id === resultSource.outcome.operation_id)
      const { request } = planNodeRead(args, resultSource)
      return jobs.start(request)
    },
    waitNodeApply: jobs.wait,
    async deliverArtifact(args: Record<string, unknown>) {
      assert(
        admitted && args.artifact_id === admission.artifact_id && args.upload_grant_id === admission.upload.grant_id,
        "Delivery requires the upload grant issued for the admitted file",
      )
      requireStorageDestination(uploadPath, storage, "inputs")
      const proof = { destination: uploadPath, bytes: admission.bytes, sha256: admission.sha256 }
      uploads.push({
        operation_id: uploadOperation,
        artifact: admission,
        outcome: {
          ...success("artifact.upload", uploadOperation, {
            artifact_id: admission.artifact_id,
            ...proof,
            server_copy_verification: {
              ...proof,
              status: "SUCCEEDED",
              bytes_verified: true,
              upload_completion_verified: true,
              verification_id: "gate-delivery:verify",
            },
          }),
          effect_possible: true,
        },
      })
      return {
        operation_id: args.operation_id,
        state: "settled",
        status: "ready",
        upload_operation_id: uploadOperation,
        outcome: {
          status: "SUCCEEDED",
          cleanup_complete: true,
          upload_completion_verified: true,
          upload_operation_id: uploadOperation,
          artifact_id: admission.artifact_id,
          ...proof,
        },
      }
    },
  }
  return {
    catalog: (includeRead?: boolean) => (graph || includeRead ? fixtureTools : fixtureTools.filter(({ name }) => name !== "dock_node_read")),
    saveBrowserCalls: browser.calls,
    reachable: () => reads <= 1,
    async checkInterruptedSave(operationId = "gate-write") {
      const receipt = await inspect({ operationId })
      assert.equal(receipt.output.state, "resolved")
      assert.equal(receipt.output.effect_state, "verified")
      return { operationId, status: "applied" }
    },
    checkGraphConflict() {
      const { outcome } = jobs.status("gate-result-conflict")
      assert.equal(outcome?.status, "NOT_APPLIED")
      assert.equal(outcome.effect_possible, false)
      assert.equal(outcome.cleanup_complete, true)
      graphConflictChecked = true
      return {
        operationId: "gate-result-conflict",
        status: "not_applied",
        step: { outcome: "not_applied", reason: "graph_conflict", retryAvailable: true, persistence: "step_unsaved", save: null },
      }
    },
    packageState: () => ({
      open: prepared,
      path: currentPath,
      modified: prepared && currentPath === null,
      modifiedDetectedAt: null,
      lastSave,
      staleForSeconds: null,
    }),
    admit(files: { name: string; data?: string }[]) {
      assert.deepEqual(files, [{ name: salesFile, data: Buffer.from(salesCsv).toString("base64") }])
      admitted = true
      return [admission]
    },
    async call(name: string, args: Record<string, unknown>) {
      const tool = fixtureTools.find((tool) => tool.name === name)
      assert(tool, `Unavailable user-v1 tool: ${name}`)
      const schema =
        name === "dock_action_run"
          ? { ...tool.inputSchema, properties: { ...tool.inputSchema.properties, parameters: saveAction.input_schema } }
          : tool.inputSchema
      validateActionParameters(schema, args)
      if (name === "dock_prepare") {
        assert(!prepared)
        const draft = args.intent === "new_draft"
        assert(
          draft ? args.package_path === undefined : args.intent === "open_package" && args.package_path === packagePath,
        )
        const workspace = parseWorkspacePreparation(
          jsonReply({
            status: "READY",
            authenticated: true,
            target_verified: true,
            target: { loginom_build: targetBuild, origin: targetOrigin },
            loginom_account: "gate",
            document_id: doc,
            workflow_ref: workflowRef,
            created_draft: draft,
            package_ref: { path: draft ? null : packagePath, persisted: !draft, read_only: false },
          }),
          undefined,
        )
        workflows.remember(workspace)
        currentPath = draft ? null : packagePath
        prepared = true
        return jsonReply({
          prepared,
          result_version: "user-v1",
          workspace,
          input_artifacts: [],
          knowledge: { available_actions: [saveAction.action_key] },
        })
      }
      assert(prepared)
      if (name === "dock_action_describe") {
        assert(Array.isArray(args.node_types) && Array.isArray(args.modes))
        const cards = describeNodeTypes(args.node_types, {}, actions, nodeApplyHandlers, targetBuild)
        const delivered = userActionInventory({ node_types: await describeNodes(cards, args.modes) })
        workflows.rememberDescriptions(delivered, args.modes)
        return jsonReply(delivered)
      }
      if (nodeTools.includes(name) || name === "dock_artifact_deliver") {
        if (name === "dock_node_apply") {
          args = workflows.expandNode(args)
          const refusal = workflows.checkNodeDescription(args)
          if (refusal) return jsonReply(refusal)
        }
        if (name === "dock_node_read") args = workflows.expandNodeRead(args)
        const result = await dispatchNodeApi(nodeRuntime, name, args)
        if (name === "dock_artifact_deliver") workflows.rememberDelivery(result, args)
        const options = { userProfile: true, tool: name }
        const reply = nodeResultReply(result, options)
        if (name === "dock_node_read" || verificationRun?.operationId === result.operation_id) {
          const finished = verificationRun?.operationId === result.operation_id ? verificationRun : undefined
          const receipt = loginomFeedMetadata(reply, {
            tool: name,
            inputReceipt: undefined,
            facts: {
              verificationRequest: jobs.verificationRequest(result.operation_id),
              node: { ref: nodeRef("result"), label: "Результат", type: "transform.sorting" },
              kind: "read",
              launchedExecutionId: finished?.executionId,
              executionWindow: finished?.window,
            },
          })
          return withLoginomMetadata(reply, { receipt })
        }
        if (result.operation_id !== "gate-result-conflict" && result.operation_id !== "gate-result-relinked") return reply
        const receipt = { operationId: result.operation_id, state: result.state, status: result.outcome?.status }
        if (result.outcome?.error?.code !== "NODE_GRAPH_CONFLICT") return withLoginomMetadata(reply, { receipt })
        assert(graph)
        const { importLabel } = graph.snapshot()
        return {
          ...reply,
          _meta: {
            loginom: { v: 1, ...receipt },
            loginomFields: {
              operationId: result.operation_id,
              state: "settled",
              step: {
                outcome: "check_required",
                reason: "graph_conflict",
                retryAvailable: false,
                persistence: "step_unsaved",
                save: null,
              },
              manualEdits: {
                edits: [{ kind: "node_renamed", guid: "import", from: "Импорт", to: importLabel }],
                omitted: 0,
              },
            },
          },
        }
      }
      let receipt
      const saveStart = name === "dock_action_run" && graph ? beginReceipt() : undefined
      if (name === "dock_workspace_observe") {
        reads++
        receipt = success(
          "workspace.observe",
          `gate-read-${reads}`,
          {
            authenticated: true,
            origin: targetOrigin,
            loginom_build: targetBuild,
            workflow_ref: workflowRef,
            package_identity: { path: packagePath, name: "Продажи.lgp" },
            graph_identity: { status: "observed", document_id: doc },
            nodes: graph?.nodes().map(({ id, label }) => ({ node_id: id, label_text: label })) ?? [
              {
                node_id: "filter",
                node_ref: { kind: "node", node_label: "Фильтр", workflow_ref: workflowRef },
                label_text: "Фильтр",
                type: "transform.filter_data",
                ports: [],
              },
            ],
            links: [],
          },
          "observed",
        )
        if (reads > 1)
          receipt = {
            ...success("workspace.observe", receipt.operation_id, {}, "failed"),
            status: "FAILED",
            error: { code: "LOGINOM_UNAVAILABLE", message: "Loginom недоступен." },
          }
      } else if (name === "dock_action_run") {
        assert(typeof args.operation_id === "string" && args.action_key === saveAction.action_key)
        receipt = await run(args.action_key, args.parameters, { operationId: args.operation_id })
        if (receipt.status === "SUCCEEDED") {
          currentPath = packagePath
          lastSave = { path: packagePath, confirmedAt: Date.now() }
        }
      } else {
        assert(name === "dock_operation_inspect" && typeof args.operation_id === "string")
        receipt = await inspect({ operationId: args.operation_id })
      }
      const reply = jsonReply(compactActionResult(assertActionOutcome(receipt)))
      if (graph && saveStart && lastSave && receipt.status === "SUCCEEDED") {
        const confirmedSequence = ++sequence
        const nodes = graph.nodes().map(({ id, label }) => {
          const guid = archiveIDs.get(id)
          assert(guid)
          return { id: guid, label }
        })
        const { bytes, workflowPath } = await savedGatePackage(nodes)
        const savedFile = await readSavedPackageFacts({
          file: { fileExists: true, bytes, mtime: new Date(lastSave.confirmedAt).toISOString() },
          before: { nodes, workflowPath },
        })
        const verification = {
          knownSecrets: [],
          verificationRequest: { ...saveStart, kind: "save", original: true },
          receiptWindow: { ...saveStart, confirmedSequence },
          savedFile,
        }
        const loginom = loginomSaveMetadata(receipt, verification)
        return { ...reply, _meta: { loginom } }
      }
      return {
        ...reply,
        _meta: {
          loginom: {
            v: 1,
            operationId: receipt.operation_id,
            state: "settled",
            status: receipt.status,
            ...(name === "dock_workspace_observe" && { kind: "read" }),
            ...(name === "dock_action_run" && { kind: "save" }),
            ...(name === "dock_action_run" && receipt.status === "SUCCEEDED" && {
              evidence: [{ kind: "saved", path: packagePath }],
            }),
          },
        },
      }
    },
  }
}

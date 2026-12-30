import { RuntimeStartupError } from "../../loginom-host/src/supervisor"
import { expect, test } from "bun:test"
import { Schema } from "effect"
import {
  LOGINOM_METADATA_FIELD_MAX_BYTES,
  withLoginomMetadata,
} from "../../loginom-runtime/client/lib/loginom-feed-metadata.mjs"
import { loginomSaveMetadata, withSavedPackageGraph } from "../../loginom-runtime/client/lib/user-results.mjs"
import { dockHostFailure, dockToolResult, prepareOperationId } from "../src/dock"
import { decodeLoginomMetadata, LoginomMetadata, type LoginomMetadataFields } from "../src/loginom-metadata"
import { attemptsIn } from "../src/step-attempts"

const receipt = { operation_id: "operation", state: "settled", status: "SUCCEEDED" }
const node = { guid: "node-guid", label: "Фильтр", type: "transform.filter_data" }
const feed = { v: 1, operationId: "operation", state: "settled", status: "SUCCEEDED", node } as const
const exportFile = {
  artifactId: "file",
  verificationId: "operation:export-download",
  destination: "/exports/отчёт.csv",
  name: "отчёт.csv",
  bytes: 42,
  sha256: "a".repeat(64),
  node: { documentId: "document", workflowId: "workflow", nodeId: node.guid },
}
const reply = (value: typeof receipt, loginom?: unknown) => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  structuredContent: value,
  _meta: { loginom },
})

test("Dock combines runtime Save evidence with Host busy and package access without replacing the receipt", async () => {
  const path = "/account/saved.lgp"
  const savedFileRead = { kind: "savedFileRead", nodeCount: 2, scope: "package", workflowGuidMatch: true,
    file: { mtime: "2026-11-27T15:00:00.000Z", size: 1024, hash: "b".repeat(64) } }
  const busy = { version: 1, operationId: "operation", windowId: "09a4db75-00cf-4ee0-912d-c252afbaba0f", active: false }
  const savedPackageGraph = {
    status: "compared",
    save_operation_id: "operation",
    package_path: path,
    changes: [{
      kind: "node_renamed",
      node_id: "node-guid",
      before: "Слияние",
      saved: "Левое",
      observed_before_save: "Слияние",
      repair: { label: "Попросить исправить", prompt: "Проверить узел node-guid" },
    }, { kind: "node_added", node_id: "new-guid" }],
    saved_labels: [{ node_id: "node-guid", label: "Левое" }],
    unchecked_sorting: [],
  }
  const packageAccess = { kind: "writable", packagePath: path }
  const options = { knownSecrets: [], savedFile: { fileExists: true, evidence: savedFileRead } }
  const outcome = {
    operation_id: "operation", action_key: "package.save_checkpoint", status: "SUCCEEDED",
    output: { package_ref: { path, active_identity: path } },
  }
  const withGraph = withSavedPackageGraph(
    { ...reply(receipt), _meta: { loginomFields: { busy, packageAccess } } },
    outcome, savedPackageGraph, (text: string) => text,
  )
  const input = withLoginomMetadata(withGraph, { receipt: loginomSaveMetadata(outcome, options) })
  const result = await dockToolResult(input, 1, { host: input._meta.loginomFields, toolCallId: "different-call" })
  expect(result.metadata?.loginom).toMatchObject({
    v: 1, operationId: "operation", state: "settled", status: "SUCCEEDED", kind: "save", busy, packageAccess,
    evidence: [{ kind: "saved", path }, { kind: "savedFilePresence", fileExists: true }, savedFileRead],
    savedPackageGraph: {
      scope: "activeWorkflow", savedLabels: [{ nodeId: "node-guid", label: "Левое" }],
      changes: expect.arrayContaining([{ kind: "node_added", nodeId: "new-guid" }]),
    },
  })
  expect(result.content).toEqual(input.content[0].text)
})

test.each([false, null])("Dock retains a saved file presence result of %s alongside the successful Save", async (fileExists) => {
  const path = "/account/saved.lgp"
  const host = { agentCopy: { originalPath: "/account/source.lgp", path, revision: "a".repeat(64) } }
  const options = {
    knownSecrets: [],
    savedFile: { fileExists },
  }
  const save = loginomSaveMetadata({
    operation_id: "operation", action_key: "package.save_checkpoint", status: "SUCCEEDED",
    output: { package_ref: { path, active_identity: path } },
  }, options)
  const input = withLoginomMetadata({ ...reply(receipt), _meta: { loginomFields: host } }, { receipt: save })
  const result = await dockToolResult(input, 1, { host: input._meta.loginomFields, toolCallId: "inspect-call" })
  expect(result.metadata?.loginom).toMatchObject({
    status: "SUCCEEDED", operationId: "operation", agentCopy: host.agentCopy,
    evidence: [{ kind: "saved", path }, { kind: "savedFilePresence", fileExists }],
  })
})

test.each([
  { kind: "configure" },
  {
    kind: "execute",
    executionId: "exec",
    ports: [
      {
        index: 0,
        guid: "port-guid",
        rowCount: 1,
        columnCount: 1,
        preview: {
          schema: [{ index: 0, name: "Amount", type: "integer" }],
          sample: [[{ type: "integer", is_null: false, value: 0 }]],
          sampleComplete: true,
        },
        details: { delivered: { kind: "preview" } },
      },
    ],
  },
  { kind: "export", files: [{ artifactId: "file", name: "report.csv", bytes: 42 }] },
])("Dock forwards the $kind feed without altering the model reply", async (details) => {
  const loginom = { ...feed, ...details }
  const host = details.kind === "execute"
    ? { outputConfiguration: { kind: "confirmed", readback: { kind: "row_filter", conditions: [] } } }
    : undefined
  const result = await dockToolResult(reply(receipt, loginom), 4, { toolCallId: "call_node", host })
  expect(result).toEqual({ content: JSON.stringify(receipt), metadata: { generation: 4, loginom: { ...loginom, ...host } } })
})

test("Dock keeps the native error and the original model error text", async () => {
  const failure = { ...receipt, status: "FAILED" }
  const loginom = {
    ...feed,
    status: "FAILED",
    error: {
      code: "NODE_EXECUTION_FAILED",
      message: "Ошибка Loginom",
      source: "loginom",
      attribution: "verified_node",
      node: { document_id: "pkg", workflow_id: "module", node_id: "fc94c88b-6b37-451b-9d57-a9378122d8a3" },
    },
  }
  await expect(dockToolResult(reply(failure, loginom), 4)).rejects.toMatchObject({
    message: JSON.stringify(failure),
    metadata: { generation: 4, loginom, isError: true },
  })
})

test("Dock keeps the blocked operation and its observed manual edit in a failed tool receipt", async () => {
  const fields = {
    operationId: "original-operation",
    state: "settled",
    step: {
      outcome: "check_required",
      reason: "graph_conflict",
      retryAvailable: false,
      manualEditObserved: true,
      persistence: "unknown",
      save: null,
    },
  } as const
  const result = {
    content: [{ type: "text", text: "The original step is blocked." }],
    isError: true,
    _meta: { loginomFields: fields },
  }

  await expect(dockToolResult(result, 4, { toolCallId: "different-call" })).rejects.toMatchObject({
    metadata: { generation: 4, isError: true, loginom: { v: 1, ...fields } },
  })
})

test("Dock attaches a safe host code when the host refuses a call before producing a receipt", () => {
  const error = dockHostFailure(new Error("LOGINOM_CALL_BUSY"), 4)

  expect(error.message).toStartWith("LOGINOM_CALL_BUSY: ")
  expect(error.metadata).toEqual({
    generation: 4,
    isError: true,
    loginomHostError: "LOGINOM_CALL_BUSY",
  })
})

// A bare code is a dead end: the model neither knows what happened nor what to do, and gives up.
test.each([
  ["LOGINOM_SCOPE_DENIED", /окно Loginom не открыто/i, /loginom_dock_prepare/],
  ["LOGINOM_CALL_BUSY", /другое действие/, /повторите/],
  ["LOGINOM_HOST_NOT_READY", /ещё запускается/, /loginom_connection_required/],
  ["LOGINOM_CONFIG_REQUIRED", /не настроено/, /loginom_connection_required/],
  ["LOGINOM_RECOVERY_REQUIRED", /незавершённая операция/, /loginom_connection_required/],
  ["LOGINOM_CONNECTION_NOT_READY", /ещё не готово/, /повторите его один раз/i],
  ["LOGINOM_GENERATION_UNAVAILABLE", /подключение к Loginom изменилось/i, /loginom_dock_prepare/],
  ["LOGINOM_RUNTIME_TIMEOUT", /не ответил вовремя/, /чтение повторите один раз/i],
  ["LOGINOM_RUNTIME_UNAVAILABLE", /закрывалось несколько раз/, /скажите человеку/i],
  ["LOGINOM_RUNTIME_START_FAILED", /не удалось запустить/i, /повторите вызов один раз/i],
  ["LOGINOM_RUNTIME_CLEANUP_FAILED", /не закрылось до конца/, /повторите вызов один раз/i],
  ["LOGINOM_BROWSER_START_FAILED", /браузер/, /повторите вызов один раз/i],
  ["LOGINOM_HANDSHAKE_INVALID", /ответил неверно/, /перезапустить приложение/],
  ["LOGINOM_LOGIN_REJECTED", /не принял логин или пароль/, /попросите человека/i],
  ["LOGINOM_ACCOUNT_MISMATCH", /другим пользователем/, /попросите человека/i],
  ["LOGINOM_SESSION_LIMIT", /заняты все сессии/, /попросите человека/i],
  ["LOGINOM_LOGIN_UNAVAILABLE", /сервер Loginom не ответил/i, /повторите вызов один раз/i],
  ["LOGINOM_LOGOUT_UNCONFIRMED", /не подтвердил выход/, /повторите вызов один раз/i],
  ["LOGINOM_STORE_READ_FAILED", /не смогло прочитать/, /попросите человека/i],
  ["LOGINOM_KNOWLEDGE_UNAVAILABLE", /справка Loginom не загрузилась/i, /повторите вызов один раз/i],
  ["LOGINOM_KNOWLEDGE_FAILED", /справка Loginom не ответила/i, /loginom_dock_action_describe/],
  ["LOGINOM_KNOWLEDGE_CLOSED", /справка Loginom закрылась/i, /loginom_dock_action_describe/],
  ["LOGINOM_WRITE_NOT_DISPATCHED", /не получил это действие/, /loginom_dock_prepare/],
  ["LOGINOM_REPLY_INVALID", /не удалось разобрать/, /чтение повторите один раз/i],
  ["LOGINOM_INPUT_INVALID", /параметры вызова не подошли/i, /исправленный запрос/],
  ["LOGINOM_INPUT_IDENTITY_CONFLICT", /другой набор файлов/, /loginom_file_admit/],
  // Loginom says "no such file" about a package in a folder this account may not see, too.
  ["LOGINOM_PACKAGE_NOT_FOUND", /пакета нет.*нет доступа/, /спросите/],
  ["LOGINOM_PACKAGE_ACCESS_DENIED", /нет доступа к этому пакету/, /попросите человека/i],
  // The application has already waited for its turn, so the model is not told to call again.
  ["LOGINOM_PACKAGE_FOLDER_BUSY", /читал другой разговор или само приложение.*само ждало очереди/, /повторять вызов незачем.*полный путь/],
  ["LOGINOM_PACKAGE_INSPECT_FAILED", /не смог открыть или прочитать пакет/, /повторите проверку один раз/i],
  ["LOGINOM_PACKAGE_INSPECT_TIMEOUT", /не успел/, /повторите проверку один раз/i],
  ["LOGINOM_CALL_UNCERTAIN", /могло выполниться/, /не повторяйте его/i],
  ["private failure at https://loginom.example", /мог выполниться/, /посмотрите текущую схему/i],
])("a scenario call that ends with %s tells the model the cause and the next action", (cause, reason, action) => {
  const error = dockHostFailure(new Error(cause), 4)
  const code = cause.startsWith("LOGINOM_") ? cause : "LOGINOM_HOST_REQUEST_FAILED"

  expect(error.message).toStartWith(code + ": {")
  const text = JSON.parse(error.message.slice(code.length + 2)).reason
  expect(text).toMatch(reason)
  expect(text).toMatch(action)
  expect(error.message).not.toContain("loginom.example")
  expect(error.metadata).toMatchObject({ loginomHostError: code })
})

// The window never opened, so nothing can have been executed in it.
test.each(["LOGINOM_RESOURCE_HASH_MISMATCH", "LOGINOM_RESOURCES_INVALID", "LOGINOM_RESOURCE_CACHE_WRITE_FAILED", "LOGINOM_NODE_PATH_MISMATCH", "LOGINOM_START_INVALID"])(
  "%s is a connection that did not start",
  (code) => {
    expect(dockHostFailure(new Error(code), 4).metadata).toMatchObject({ loginomHostError: "LOGINOM_RUNTIME_START_FAILED" })
  },
)

test("a window whose files are missing or damaged did not start either", () => {
  const missing = new RuntimeStartupError(new Error("LOGINOM_RUNTIME_FAILED"), true)
  const damaged = Object.assign(new SyntaxError("Resource manifest contains invalid JSON"), { code: "LOGINOM_RESOURCES_INVALID" })
  for (const error of [missing, damaged])
    expect(dockHostFailure(error, 4).message).toMatch(/^LOGINOM_RUNTIME_START_FAILED: .*переустановить приложение/)
  // The same code of a call that did run stays uncertain.
  expect(dockHostFailure(new Error("LOGINOM_RUNTIME_FAILED"), 4).message).toStartWith("LOGINOM_HOST_REQUEST_FAILED")
})

// After these the call may have changed the package, so the text never sends the model to repeat it unseen.
test.each(["LOGINOM_CALL_UNCERTAIN", "LOGINOM_HOST_REQUEST_FAILED", "LOGINOM_RUNTIME_TIMEOUT", "LOGINOM_REPLY_INVALID"])(
  "%s has the model look at the workflow before anything but a read",
  (code) => {
    expect(dockHostFailure(new Error(code), 4).message).toMatch(/сначала посмотрите текущую схему/i)
  },
)

test("an uncertain write keeps its own advice, whatever its bare code says", () => {
  const error = dockHostFailure({
    error: "LOGINOM_CALL_UNCERTAIN",
    details: { checkWriteOutcome: true, operationId: "save" },
  }, 4)

  expect(error.message).toContain("Не повторяйте запись")
})

test("Dock publishes a hashed fallback call ID in Host error metadata", () => {
  const error = dockHostFailure(new Error("LOGINOM_CALL_BUSY"), 4, {
    toolCallId: "tool call/1",
    host: { verificationStale: true },
  })

  expect(error.metadata).toEqual({
    generation: 4,
    isError: true,
    loginomHostError: "LOGINOM_CALL_BUSY",
    loginom: {
      v: 1,
      operationId: "call:35f3ae14f27f080b204bd6baeca9294db8234ed5777061cc9042ed352faaee40",
      state: "settled",
      verificationStale: true,
    },
  })
})

test("Dock keeps the Host's correlation reference with either form of uncertain write reply", async () => {
  const operationRef = "a".repeat(64)
  const error = dockHostFailure({
    error: "LOGINOM_CALL_UNCERTAIN",
    details: { checkWriteOutcome: true, operationId: "copy", operationRef },
  }, 4)
  expect(error.metadata).toMatchObject({
    loginomOperationRef: operationRef, loginom: { operationId: "copy", step: { outcome: "check_required" } },
  })

  await expect(dockToolResult({
    isError: true, content: [{ type: "text", text: "state_check_required" }], _meta: { loginomOperationRef: operationRef },
  }, 4, { toolCallId: "call", copyOperationId: "copy" })).rejects.toMatchObject({
    metadata: {
      loginomOperationRef: operationRef, loginom: { operationId: "copy", step: { outcome: "check_required" } },
    },
  })
})

// The step card of a copy that another conversation's unknown write blocked lets the user clear that write (decision 7).
test("a copy refused for another conversation's write keeps a step card under the call's own operation", () => {
  const refused = { error: "LOGINOM_CALL_UNCERTAIN", details: { checkWriteOutcome: true } }
  expect(dockHostFailure(refused, 4, undefined, "copy").metadata).toMatchObject({
    loginom: { operationId: "copy", step: { outcome: "check_required", reason: "unknown_write" } },
  })
  expect(dockHostFailure(refused, 4).metadata).toMatchObject({ loginomHostError: "LOGINOM_CALL_UNCERTAIN" })
  expect(dockHostFailure(refused, 4).metadata).not.toHaveProperty("loginom")
})

// D41 (function 7): a node write that another conversation's unknown write blocked carries its own operation as a
// blocked step, so the card checks it by call and offers to clear the blocking write.
test("a lost reply tells the model to look and go on, and stays an unconfirmed step for the person", () => {
  const lost = { error: "LOGINOM_CALL_UNCERTAIN", details: { checkWriteOutcome: true, lookAgain: true, operationId: "baseline-result-01" } }
  const failure = dockHostFailure(lost, 4)
  expect(failure.metadata).toMatchObject({ loginom: { operationId: "baseline-result-01", step: { reason: "unknown_write" } } })
  expect(failure.message).toContain("dock_prepare")
  expect(failure.message).not.toContain("Не повторяйте запись")
})

test("Dock passes the accepted write reference to the conflict card without adding it to tool text", () => {
  const writeID = "7e0cba6c-6ae5-4db4-b482-c9d42a0160f7"
  const fileConflict = { writeID, contents: "save" }
  const code = "LOGINOM_ACCEPTED_FILE_CHANGED"
  const error = dockHostFailure({ error: code, details: { fileConflict: { ...fileConflict, path: "/fixture/package.lgp" } } }, 4)

  expect(error.metadata).toEqual({ generation: 4, isError: true, loginomHostError: code, loginomFileConflict: fileConflict })
  expect(error.message).not.toContain(writeID)
  expect(dockHostFailure({ error: code, details: { fileConflict: { ...fileConflict, writeID: "invalid" } } }, 4)
    .metadata).not.toHaveProperty("loginomFileConflict")
})

test("v1 drops invalid or oversized native error fields without discarding the receipt", () => {
  const failure = { ...feed, status: "FAILED" } as const
  const error = {
    code: "NODE_EXECUTION_FAILED",
    message: "Ошибка Loginom",
    source: "loginom",
    attribution: "verified_node",
    node: { document_id: "pkg", workflow_id: "module", node_id: "fc94c88b-6b37-451b-9d57-a9378122d8a3" },
  }
  const expected = { ...failure, dropped: ["error"] } as const
  expect(decodeLoginomMetadata({ ...failure, error: { ...error, message: "Ж".repeat(2200) } })).toEqual(expected)
  expect(
    decodeLoginomMetadata(failure, { toolCallId: "call", host: { error: { ...error, message: "Ж".repeat(2200) } } }),
  ).toEqual(expected)
  expect(decodeLoginomMetadata({ ...failure, error: { ...error, attribution: "after_launch" } })).toEqual(expected)
  expect(
    decodeLoginomMetadata({ ...failure, error: { ...error, node: { ...error.node, document_id: "x".repeat(129) } } }),
  ).toEqual(expected)
  expect(decodeLoginomMetadata(feed, { toolCallId: "call", host: { error } })).toEqual({ ...feed, dropped: ["error"] })
})

test("Dock retains all scenario 10 fields written by independent feed producers", async () => {
  const busy = { version: 1, windowId: "32ef40ff-08d2-476a-ad73-1ef3feb17ce8", operationId: "operation", active: false }
  const step = {
    outcome: "completed",
    retryAvailable: false,
    persistence: "saved_through",
    save: { operationId: "save", path: "/package.lgp", throughStep: { operationId: "operation", label: "Фильтр" } },
  }
  const edits = [
    { kind: "node_added", node: { ...node, position: { x: 0, y: 0 } } },
    { kind: "node_removed", node: { ...node, position: { x: 3, y: 8 } } },
    { kind: "node_renamed", guid: node.guid, from: node.label, to: "Новый фильтр" },
    { kind: "node_moved", guid: node.guid, label: node.label, from: { x: 0, y: 0 }, to: { x: 1, y: 2 } },
    {
      kind: "link_removed",
      link: { source: "source", output: "out", target: node.guid, input: "in" },
      sourceLabel: "Источник",
      targetLabel: node.label,
    },
  ]
  const manualEdits = { edits, omitted: 2 }
  const savedPackageGraph = {
    saveOperationId: "save",
    packagePath: "/package.lgp",
    status: "compared",
    scope: "activeWorkflow",
    savedLabels: [{ nodeId: node.guid, label: "Новый фильтр" }],
    changes: [
      { kind: "node_missing", nodeId: "missing", before: "Источник" },
      {
        kind: "node_renamed",
        nodeId: node.guid,
        before: node.label,
        saved: "Новый фильтр",
        observedBeforeSave: node.label,
        repair: { label: "Исправить", prompt: "Восстановите имя узла" },
      },
      { kind: "sorting_field_order", nodeId: "sort", label: "Сортировка", before: ["b", "a"], saved: ["a", "b"] },
      { kind: "link_added", endpoints: ["source", "out", node.guid, "in"] },
    ],
    uncheckedSorting: ["another-sort"],
    renameAttribution: "observed_during_save",
  }
  const runtimeEvidence = [
    { kind: "tableRead", port: 0, portGuid: "port-guid", rowsRead: 2, rowCount: 5, executionId: "exec" },
    { kind: "executed", executionId: "exec", scope: "activeWorkflow" },
    { kind: "saved", path: "/package.lgp" },
    { kind: "reopenedGraphRead", nodeCount: 2, scope: "activeWorkflow" },
  ]
  const receiptWindow = {
    runtimeId: "e27791d5-b776-4f78-8fea-a93aefc13028",
    documentId: "document",
    startSequence: 8,
    confirmedSequence: 9,
  }
  const upload = { operationId: "delivery:upload", name: "sales#2025.csv", folder: "/user", destination: "/user/sales_2025.csv" }
  const host = {
    upload,
    evidence: [
      {
        kind: "savedFileRead",
        nodeCount: 2,
        scope: "package",
        workflowGuidMatch: true,
        file: { mtime: "2026-11-27T15:00:00.000Z", size: 1024, hash: "b".repeat(64) },
      },
    ],
    packageAccess: { packagePath: "/package.lgp", kind: "read_only", lockMarker: "present", ownWindowsChecked: false },
    packageVariables: {
      source: "saved",
      definitionsCoverage: "complete",
      defaultsCoverage: "unavailable",
      usagesCoverage: "partial",
      definitions: [{ name: "Region", type: "String" }],
      defaults: null,
      usages: [],
    },
  } as const
  const agentCopy = { originalPath: "/original.lgp", path: "/package.lgp" }
  const verificationRequest = { kind: "node", execute: true, tableRead: false } as const
  const updates = [
    { step },
    { manualEdits, verificationStale: true },
    { savedPackageGraph },
    { kind: "save", evidence: runtimeEvidence, receiptWindow, verificationRequest },
  ]
  const initial = { ...reply(receipt, feed), _meta: { loginom: feed, loginomFields: host } }
  const result = updates.reduce((current, update) => withLoginomMetadata(current, update), initial)
  const loginom = {
    ...feed,
    busy,
    step,
    manualEdits,
    verificationStale: true,
    savedPackageGraph,
    ...host,
    kind: "save",
    evidence: [...runtimeEvidence, ...host.evidence],
    receiptWindow,
    verificationRequest,
    agentCopy,
    export: exportFile,
  }
  const combined = await dockToolResult(result, 4, {
    toolCallId: "call_other",
    host: { ...host, busy },
    agent: { agentCopy, export: exportFile },
  })
  expect(combined).toEqual({
    content: JSON.stringify(receipt),
    metadata: { generation: 4, loginom },
  })
  expect(Buffer.byteLength(JSON.stringify(combined.metadata?.loginom))).toBeLessThanOrEqual(16 * 1024)
})

test("Dock keeps the export under its own UTF-8 budget and marks a shortened destination", async () => {
  const destination = `/exports/${"📁".repeat(979)}/${exportFile.name}`
  const result = await dockToolResult(reply(receipt, feed), 4, {
    toolCallId: "call_export",
    agent: { export: { ...exportFile, destination } },
  })
  const loginom = Schema.decodeUnknownSync(LoginomMetadata)(result.metadata?.loginom)
  expect(loginom.export).toMatchObject({
    ...exportFile,
    destination: expect.stringMatching(/^\/exports\/📁+…📁+\/отчёт\.csv$/u),
  })
  expect(loginom.omitted?.["export.destination"]).toBeGreaterThan(0)
  expect(Buffer.byteLength(JSON.stringify(loginom.export))).toBeLessThanOrEqual(LOGINOM_METADATA_FIELD_MAX_BYTES.export)
})

test("Dock uses the hashed tool call ID for package metadata without a runtime receipt", async () => {
  const agent = { agentCopy: { originalPath: "/original.lgp", path: "/copy.lgp" } } satisfies LoginomMetadataFields
  const host = {
    packageAccess: { kind: "writable", packagePath: "/copy.lgp" },
    package_schema: { source: "window", generation: 4, document_id: "doc", workflow_id: "workflow" },
  }
  const result = await dockToolResult(
    { content: [{ type: "text", text: "prepared" }], _meta: { loginomFields: host } },
    4,
    { toolCallId: "provider/call prepare", agent },
  )
  expect(result).toEqual({
    content: "prepared",
    metadata: {
      generation: 4,
      loginom: {
        v: 1,
        operationId: "call:99270d86cb77a6dae6d89d4a48a080b4c9a202bfd3233cffca408c1c04b373f8",
        state: "settled",
        ...host,
        ...agent,
      },
    },
  })
})

test("Dock discards invalid fields individually and lists their names", async () => {
  const busy = { version: 1, windowId: "32ef40ff-08d2-476a-ad73-1ef3feb17ce8", operationId: "operation", active: true }
  const ports = [
    {
      index: 0,
      guid: "port",
      rowCount: 1,
      columnCount: 1,
      preview: {
        schema: [{ index: 0, name: "Amount", type: "integer" }],
        sample: [[{ type: "integer", value: 42 }]],
        sampleComplete: true,
      },
    },
  ]
  const oversizedGraph = { status: "unavailable", saveOperationId: "save", packagePath: "Ж".repeat(4096) }
  const loginom = {
    ...feed,
    busy,
    ports,
    verificationStale: null,
    step: { outcome: "done" },
    savedPackageGraph: oversizedGraph,
  }
  expect(Buffer.byteLength(JSON.stringify(loginom))).toBeLessThan(16 * 1024)
  expect(await dockToolResult(reply(receipt, loginom), 4)).toEqual({
    content: JSON.stringify(receipt),
    metadata: {
      generation: 4,
      loginom: { ...feed, busy, ports, dropped: ["step", "verificationStale", "savedPackageGraph"] },
    },
  })
  expect(await dockToolResult(reply(receipt, { ...feed, ports: [{ rowCount: -1 }] }), 4)).toEqual({
    content: JSON.stringify(receipt),
    metadata: { generation: 4, loginom: { ...feed, dropped: ["ports"] } },
  })
})

test("Dock keeps tool text on missing or unsupported feed identities", async () => {
  for (const loginom of [undefined, { ...feed, v: 2 }]) {
    expect(await dockToolResult(reply(receipt, loginom), 4)).toEqual({
      content: JSON.stringify(receipt),
      metadata: { generation: 4 },
    })
  }
})

test("Dock accepts truncated package variables and reports unexpected snapshot fields", async () => {
  const packageVariables = {
    source: "saved",
    definitionsCoverage: "partial",
    defaultsCoverage: "unavailable",
    usagesCoverage: "partial",
    truncated: true,
    definitions: [],
    defaults: null,
    usages: [],
  }
  const valid = await dockToolResult(reply(receipt, { ...feed, packageVariables }), 4)
  expect(valid.metadata?.loginom).toEqual({ ...feed, packageVariables })
  const unexpected = await dockToolResult(
    reply(receipt, { ...feed, packageVariables: { ...packageVariables, unexpected: true } }),
    4,
  )
  expect(unexpected.metadata?.loginom).toEqual({ ...feed, dropped: ["packageVariables"] })
})

test("Dock discards invalid omitted entries without losing valid producer counts", async () => {
  const value = reply(receipt, { ...feed, omitted: { limitations: 2, files: -1, ports: 1.5, ["x".repeat(65)]: 1 } })
  const result = await dockToolResult(value, 4, {
    toolCallId: "call-1",
    host: { evidence: [{ kind: "saved", path: "/package.lgp" }, null], omitted: { evidence: 3, step: "unknown" } },
  })
  expect(result.metadata?.loginom).toEqual({
    ...feed,
    evidence: [{ kind: "saved", path: "/package.lgp" }],
    omitted: { limitations: 2, evidence: 4 },
  })
})

test("Dock publishes legacy manual edits and their omitted count in the v1 envelope", async () => {
  const edits = [{ kind: "node_renamed", guid: node.guid, from: "Old", to: "New" }]
  const loginom = { ...feed, manualEdits: edits, omitted: { "manualEdits.edits": 2, ports: 3 } }
  const result = await dockToolResult(reply(receipt, loginom), 4)
  expect(result.metadata?.loginom).toEqual({ ...feed, manualEdits: { edits, omitted: 2 }, omitted: { ports: 3 } })
})

test("Dock enforces the metadata byte budget for multibyte JSON", async () => {
  const limit = 16 * 1024
  const empty = { ...feed, limitations: [""] }
  const available = limit - Buffer.byteLength(JSON.stringify(empty))
  const line = "Ж".repeat(Math.floor(available / 2)) + "a".repeat(available % 2)
  const loginom = { ...feed, limitations: [line] }
  const oversized = { ...feed, limitations: [line + "a"] }
  expect(JSON.stringify(oversized).length).toBeLessThan(limit)
  expect(await dockToolResult(reply(receipt, loginom), 4)).toEqual({
    content: JSON.stringify(receipt),
    metadata: { generation: 4, loginom },
  })
  expect(await dockToolResult(reply(receipt, oversized), 4)).toEqual({
    content: JSON.stringify(receipt),
    metadata: { generation: 4, loginom: { ...feed, limitations: [], omitted: { limitations: 1 } } },
  })
})

test("Dock preserves the verified-write step and independent metadata for the same operation", async () => {
  const step = {
    outcome: "check_required",
    retryAvailable: false,
    reason: "unknown_write",
    persistence: "unknown",
    save: null,
  }
  const saved = { kind: "saved", path: "/package.lgp" }
  const packageAccess = { packagePath: "/package.lgp", kind: "writable" }
  const savedPackageGraph = { status: "unavailable", saveOperationId: feed.operationId, packagePath: saved.path }
  const busy = { version: 1, operationId: feed.operationId, windowId: "09a4db75-00cf-4ee0-912d-c252afbaba0f", active: false }
  const save = { ...feed, kind: "save", evidence: [saved], limitations: ["Available"] }
  const value = reply(receipt, save)
  const result = await dockToolResult(
    {
      ...value,
      _meta: { ...value._meta, loginomFields: { operationId: feed.operationId, state: "settled", step, packageAccess, savedPackageGraph, busy } },
    },
    4,
    { toolCallId: "call" },
  )
  expect(result).toEqual({
    content: JSON.stringify(receipt),
    metadata: { generation: 4, loginom: { ...save, step, packageAccess, savedPackageGraph, busy } },
  })
})

// #1577: a failed reply never attributes manual edits; the Host carries them to the next reply with an operation ID.
test.each(["operation", "next-operation"])("Dock attributes manual edits to their own operation (%s)", async (operationId) => {
  const step = {
    outcome: "check_required",
    retryAvailable: false,
    reason: "unknown_write",
    persistence: "unknown",
    save: null,
  }
  const manualEdits = { edits: [{ kind: "node_renamed", guid: node.guid, from: node.label, to: "Продажи" }], omitted: 0 }
  const value = operationId === feed.operationId
    ? reply({ ...receipt, status: "FAILED" })
    : { isError: true, content: [{ type: "text", text: "Check the original Loginom operation." }] }
  const loginomFields = { operationId: feed.operationId, state: "settled", step, manualEdits, verificationStale: true }
  const result = await dockToolResult(
    { ...value, _meta: { loginomFields } },
    4,
    { toolCallId: "call" },
  ).catch((error: unknown) => error)
  expect(result).toHaveProperty(
    "message",
    `Учёл ваши правки в Loginom: переименовали «Фильтр» → «Продажи».\n\n${value.content[0].text}`,
  )
  expect(result).toHaveProperty("metadata", {
    generation: 4,
    isError: true,
    loginom: {
      v: 1,
      operationId: feed.operationId,
      state: "settled",
      step,
    },
  })
})

test("Dock reports manual edits from a successful reply without attributing them to a different write step", async () => {
  const step = {
    outcome: "check_required",
    retryAvailable: false,
    reason: "unknown_write",
    persistence: "unknown",
    save: null,
  }
  const manualEdits = { edits: [{ kind: "node_renamed", guid: node.guid, from: node.label, to: "Продажи" }], omitted: 0 }
  const value = reply({ ...receipt, operation_id: "next-operation" }, { ...feed, operationId: "next-operation" })
  const loginomFields = { operationId: feed.operationId, state: "settled", step, manualEdits, verificationStale: true }
  const result = await dockToolResult(
    { ...value, _meta: { ...value._meta, loginomFields } },
    4,
    { toolCallId: "call" },
  )
  expect(result).toEqual({
    content: `Учёл ваши правки в Loginom: переименовали «Фильтр» → «Продажи».\n\n${value.content[0].text}`,
    metadata: {
      generation: 4,
      loginom: { v: 1, operationId: feed.operationId, state: "settled", step },
    },
  })
})

test("Dock keeps valid evidence and producer omissions and reports unknown metadata", async () => {
  const saved = { kind: "saved", path: "/package.lgp" }
  const executed = { kind: "executed", scope: "activeWorkflow", executionId: "exec" }
  const value = reply(receipt, { ...feed, evidence: [saved, null], unknownReceiptField: true })
  const result = await dockToolResult(value, 4, {
    toolCallId: "call-1",
    host: { evidence: [executed, { kind: "unsupportedEvidence" }], omitted: { evidence: 3, limitations: 999 } },
    agent: { agentCopy: { originalPath: "/original.lgp", path: "/copy.lgp" }, omitted: { agentCopy: 2 } },
  })
  expect(result).toEqual({
    content: JSON.stringify(receipt),
    metadata: {
      generation: 4,
      loginom: {
        ...feed,
        evidence: [saved, executed],
        agentCopy: { originalPath: "/original.lgp", path: "/copy.lgp" },
        omitted: { evidence: 5, agentCopy: 2 },
        dropped: ["unknownReceiptField"],
      },
    },
  })
})

test("local package preparation derives a stable wire ID from arbitrary tool call IDs", () => {
  expect(prepareOperationId("call:valid-1")).toBe("call:valid-1")
  const raw = "неподходящий id/" + "x".repeat(150)
  const first = prepareOperationId(raw)
  expect(first).toMatch(/^[a-zA-Z0-9_.:-]{1,128}$/)
  expect(prepareOperationId(raw)).toBe(first)
  expect(prepareOperationId(raw + "1")).not.toBe(first)
})

test("confirmed upload metadata keeps the transfer identity across tools and composes with other fields", async () => {
  const upload = { operationId: "delivery:upload", name: "sales.tsv", folder: "/user", destination: "/user/sales.tsv" }
  const host = { upload }
  const agent = { agentCopy: { originalPath: "/original.lgp", path: "/copy.lgp" } } satisfies LoginomMetadataFields
  for (const toolCallId of ["delivery-call", "status-call-1", "status-call-2"]) {
    const result = await dockToolResult(reply(receipt), 4, { toolCallId, host, agent })
    expect(result.metadata?.loginom).toEqual({
      v: 1, operationId: upload.operationId, state: "settled", status: "SUCCEEDED", kind: "upload", ...host, ...agent,
    })
  }

  const read = { ...feed, kind: "read" }
  const combined = await dockToolResult(reply(receipt, read), 4, { toolCallId: "status-call", host: { ...host, kind: "upload" } })
  expect(combined.metadata?.loginom).toEqual({ ...read, upload })

  const operation = { operationId: "runtime-operation", state: "settled" } as const
  const accompanying = await dockToolResult(reply(receipt), 4, { toolCallId: "status-call", operation, host })
  expect(accompanying.metadata?.loginom).toEqual({ v: 1, ...operation, upload })

  const limited = {
    content: [{ type: "text", text: "Response budget exceeded" }],
    isError: true,
  }
  await expect(dockToolResult(limited, 4, { toolCallId: "limited", host })).rejects.toMatchObject({
    metadata: { isError: true, loginom: { operationId: upload.operationId, upload } },
  })

  const oversized = { ...host, upload: { ...upload, destination: "/user/" + "я".repeat(5000) } }
  const result = await dockToolResult(reply(receipt), 4, { toolCallId: "status-call", host: oversized })
  expect(result.metadata?.loginom).toHaveProperty("dropped", ["upload"])
  expect(result.metadata?.loginom).not.toHaveProperty("upload")
})

test("a step cut off by the end of the Host tells the agent to look before it goes on", () => {
  const { message } = dockHostFailure(new Error("LOGINOM_HOST_CLOSED"), 1)
  expect(message).toContain("LOGINOM_HOST_CLOSED")
  expect(message).toContain("могло выполниться")
  // Loginom may still be starting, and the package may never have been saved: each case has its own next step.
  for (const step of ["loginom_connection_required", "loginom_dock_prepare", "open_package", "new_draft"])
    expect(message).toContain(step)
})

test("a request the runtime refused before it ran is marked so the page offers no repeat of it", async () => {
  const refused = {
    content: [{ type: "text", text: JSON.stringify({
      status: "FAILED", action_key: "request.validate", operation_id: null, phase: "request_rejected", request_rejected: true,
      effect_possible: false, error: { code: "REQUEST_REJECTED", message: "wrong path" },
    }) }],
    _meta: { loginomFields: { step: { outcome: "not_applied", retryAvailable: true } } },
  }
  const save = await dockToolResult(refused, 1, { toolCallId: "save", operation: { operationId: "save", state: "settled" } })
  expect(save.metadata?.loginom).toMatchObject({ operationId: "save", phase: "request_rejected" })
  const call = {
    type: "tool", id: "save", name: "loginom_dock_action_run",
    state: { status: "completed", input: { action_key: "package.save_checkpoint", operation_id: "save" }, metadata: save.metadata },
  }
  const message = { type: "assistant", id: "a", time: { completed: 1 }, content: [call] }
  expect(attemptsIn([message] as Parameters<typeof attemptsIn>[0]).attempts).toEqual([])
})

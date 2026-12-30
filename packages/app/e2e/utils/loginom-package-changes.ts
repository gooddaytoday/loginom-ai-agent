import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import type { JsonValue, SessionMessageInfo } from "@opencode/client/promise"
import type { Page } from "@playwright/test"
import { Option, Schema } from "effect"
import { idleLoginomHeaderRpc } from "./loginom-windows"
import { type PackageFixRecord, packageFixMarker, packageFixReportTool } from "../../../loginom-agent/src/package-review-contract"
import { SchemaPair } from "../../../gui-plugins/src/loginom-gui/package-schema/contract"
import { MockRpcError } from "./mock-api"
import type { MockServerConfig } from "./mock-server"
import { loginomProductPlugin, loginomSettingsFixture } from "./loginom-settings"
import {
  assistantID,
  assistantMessage,
  setupTimeline,
  type TimelineMessage,
  sessionID,
  executionInterrupted,
  textPart,
  toolPart,
  userMessage,
  userText,
  validateTimelineMessages,
} from "./timeline"

const original = "/analyst/Продажи.lgp"

const copy = "/analyst/Копии агента/Продажи — правка агента.lgp"

const version = "/analyst/Продажи — v2.lgp"

const backup = "/analyst/Продажи — до правки.lgp"

const revision = "9".repeat(64)

/** The files of the copy after one more save. */
const filesSince = "7".repeat(64)

const savedFingerprint = "a".repeat(64)

const savedRecordID = String(1).padStart(64, "0")

const backupRecordID = "b".repeat(64)

export const finalMessageID = "msg_loginom_final"

export const finalPartID = "prt_loginom_final"

const decodeRequest = Schema.decodeUnknownOption(Schema.Struct({ input: Schema.Json }))

const decodeRecord = Schema.decodeUnknownOption(Schema.Struct({ recordID: Schema.String }))

const decodePath = Schema.decodeUnknownOption(Schema.Struct({ path: Schema.String }))

const decodeSaveSelection = Schema.decodeUnknownOption(Schema.Struct({ fingerprint: Schema.optionalKey(Schema.String) }))

const savedReceipt = (operationId: string, path = copy) => ({
  v: 1, operationId, state: "settled", status: "SUCCEEDED", kind: "save", evidence: [{ kind: "saved", path }],
})

const evidence = (executionId: string, rowCount: number) => ({
  run: { kind: "executed", scope: "workspace", executionId },
  table: { kind: "tableRead", executionId, rowCount },
})

const reviewFixture = fileURLToPath(new URL("../../../loginom-agent/test/fixture/package-review.ts", import.meta.url))

type Case = "changes" | "setting" | "large-setting" | "oversize-setting" | "replaced-import" | "large-replaced-import"
  | "oversize-replaced-import" | "hidden" | "ports" | "large-ports" | "range" | "union" | "credentials" | "fanout" | "snapshot-only"
  | "encoding" | "empty-copy" | "collapsed" | "expanded"

function publishedReview(scenario: Case) {
  type Publication = {
    metadata: {
      loginomPackageChanges?: {
        v?: number
        sessionID?: string
        turnID?: string
        comparison?: JsonValue
        edits: JsonValue[]
        schemas?: { scope: string; before: JsonValue; after: JsonValue }
        schemaPair?: { revision: string; before: JsonValue; after: JsonValue }
      }
    }
  }

  const fixture = scenario === "snapshot-only" ? "setting" : scenario

  const publication: Publication = JSON.parse(
    execFileSync("bun", [reviewFixture, fixture, sessionID, assistantID], { encoding: "utf8" }),
  )

  const changes = publication.metadata.loginomPackageChanges

  if (scenario !== "snapshot-only") return changes

  if (!changes?.schemas) throw Error("Expected review snapshots")

  return { ...changes, edits: [], schemas: { ...changes.schemas, after: changes.schemas.before } }
}

/**
 * What the service answers when it compares the saved files again: nothing in it names the conversation or a run.
 * `savedSince`: the copy was saved once more after the runtime had compared it, so the card and its files have two revisions.
 */
export function comparedAgain(
  { savedSince, ...notes }: { viewOnly?: true; originalChanged?: true; unsaved?: boolean; savedSince?: true } = {},
) {
  const review = publishedReview("changes")

  if (!review?.schemaPair) throw Error("Expected a comparison with its diagrams")
  const { v, sessionID, turnID, comparison, ...value } = review
  const files = notes.viewOnly || savedSince ? filesSince : revision

  return { output: {
    kind: "changed", value: { ...value, revision: files, schemaPair: { ...review.schemaPair, revision: files } },
    ...(!notes.viewOnly && { review: revision }), ...notes,
  } }
}

/**
 * A connected window: `status` asked with its generation also tells what the files of the copy say now. Without a review
 * they are the very files that the card compared.
 */
export function connectedCopy(review: () => JsonValue | undefined) {
  const connection = loginomSettingsFixture()
  const Asked = Schema.decodeUnknownSync(Schema.Struct({ input: Schema.Struct({ revision: Schema.String, generation: Schema.optionalKey(Schema.Number) }) }))
  const revisions: string[] = []

  const onRpc: MockServerConfig["onRpc"] = (request) => {
    if (request.rpcID !== "loginom.package-copy" || request.method !== "status") return connection.onRpc?.(request)
    const { revision, generation } = Asked(request.body).input
    revisions.push(revision)
    const found = generation === undefined ? undefined : review()

    return found === undefined ? undefined : { output: { kind: "draft", review: found } }
  }

  return { onRpc, revisions }
}

/** The copy saved once more: other files, so another revision than the one of the card. */
export const savedSince = () => ({ kind: "changed", value: comparedAgain({ viewOnly: true }).output.value })

type CopyOutcome = {
  kind: string; action?: string; path?: string; name?: string; backupPath?: string
  fingerprint?: string; sourcePath?: string; recordID?: string
}

export function packageChangesState() {
  const outcome: CopyOutcome = { kind: "draft" }

  return { outcome, publications: 0 }
}

type JsonRecord = Record<string, JsonValue | undefined>

/** The step that made the agent's copy, or opened it again. */
export const copyPrepared = (id: string, path = copy) => toolPart(
  `prt_${id}_prepare`, "loginom_dock_prepare", "completed",
  { intent: "open_package", package_path: original, copy_for_edit: true },
  { output: "", metadata: { loginom: {
    v: 1, operationId: `${id}-prepare`, state: "settled", status: "SUCCEEDED", kind: "read", agentCopy: { originalPath: original, path },
  } } },
)

/** The agent's own save of the open package, with what it tells about the comparison: earlier versions told nothing. */
export const packageSaved = (id: string, outcome: JsonRecord = {}, path = copy) => toolPart(
  `prt_${id}_save`, "loginom_dock_action_run", "completed",
  { action_key: "package.save_checkpoint", parameters: { path } },
  { output: "", metadata: { loginom: savedReceipt(`${id}-save`, path), ...outcome } },
)

/** A step after which the product saved the copy itself: only the text for the model tells it. */
export const copyAutosaved = (id: string) => toolPart(
  `prt_${id}_node`, "loginom_dock_node_apply", "completed", {},
  { output: `Рабочая копия сохранена автоматически: ${copy}.`, metadata: { loginom: {
    v: 1, operationId: `${id}-node`, state: "settled", status: "SUCCEEDED", kind: "configure",
  } } },
)

/** Finished turns by the steps of each. The page starts without the `earlier` ones: they are only in the older history. */
export async function setupCopyTurns(page: Page, options: {
  turns: Record<string, Parameters<typeof assistantMessage>[0]>
  earlier?: Record<string, Parameters<typeof assistantMessage>[0]>
  locale?: "ru" | "en"
  width?: number
  height?: number
}) {
  const conversation = (turns: typeof options.turns, start: number) =>
    validateTimelineMessages(Object.entries(turns).flatMap(([id, steps], index) => {
      const created = start + index * 10_000

      return [
        userMessage([userText(`Правка ${id}`, { id: `prt_${id}_prompt` })], { id: `msg_${id}_a`, created }),
        assistantMessage([...(steps ?? []), textPart(`prt_${id}_text`, `Готово: ${id}.`, `msg_${id}_b`)], {
          id: `msg_${id}_b`, parentID: `msg_${id}_a`, created: created + 1_000,
        }),
      ]
    }))

  const earlier = conversation(options.earlier ?? {}, 1_600_000_000_000)
  const recent = conversation(options.turns, 1_700_000_000_000)
  const closed = Promise.withResolvers<void>()
  page.once("close", () => closed.resolve())

  await setupTimeline(page, {
    locale: options.locale ?? "ru",
    viewport: { width: options.width ?? 1440, height: options.height ?? 900 },
    settings: { newTimeline: true },
    messages: [],
    onRpc: (request) => request.rpcID === "loginom.appVerified" && request.method === "summary"
      ? { output: { facts: [], notVerified: [] } }
      : idleLoginomHeaderRpc(request),
    // The timeline itself asks for a short page, a card that needs the whole conversation for long ones.
    pageMessages: (_, limit, before) =>
      earlier.length && limit < 100 && !before ? { items: recent, cursor: "earlier" } : { items: [...earlier, ...recent] },
    beforeMessagesResponse: async ({ before }) => {
      if (before) await closed.promise
    },
  })
}

export async function setupPackageChanges(
  page: Page,
  options: {
    width?: number
    busy?: boolean
    stale?: boolean
    stopped?: "idle" | "assistant"
    running?: boolean
    // The session reports idle before the final assistant reply arrives.
    openReply?: "empty-text" | "new-text"
    beforeStatusResponse?: (outcome: CopyOutcome) => Promise<void>
    beforeReplaceResponse?: () => Promise<void>
    beforeSaveResponse?: () => Promise<void>
    failedReplaceResponse?: "disconnect" | "unavailable"
    changed?: boolean
    legacySchemaUrl?: boolean
    saveDenied?: "policy" | "folder"
    saveReply?: Promise<void>
    replaceReply?: Promise<void>
    openPackageReply?: Promise<void>
    interrupted?: "saved" | "draft"
    interruptedDiscard?: boolean
    interruptedUndo?: boolean
    interruptedReplace?: boolean
    interruptedRestore?: boolean
    truncated?: boolean
    renames?: number
    newTimeline?: boolean
    review?: Case
    // The turn begins with the step that made the copy.
    prepared?: boolean
    // What one more save of the copy says about its comparison.
    laterSave?: JsonRecord
    // The same with a usual word: the comparison did not finish, or found no edit.
    reviewDeferred?: boolean
    reviewUnchanged?: boolean
    // The turn has this save alone, with no comparison.
    lostSave?: JsonRecord
    // One more finished turn after it.
    followed?: boolean
    // The files compared again at the person's request.
    compare?: () => ReturnType<NonNullable<MockServerConfig["onRpc"]>>
    // The agent's result per finding, handed in after the save.
    fixed?: PackageFixRecord["items"]
    // What the turn answers instead of a plain request: a review and, last, the plan of the fix sent from it.
    reviewed?: { turnID: string; messages: TimelineMessage[] }
    // The Save has no comparison; `prepared` keeps the receipt that names the copy and its original.
    notCompared?: "prepared" | "unknown"
    // Another text for a setting or a caption of the published pair.
    rewrite?: Record<string, string>
    wrongSchemaRevision?: boolean
    schemaLinkCounts?: boolean
    state?: ReturnType<typeof packageChangesState>
    onRpc?: MockServerConfig["onRpc"]
  } = {},
) {
  const calls: { method: string; input: unknown }[] = []
  let statusReads = 0
  const state = options.state ?? packageChangesState()

  const recordInterruptedReplace = (outcome: CopyOutcome) => {
    state.outcome = {
      kind: "pending",
      action: "replace-original",
      sourcePath: outcome.path ?? copy,
      fingerprint: outcome.fingerprint ?? revision,
      recordID: outcome.recordID,
    }
  }

  const oldLink = { source: "import", output: "old", target: "filter", input: "in" }
  const continuationID = "msg_loginom_new_user"

  const edits: JsonValue[] = [
    { kind: "node_added", node: { guid: "missing", label: "Проверка пустых значений" } },
    { kind: "node_removed", node: { guid: "old", label: "Промежуточная выгрузка" } },
    {
      kind: "node_moved",
      guid: "filter",
      label: "Фильтр по дате",
      from: { x: 300, y: 50 },
      to: { x: 75, y: 50 },
    },
    { kind: "node_renamed", guid: "summary", from: "Группировка", to: "Итоги продаж" },
    { kind: "link_removed", link: oldLink, sourceLabel: "Импорт продаж", targetLabel: "Фильтр по дате" },
    {
      kind: "link_added",
      link: { ...oldLink, output: "new" },
      sourceLabel: "Импорт продаж",
      targetLabel: "Фильтр по дате",
    },
  ]

  const defaultReview = {
    v: 1,
    sessionID,
    turnID: assistantID,
    packageName: "Продажи.lgp",
    copyPath: copy,
    originalPath: original,
    revision,
    edits: options.renames ? Array.from({ length: options.renames }, (_, index) => ({
      kind: "node_renamed",
      guid: `node-${index + 1}`,
      from: `Старое имя ${index + 1} ${"a".repeat(110)}`,
      to: `Узел ${index + 1} ${"b".repeat(110)}`,
    })) : edits,
    comparison: { original: evidence("original-run", 120), copy: evidence("copy-run", 120) },
  } satisfies Record<string, JsonValue>

  if (options.legacySchemaUrl)
    Object.assign(defaultReview, { schemaUrl: "https://loginom.example/agent-copy/schema" })

  if (options.truncated) Object.assign(defaultReview, { summary: { added: 1, changed: 148, removed: 1 } })
  const published = options.review ? publishedReview(options.review) : defaultReview

  const review: typeof published = Object.entries(options.rewrite ?? {}).reduce(
    (review, [from, to]) => JSON.parse(JSON.stringify(review).replaceAll(from, to)), published)

  if (options.schemaLinkCounts) {
    const pair = review && "schemaPair" in review ? review.schemaPair : undefined

    if (!pair) throw Error("Expected a complete Save comparison")

    const fixtures = Schema.decodeUnknownSync(SchemaPair)(pair)

    const snapshot = (side: SchemaPair["before"], before: boolean) => ({
      ...side,
      workflows: side.workflows.map((workflow) => ({
        ...workflow,
        nodes: workflow.nodes.map((node) => ({ ...node, ports: node.ports.map((port) => ({ ...port, kind: "data" })) })),
        links: workflow.links.map((link) =>
          before || link.source.node_guid === "import"
            ? { ...link, last_execution_row_count: before ? 98_765 : 0, last_execution_started_at: Date.UTC(2026, 10, 27, 14, 5) }
            : link,
        ),
      })),
    })

    const mutableJson = Schema.decodeUnknownSync(Schema.MutableJson)

    pair.before = mutableJson(snapshot(fixtures.before, true))
    pair.after = mutableJson(snapshot(fixtures.after, false))
  }

  if (options.wrongSchemaRevision) {
    const pair = review && "schemaPair" in review ? review.schemaPair : undefined

    if (!pair) throw Error("Expected a complete Save comparison")
    pair.revision = "8".repeat(64)
  }

  const laterSave = options.laterSave ?? (options.reviewDeferred ? { loginomCopyReviewDeferred: true }
    : options.reviewUnchanged ? { loginomPackageUnchanged: true } : undefined)

  const messages = [
    ...(options.reviewed?.messages ?? [userMessage([userText("Внеси улучшения в сценарий продаж.")])]),
    assistantMessage([
      ...(options.prepared || options.lostSave || options.notCompared === "prepared" ? [copyPrepared("copy")] : []),
      toolPart(
        "prt_loginom_package_changes",
        "loginom_dock_action_run",
        "completed",
        { action_key: "package.save_checkpoint", parameters: { path: copy } },
        {
          output: "",
          metadata: options.lostSave ? { loginom: savedReceipt("prior-save"), ...options.lostSave } : {
            ...(review && !options.notCompared && { loginomPackageChanges: review }),
            ...(laterSave && { loginom: savedReceipt("prior-save") }),
          },
        },
      ),
      ...(laterSave ? [packageSaved("later", laterSave)] : []),
      ...(options.fixed ? [toolPart("prt_loginom_fix_report", packageFixReportTool, "completed", {}, {
        output: "", metadata: { [packageFixMarker]: {
          // The agent's name for the same file: `/user` stands for the account's own folder.
          version: 1, reviewTurnID: options.reviewed?.turnID ?? "msg_loginom_review", packagePath: original.replace("/analyst/", "/user/"), items: options.fixed.map((item) => ({ ...item })),
        } },
      })] : []),
    ]),
    assistantMessage(options.openReply === "new-text" ? [] : [
      textPart(finalPartID, options.openReply ? "" : "Внёс изменения в копию пакета.", finalMessageID),
    ], {
      completed: !options.openReply,
      id: finalMessageID,
      created: 1700000003000,
    }),
    ...(options.followed ? [
      userMessage([userText("Спасибо, что ещё стоит проверить?", { id: "prt_loginom_after" })], { id: "msg_loginom_after", created: 1700000005000 }),
      assistantMessage([textPart("prt_loginom_after_text", "Проверьте выгрузку.", "msg_loginom_after_answer")], {
        id: "msg_loginom_after_answer", parentID: "msg_loginom_after", created: 1700000006000,
      }),
    ] : []),
    ...(options.stale || options.stopped || options.running ? [
      userMessage([userText("Улучши пакет ещё.", { id: "prt_loginom_continue" })], {
        id: continuationID, created: 1700000005000,
      }),
    ] : []),
    ...(options.stopped ? [
      assistantMessage([], {
        id: "msg_loginom_stopped", parentID: continuationID, created: 1700000006000,
        error: { type: "aborted", message: "Step interrupted" },
      }),
    ] : []),
  ]

  const history: SessionMessageInfo[] = validateTimelineMessages(messages)

  const timeline = await setupTimeline(page, {
    locale: "ru",
    viewport: { width: options.width ?? 1280, height: 900 },
    settings: { newTimeline: options.newTimeline ?? false },
    messages,
    plugins: options.onRpc ? [loginomProductPlugin] : undefined,
    sessionStatus: options.running
      ? { [sessionID]: { type: "busy" } }
      : options.openReply
        ? { [sessionID]: { type: "idle" } }
        : undefined,
    pageMessages: options.running ? () => ({ items: history }) : undefined,
    sessionMessages: options.stopped === "idle" ? [
      ...validateTimelineMessages(messages),
      {
        id: "msg_loginom_idle", type: "idle", time: { created: 1700000007500 },
        outcome: "interrupted", interruption: { reason: "user" },
      },
    ] : undefined,
    async onRpc(request) {
      const { rpcID, method, body } = request

      if (rpcID === "loginom.appVerified" && method === "summary")
        return { output: { facts: [], notVerified: [] } }

      if (rpcID !== "loginom.package-copy") return (await options.onRpc?.(request)) ?? idleLoginomHeaderRpc(request)
      const input = Option.getOrUndefined(decodeRequest(body))?.input

      if (method === "status") {
        statusReads++

        const outcome = state.outcome
        const override = await options.onRpc?.(request)

        if (override != null) return override
        await options.beforeStatusResponse?.(outcome)

        return { output: outcome }
      }

      calls.push({ method, input })

      if (method === "compare") return options.compare?.()
      const { outcome } = state

      // Old clients used a path alone. Keep that behavior here so the two-tab regression reaches the stale write.
      if ((method === "undo-save" || method === "replace-original") &&
          outcome.recordID && (outcome.kind === "saved" || outcome.action === method)) {
        const record = Option.getOrUndefined(decodeRecord(input))

        if (record && record.recordID !== outcome.recordID)
          return new MockRpcError({ type: "copy_changed", message: "Пакет изменился после сверки карточки.", data: {} })
      }

      if (method === "replace-original" && options.busy)
        return new MockRpcError({
          type: "package_busy",
          message: "Пакет занят.",
          data: { packagePath: original, kind: "other_loginom_session" },
        })

      if (method === "replace-original" && options.changed)
        return new MockRpcError({ type: "copy_changed", message: "Пакет изменился после сверки карточки.", data: {} })

      if (method === "open") {
        const target = Option.getOrUndefined(decodePath(input))

        if (target) {
          await options.openPackageReply

          return { output: target }
        }
      }

      if (method === "save-version" && options.saveDenied)
        return new MockRpcError({
          type: "access_denied", message: "Нет прав для изменения пакета.",
          data: options.saveDenied === "folder" ? { path: version } : {},
        })

      if (method === "save-version" && options.beforeSaveResponse) await options.beforeSaveResponse()

      if (method === "save-version" && options.interrupted === "draft") {
        const selected = Option.getOrUndefined(decodeSaveSelection(input))

        state.outcome = { kind: "pending", action: "save-version", fingerprint: selected?.fingerprint }

        return new MockRpcError({ type: "state_check_required", message: "Подтверждение потеряно.", data: {} })
      }

      if (method === "check-save" && options.interrupted === "draft") {
        state.outcome = { kind: "draft" }

        return { output: state.outcome }
      }

      if (method === "check-save" && outcome.action === "save-version") {
        const { action, ...receipt } = outcome
        state.outcome = { ...receipt, kind: "saved", fingerprint: savedFingerprint }

        return { output: state.outcome }
      }

      if (method === "save-version") {
        const output = {
          path: version, name: "Продажи — v2.lgp", fingerprint: savedFingerprint,
          recordID: String(++state.publications).padStart(64, "0"),
        }

        if (options.interrupted === "saved") {
          const selected = Option.getOrUndefined(decodeSaveSelection(input))
          state.outcome = { ...output, kind: "pending", action: "save-version", fingerprint: selected?.fingerprint }

          return new MockRpcError({ type: "state_check_required", message: "Подтверждение потеряно.", data: {} })
        }

        state.outcome = { kind: "saved", ...output }

        await options.saveReply

        return { output }
      }

      if (method === "replace-original") {
        if (options.beforeReplaceResponse) await options.beforeReplaceResponse()

        if (options.interruptedReplace && (outcome.kind === "draft" || outcome.kind === "saved")) {
          recordInterruptedReplace(outcome)

          return new MockRpcError({ type: "state_check_required", message: "Подтверждение потеряно.", data: {} })
        }

        const output = { path: original, backupPath: backup, recordID: backupRecordID }
        state.outcome = { kind: "replaced", ...output }

        await options.replaceReply

        return { output }
      }

      if (method === "restore-previous") {
        if (options.interruptedRestore && outcome.kind === "replaced") {
          state.outcome = { kind: "pending", action: "restore-previous", backupPath: backup, recordID: backupRecordID }

          return new MockRpcError({ type: "state_check_required", message: "Подтверждение потеряно.", data: {} })
        }

        state.outcome = { kind: "restored", path: original }

        return { output: { path: original } }
      }

      if (method === "discard" && options.interruptedDiscard && outcome.kind === "draft") {
        state.outcome = { kind: "pending", action: "discard" }

        return new MockRpcError({ type: "state_check_required", message: "Подтверждение потеряно.", data: {} })
      }

      if (method === "undo-save" && options.interruptedUndo && outcome.kind === "saved") {
        state.outcome = { kind: "pending", action: "undo-save", path: version, recordID: outcome.recordID }

        return new MockRpcError({ type: "state_check_required", message: "Подтверждение потеряно.", data: {} })
      }

      if (method === "undo-save" || method === "discard") {
        state.outcome = { kind: method === "undo-save" ? "draft" : "discarded" }

        return { output: {} }
      }
    },
  })

  if (options.failedReplaceResponse) {
    await page.route((url) => url.pathname.endsWith("/loginom.package-copy/replace-original"), async (route) => {
      const input = Option.getOrUndefined(decodeRequest(route.request().postDataJSON()))?.input

      calls.push({ method: "replace-original", input })

      if (options.beforeReplaceResponse) await options.beforeReplaceResponse()

      if (options.interruptedReplace) recordInterruptedReplace(state.outcome)

      if (options.failedReplaceResponse === "disconnect") return route.abort("connectionreset")

      await route.fulfill({ status: 503, json: { message: "Подтверждение потеряно." } })
    }, { times: 1 })
  }

  return {
    card: page.getByRole("region", { name: "Изменения пакета" }),
    calls,
    statusReads: () => statusReads,
    failNextStatus: () => page.route(/\/loginom\.package-copy\/status(?:\?|$)/, (route) =>
      route.fulfill({ status: 503, json: { message: "Temporary status failure" } }), { times: 1 }),
    timeline,
    async interruptLatestReview() {
      await page.route(
        (url) => url.pathname === `/api/session/${sessionID}/message` &&
          url.searchParams.get("limit") === "20" && url.searchParams.get("order") === "desc",
        (route) => route.abort("connectionreset"),
        { times: 1 },
      )
    },
    async interruptReplacementReply() {
      await page.route(
        (url) => url.pathname.endsWith("/loginom.package-copy/replace-original"),
        async (route) => {
          const body = Option.getOrUndefined(decodeRequest(route.request().postDataJSON()))
          calls.push({ method: "replace-original", input: body?.input })
          recordInterruptedReplace(state.outcome)
          await route.abort("connectionreset")
        },
        { times: 1 },
      )
    },
    async interruptContinuation() {
      history.push({
        id: "msg_loginom_interrupted", type: "idle", time: { created: 1700000007500 },
        outcome: "interrupted", interruption: { reason: "user" },
      })
      await timeline.send(executionInterrupted({ sessionID, reason: "user" }))
    },
    sessionID,
    version,
    original,
    backup,
    copy,
    revision,
    filesSince,
    savedFingerprint,
    savedRecordID,
    backupRecordID,
  }
}

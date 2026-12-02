import {
  ClientError,
  isRpcError,
  isRpcInternalError,
  type RpcError,
  type RpcInternalError,
  type SessionMessageAssistantTool,
} from "@opencode/client/promise"
import { Cause, Effect, Option, Schedule, Schema, Semaphore } from "effect"
import { createLatest, type Plugin } from "@opencode/plugin/gui"
import { TurnPresentation, type TurnPresentationFooterProps } from "@opencode/plugin/gui/builtin"
import { createMemo, Show } from "solid-js"
import { confirmedExport, isExportRequest } from "./export-receipt"
import type definition from "./index"
import { decodeNodeOutput } from "./node-output"
import { completedUpload, decodeFacts, loginomStepPhrase } from "./step-phrase"
import type { StepConfirmation } from "./step-renderer"

const decodeTurnFiles = Schema.decodeUnknownOption(
  Schema.Struct({
    files: Schema.Array(Schema.Struct({ artifact_id: Schema.NonEmptyString, name: Schema.NonEmptyString })),
    incomplete: Schema.optionalKey(Schema.Literal(true)),
  }),
)

const isTransientStatus = Schema.is(Schema.Struct({ status: Schema.Literals([408, 429, 500, 502, 503, 504]) }))

const locationBackoff = Schedule.min([Schedule.exponential("250 millis"), Schedule.spaced("2 seconds")])

function transient(error: Error | RpcError | RpcInternalError) {
  return (
    Cause.isTimeoutError(error) ||
    (isRpcInternalError(error) && error.type === "rpc.internal") ||
    (error instanceof ClientError &&
      (error.reason === "Transport" || (error.reason === "UnexpectedStatus" && isTransientStatus(error.cause))))
  )
}

function carriesExport(call: SessionMessageAssistantTool) {
  return call.state.status === "completed" && !!confirmedExport(call.name, call.state.status, call.state.metadata)
}

function showsResult(call: SessionMessageAssistantTool) {
  if (call.state.status !== "completed") return false

  const metadata = call.state.metadata
  const facts = Option.getOrUndefined(decodeFacts(metadata?.loginom))

  if (carriesExport(call) || completedUpload(facts)) return true

  if (call.name === "loginom_dock_operation_inspect" && facts?.state === "settled" && facts.status === "SUCCEEDED")
    return true

  const output = decodeNodeOutput(metadata?.loginom)

  return output !== undefined && (output.ports.length > 0 || output.reads.length > 0)
}

function setup(ctx: Parameters<Plugin.Setup<typeof definition>>[0], confirmed: StepConfirmation) {
  const exportReads = Semaphore.makeUnsafe(1)
  const backgroundReads = Semaphore.makeUnsafe(1)

  function ExportFooter(props: TurnPresentationFooterProps) {
    const history = () => ctx.servers.get(props.serverID)?.data.session.message.list(props.sessionID) ?? []

    const requested = createMemo(() =>
      props.messages.some((message) =>
        message.content.some((part) => part.type === "tool" && isExportRequest(part, message, history)),
      ),
    )

    const useExportLane = createMemo(
      () =>
        requested() ||
        props.messages.some((message) => message.content.some((part) => part.type === "tool" && carriesExport(part))),
    )

    const prompts = createMemo(() => props.promptIDs, [], {
      equals: (left, right) => left.length === right.length && left.every((id, index) => id === right[index]),
    })

    const exports = createLatest(
      () => {
        const client = ctx.servers.get(props.serverID)?.client

        if (!client || !props.sessionID) return

        return {
          client,
          serverID: props.serverID,
          sessionID: props.sessionID,
          messageID: props.messageID,
          promptIDs: prompts(),
          reads: useExportLane() ? exportReads : backgroundReads,
        }
      },
      ({ client, serverID, sessionID, messageID, promptIDs, reads }, signal) => {
        const read = Effect.tryPromise({
          try: async (requestSignal) => {
            const files = new Map<string, { name: string }>()
            let found = false
            let incomplete = false

            for (const promptID of promptIDs) {
              const summary = await client.experimental.rpc.session.call(
                {
                  rpcID: "loginom.exports",
                  method: "turn",
                  sessionID,
                  input: { sessionID, messageID: promptID },
                },
                { signal: requestSignal },
              ).then(
                ({ output }) => Option.getOrUndefined(decodeTurnFiles(output)),
                (error: unknown) => {
                  if (!isRpcError(error) || error.type !== "not_found") throw error
                  return undefined
                },
              )

              if (!summary) continue

              found = true
              incomplete ||= summary.incomplete === true
              for (const file of summary.files) files.set(file.artifact_id, file)
            }

            return {
              serverID,
              sessionID,
              messageID,
              promptsKey: promptIDs.join("\n"),
              summary: found ? { files: [...files.values()], incomplete } : undefined,
            }
          },
          catch: (error) =>
            error instanceof Error || isRpcError(error) || isRpcInternalError(error)
              ? error
              : new Error("Export read failed", { cause: error }),
        })

        return Effect.runPromise(
          reads
            .withPermit(read)
            .pipe(
              Effect.timeout("5 seconds"),
              Effect.retry({ times: 1, schedule: Schedule.spaced("250 millis"), while: transient }),
              Effect.retry({
                schedule: locationBackoff,
                while: (error) => isRpcError(error) && error.type === "rpc.unavailable",
              }),
              Effect.timeout("15 seconds"),
            ),
          { signal },
        )
      },
    )

    const text = () => {
      const result = exports.latest

      if (
        !result?.summary ||
        result.serverID !== props.serverID ||
        result.sessionID !== props.sessionID ||
        result.messageID !== props.messageID ||
        result.promptsKey !== prompts().join("\n")
      )
        return

      const { files, incomplete } = result.summary

      if (files.length) {
        const names = new Intl.ListFormat(ctx.locale.locale()).format(files.map((file) => file.name))

        return ctx.t(incomplete ? "export.partialTurnFiles" : "export.turnFiles", { names })
      }

      if (incomplete) return useExportLane() ? ctx.t("export.incompleteTurnFiles") : undefined

      if (requested()) return ctx.t("export.noFiles")
    }

    return <Show when={text()}>{(label) => <p class="wrap-break-word">{label()}</p>}</Show>
  }

  ctx.add(TurnPresentation, {
    describe(input) {
      const calls = input.messages.flatMap((message) =>
        message.content.filter(
          (part): part is SessionMessageAssistantTool => part.type === "tool" && part.name.startsWith("loginom_"),
        ),
      )

      if (input.phase === "working") {
        if (!calls.length) return

        const todos = input.todos.flatMap(({ content, status }) =>
          status === "cancelled" ? [] : [{ content, status }],
        )

        if (!todos.length) return

        const current = todos.findIndex((todo) => todo.status === "in_progress")
        const focus = current >= 0 ? current : todos.findIndex((todo) => todo.status === "pending")
        const start = Math.max(0, Math.min(focus - 1, todos.length - 3))

        return {
          kind: "plan",
          label: ctx.t("turn.plan"),
          items: todos.slice(start, start + 3).map((todo) => ({
            text: todo.content,
            status: todo.status,
            statusLabel: ctx.t(`turn.plan.${todo.status}`),
          })),
        }
      }

      const locale = ctx.locale.locale()

      const actions = [
        ...new Set(
          calls.flatMap((call) => {
            if (call.state.status !== "completed" || call.state.metadata?.loginomPending === true) return []

            const decoded = decodeFacts(call.state.metadata?.loginom)
            const facts = Option.getOrUndefined(decoded)

            if (facts && (facts.state !== "settled" || (facts.status && facts.status !== "SUCCEEDED"))) return []

            return [loginomStepPhrase(ctx, decoded, { lowercase: true })]
          }),
        ),
      ]

      // A loaded turn can be missing the tool calls that created its files.
      if (!actions.length) return { kind: "summary", footer: ExportFooter }

      const seconds = Math.round(input.durationMs / 1000)
      const number = new Intl.NumberFormat(locale)

      const duration =
        seconds < 60
          ? ctx.t("turn.duration.seconds", { seconds: number.format(seconds) })
          : ctx.t("turn.duration.minutesSeconds", {
              minutes: number.format(Math.floor(seconds / 60)),
              seconds: number.format(seconds % 60),
            })

      const displayed = actions.slice(0, 4)

      if (actions.length > displayed.length) displayed.push("…")

      const visibleToolIDs = calls
        .filter((call) => showsResult(call) || confirmed(input.sessionKey, call.id))
        .map((call) => call.id)

      return {
        kind: "summary",
        label: ctx.t("turn.worked", { duration, actions: displayed.join(", ") }),
        footer: ExportFooter,
        visibleToolIDs,
      }
    },
  })
}

export default setup

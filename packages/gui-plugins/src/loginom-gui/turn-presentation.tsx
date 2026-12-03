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
import { hasGraphNotices } from "./graph-notices"
import type definition from "./index"
import { decodeNodeOutput } from "./node-output"
import { completedUpload, decodeFacts, loginomSummaryPhrase } from "./step-phrase"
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

function showsResult(call: SessionMessageAssistantTool) {
  if (call.state.status !== "completed") return false

  const metadata = call.state.metadata
  const facts = Option.getOrUndefined(decodeFacts(metadata?.loginom))

  if (confirmedExport(call.name, call.state.status, metadata) || completedUpload(facts)) return true

  if (call.name === "loginom_dock_operation_inspect" && facts?.state === "settled" && facts.status === "SUCCEEDED")
    return true

  const output = decodeNodeOutput(metadata?.loginom)

  return output !== undefined && (output.ports.length > 0 || output.reads.length > 0)
}

type Context = Parameters<Plugin.Setup<typeof definition>>[0]

function setup(
  ctx: Pick<Context, "servers" | "locale" | "t"> & {
    add(registry: typeof TurnPresentation, value: TurnPresentation): void
  },
  confirmed: StepConfirmation,
) {
  const exportReads = Semaphore.makeUnsafe(1)
  const backgroundReads = Semaphore.makeUnsafe(1)

  function ExportFooter(props: TurnPresentationFooterProps) {
    const history = () => ctx.servers.get(props.serverID)?.data.session.message.list(props.sessionID) ?? []

    const requested = createMemo(() =>
      props.messages.some((message) =>
        message.content.some((part) => part.type === "tool" && isExportRequest(part, message, history)),
      ),
    )

    const receiptsKey = createMemo(() => {
      const artifacts = new Set<string>()

      for (const message of props.messages) {
        for (const part of message.content) {
          if (part.type !== "tool" || part.state.status !== "completed") continue

          const receipt = confirmedExport(part.name, part.state.status, part.state.metadata)

          if (receipt) artifacts.add(receipt.artifactId)
        }
      }

      if (artifacts.size) return JSON.stringify([...artifacts].sort())
    })

    const useExportLane = createMemo(() => requested() || receiptsKey() !== undefined)

    const promptsKey = createMemo(() => props.promptIDs.join("\n"))

    const readKey = createMemo(
      () => {
        const { serverID, sessionID } = props
        const client = ctx.servers.get(serverID)?.client

        if (!client || !sessionID) return

        return {
          client,
          serverID,
          sessionID,
          messageID: props.messageID,
          promptIDs: props.promptIDs,
          promptsKey: promptsKey(),
          receiptsKey: receiptsKey(),
          reads: useExportLane() ? exportReads : backgroundReads,
        }
      },
      undefined,
      {
        equals: (left, right) =>
          left === right ||
          (left !== undefined &&
            right !== undefined &&
            left.client === right.client &&
            left.serverID === right.serverID &&
            left.sessionID === right.sessionID &&
            left.messageID === right.messageID &&
            left.promptsKey === right.promptsKey &&
            left.receiptsKey === right.receiptsKey &&
            left.reads === right.reads),
      },
    )

    const exports = createLatest(
      readKey,
      ({ client, serverID, sessionID, messageID, promptIDs, promptsKey, reads }, signal) => {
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
              promptsKey,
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
        result.promptsKey !== promptsKey()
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
      if (input.phase === "working") {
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

      const actions = new Set<string>()
      const visibleToolIDs: string[] = []
      const summarizedParts: { messageID: string; partID: string }[] = []

      for (const message of input.messages) {
        for (const part of message.content) {
          if (part.type !== "tool" || !part.name.startsWith("loginom_") || part.state.status !== "completed")
            continue

          const metadata = part.state.metadata

          if (metadata?.loginomPending === true || metadata?.isError === true) continue

          const receipt = decodeFacts(metadata?.loginom)
          const staysVisible =
            showsResult(part) || hasGraphNotices(metadata?.loginom) || confirmed(input.sessionKey, part.id)

          if (staysVisible) visibleToolIDs.push(part.id)

          const phrase = loginomSummaryPhrase(ctx, receipt)
          if (!phrase) continue

          actions.add(phrase)
          if (!staysVisible) summarizedParts.push({ messageID: message.id, partID: part.id })
        }
      }

      if (!actions.size) return { kind: "summary", summarizedParts, footer: ExportFooter, visibleToolIDs }

      const seconds = Math.round(input.durationMs / 1000)
      const number = new Intl.NumberFormat(ctx.locale.locale())

      const duration =
        seconds < 60
          ? ctx.t("turn.duration.seconds", { seconds: number.format(seconds) })
          : ctx.t("turn.duration.minutesSeconds", {
              minutes: number.format(Math.floor(seconds / 60)),
              seconds: number.format(seconds % 60),
            })

      const phrases = [...actions].slice(0, 4)

      if (actions.size > phrases.length) phrases.push("…")

      return {
        kind: "summary",
        label: ctx.t("turn.worked", { duration, actions: phrases.join(", ") }),
        summarizedParts,
        footer: ExportFooter,
        visibleToolIDs,
      }
    },
  })
}

export default setup

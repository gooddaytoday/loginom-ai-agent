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
import { confirmedExport, isExportRequest, turnFilesLine } from "./export-receipt"
import { hasGraphNotices } from "./graph-notices"
import type definition from "./index"
import { decodeFacts } from "./step-phrase"
import { settlement } from "@loginom-ai-agent/loginom-agent/step-attempts"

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

// What OpenCode's own calls leave to read or answer.
const shownCalls: readonly string[] = ["question", "subagent", "edit", "write", "patch"]

/**
 * Whether a finished turn keeps a call's row outside its closing line: a file to take, a notice about the person's own
 * edits, or a problem that is still open. Everything else opens from the line.
 */
function staysOutside(call: SessionMessageAssistantTool, later: readonly { part: SessionMessageAssistantTool }[]) {
  if (call.state.status !== "completed" && call.state.status !== "error") return true

  if (shownCalls.includes(call.name)) return true

  const metadata = call.state.metadata

  if (confirmedExport(call.name, call.state.status, metadata) || hasGraphNotices(metadata?.loginom)) return true

  // The connection card holds the button the person needs next.
  if (metadata?.loginomHostError !== undefined || metadata?.connectionRequired === true) return true

  // So does the card about saving forbidden in the settings: its button opens Permissions.
  if (call.name === "loginom_dock_prepare" && metadata?.permissionRefusal === "denied") return true

  const facts = Option.getOrUndefined(decodeFacts(metadata?.loginom))
  const failed =
    call.state.status === "error" ||
    metadata?.isError === true ||
    (facts?.state === "settled" && facts.status !== undefined && facts.status !== "SUCCEEDED")

  // A successful turn got past a failure that changed nothing, or one whose node ran well later.
  if (!failed || !facts || facts.step?.outcome === "not_applied") return false

  return !later.some((other) => {
    const settled = settlement(other.part)

    return !!settled && (settled.operation === facts.operationId || (!!facts.node && settled.node === facts.node.guid))
  })
}

type Context = Parameters<Plugin.Setup<typeof definition>>[0]

function setup(
  ctx: Pick<Context, "servers" | "locale" | "t" | "plural"> & {
    add(registry: typeof TurnPresentation, value: TurnPresentation): void
  },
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
            const files = new Map<string, { artifact_id: string; name: string }>()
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

      // A file with its own card above is not named again.
      const line = turnFilesLine(result.summary, new Set<string>(JSON.parse(receiptsKey() ?? "[]")), requested())

      if (!line || (line.key === "export.incompleteTurnFiles" && !useExportLane())) return

      return ctx.t(line.key, { names: new Intl.ListFormat(ctx.locale.locale()).format(line.names) })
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

        // The person agreed on these steps, so all of them stay in sight.
        if (input.planned)
          return {
            kind: "plan",
            label: ctx.t("turn.building"),
            titled: true,
            items: todos.map((todo) => ({
              text: todo.content,
              status: todo.status,
              statusLabel: ctx.t(`turn.building.${todo.status}`),
            })),
          }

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

      let worked = false
      const visibleToolIDs: string[] = []
      const summarizedParts: { messageID: string; partID: string }[] = []

      const calls = input.messages.flatMap((message) =>
        message.content.flatMap((part) => (part.type === "tool" ? [{ messageID: message.id, part }] : [])),
      )

      for (const [index, { messageID, part }] of calls.entries()) {
        if (part.name.startsWith("loginom_")) worked = true

        if (staysOutside(part, calls.slice(index + 1))) visibleToolIDs.push(part.id)
        else summarizedParts.push({ messageID, partID: part.id })
      }

      // Without the finished line nothing could open the folded calls again.
      if (!worked) return { kind: "summary", summarizedParts: [], footer: ExportFooter, visibleToolIDs }

      const seconds = Math.round(input.durationMs / 1000)

      return {
        kind: "summary",
        // Only a turn that ended well keeps this line; the host drops it for a stopped or failed one.
        label:
          seconds < 60
            ? ctx.plural("turn.done.seconds", seconds)
            : ctx.plural("turn.done.minutes", Math.round(seconds / 60)),
        summarizedParts,
        footer: ExportFooter,
        visibleToolIDs,
      }
    },
  })
}

export default setup

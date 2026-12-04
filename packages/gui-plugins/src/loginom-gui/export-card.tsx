import { createLatest, usePlugin } from "@opencode/plugin/gui"
import { Button } from "@opencode/ui/button"
import { actionCardFocusClass, holdActionFocus } from "@opencode/ui/focus"
import { Icon } from "@opencode/ui/icon"
import { isRpcError } from "@opencode/client/promise"
import { Effect, Option, Schedule, Schema } from "effect"
import { createSignal, onCleanup, Show } from "solid-js"
import { canReveal, transition, type RevealEvent, type RevealState } from "./export-card-machine"
import type definition from "./index"
import type { ExportReceipt } from "./export-receipt"

const decodeLocalFile = Schema.decodeUnknownOption(Schema.Struct({ path: Schema.NonEmptyString }))

export function ExportCard(props: { receipt: ExportReceipt; nodeLabel?: string; sessionKey?: string }) {
  const ctx = usePlugin<typeof definition>()
  const desktop = ctx.desktop
  const session = () => {
    const current = ctx.sessions.current()

    if (desktop && current?.server.local && current.key === props.sessionKey) return current
  }

  const size = () =>
    new Intl.NumberFormat(ctx.locale.locale(), { style: "unit", unit: "byte" }).format(props.receipt.bytes)

  const [focus, setFocus] = createSignal(0)
  const refresh = () => setFocus((count) => count + 1)
  window.addEventListener("focus", refresh)
  onCleanup(() => window.removeEventListener("focus", refresh))

  const availability = createLatest(
    () => {
      const current = session()
      if (!current) return

      return {
        session: current,
        receipt: props.receipt,
        focus: focus(),
      }
    },
    async (target, signal) => {
      const { id: sessionID, server } = target.session
      const { artifactId, name } = target.receipt
      const { output } = await Effect.runPromise(
        Effect.tryPromise({
          try: (signal) => server.client.experimental.rpc.session.call(
            {
              rpcID: "loginom.exports",
              method: "localFile",
              sessionID,
              input: { sessionID, artifactId, name },
            },
            { signal },
          ),
          catch: (error) => error,
        }).pipe(
          Effect.retry({
            times: 4,
            schedule: Schedule.exponential("200 millis"),
            while: (error) => isRpcError(error) && error.type === "rpc.unavailable",
          }),
          Effect.timeout("5 seconds"),
        ),
        { signal },
      )
      const file = Option.getOrUndefined(decodeLocalFile(output))

      if (!file || signal.aborted) return

      return {
        sessionKey: target.session.key,
        artifactId,
        name,
        path: file.path,
        exists: await desktop?.reveal(file.path, { checkOnly: true }).catch(() => false),
      }
    },
  )

  const localFile = () => {
    const file = availability.latest

    if (
      !availability.error &&
      file &&
      file.sessionKey === session()?.key &&
      file.artifactId === props.receipt.artifactId &&
      file.name === props.receipt.name
    )
      return file
  }

  const [revealState, setRevealState] = createSignal<RevealState>({ type: "idle" })
  const lifetime = new AbortController()
  const signal = AbortSignal.any([ctx.signal, lifetime.signal])

  const dispatch = (event: RevealEvent) => {
    const current = revealState()
    const next = transition(current, event)

    if (next === current) return false

    setRevealState(next)

    return true
  }

  onCleanup(() => {
    dispatch({ type: "dispose" })
    lifetime.abort()
  })

  let card: HTMLDivElement | undefined

  const reveal = async () => {
    const file = localFile()

    if (!desktop || !file?.exists || signal.aborted || !canReveal(revealState())) return

    const request = { path: file.path }

    const finishFocus = holdActionFocus(card)
    dispatch({ type: "open", request })

    const opened = await Effect.runPromise(
      Effect.tryPromise(() => desktop.reveal(request.path)).pipe(
        Effect.timeout("8 seconds"),
        Effect.orElseSucceed(() => false),
      ),
      { signal },
    ).catch(() => false)

    if (!dispatch({ type: "settled", request })) return
    finishFocus()
    if (opened || signal.aborted || localFile()?.path !== request.path) return

    refresh()
    ctx.toast.show({ title: ctx.t("export.unavailable"), variant: "error" })
  }

  return (
    <div
      ref={card}
      tabIndex={-1}
      role="group"
      aria-label={props.receipt.name}
      class={`ms-7 mt-1 flex min-w-0 max-w-full items-start gap-2 rounded-md border border-v2-border-border-base p-2 ${actionCardFocusClass}`}
    >
      <Icon name="file-document" class="shrink-0 text-v2-icon-icon-muted" />
      <div class="min-w-0 break-words">
        <div class="font-medium text-v2-text-text-base">{props.receipt.name}</div>
        <Show when={props.nodeLabel}>{(name) => <div>{ctx.t("export.node", { name: name() })}</div>}</Show>
        <div>{ctx.t("export.path", { path: props.receipt.destination })}</div>
        <div>{size()}</div>
        <Show when={localFile()}>
          {(file) => (
            <Button
              data-primary-action
              variant="ghost"
              size="small"
              class="mt-1"
              disabled={!file().exists || !canReveal(revealState())}
              title={!file().exists && !availability.loading ? ctx.t("export.unavailable") : undefined}
              onClick={() => void reveal()}
            >
              {ctx.t("export.reveal")}
            </Button>
          )}
        </Show>
      </div>
    </div>
  )
}

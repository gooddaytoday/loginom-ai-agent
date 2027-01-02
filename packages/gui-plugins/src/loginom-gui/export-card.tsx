import { createLatest, usePlugin } from "@opencode/plugin/gui"
import { Button } from "@opencode/ui/button"
import { actionCardFocusClass, holdActionFocus } from "@opencode/ui/focus"
import { Icon } from "@opencode/ui/icon"
import { isRpcError } from "@opencode/client/promise"
import { Effect, Option, Schedule, Schema } from "effect"
import { createSignal, onCleanup, Show } from "solid-js"
import {
  canDownload,
  canReveal,
  download,
  transition,
  type DownloadEvent,
  type DownloadState,
  type RevealEvent,
  type RevealState,
} from "./export-card-machine"
import type definition from "./index"
import { fileSize, type ExportReceipt } from "./export-receipt"

const decodeLocalFile = Schema.decodeUnknownOption(
  Schema.Struct({ path: Schema.NonEmptyString, sent: Schema.optionalKey(Schema.Literal(true)) }),
)

export function ExportCard(props: { receipt: ExportReceipt; sessionKey?: string }) {
  const ctx = usePlugin<typeof definition>()
  const desktop = ctx.desktop
  const session = () => {
    const current = ctx.sessions.current()

    if ((!desktop || current?.server.local) && current?.key === props.sessionKey) return current
  }

  const size = () => {
    const { unit, value } = fileSize(props.receipt.bytes)
    const number = new Intl.NumberFormat(ctx.locale.locale())

    if (unit === "byte")
      return new Intl.NumberFormat(ctx.locale.locale(), { style: "unit", unit: "byte" }).format(value)

    return ctx.t(unit === "kilobyte" ? "export.kilobytes" : "export.megabytes", { size: number.format(value) })
  }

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

      // A browser can take the file only from the web service, which sends it. Desktop finds it on this computer.
      if (!file || signal.aborted || (!desktop && !file.sent)) return

      return {
        sessionKey: target.session.key,
        artifactId,
        name,
        path: file.path,
        exists: desktop ? await desktop.reveal(file.path, { checkOnly: true }).catch(() => false) : true,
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

  const [downloadState, setDownloadState] = createSignal<DownloadState>({ type: "idle" })
  const downloadEvent = (event: DownloadEvent) => setDownloadState((state) => download(state, event))
  const saved = () => {
    const state = downloadState()
    if (state.type === "saved") return state.path
  }

  const save = async () => {
    const current = session()

    if (!current || !localFile()?.exists || signal.aborted || !canDownload(downloadState())) return

    const request = {}
    const finishFocus = holdActionFocus(card)
    downloadEvent({ type: "start", request })

    const result = await Effect.runPromise(
      Effect.tryPromise((signal) =>
        current.server.client.experimental.rpc.session.call(
          {
            rpcID: "loginom.exports",
            method: "download",
            sessionID: current.id,
            input: { sessionID: current.id, artifactId: props.receipt.artifactId, name: props.receipt.name },
          },
          { signal },
        ),
      ).pipe(
        Effect.map((response) => Option.getOrUndefined(decodeLocalFile(response.output))),
        Effect.timeout("60 seconds"),
        Effect.orElseSucceed(() => undefined),
      ),
      { signal },
    ).catch(() => undefined)

    if (signal.aborted) return
    downloadEvent(result ? { type: "saved", request, path: result.path } : { type: "failed", request })
    finishFocus()
  }

  const reveal = async () => {
    const path = saved()

    if (!desktop || !path || signal.aborted || !canReveal(revealState())) return

    const request = { path }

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
    if (opened || signal.aborted || saved() !== request.path) return

    downloadEvent({ type: "missing" })
    ctx.toast.show({ title: ctx.t("export.moved"), variant: "error" })
  }

  return (
    <div
      ref={card}
      tabIndex={-1}
      role="group"
      aria-label={props.receipt.name}
      class={`ms-7 mt-1 flex min-w-0 max-w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-v2-border-border-base p-2 ${actionCardFocusClass}`}
    >
      <Icon name="file-document" class="shrink-0 text-v2-icon-icon-muted" />
      <div
        class="min-w-0 flex-1 break-words font-medium text-v2-text-text-base"
        title={ctx.t("export.path", { path: props.receipt.destination })}
      >
        {props.receipt.name}
      </div>
      <div class="shrink-0 text-v2-text-text-muted">{size()}</div>
      <Show when={localFile()}>
        {(file) => (
          <Show
            when={saved()}
            fallback={
              <>
                <Button
                  data-primary-action
                  variant="neutral"
                  size="small"
                  class="shrink-0"
                  disabled={!file().exists || !canDownload(downloadState())}
                  title={!file().exists && !availability.loading ? ctx.t("export.unavailable") : undefined}
                  onClick={() => void save()}
                >
                  {ctx.t(
                    downloadState().type === "downloading"
                      ? "export.downloading"
                      : downloadState().type === "failed"
                        ? "export.retry"
                        : "export.download",
                  )}
                </Button>
                <Show when={downloadState().type === "failed"}>
                  <div role="alert" class="basis-full">
                    {ctx.t("export.downloadFailed")}
                  </div>
                </Show>
              </>
            }
          >
            <Show when={desktop}>
              <Button
                data-primary-action
                variant="neutral"
                size="small"
                class="shrink-0"
                disabled={!canReveal(revealState())}
                onClick={() => void reveal()}
              >
                {ctx.t("export.show")}
              </Button>
            </Show>
            <div role="status" class="basis-full text-v2-text-text-muted">
              {ctx.t("export.downloaded", { name: saved()!.split(/[\\/]/).at(-1)! })}
            </div>
          </Show>
        )}
      </Show>
    </div>
  )
}

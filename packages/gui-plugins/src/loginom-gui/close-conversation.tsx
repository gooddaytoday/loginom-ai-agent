import { isSessionNotFoundError, type OpenCodeClient } from "@opencode/client/promise"
import {
  PackageActionReply,
  PackageCloseRecord,
  PackageSnapshot,
  packageStateRpc,
} from "@loginom-ai-agent/loginom-agent/package-state-contract"
import type { Plugin } from "@opencode/plugin/gui"
import { BeforeSessionClose, BuiltinSlot, type SessionCloseTarget } from "@opencode/plugin/gui/builtin"
import { Button } from "@opencode/ui/button"
import { useDialogLayer } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { Option, Schema } from "effect"
import { createSignal, onCleanup, Show } from "solid-js"
import { transitionClose, type CloseDecision, type CloseEvent, type CloseState } from "./close/machine"
import type definition from "./index"

type Context = Parameters<Plugin.Setup<typeof definition>>[0]

const readSnapshot = Schema.decodeUnknownPromise(PackageSnapshot)

const readReply = Schema.decodeUnknownPromise(PackageActionReply)

const isMissingRpc = Schema.is(Schema.Struct({ type: Schema.Literals(["rpc.unavailable", "rpc.method_not_found"]) }))

const readRecord = Schema.decodeUnknownOption(Schema.Struct({ lastClose: PackageCloseRecord }))

const packageName = (path: string) => path.split(/[/\\]/).pop() ?? path

const setup: Plugin.Setup<typeof definition> = (ctx) => {
  const activeRequests = new Set<string>()
  const supported = new WeakSet<OpenCodeClient>()
  const { signal } = ctx

  const check = async (target: SessionCloseTarget) => {
    const server = ctx.servers.get(target.server)

    if (!server) return true

    const client = server.client

    const session = await (server.data.session.get(target.sessionID) ??
      client.session.get({ sessionID: target.sessionID }, { signal }))

    if (signal.aborted) return false
    const options = { location: session.location, signal }
    const input = { sessionID: target.sessionID }

    const state = await client
      .rpc(packageStateRpc)
      .snapshot(input, options)
      .then(readSnapshot)
      .catch(async (error) => {
        if (!isMissingRpc(error) || supported.has(client)) throw error
        const inventory = await client.plugin.list({ location: session.location }, { signal })

        if (inventory.data.some((plugin) => plugin.id === "loginom.product")) throw error
      })

    if (signal.aborted || server.client !== client) return false

    if (!state) return true
    supported.add(client)

    if (state.staleForSeconds != null) return failure(ctx, "close.stateFailed")

    if (state.open === false) return true

    if (state.open !== true || state.modified === null) return failure(ctx, "close.stateFailed")

    const close = (decision: CloseDecision | "clean") =>
      client
        .rpc(packageStateRpc)
        .close({ ...input, path: state.path, decision }, options)
        .then(readReply)

    if (!state.modified) {
      const result = await close("clean").catch(() => undefined)

      return !signal.aborted && (result?.status === "closed" || failure(ctx, "close.failed"))
    }

    return ask(ctx, {
      name: state.path === null ? ctx.t("close.untitledPackage") : packageName(state.path),
      title: session.title?.trim() || ctx.t("close.untitledConversation"),
      path: state.path,
      close,
    })
  }

  ctx.add(BeforeSessionClose, {
    async check(target) {
      const key = `${target.server}\n${target.sessionID}`

      if (activeRequests.has(key)) return false
      activeRequests.add(key)

      try {
        return await check(target)
      } catch (error) {
        if (signal.aborted) return false

        if (isSessionNotFoundError(error)) return true

        return failure(ctx, "close.stateFailed")
      } finally {
        activeRequests.delete(key)
      }
    },
  })

  ctx.add(BuiltinSlot, {
    at: "session.timeline.end",
    render: (input) => {
      const record = () => {
        const current = input.session
        const loginom = current.server.data.session.get(current.id)?.metadata?.loginom

        return Option.getOrUndefined(readRecord(loginom))?.lastClose
      }

      return (
        <Show when={record()}>
          {(value) => {
            const label = () => {
              const decision = value()

              return decision.decision === "save"
                ? ctx.t("close.savedNote", { package: packageName(decision.path) })
                : ctx.t("close.discardedNote")
            }

            return <p class="mx-auto w-full max-w-session px-4 py-2 text-center text-text-weak">{label()}</p>
          }}
        </Show>
      )
    },
  })
}

function failure(ctx: Context, message: "close.stateFailed" | "close.failed") {
  ctx.toast.show({ variant: "error", title: ctx.t(message), description: ctx.t("close.keptOpen") })

  return false
}

function ask(
  ctx: Context,
  input: {
    name: string
    path: string | null
    title: string
    close: (decision: CloseDecision) => Promise<typeof PackageActionReply.Type>
  },
) {
  const answer = Promise.withResolvers<boolean>()
  const cancel = () => answer.resolve(false)
  ctx.signal.addEventListener("abort", cancel, { once: true })

  ctx.dialogs.open((dialog) => {
    const layer = useDialogLayer()
    const [state, setState] = createSignal<CloseState>({ kind: "confirming" })
    const busy = () => state().kind === "pending"

    const dispatch = (event: CloseEvent) => {
      const previous = state()
      const next = transitionClose(previous, event, input.path)

      if (next === previous) return
      setState(next)

      if (next.kind === "pending") {
        void input
          .close(next.decision)
          .catch(() => undefined)
          .then((reply) => {
            dispatch(layer?.closing() || ctx.signal.aborted ? { type: "disposed" } : { type: "completed", reply })
          })

        return
      }

      if (next.kind === "failed") {
        void ctx.dialogs.alert({
          title: ctx.t(next.decision === "save" ? "close.saveFailed" : "close.failed"),
          description: ctx.t("close.keptOpen"),
        })
      }

      answer.resolve(next.kind === "closed")

      if (event.type !== "disposed") dialog.close()
    }

    onCleanup(() => dispatch({ type: "disposed" }))

    return (
      <Dialog
        fit
        preventBackdropDismiss={busy()}
        preventEscapeDismiss={busy()}
        containerClass="!max-w-[calc(100vw-32px)]"
      >
        <DialogHeader hideClose>
          <DialogTitleGroup
            title={ctx.t("close.title")}
            description={ctx.t("close.message", { package: input.name, conversation: input.title })}
          />
        </DialogHeader>
        <DialogBody>
          <div class="flex flex-wrap items-center gap-2 px-4 pb-4">
            <Button variant="contrast" disabled={busy()} onClick={() => dispatch({ type: "choose", decision: "save" })}>
              {ctx.t("close.save")}
            </Button>
            <Button
              variant="neutral"
              disabled={busy()}
              onClick={() => dispatch({ type: "choose", decision: "discard" })}
            >
              {ctx.t("close.discard")}
            </Button>
            <Button variant="ghost" autofocus disabled={busy()} onClick={() => dispatch({ type: "cancel" })}>
              {ctx.t("close.cancel")}
            </Button>
            <Show when={busy()}>
              <span class="w-full text-text-weak" role="status">
                {ctx.t("close.pending")}
              </span>
            </Show>
          </div>
        </DialogBody>
      </Dialog>
    )
  })

  return answer.promise.finally(() => ctx.signal.removeEventListener("abort", cancel))
}

export default setup

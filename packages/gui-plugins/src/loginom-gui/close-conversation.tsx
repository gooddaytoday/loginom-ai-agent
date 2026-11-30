import { isSessionNotFoundError } from "@opencode/client/promise"
import {
  PackageActionReply,
  PackageCloseRecord,
  PackageSnapshot,
  packageStateRpc,
} from "@loginom-ai-agent/loginom-agent/package-state-contract"
import type { Plugin } from "@opencode/plugin/gui"
import { BeforeSessionClose, BuiltinSlot, type SessionCloseTarget } from "@opencode/plugin/gui/builtin"
import { Button } from "@opencode/ui/button"
import { Dialog, DialogBody, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { Option, Schema } from "effect"
import { createSignal, onCleanup, Show } from "solid-js"
import {
  acceptsCloseReply,
  transitionClose,
  type CloseDecision,
  type CloseEvent,
  type CloseState,
} from "./close/machine"
import type definition from "./index"

type Context = Parameters<Plugin.Setup<typeof definition>>[0]

const readSnapshot = Schema.decodeUnknownPromise(PackageSnapshot)

const readReply = Schema.decodeUnknownPromise(PackageActionReply)

const readRecord = Schema.decodeUnknownOption(Schema.Struct({ lastClose: PackageCloseRecord }))

const packageName = (path: string) => path.split(/[/\\]/).pop() ?? path

type PackageClose = {
  title: string
  path: string | null
  modified: boolean
  close: (decision: CloseDecision | "clean") => Promise<typeof PackageActionReply.Type>
}

const setup: Plugin.Setup<typeof definition> = (ctx) => {
  const activeRequests = new Set<string>()

  const snapshot = async (
    target: SessionCloseTarget,
    signal: AbortSignal,
  ): Promise<PackageClose | false | undefined> => {
    const server = ctx.servers.get(target.server)

    if (!server) return
    const client = server.client

    try {
      const session = await (server.data.session.get(target.sessionID) ??
        client.session.get({ sessionID: target.sessionID }, { signal }))

      if (signal.aborted || server.client !== client) return false
      const options = { location: session.location, signal }
      const inventory = await client.plugin.list({ location: session.location }, { signal })

      if (signal.aborted || server.client !== client) return false

      if (!inventory.data.some((plugin) => plugin.id === "loginom.product")) return
      const rpc = client.rpc(packageStateRpc)
      const input = { sessionID: target.sessionID }
      const state = await rpc.snapshot(input, options).then(readSnapshot)

      if (signal.aborted || server.client !== client) return false

      if (state.staleForSeconds === null && state.open === false) return

      if (state.staleForSeconds !== null || state.open !== true || state.modified === null || state.targetId === null)
        return failure(ctx)

      const { path, targetId, modified } = state

      return {
        title: session.title?.trim() || ctx.t("close.untitledConversation"),
        path,
        modified,
        close: (decision) =>
          server.client === client
            ? rpc.close({ ...input, path, targetId, decision }, options).then(readReply)
            : Promise.resolve({ status: "blocked" }),
      }
    } catch (error) {
      if (signal.aborted) return false

      if (isSessionNotFoundError(error)) return

      return failure(ctx)
    }
  }

  ctx.add(BeforeSessionClose, {
    async prepare(input) {
      const signal = AbortSignal.any([ctx.signal, input.signal])
      const targets = new Map(input.targets.map((target) => [`${target.server}\n${target.sessionID}`, target]))

      if (signal.aborted || [...targets.keys()].some((key) => activeRequests.has(key))) return false

      for (const key of targets.keys()) activeRequests.add(key)

      signal.addEventListener(
        "abort",
        () => {
          for (const key of targets.keys()) activeRequests.delete(key)
        },
        { once: true },
      )

      const packages: PackageClose[] = []

      for (const target of targets.values()) {
        const candidate = await snapshot(target, signal)

        if (signal.aborted || candidate === false) return false

        if (candidate) packages.push(candidate)
      }

      if (!packages.length) return
      const dirty = packages.filter((item) => item.modified)
      const decisions = new Map<PackageClose, CloseDecision>()

      for (const item of dirty) {
        const decision = await ask(ctx, item, signal, item === dirty.at(-1))

        if (signal.aborted || !decision) return false
        decisions.set(item, decision)
      }

      return async () => {
        for (const item of packages) {
          if (signal.aborted) return false
          const decision = decisions.get(item) ?? "clean"
          const reply = await item.close(decision).catch(() => undefined)

          if (signal.aborted) return false

          if (acceptsCloseReply(reply, decision, item.path)) continue

          void ctx.dialogs.alert({
            title: ctx.t(decision === "save" ? "close.saveFailed" : "close.failed"),
            description: ctx.t(reply?.status === "needs_destination" ? "close.needsDestination" : "close.keptOpen"),
          })

          return false
        }

        return true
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

function failure(ctx: Context): false {
  ctx.toast.show({ variant: "error", title: ctx.t("close.stateFailed"), description: ctx.t("close.keptOpen") })

  return false
}

function ask(ctx: Context, input: PackageClose, signal: AbortSignal, last: boolean) {
  const answer = Promise.withResolvers<CloseDecision | undefined>()
  const cancel = () => answer.resolve(undefined)

  if (signal.aborted) return Promise.resolve(undefined)

  const handle = ctx.dialogs.open((dialog) => {
    const [state, setState] = createSignal<CloseState>({ kind: "confirming" })
    const busy = () => last && state().kind === "approved"

    const dispatch = (event: CloseEvent) => {
      const previous = state()
      const next = transitionClose(previous, event)

      if (next === previous) return
      setState(next)

      if (next.kind === "approved") answer.resolve(next.decision)
      else cancel()

      if (!busy()) dialog.close()
    }

    onCleanup(cancel)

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
            description={ctx.t("close.message", {
              package: input.path === null ? ctx.t("close.untitledPackage") : packageName(input.path),
              conversation: input.title,
            })}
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

  signal.addEventListener(
    "abort",
    () => {
      cancel()
      handle.close()
    },
    { once: true },
  )

  return answer.promise
}

export default setup

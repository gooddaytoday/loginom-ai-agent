import { isServiceUnavailableError, isSessionNotFoundError } from "@opencode/client/promise"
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
  target: SessionCloseTarget
  title: string
  path: string | null
  modified: boolean
  close: (decision: CloseDecision | "clean") => Promise<typeof PackageActionReply.Type>
  prepareDiscard: () => Promise<() => Promise<typeof PackageActionReply.Type>>
}

const setup: Plugin.Setup<typeof definition> = (ctx) => {
  const activeRequests = new Set<string>()

  const product = async (target: SessionCloseTarget, signal: AbortSignal) => {
    const server = ctx.servers.get(target.server)

    if (!server) throw new Error("Missing conversation server")

    const client = server.client

    const session = await (server.data.session.get(target.sessionID) ??
      client.session.get({ sessionID: target.sessionID }, { signal }))

    const location = { location: session.location }

    const installed = async () =>
      (await client.plugin.list(location, { signal })).data.some((plugin) => plugin.id === "loginom.product")

    let supported = await installed()

    // Location registrations can appear one at a time. Provider listing waits for activation.
    if (!supported) {
      const waitForActivation = () => client.provider.list(location, { signal })

      try {
        await waitForActivation()
      } catch (error) {
        if (!isServiceUnavailableError(error)) throw error

        signal.throwIfAborted()
        await waitForActivation()
      }

      supported = await installed()
    }

    signal.throwIfAborted()

    if (server.client !== client) throw new Error("Conversation server changed")

    if (supported) return { server, client, session }
  }

  const snapshot = async (
    target: SessionCloseTarget,
    signal: AbortSignal,
  ): Promise<PackageClose | false | undefined> => {
    try {
      const connection = await product(target, signal)

      if (!connection) return

      const { server, client, session } = connection
      const options = { location: session.location, signal }
      const rpc = client.rpc(packageStateRpc)
      const input = { sessionID: target.sessionID }
      const state = await rpc.snapshot(input, options).then(readSnapshot)

      if (signal.aborted || server.client !== client) return false

      if (state.staleForSeconds === null && state.open === false) return

      if (state.staleForSeconds !== null || state.open !== true || state.modified === null || !state.targetId)
        return failure(ctx)

      const { path, targetId, modified } = state

      return {
        target,
        title: session.title?.trim() || ctx.t("close.untitledConversation"),
        path,
        modified,
        close: (decision) =>
          server.client === client
            ? rpc.close({ ...input, path, targetId, decision }, options).then(readReply)
            : Promise.resolve({ status: "blocked" }),
        async prepareDiscard() {
          if (server.client !== client) throw new Error("Conversation server changed")
          const ticket = await rpc.prepareDiscard({ ...input, path, targetId }, options)

          return () =>
            server.client === client
              ? rpc.discardRemoved({ ticket }, { location: session.location, signal: ctx.signal }).then(readReply)
              : Promise.resolve({ status: "blocked" })
        },
      }
    } catch (error) {
      if (signal.aborted) return false

      if (isSessionNotFoundError(error)) return

      return failure(ctx)
    }
  }

  async function prepare(input: Parameters<BeforeSessionClose["prepare"]>[0], removal: boolean) {
    const signal = AbortSignal.any([ctx.signal, input.signal])
    const key = (target: SessionCloseTarget) => `${target.server}\n${target.sessionID}`
    const targets = new Map(input.targets.map((target) => [key(target), target]))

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

    const deferred = new Map<PackageClose, Awaited<ReturnType<PackageClose["prepareDiscard"]>>>()

    function selectedPackages(group: readonly SessionCloseTarget[]) {
      const selected = new Set(group.map(key))
      return packages.filter((item) => selected.has(key(item.target)))
    }

    function accepted(item: PackageClose, decision: CloseDecision | "clean", reply?: typeof PackageActionReply.Type) {
      if (acceptsCloseReply(reply, decision, item.path)) return true

      void ctx.dialogs.alert({
        title: ctx.t(decision === "save" ? "close.saveFailed" : "close.failed"),
        description: ctx.t(reply?.status === "needs_destination" ? "close.needsDestination" : "close.keptOpen"),
      })

      return false
    }

    return {
      async beforeRemove(group: readonly SessionCloseTarget[]) {
        for (const item of selectedPackages(group)) {
          if (signal.aborted) return false
          const decision = decisions.get(item) ?? "clean"
          if (removal && decision === "discard") {
            const finish = await item.prepareDiscard().catch(() => undefined)
            if (signal.aborted) return false
            if (!finish) return accepted(item, decision)
            deferred.set(item, finish)
            continue
          }

          const reply = await item.close(decision).catch(() => undefined)
          if (signal.aborted || !accepted(item, decision, reply)) return false
        }

        return true
      },
      async afterRemove(group: readonly SessionCloseTarget[]) {
        let complete = true

        for (const item of selectedPackages(group)) {
          const finish = deferred.get(item)
          if (!finish) continue
          deferred.delete(item)
          const reply = await finish().catch(() => undefined)
          if (!accepted(item, "discard", reply)) complete = false
        }

        return complete
      },
    }
  }

  ctx.add(BeforeSessionClose, {
    async requiresTree(target, signal) {
      return !!(await product(target, AbortSignal.any([ctx.signal, signal])))
    },
    async prepare(input) {
      const decisions = await prepare(input, false)
      return decisions ? () => decisions.beforeRemove(input.targets) : decisions
    },
    prepareRemoval: (input) => prepare(input, true),
  })

  ctx.add(BuiltinSlot, {
    at: "session.timeline.end",
    render: (input) => {
      const record = () => {
        const current = input.session
        const loginom = current.server.data.session.get(current.id)?.metadata?.loginom

        const close = Option.getOrUndefined(readRecord(loginom))?.lastClose

        if (close?.sessionID === current.id) return close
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

import { packageAccessRpc } from "@loginom-ai-agent/loginom-agent/package-access"
import { PackageActionReply, PackageSnapshot, packageStateRpc } from "@loginom-ai-agent/loginom-agent/package-state-contract"
import { packageVariablesRpc } from "@loginom-ai-agent/loginom-agent/package-variables"
import { PackageAccess, PackageRecheck } from "@loginom-ai-agent/loginom-host/package-access"
import { StoredPackage } from "@loginom-ai-agent/loginom-host/package-folder"
import { createKeyed, createLatest, Slot, type MountedSession, type Plugin } from "@opencode/plugin/gui"
import { BuiltinSlot } from "@opencode/plugin/gui/builtin"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { Menu } from "@opencode/ui/menu"
import { Effect, Schema } from "effect"
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { confirmWindowClose } from "./close-conversation"
import type { CloseDecision } from "./close/machine"
import { LoginomWindow, type WindowFeedback } from "./contract"
import { copyText, reportUnavailableCopy, samePackage } from "./copy"
import type definition from "./index"
import { PackageSchema } from "./package-schema/contract"
import { locateSavedNode } from "./package-schema/machine"
import type setupPackageSchema from "./package-schema/renderer"
import { watchVariables } from "./package-selection"
import { PackageVariables } from "./package-variables"
import { copyAttempt, initial, initialCopy, lastSave, nextLeavingWindow, packageTitle, savedState, transitionCopy, updatePackage, windowInSight, windowOpening } from "./package-window-machine"
import { WindowList, Windows, type ListedWindow } from "./package-window-rpc"
import { showWindowFeedback } from "./window-renderer"
import { windowTarget } from "./window-request"

const decodeSnapshot = Schema.decodeUnknownSync(PackageSnapshot)

const decodeCloseReply = Schema.decodeUnknownPromise(PackageActionReply)

const decodeAccess = Schema.decodeUnknownSync(PackageAccess)

const decodeWindows = Schema.decodeUnknownSync(WindowList)

const pollDelay = 2_000

const accessRetryDelays = [0, 2_000, 4_000]

const freshRetryDelays = [0, 500, 1_500]

function observe(session: MountedSession, busy: () => boolean, locale: () => string) {
  const lifetime = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const [copyState, setCopyState] = createSignal(initialCopy)
  const dispatchCopy = (event: Parameters<typeof transitionCopy>[1]) => setCopyState((state) => transitionCopy(state, event))

  onCleanup(() => {
    dispatchCopy({ type: "disposed" })
    lifetime.abort()
    clearTimeout(timer)
  })

  const [revision, refresh] = createSignal(0)
  const [state, setState] = createSignal(initial)
  const target = { sessionID: session.id }

  const request = (signal: AbortSignal, sessionID = session.id, location = session.location) => ({
    location,
    headers: { "x-opencode-session": sessionID },
    signal: AbortSignal.any([signal, lifetime.signal, AbortSignal.timeout(8_000)]),
  })

  const freshPath = () => {
    const current = state()

    if (current.type === "fresh" && current.snapshot.open) return current.snapshot.path
  }

  const access = createLatest(freshPath, async (packagePath, signal) => {
    const input = { ...target, packagePath }

    if (!Schema.is(PackageRecheck)(input)) return

    for (const delay of accessRetryDelays) {
      if (delay) await Effect.runPromise(Effect.sleep(delay), { signal })

      if (signal.aborted || lifetime.signal.aborted || !session.location || freshPath() !== packagePath) return

      const result = await session.server.client
        .rpc(packageAccessRpc)
        .recheck(input, request(signal))
        .then(decodeAccess)
        .catch(() => undefined)

      if (result?.packagePath === packagePath && result.kind !== "unavailable") return result
    }
  })

  async function locationFor(sessionID: string, signal: AbortSignal) {
    if (sessionID === session.id) return session.location
    const cached = session.server.data.session.get(sessionID)

    return (cached ?? (await session.server.client.session.get({ sessionID }, { signal }).catch(() => undefined)))
      ?.location
  }

  function readSnapshot(sessionID: string, options: ReturnType<typeof request>) {
    return session.server.client
      .rpc(packageStateRpc)
      .snapshot({ sessionID }, options)
      .then(decodeSnapshot)
      .catch(() => undefined)
  }

  // While another read of the same window runs, Host repeats its previous answer. That answer decides nothing, so ask again.
  async function readFresh(sessionID: string, options: ReturnType<typeof request>) {
    let last: Awaited<ReturnType<typeof readSnapshot>>
    for (const delay of freshRetryDelays) {
      if (delay) await Effect.runPromise(Effect.sleep(delay), { signal: options.signal }).catch(() => undefined)

      if (options.signal.aborted) return

      last = await readSnapshot(sessionID, options)

      if (!last || last.staleForSeconds === null) return last
    }

    if (last?.unfinished) return last
  }

  function list(signal: AbortSignal) {
    return session.server.client
      .rpc(Windows)
      .list(
        // The panel in the Loginom window speaks the language of the chat.
        { locale: locale() === "ru" ? "ru" : "en" },
        {
          location: session.location,
          signal: AbortSignal.any([signal, lifetime.signal, AbortSignal.timeout(8_000)]),
        },
      )
      .then(decodeWindows)
      .catch(() => undefined)
  }

  async function sameWindow(window: ListedWindow, signal: AbortSignal) {
    const latest = await list(signal)

    if (signal.aborted) return false

    if (
      latest?.some(
        (entry) =>
          entry.sessionID === window.sessionID &&
          entry.generation === window.generation &&
          entry.openedAt === window.openedAt,
      )
    ) return true

    refresh((value) => value + 1)

    return false
  }

  const listed = createLatest(
    () => (session.location && session.server.connected ? `${revision()} ${locale()}` : undefined),
    async (_revision, signal) => {
      const client = session.server.client
      const directory = session.location?.directory
      const windows = await list(signal)

      return { windows, matches: () => session.server.client === client && session.location?.directory === directory }
    },
  )

  const windows = () => {
    const current = listed.latest

    if (current?.matches()) return current.windows
  }

  createKeyed(
    windows,
    (entries) => {
      const data = session.server.data.session

      for (const entry of entries)
        if (!data.get(entry.sessionID)) void data.sync(entry.sessionID).catch(() => undefined)
    },
  )
  createKeyed(
    () => session.server.client,
    (client) => {
      refresh((value) => value + 1)
      onCleanup(
        client.rpc(Windows).events.on("changed", () => {
          refresh((value) => value + 1)
        }),
      )
    },
  )

  async function poll() {
    const location = session.location

    if (!location || !session.server.connected) {
      setState((previous) => (previous.type === "loading" ? previous : updatePackage(previous, undefined, Date.now())))

      return
    }

    const snapshot = await readSnapshot(session.id, request(lifetime.signal))

    if (lifetime.signal.aborted) return

    setState((previous) => updatePackage(previous, snapshot, Date.now()))
  }

  function tick() {
    void poll().finally(() => {
      if (!lifetime.signal.aborted) timer = setTimeout(tick, pollDelay)
    })
  }

  tick()

  return {
    visit: session.visit,
    state,
    busy,
    dispatchCopy,
    copyAttempt: () => copyAttempt(copyState()),
    async readCopy(signal: AbortSignal) {
      if (!session.location || !session.server.connected) return

      const options = request(signal)
      const snapshot = await readSnapshot(session.id, options)

      if (!options.signal.aborted && snapshot?.staleForSeconds === null) return snapshot.copy
    },
    readOnly() {
      const current = access.latest

      if (access.loading || access.error || !current || current.packagePath !== freshPath()) return false

      return (
        current.kind === "read_only" ||
        current.kind === "other_conversation" ||
        current.kind === "other_loginom_session"
      )
    },
    windows,
    refreshWindows: () => refresh((value) => value + 1),
    async peerSaveStatus(window: ListedWindow, signal: AbortSignal) {
      if (!window.package) return

      const location = await locationFor(
        window.sessionID,
        AbortSignal.any([signal, lifetime.signal, AbortSignal.timeout(8_000)]),
      )

      if (!location || signal.aborted || lifetime.signal.aborted) return

      const snapshot = await readSnapshot(window.sessionID, request(signal, window.sessionID, location))

      if (snapshot?.open && snapshot.staleForSeconds === null && snapshot.path === window.package.path)
        return savedState(snapshot)
    },
    async packageToClose(window: ListedWindow, title: string, signal: AbortSignal) {
      const { sessionID } = window
      const client = session.server.client
      const readSignal = AbortSignal.any([signal, AbortSignal.timeout(8_000)])
      const location = await locationFor(sessionID, readSignal)

      if (!location || readSignal.aborted || client !== session.server.client) return

      const state = await readFresh(sessionID, request(readSignal, sessionID, location))

      if (
        !state ||
        !state.unfinished &&
          (state.open !== (window.package !== null) || state.path !== (window.package?.path ?? null))
      ) return

      const { unfinished = false, modified } = state
      const targetId = unfinished ? undefined : state.targetId

      if (!unfinished && state.open && (modified === null || !targetId)) return

      if (!(await sameWindow(window, readSignal)) || client !== session.server.client) return

      return {
        title,
        path: window.package?.path ?? null,
        modified: unfinished || state.open === true && modified === true,
        unfinished,
        async close(decision: CloseDecision | "clean") {
          if (!(await sameWindow(window, signal)) || client !== session.server.client) return

          const target = { sessionID, path: window.package?.path ?? null, identity: { generation: window.generation, openedAt: window.openedAt } }
          const rpc = client.rpc(packageStateRpc)
          const options = { location, signal }

          return rpc.close({ ...target, decision, ...(targetId && { targetId }) }, options).then(decodeCloseReply)
        },
      }
    },
    async targetFor(window: ListedWindow) {
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(8_000)])
      const location = await locationFor(window.sessionID, signal)
      const input = windowTarget({ id: window.sessionID, pending: false, location })

      if (!input) return

      if (!(await sameWindow(window, signal))) return

      if (!lifetime.signal.aborted)
        return {
          ...input,
          identity: { generation: window.generation, openedAt: window.openedAt },
          fromSessionID: session.id,
        }
    },
    signal: lifetime.signal,
  }
}

export function registerPackageWindows(
  ctx: Parameters<Plugin.Setup<typeof definition>>[0],
  busy: () => boolean,
  pane: Pick<ReturnType<typeof setupPackageSchema>, "openNode" | "toggleBeside" | "besideOpen">,
) {
  const [observation, setObservation] = createSignal<ReturnType<typeof observe>>()
  const [closing, setClosing] = createSignal(false)
  const asked = new Set<string>()
  const ipc = ctx.use(LoginomWindow)
  createKeyed(
    () => {
      const session = ctx.sessions.current()

      if (session && !session.pending) return session
    },
    (session) => setObservation(observe(session, busy, ctx.locale.locale)),
    {
      equals: (previous, next) => previous.visit === next.visit && previous.directory === next.directory,
      otherwise: () => setObservation(undefined),
    },
  )

  function data(input: { session: MountedSession; active?: boolean }) {
    const current = observation()

    if (input.active !== false && current?.visit === input.session.visit) return current
  }

  function time(value: number) {
    return new Intl.DateTimeFormat(ctx.locale.locale(), { dateStyle: "short", timeStyle: "medium" }).format(value)
  }

  ctx.add(BuiltinSlot, {
    at: "session.header.below",
    render(input) {
      const current = () => data(input)
      const status = () => current()?.state()

      const window = () =>
        current()
          ?.windows()
          ?.find((item) => item.sessionID === input.session.id)

      const snapshot = () => {
        const value = status()

        if (value && "snapshot" in value) return value.snapshot
      }

      const variableTarget = createMemo(
        () => {
          const session = input.session
          const observer = current()
          const item = window()
          const observed = snapshot()
          const location = session.location
          const path = observed?.path

          if (!observer || !session.server.connected || !location || !observed?.open || !path || item?.package?.path !== path)
            return

          const stored = { path, generation: item.generation }

          if (!Schema.is(StoredPackage)(stored)) return

          return {
            input: stored,
            client: session.server.client,
            location,
            openedAt: item.openedAt,
            signal: observer.signal,
          }
        },
        undefined,
        {
          equals: (previous, next) =>
            previous === next || (
              !!previous && !!next &&
              previous.client === next.client &&
              previous.location.directory === next.location.directory &&
              previous.location.workspaceID === next.location.workspaceID &&
              previous.signal === next.signal &&
              previous.openedAt === next.openedAt &&
              previous.input.generation === next.input.generation &&
              previous.input.path === next.input.path
            ),
        },
      )

      const variables = watchVariables(variableTarget, async (target, signal) => {
        const { snapshot } = await target.client.rpc(packageVariablesRpc).stored(target.input, {
          location: target.location,
          signal: AbortSignal.any([signal, target.signal]),
        })

        return snapshot
      })

      const schema = createLatest(
        () => {
          const target = variableTarget()

          if (!target) return
          const state = variables.state(target)

          if (state.kind === "ready" && state.snapshot.usages.some((usage) => usage.scope === "package")) return target
        },
        async (target, signal) => {
          const { snapshot } = await target.client.rpc(PackageSchema).storedSchema(target.input, {
            location: target.location,
            signal: AbortSignal.any([signal, target.signal, AbortSignal.timeout(145_000)]),
          })

          return { snapshot, target: () => target }
        },
      )

      const saved = () => {
        const value = snapshot()

        if (value) return lastSave(value)
      }

      const confirmedCopy = () => {
        const value = status()

        if (value?.type === "fresh" && !current()?.busy()) return value.snapshot.copy
      }

      const path = () => confirmedCopy()?.path ?? (snapshot() ? snapshot()?.path : window()?.package?.path)

      async function copyPath() {
        const observer = current()
        const shown = confirmedCopy()

        if (!observer || !shown) return

        const attempt = {}

        if (copyAttempt(observer.dispatchCopy({ type: "start", attempt })) !== attempt) return

        try {
          const fresh = await observer.readCopy(ctx.signal)

          if (current() !== observer || observer.copyAttempt() !== attempt || observer.signal.aborted || ctx.signal.aborted)
            return

          if (fresh && !observer.busy() && samePackage(fresh, shown)) await copyText(ctx, fresh.path)
          else reportUnavailableCopy(ctx, fresh)
        } finally {
          observer.dispatchCopy({ type: "settled", attempt })
        }
      }

      const name = () => {
        const value = snapshot()
        const entry = window()?.package

        if (!value) return packageTitle(entry?.path, entry?.name)

        if (value.open)
          return (
            packageTitle(value.path, entry?.path === value.path ? entry.name : undefined) ?? ctx.t("package.untitled")
          )
      }

      // A closed package keeps its line only while its copy or last save can still be reached from it.
      const title = () => {
        const current = name()

        if (current) return current
        const path = snapshot()?.open === false ? (confirmedCopy()?.path ?? saved()?.path) : undefined

        return packageTitle(path)
      }

      return (
        <Show when={status() && title()}>
          {/* One quiet line: the package and what matters about it. Everything else opens from it. */}
          <div class="mx-3 flex min-w-0 items-start gap-2 border-b border-v2-border-border-base text-xs text-v2-text-text-base md:mx-6">
          <details class="group min-w-0 flex-1">
            <summary class="flex h-9 cursor-pointer list-none items-center gap-1 px-2 [&::-webkit-details-marker]:hidden">
              <Icon name="outline-chevron-right" size="small" class="shrink-0 group-open:rotate-90" aria-hidden="true" />
              <span role="status" aria-label={ctx.t("package.working")} class="min-w-0 truncate">
                <strong>{title()}</strong>
                <Show when={snapshot()?.open && savedState(snapshot()!) === "package.unsaved"}>
                  <span class="ms-2 text-v2-text-text-muted">{ctx.t("package.unsaved")}</span>
                </Show>
                <Show when={snapshot()?.open === false}>
                  <span class="ms-2 text-v2-text-text-muted">{ctx.t("package.closed")}</span>
                </Show>
                <Show when={current()?.readOnly()}>
                  <span class="ms-2 text-v2-text-text-muted">{ctx.t("package.readOnly")}</span>
                </Show>
              </span>
            </summary>
            <div class="flex max-h-[50dvh] min-w-0 flex-col items-start gap-1 overflow-y-auto px-2 pb-2">
              <Show when={path()}>
                {(value) => <span class="max-w-full break-all text-v2-text-text-muted">{value()}</span>}
              </Show>
              <Show when={confirmedCopy()}>
                {(value) => (
                  <div class="flex flex-wrap items-baseline gap-2">
                    <Show when={value().lastSave}>
                      <span>{ctx.t("copy.lastSave")}</span>
                    </Show>
                    <Button
                      type="button"
                      size="small"
                      variant="ghost"
                      disabled={!!current()?.copyAttempt()}
                      onClick={() => void copyPath()}
                    >
                      {ctx.t("copy.path")}
                    </Button>
                  </div>
                )}
              </Show>
              <Show when={saved()}>
                {(save) => <span>{ctx.t("package.savedAt", { time: time(save().confirmedAt) })}</span>}
              </Show>
              <Show when={snapshot()?.open === true && variableTarget()} keyed>
                {(target) => (
                  <div class="w-full min-w-0">
                    <PackageVariables
                      state={variables.state(target)}
                      toggle={(open) => variables.toggle(target, open)}
                      retry={() => variables.retry(target)}
                      nodeAction={(usage) => {
                        const diagram = schema.latest
                        const snapshot = diagram?.snapshot

                        if (schema.loading || schema.error || diagram?.target() !== target || snapshot?.source !== "saved") return
                        const match = locateSavedNode(snapshot, usage.nodeId)
                        const workflow = match?.path.at(-1)
                        const nodeID = match && workflow?.nodes[match.selected]?.guid

                        if (!nodeID || !workflow) return

                        const owner = {
                          document_id: JSON.stringify(["saved", target.input.generation, target.input.path]),
                          workflow_id: JSON.stringify(workflow.key),
                        }

                        return () => {
                          if (variableTarget() === target)
                            pane.openNode(input.session, { ...owner, node_id: nodeID }, {
                              client: target.client,
                              snapshot: { ...snapshot, target: owner },
                            })
                        }
                      }}
                    />
                  </div>
                )}
              </Show>
            </div>
          </details>
            <div class="flex h-9 shrink-0 items-center">
              <Show when={name()}>
                <Button
                  type="button"
                  size="small"
                  variant={pane.besideOpen(input.session) ? "neutral" : "ghost"}
                  class="shrink-0"
                  aria-pressed={pane.besideOpen(input.session)}
                  onClick={() => pane.toggleBeside(input.session)}
                >
                  {ctx.t("schema.short")}
                </Button>
              </Show>
            </div>
          </div>
        </Show>
      )
    },
  })

  function renderWindows(input: { session: MountedSession; active?: boolean }) {
    const current = () => data(input)
    const canShow = () => !!ctx.desktop && input.session.server.builtin && ipc().status === "active"

    async function show(window: ListedWindow) {
      const observer = current()
      const bridge = ipc()

      if (!observer || !canShow() || bridge.status !== "active") return

      const target = await observer.targetFor(window)

      if (observer.signal.aborted) return

      const result = target
        ? await bridge.value
            .show(target, { signal: observer.signal })
            .catch((): typeof WindowFeedback.Type => ({ focus: "manual" }))
        : { focus: "no-window" as const }

      if (!observer.signal.aborted) showWindowFeedback(ctx, result)
    }

    async function close(window: ListedWindow, title: string) {
      const observer = current()

      if (!observer || !canShow() || closing()) return

      const attempt = new AbortController()
      const signal = AbortSignal.any([ctx.signal, observer.signal, attempt.signal])
      setClosing(true)

      try {
        const target = await observer.packageToClose(window, title, signal)

        if (await confirmWindowClose(ctx, target, signal)) observer.refreshWindows()
      } finally {
        attempt.abort()
        setClosing(false)
      }
    }

    // The closed contour cannot reach into an open window, so it asks once about each unsaved package. A person who
    // answers «Отмена» keeps the window and can close it from the menu.
    createKeyed(
      () => (canShow() && !closing() ? nextLeavingWindow(current()?.windows(), asked) : undefined),
      (window) => {
        asked.add(windowOpening(window))
        ctx.toast.show({ title: ctx.t("windows.leaving"), description: ctx.t("windows.leaving.description") })
        void close(window, input.session.server.data.session.get(window.sessionID)?.title || window.sessionID)
      },
    )

    return (
      <Show when={current()?.windows()}>
        {(windows) => (
          <Menu appearance="standard" gutter={6} placement="bottom-end">
            <Menu.Trigger
              as={Button}
              size="small"
              variant="ghost-muted"
              class="max-[26rem]:group-has-[[data-slot=session-title-ancestors]]/session-location:px-1"
              aria-label={ctx.t("windows.menu")}
              title={ctx.t("windows.menu")}
            >
              <span class="max-[26rem]:group-has-[[data-slot=session-title-ancestors]]/session-location:hidden">
                {ctx.t("windows.menu")}
              </span>
              <Icon
                name="outline-chevron-down"
                class="max-[26rem]:group-has-[[data-slot=session-title-ancestors]]/session-location:hidden"
              />
              <Icon
                name="window-cursor"
                class="hidden max-[26rem]:group-has-[[data-slot=session-title-ancestors]]/session-location:block"
              />
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Content class="w-80 max-w-[calc(100vw-16px)] max-h-[60vh]" style={{ "overflow-y": "auto" }}>
                <Menu.Group>
                  <Menu.GroupLabel>{ctx.t("windows.heading")}</Menu.GroupLabel>
                  <For each={windows()} fallback={<Menu.Item disabled>{ctx.t("windows.empty")}</Menu.Item>}>
                    {(window) => {
                      const [peerStatus, setPeerStatus] = createSignal<ReturnType<typeof savedState>>()
                      createKeyed(
                        () => (window.sessionID !== input.session.id && window.package ? current() : undefined),
                        (observer) => {
                          const controller = new AbortController()
                          let timer: ReturnType<typeof setTimeout> | undefined
                          onCleanup(() => {
                            controller.abort()
                            clearTimeout(timer)
                          })

                          async function poll() {
                            const status = await observer
                              .peerSaveStatus(window, controller.signal)
                              .catch(() => undefined)

                            if (controller.signal.aborted || observer.signal.aborted) return
                            setPeerStatus(status)
                            timer = setTimeout(poll, pollDelay)
                          }

                          void poll()
                        },
                      )

                      const ownSnapshot = () => {
                        if (!window.package || window.sessionID !== input.session.id) return
                        const value = current()?.state()

                        if (
                          value &&
                          "snapshot" in value &&
                          value.snapshot.open &&
                          value.snapshot.path === window.package.path
                        )
                          return value
                      }

                      const status = () => {
                        if (!window.package) return
                        const own = ownSnapshot()

                        if (own) return savedState(own.snapshot)

                        return peerStatus() ?? "package.unknown"
                      }

                      const title = () => input.session.server.data.session.get(window.sessionID)?.title || window.sessionID

                      return (
                        <div role="presentation" class="flex items-start">
                          <Menu.Item class="min-w-0 flex-1" disabled={!canShow()} onSelect={() => void show(window)}>
                            <span class="flex min-w-0 flex-col items-start py-1">
                              <strong class="max-w-full truncate">{title()}</strong>
                              <span class="max-w-full break-words text-v2-text-text-muted">
                                {window.package
                                  ? (packageTitle(window.package.path, window.package.name) ?? ctx.t("package.untitled"))
                                  : ctx.t("package.none")}
                                <Show when={window.state !== "busy"}>
                                  {" · "}
                                  {ctx.t(`windows.${window.state}`)}
                                </Show>
                                <Show when={status()}>
                                  {(value) => (
                                    <>
                                      {" · "}
                                      {ctx.t(value())}
                                    </>
                                  )}
                                </Show>
                                <Show when={ownSnapshot() && current()?.readOnly()}>
                                  {" · "}
                                  {ctx.t("package.readOnly")}
                                </Show>
                                <Show when={window.sessionID === input.session.id && current()?.busy()}>
                                  {" · "}
                                  {ctx.t("package.busy")}
                                </Show>
                              </span>
                              <Show when={window.package?.path}>
                                {(path) => <span class="max-w-full break-all text-v2-text-text-muted">{path()}</span>}
                              </Show>
                              <Show when={canShow()}>
                                <span>{ctx.t("windows.show")}</span>
                              </Show>
                            </span>
                          </Menu.Item>
                          <Show when={canShow()}>
                            <Menu.Item
                              class="shrink-0"
                              aria-label={ctx.t("windows.closeFor", { conversation: title() })}
                              disabled={closing()}
                              onSelect={() => void close(window, title())}
                            >
                              {ctx.t("windows.close")}
                            </Menu.Item>
                          </Show>
                        </div>
                      )
                    }}
                  </For>
                </Menu.Group>
              </Menu.Content>
            </Menu.Portal>
          </Menu>
        )}
      </Show>
    )
  }

  ctx.add(Slot, { at: "session.header", render: renderWindows })
  ctx.add(BuiltinSlot, { at: "session.header.mobile", render: renderWindows })

  return {
    open() {
      const state = observation()?.state()

      return !!state && "snapshot" in state && state.snapshot.open === true
    },
    inSight(sessionID: string) {
      return windowInSight(observation()?.windows(), sessionID)
    },
  }
}

import { Popover } from "@kobalte/core/popover"
import { connectionRequiredTool, type Status } from "@loginom-ai-agent/loginom-host/settings-rpc"
import { Product } from "@loginom-ai-agent/product"
import { isConflictError } from "@opencode/client/promise"
import { createKeyed, type MountedSession, type Plugin } from "@opencode/plugin/gui"
import { BuiltinSlot, ToolRenderer } from "@opencode/plugin/gui/builtin"
import { Button } from "@opencode/ui/button"
import { actionCardFocusClass, focusElement, holdActionFocus } from "@opencode/ui/focus"
// oxlint-disable-next-line no-restricted-imports -- Move focus before Solid disables the active button and settle after it renders the enabled controls.
import { createComputed, createEffect } from "solid-js"
import {
  createMemo,
  createSignal,
  createUniqueId,
  lazy,
  onCleanup,
  onMount,
  Show,
  Suspense,
  type Accessor,
} from "solid-js"
import type definition from "./index"
import { namesSaved, type Draft } from "./machine"
import { failureText } from "./network/refusal"
import { profileService } from "./target"

const publicAddress = new URL(Product.connection.url)

const isPublicStand = (status: Status) =>
  status.url === publicAddress.href && status.username === Product.connection.username && !status.hasPassword

const Settings = lazy(() => import("./page"))

export function createConnection(
  ctx: Parameters<Plugin.Setup<typeof definition>>[0],
  hasActiveWork: Accessor<boolean>,
) {
  // The picker checks its own active account. Reload it when this UI finishes setup or recovery.
  const [connectionVersion, setConnectionVersion] = createSignal(0)
  const service = profileService(ctx, { activated, abandoned, refreshOnReturn: refresh })
  const { server, client, page, dispatch } = service
  const current = ctx.sessions.current
  const matches = (session: MountedSession | undefined) => !!session && session.server.id === server()?.id

  const publicStand = () => {
    const status = page().status

    if (status && !status.publicStandDisabled && isPublicStand(status) && namesSaved(status)) return status
  }

  const savedServer = () => {
    const status = page().status

    if (!status || !status.generation || isPublicStand(status) || !namesSaved(status)) return

    if (status.publicStandDisabled && URL.parse(status.url)?.hostname === publicAddress.hostname) return

    return status
  }

  let settingsOpen = false
  // Changes the person left without saving them wait for the next visit, until the application closes.
  let unsaved: Draft | undefined
  // The draft that the last Save took: a chat connects with the saved one while other changes wait in the settings.
  let sent: Draft | undefined
  let confirmingRecovery = false
  let visibleChips = 0
  let visibleDiagrams = 0
  const [composerChips, setComposerChips] = createSignal(0)

  type Turn = { session: MountedSession; turnID: string }

  type SettingsOrigin = { source: "settings"; turn: Turn } | { source: "picker"; reopen: () => void }

  type Client = NonNullable<ReturnType<typeof client>>

  type Intent = { client: Client } & (
    | { source: "settings" | "card"; turn: Turn | undefined }
    | Extract<SettingsOrigin, { source: "picker" }>
    | { source: "pill" }
  )

  const [intent, setIntent] = createSignal<Intent>()
  let visibleTurn: Accessor<Turn | undefined> | undefined

  function currentTurn() {
    const turn = visibleTurn?.()

    if (turn?.session.key === current()?.key) return turn
  }

  function cancelContinuation() {
    setIntent((action) => (action && "turn" in action ? { ...action, turn: undefined } : action))
  }

  function abandoned() {
    const action = intent()

    // A retry in these settings can still return to its opener after a successful save.
    if (settingsOpen && (action?.source === "settings" || action?.source === "picker")) cancelContinuation()
    else setIntent(undefined)
  }

  const hasContinuation = (turn?: Turn) => {
    const action = intent()
    const pending = action && "turn" in action ? action.turn : undefined

    return turn && pending && pending.session.key === turn.session.key && pending.turnID === turn.turnID
  }

  const settingsOrigin = () => intent()?.source === "settings" || intent()?.source === "picker"

  function refresh(focused = false) {
    if (confirmingRecovery || !client()) return

    const sessionMatches = matches(current())
    const state = page()
    const activating = state.awaitingActivation && !state.status?.recoveryPending

    if (document.hidden && !focused && !activating && !(sessionMatches && hasActiveWork())) return

    if (
      state.awaitingActivation ||
      (!settingsOpen && !settingsOrigin() && (sessionMatches || visibleChips > 0 || visibleDiagrams > 0))
    )
      dispatch({ type: "refresh", now: Date.now(), background: true, preserveDraft: settingsOpen })
  }

  createKeyed(
    client,
    (target) => {
      if (intent()?.client !== target) setIntent(undefined)
      refresh()
      const timer = setInterval(refresh, 3000)

      const onVisibilityChange = () => {
        if (!document.hidden) dispatch({ type: "refreshOnReturn", trigger: "visibility" })
      }

      // Windows occlusion can leave document.hidden set when focus returns.
      const onFocus = () => dispatch({ type: "refreshOnReturn", trigger: "focus" })
      document.addEventListener("visibilitychange", onVisibilityChange)
      window.addEventListener("focus", onFocus)
      onCleanup(() => {
        clearInterval(timer)
        document.removeEventListener("visibilitychange", onVisibilityChange)
        window.removeEventListener("focus", onFocus)
      })
    },
    { otherwise: () => setIntent(undefined) },
  )

  function openSettings(origin?: SettingsOrigin, close?: () => void) {
    if (page().busy || page().awaitingActivation) return
    const target = client()

    setIntent(origin && target ? { ...origin, client: target } : undefined)
    close?.()
    ctx.layout.settings("loginom")
  }

  function activated(status: Status) {
    if (unsaved === sent) unsaved = undefined

    setConnectionVersion((value) => value + 1)
    const action = intent()
    setIntent(undefined)

    if (!action || action.client !== client() || ctx.signal.aborted) return

    ctx.toast.show({ title: ctx.t("connectedTo", { url: status.url }) })

    if ((action.source === "settings" || action.source === "picker") && settingsOpen) {
      ctx.commands.run("common.goBack")

      if (action.source === "picker") action.reopen()
    }

    if ("turn" in action && action.turn) void resume(action.client, action.turn)
  }

  async function resume(target: Client, turn: Turn) {
    const sessionID = turn.session.id
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(12_000)])
    let cursor: string | undefined

    try {
      do {
        const messages = await target.message.list(cursor ? { sessionID, cursor } : { sessionID, order: "desc" }, {
          signal,
        })

        const latest = messages.data.find((message) => message.type === "user" || message.type === "synthetic")

        if (latest) {
          if (latest.id === turn.turnID && target === client() && !signal.aborted)
            await target.session.synthetic(
              { sessionID, text: ctx.t("continueTask"), resume: true, ifLastInput: turn.turnID },
              { signal },
            )

          return
        }

        cursor = messages.cursor.next ?? undefined
      } while (cursor && !signal.aborted)
    } catch (error) {
      if (isConflictError(error) && error.resource === turn.turnID) return

      if (!ctx.signal.aborted) ctx.toast.show({ title: ctx.t("resumeFailed"), variant: "error" })
    }
  }

  function connect(turn?: Turn) {
    if (
      (!publicStand() && !savedServer()) ||
      page().connected ||
      page().busy ||
      page().awaitingActivation ||
      page().status?.recoveryPending
    )
      return
    const target = client()

    if (!target) return

    setIntent(turn ? { source: "card", client: target, turn } : { source: "pill", client: target })
    dispatch({ type: "reset" })
    sent = page().draft
    dispatch({ type: "submit", submit: "save", now: Date.now() })
  }

  async function recover(turn?: Turn) {
    const target = client()
    const status = page().status

    if (confirmingRecovery || !page().canRecover || !target || !status?.recoveryToken) return
    confirmingRecovery = true

    try {
      const confirmed = await ctx.dialogs.confirm({
        title: ctx.t("finishRecovery"),
        description: ctx.t("confirmRecovery"),
        confirm: ctx.t("finishRecovery"),
      })

      if (
        !confirmed ||
        ctx.signal.aborted ||
        target !== client() ||
        !page().canRecover ||
        status.revision !== page().status?.revision ||
        status.recoveryToken !== page().status?.recoveryToken
      )
        return

      if (turn || !settingsOpen) setIntent(turn ? { source: "card", client: target, turn } : undefined)
      dispatch({ type: "recover", input: { revision: status.revision, token: status.recoveryToken } })
    } finally {
      confirmingRecovery = false
    }
  }

  function renderSettings() {
    return (
      <Suspense>
        <Settings
          service={service}
          onSave={() => {
            if (!settingsOrigin()) setIntent(undefined)

            sent = page().draft
            dispatch({ type: "submit", submit: "save", now: Date.now() })
          }}
          onRecover={recover}
          canCancelContinue={() => {
            const action = intent()

            return action?.source === "settings" && !!action.turn && (page().checking || page().awaitingActivation)
          }}
          onCancelContinue={cancelContinuation}
          onOpen={() => {
            settingsOpen = true

            if (page().awaitingActivation || page().checking) return

            const fromCard = settingsOrigin()
            dispatch({ type: "reset", blank: fromCard && !savedServer() })

            if (unsaved) dispatch({ type: "edit", patch: unsaved })

            if (!fromCard && client()) dispatch({ type: "refresh", now: Date.now() })
          }}
          onClose={() => {
            settingsOpen = false
            unsaved = page().dirty ? page().draft : undefined

            if (page().awaitingActivation || page().checking) return

            if (settingsOrigin()) setIntent(undefined)

            dispatch({ type: "reset" })
          }}
        />
      </Suspense>
    )
  }

  function ConnectionCard(props: { turn?: Turn; openOwn: () => void }) {
    const titleID = createUniqueId()
    const working = createMemo(() => page().busy || (!page().status?.recoveryPending && page().awaitingActivation))
    const canRecover = createMemo(() => page().canRecover)
    let card: HTMLElement | undefined
    let finishFocus: (() => void) | undefined

    createComputed(() => {
      const recoveryAvailable = canRecover()

      if (!working()) return

      const active = card?.ownerDocument.activeElement

      if (!(active instanceof HTMLButtonElement) || !card?.contains(active)) return

      if (recoveryAvailable && active.hasAttribute("data-primary-action")) return

      finishFocus = holdActionFocus(card, active)
    })

    createEffect(() => {
      if (working()) return

      finishFocus?.()
      finishFocus = undefined
    })

    onCleanup(() => {
      if (!card || card.ownerDocument.activeElement !== card || !page().connected) return

      if (focusElement(card.closest<HTMLElement>('[role="dialog"]'))) return

      if (props.turn && current()?.visit === props.turn.session.visit) ctx.screen.current()?.composer.focus()
    })

    return (
      <section
        ref={card}
        tabIndex={-1}
        class={`grid min-w-0 gap-3 rounded-lg border border-border-base p-4 ${actionCardFocusClass}`}
        aria-labelledby={titleID}
      >
        <h3 id={titleID} class="flex items-center gap-2 text-14-medium text-text-strong">
          <span aria-hidden="true" class="text-v2-state-fg-warning">
            <ctx.ui.Icon name="arrow-up-right" />
          </span>
          {ctx.t("connectTitle")}
        </h3>
        <Show
          when={!page().status?.recoveryPending}
          fallback={
            <div class="flex flex-wrap gap-2">
              <Show when={page().status?.recoveryToken}>
                <Button
                  variant="contrast"
                  data-primary-action
                  disabled={!canRecover()}
                  onClick={() => void recover(props.turn)}
                >
                  {ctx.t("finishRecovery")}
                </Button>
              </Show>
              <Button
                data-primary-action={page().status?.recoveryToken ? undefined : ""}
                disabled={page().busy}
                onClick={() => dispatch({ type: "refresh", now: Date.now() })}
              >
                {ctx.t("checkStatus")}
              </Button>
            </div>
          }
        >
          <Show when={publicStand() ?? savedServer()}>
            {(status) => (
              <dl class="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1 text-13-regular text-text-base">
                <dt class="text-13-medium">{ctx.t("url")}</dt>
                <dd class="m-0 break-all">{status().url}</dd>
                <dt class="text-13-medium">{ctx.t("username")}</dt>
                <dd class="m-0 break-all">{status().username}</dd>
              </dl>
            )}
          </Show>
          <Show when={publicStand()}>
            <p class="text-13-regular text-text-base">{ctx.t("publicStandDescription")}</p>
          </Show>
          <div class="flex flex-wrap gap-2">
            <Show when={publicStand() || savedServer()}>
              <Button variant="contrast" data-primary-action disabled={working()} onClick={() => connect(props.turn)}>
                {ctx.t(
                  page().checking ? "checking" : page().saving ? "saving" : publicStand() ? "connectPublic" : "connect",
                )}
              </Button>
            </Show>
            <Button
              data-primary-action={publicStand() || savedServer() ? undefined : ""}
              disabled={working() || !page().status}
              onClick={props.openOwn}
            >
              {ctx.t(savedServer() ? "editConnection" : page().status?.administratorAddress ? "signIn" : "ownServer")}
            </Button>
          </div>
        </Show>
        <Show when={hasContinuation(props.turn) && (page().checking || page().awaitingActivation)}>
          <div>
            <ctx.ui.Button onClick={cancelContinuation}>{ctx.t("cancelContinue")}</ctx.ui.Button>
          </div>
        </Show>
        <Show
          when={
            page().issue ??
            page().fieldErrors.url ??
            page().fieldErrors.username ??
            page().fieldErrors.password ??
            (page().message !== "disconnected" && page().message)
          }
        >
          {(message) => (
            <p role="status" class="text-12-regular text-text-base">
              {failureText(ctx, message(), {
                address: page().draft?.url ?? "",
                allowed: page().status?.allowedAddresses,
              })}
            </p>
          )}
        </Show>
      </section>
    )
  }

  ctx.add(ToolRenderer, {
    tool: connectionRequiredTool,
    get title() {
      return ctx.t("connectTitle")
    },
    separate: true,
    render: (props) => (
      <Show when={props.metadata.connectionRequired === true && matches(current())}>
        <Show
          when={!page().connected}
          fallback={<p class="text-13-regular text-text-base">{ctx.t("connectedTrace")}</p>}
        >
          <Show when={props.latest && props.call ? current() : undefined}>
            {(session) => {
              const turn = () => {
                const turnID = props.call?.turnID

                return props.latest && turnID ? { session: session(), turnID } : undefined
              }

              visibleTurn = turn
              onCleanup(() => {
                if (visibleTurn === turn) visibleTurn = undefined
              })

              return (
                <ConnectionCard
                  turn={turn()}
                  openOwn={() => {
                    const origin = turn()

                    if (origin) openSettings({ source: "settings", turn: origin })
                  }}
                />
              )
            }}
          </Show>
        </Show>
      </Show>
    ),
  })

  function ConnectionChip(props: { placement: "top-start" | "bottom-end" }) {
    const [open, setOpen] = createSignal(false)
    // In the message field a working connection is only its green dot; a broken one says so in words.
    const quiet = () => props.placement === "top-start" && page().reachable
    const direct = () => !page().connected && (publicStand() || savedServer())

    visibleChips += 1
    onMount(refresh)
    onCleanup(() => {
      visibleChips -= 1
    })

    return (
      <Popover
        open={open()}
        placement={props.placement}
        gutter={8}
        onOpenChange={(value) => {
          setOpen(value)

          if (value) refresh()
        }}
      >
        <Popover.Trigger
          type="button"
          aria-label={ctx.t("connectionStatus")}
          aria-description={page().reachable ? undefined : ctx.t("disconnected")}
          class="flex h-[30px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border ps-1.5 text-[13px] font-medium text-v2-text-text-base"
          classList={{
            "pe-2.5": !quiet(),
            "pe-1.5": quiet(),
            "border-transparent hover:bg-v2-overlay-simple-overlay-hover": page().reachable,
            "border-v2-state-border-warning bg-v2-state-bg-warning": !page().reachable,
          }}
        >
          <span
            aria-hidden="true"
            class={page().reachable ? "text-v2-state-fg-success" : "text-[color:var(--v2-yellow-600)]"}
          >
            <ctx.ui.Icon name="status-dot" />
          </span>
          <Show when={!quiet()}>
            <span
              classList={{
                "max-sm:[[data-slot=composer-toolbar]:has([data-action=composer-plan])_&]:hidden": !page().reachable,
              }}
            >
              {ctx.t(page().reachable ? "title" : "chipDisconnected")}
            </span>
            {/* Beside the plan switch a narrow field has no room for the words: the dot and the frame still warn. */}
            <Show when={!page().reachable}>
              <span
                class="hidden max-sm:[[data-slot=composer-toolbar]:has([data-action=composer-plan])_&]:inline"
                aria-hidden="true"
              >
                {ctx.t("title")}
              </span>
            </Show>
          </Show>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            aria-label={ctx.t("title")}
            class="z-50 flex max-w-[calc(100vw-2rem)] flex-col items-start gap-2 rounded-lg border border-border-base bg-background-stronger p-3 text-sm shadow-lg"
          >
            <Show when={page().status?.url}>{(url) => <span class="max-w-full truncate">{url()}</span>}</Show>
            <Show when={page().status?.username}>{(name) => <span>{name()}</span>}</Show>
            <Show when={page().status?.folder}>{(folder) => <span class="max-w-full truncate">{folder()}</span>}</Show>
            <ctx.ui.Button
              disabled={
                page().status?.recoveryToken
                  ? !page().canRecover
                  : page().busy || (!!direct() && page().awaitingActivation && !page().status?.recoveryPending)
              }
              onClick={() => {
                setOpen(false)

                if (page().status?.recoveryToken) void recover(currentTurn())
                else if (page().status?.recoveryPending) dispatch({ type: "refresh", now: Date.now() })
                else if (direct()) connect(currentTurn())
                else openSettings()
              }}
            >
              {ctx.t(
                page().status?.recoveryToken
                  ? "finishRecovery"
                  : page().status?.recoveryPending
                    ? "checkStatus"
                    : direct()
                      ? "connect"
                      : "connectionSettings",
              )}
            </ctx.ui.Button>
          </Popover.Content>
        </Popover.Portal>
      </Popover>
    )
  }

  function ComposerConnectionChip() {
    setComposerChips((count) => count + 1)
    onCleanup(() => setComposerChips((count) => count - 1))

    return <ConnectionChip placement="top-start" />
  }

  ctx.add(BuiltinSlot, {
    at: "composer.model.before",
    render: () => (
      <Show when={client() && (!current() || matches(current()))}>
        <ComposerConnectionChip />
      </Show>
    ),
  })

  ctx.add(BuiltinSlot, {
    at: "window.header.end",
    render: () => (
      <Show when={client() && composerChips() === 0}>
        <ConnectionChip placement="bottom-end" />
      </Show>
    ),
  })

  return {
    version: connectionVersion,
    /** The sign-in of the form, for the page «Сеть». */
    live: () => ({ connected: !!page().connected, loading: page().loading || page().checking || page().awaitingActivation }),
    watchDiagramConnection() {
      visibleDiagrams += 1
      refresh()
      onCleanup(() => {
        visibleDiagrams -= 1
      })
    },
    packageViewConnection(serverID: string) {
      const status = page().status

      if (server()?.id === serverID && page().connected && status)
        return { generation: status.generation, url: status.url, username: status.username }
    },
    packageViewConnectionPending(serverID: string) {
      return server()?.id === serverID && page().loading
    },
    refreshFromPicker() {
      if (!settingsOpen && !confirmingRecovery) dispatch({ type: "refresh", now: Date.now(), background: true })
    },
    pickerCard(reopen: () => void, close: () => void) {
      return <ConnectionCard openOwn={() => openSettings({ source: "picker", reopen }, close)} />
    },
    renderSettings,
  }
}

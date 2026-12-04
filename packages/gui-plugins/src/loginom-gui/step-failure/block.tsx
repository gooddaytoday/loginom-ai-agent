import { ConnectionSettingsRpc } from "@loginom-ai-agent/loginom-host/settings-rpc"
import { createKeyed, usePlugin, type MountedSession } from "@opencode/plugin/gui"
import { SessionMessage } from "@opencode/schema/session-message"
import { Button } from "@opencode/ui/button"
import { actionCardFocusClass, holdActionFocus } from "@opencode/ui/focus"
import { Icon } from "@opencode/ui/icon"
import { createSignal, createUniqueId, onCleanup, Show } from "solid-js"
import type definition from "../index"
import { WriteOutcomeRpc } from "./contracts"
import {
  canRetry,
  checkedOperation,
  needsCheck,
  pending,
  transition,
  type Check,
  type Event,
  type Failure,
  type Retry,
  type State,
} from "./machine"

export default function Block(props: {
  failure: Failure
  session: MountedSession
  active: boolean
  busy: boolean
  retry?: Retry
  state: State
  readingAcceptances: boolean
  accepted: () => void
  update: (state: State) => void
}) {
  const ctx = usePlugin<typeof definition>()
  const [connection, setConnection] = createSignal<"checking" | "ready" | "not-ready" | "unknown">("checking")
  const lifetime = new AbortController()
  const checked = () => checkedOperation(props.failure, props.state)
  const applied = () => checked()?.kind === "applied"
  const released = () => checked()?.kind === "released"
  const accepted = () => checked()?.kind === "resolved_by_user"
  const resolved = () => applied() || accepted()
  const copy = () => props.failure.kind === "write" && props.failure.contents === "copy"
  const reaccept = () => props.failure.kind === "write" ? props.failure.reaccept : undefined

  const acceptWriteID = () => {
    const value = checked()
    const conflict = reaccept()

    if (conflict) return value?.kind === "resolved_by_user" ? undefined : conflict

    if (value?.kind === "unknown" || value?.kind === "resolved_by_user") return value.acceptWriteID
  }

  const waiting = () => pending(props.state, props.retry)
  let refresh = async () => false

  const statusClient = () => {
    const server = props.session.server

    if (props.active && !props.busy && !applied() && !released() && server.connected) return server.client
  }

  createKeyed(
    statusClient,
    (client) => {
      const rpc = client.rpc(ConnectionSettingsRpc)
      const loop = new AbortController()
      let timer: ReturnType<typeof setTimeout> | undefined
      let request: AbortController | undefined

      const poll = async (manual: boolean) => {
        clearTimeout(timer)
        request?.abort()
        const current = new AbortController()
        request = current

        if (manual) setConnection("checking")
        const signal = AbortSignal.any([current.signal, loop.signal, AbortSignal.timeout(5000)])
        const directory = props.session.server.data.location.default().directory || props.session.location?.directory

        const response = await rpc
          .probe({}, { signal, location: directory ? { directory } : undefined })
          .catch(() => undefined)

        if (loop.signal.aborted || current.signal.aborted) return false
        const result = await ConnectionSettingsRpc.methods.probe.output["~standard"].validate(response)

        if (loop.signal.aborted || current.signal.aborted) return false
        const state = result.issues ? "unknown" : result.value.reachable ? "ready" : "not-ready"
        setConnection(state)
        timer = setTimeout(() => void poll(false), 4000)

        return state === "ready"
      }

      refresh = () => poll(true)
      onCleanup(() => {
        loop.abort()
        clearTimeout(timer)
        refresh = async () => false
      })
      void poll(true)
    },
    { otherwise: () => setConnection("unknown") },
  )

  const dispatch = (event: Event) => {
    const state = props.state
    const next = transition(state, event)

    if (next !== state) props.update(next)
  }

  onCleanup(() => {
    lifetime.abort()
    dispatch({ type: "detach" })
  })

  const operation = () => (props.failure.kind === "write" ? props.failure.operationId : undefined)
  const pendingCheck = () => needsCheck(props.failure, props.state, props.retry)
  const releasedMessage = () => checked()?.step?.reason === "node_removed" ? "failure.nodeRemoved" : "failure.released"

  const canCheck = () =>
    pendingCheck() &&
    !waiting() &&
    !props.busy &&
    props.state.kind !== "checking" &&
    connection() === "ready" &&
    props.session.server.connected &&
    !!operation()

  const historyStep = () => (props.failure.kind === "write" ? props.failure.step : undefined)
  const saved = () => (historyStep()?.save ?? checked()?.step?.save)?.throughStep.label
  const unsaved = () => historyStep()?.persistence === "step_unsaved" || checked()?.step?.persistence === "step_unsaved"

  const canAccept = () =>
    !!acceptWriteID() &&
    !(reaccept() && props.readingAcceptances) &&
    !props.busy &&
    props.state.kind !== "checking" &&
    connection() === "ready" &&
    props.session.server.connected

  const titleID = createUniqueId()
  let card: HTMLElement | undefined

  const check = async (writeID?: string) => {
    const operationId = operation()

    if (!operationId || !(writeID ? canAccept() : canCheck())) return
    const finishFocus = holdActionFocus(card)
    dispatch({ type: "check" })
    const sessionID = props.session.id
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(40_000)])
    const options = { signal, location: props.session.location, headers: { "x-opencode-session": sessionID } }
    const previous = checked()
    const byCall = props.failure.kind === "write" && props.failure.byCall
    const failure = props.failure
    const conflict = reaccept()
    let result: Check = previous ?? { kind: "unknown", operationId }

    const rpc = props.session.server.client.rpc(WriteOutcomeRpc)

    const response = await (
      writeID
        ? rpc.accept({
          sessionID,
          writeID,
          ...(conflict && { conflict: { messageID: failure.messageID, callID: failure.id } }),
        }, options)
        : rpc.check(byCall ? { sessionID, callID: props.failure.id } : { sessionID, operationId }, options)
    ).catch(() => undefined)

    const decoded = await WriteOutcomeRpc.methods.check.output["~standard"].validate(response)

    const matches = !decoded.issues && props.failure.messageID === failure.messageID &&
      props.failure.id === failure.id && operation() === operationId &&
      (conflict ? decoded.value.writeID === conflict : byCall || decoded.value.operationId === operationId)

    if (matches) {
      const { status, step, acceptAvailable } = decoded.value
      const acceptWriteID = acceptAvailable ? decoded.value.writeID : undefined
      result =
        byCall && !decoded.value.writeID
          ? { kind: "missing", operationId }
          : status === "not_applied"
            ? {
                kind: status,
                operationId,
                step,
                retryAvailable: step?.outcome === "not_applied" && step.retryAvailable,
              }
            : { kind: status, operationId, step, acceptWriteID }
    }

    if (lifetime.signal.aborted) return

    if (writeID) {
      if (matches && result.kind === "resolved_by_user") props.accepted()
      else ctx.toast.show({ title: ctx.t("failure.acceptFailed"), variant: "error" })
    }

    dispatch({ type: "checked", result })
    finishFocus()
  }

  const checkConnection = async (button: HTMLButtonElement) => {
    const finishFocus = holdActionFocus(card, button)

    try {
      await refresh()
    } finally {
      finishFocus()
    }
  }

  const retry = async () => {
    const failure = props.failure

    if (props.busy || connection() !== "ready" || !canRetry(failure, props.state, props.retry)) return

    const finishFocus = holdActionFocus(card)

    try {
      if (
        !(await refresh()) ||
        props.failure.id !== failure.id ||
        props.busy ||
        !canRetry(failure, props.state, props.retry)
      )
        return

      const requestID = props.state.kind === "retry-send-failed" ? props.state.requestID : SessionMessage.ID.create()
      dispatch({ type: "retry", requestID })

      const ok = await props.session.server.client.session
        .prompt(
          {
            sessionID: props.session.id,
            id: requestID,
            text: `Retry only the failed Loginom step (${failure.tool}, call ${failure.id}). Verify the original target first. Do not replay preceding steps.`,
            metadata: {
              loginomRetry: failure.id,
              loginomRetryMessage: failure.messageID,
              displayText: ctx.t("failure.retrySent"),
              comments: [],
              attachments: [],
            },
          },
          { signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(15_000)]) },
        )
        .then(
          () => true,
          () => false,
        )

      if (!lifetime.signal.aborted) dispatch({ type: "retried", ok, requestID })
    } finally {
      finishFocus()
    }
  }

  const readMessage = () =>
    props.failure.tool === "loginom_dock_prepare" ? "failure.openInterrupted" : "failure.readTwice"

  const copyError = async () => {
    const failure = props.failure

    const code = failure.kind === "read" ? "LOGINOM_READ_FAILED"
      : reaccept() ? "LOGINOM_ACCEPTED_FILE_CHANGED" : "LOGINOM_WRITE_OUTCOME_CHECK_REQUIRED"

    const text = ctx.t(failure.kind === "read" ? readMessage() : reaccept() ? "failure.fileChanged" : "failure.write")

    const ok = await ctx.system.copy(`${text}\n${code}`).then(
      () => true,
      () => false,
    )

    if (!lifetime.signal.aborted)
      ctx.toast.show({ title: ctx.t(ok ? "failure.copied" : "failure.copyFailed"), variant: ok ? "success" : "error" })
  }

  const connectionLabel = () => {
    switch (connection()) {
      case "checking":
        return ctx.t("failure.connectionChecking")
      case "ready":
        return ctx.t("failure.connectionReady")
      case "not-ready":
        return ctx.t("failure.connectionNotReady")
      case "unknown":
        return ctx.t("failure.connectionUnknown")
    }
  }

  return (
    <Show when={props.failure.kind === "write" || !props.busy || waiting() || props.retry !== undefined}>
      <section
        ref={card}
        tabIndex={-1}
        class={`flex flex-col gap-2 rounded-lg border border-v2-border-border-muted p-4 text-13-regular text-v2-text-text-base ${actionCardFocusClass}`}
        role="group"
        aria-labelledby={titleID}
      >
        <h2 id={titleID} class="flex items-center gap-2 text-14-medium">
          <Icon
            name={resolved() ? "circle-check" : "outline-hexagonal-warning"}
            size="small"
            class={resolved() ? "text-v2-state-fg-success" : "text-v2-state-fg-danger"}
          />
          {ctx.t(
            applied()
              ? "failure.appliedTitle"
              : released()
                ? "failure.releasedTitle"
                : accepted()
                  ? "failure.acceptedTitle"
                  : reaccept()
                    ? "failure.fileChangedTitle"
                    : pendingCheck()
                      ? "failure.checkTitle"
                      : "failure.title",
          )}
        </h2>
        <div role="status" class="flex flex-col gap-2">
          <Show when={props.failure.kind === "read"}>
            <p>{ctx.t(readMessage())}</p>
          </Show>
          <Show when={props.failure.kind === "write"}>
            <p>
              {ctx.t(
                applied()
                  ? "failure.applied"
                  : released()
                    ? releasedMessage()
                    : accepted()
                      ? copy()
                        ? "failure.copyAccepted"
                        : "failure.accepted"
                      : reaccept()
                        ? "failure.fileChanged"
                        : acceptWriteID()
                          ? copy()
                            ? "failure.copyAcceptExplanation"
                            : "failure.acceptExplanation"
                          : checked()?.kind === "not_applied"
                            ? "failure.notApplied"
                            : checked()?.kind === "unknown"
                              ? "failure.unknown"
                              : "failure.write",
              )}
            </p>
            <Show when={!accepted() && !acceptWriteID()}>
              <p>
                {saved()
                  ? ctx.t("failure.saved", { label: saved() ?? "" })
                  : ctx.t(unsaved() ? "failure.unsaved" : "failure.unconfirmed")}
              </p>
            </Show>
          </Show>
          <Show when={!applied() && !released()}>
            <p class="text-v2-text-text-faint">{connectionLabel()}</p>
            <Show when={waiting()}>
              <p>{ctx.t("failure.retryPending")}</p>
            </Show>
            <Show when={props.state.kind === "retry-send-failed" && props.retry?.id !== props.state.requestID}>
              <p>{ctx.t("failure.retryFailed")}</p>
            </Show>
            <Show when={!waiting() && props.retry?.status === "failed"}>
              <p>{ctx.t("failure.retryUnconfirmed")}</p>
            </Show>
          </Show>
        </div>
        <Show when={!applied() && !released()}>
          <div class="flex flex-wrap items-center gap-2">
            <Show when={acceptWriteID()}>
              {(writeID) => (
                <Button
                  type="button"
                  data-primary-action={accepted() ? undefined : ""}
                  variant={accepted() ? "outline" : "submit"}
                  disabled={!canAccept()}
                  onClick={() => void check(writeID())}
                >
                  {ctx.t(accepted() || reaccept() ? "failure.acceptAgain" : "failure.accept")}
                </Button>
              )}
            </Show>
            <Show when={pendingCheck() && !acceptWriteID()}>
              <Button type="button" variant="submit" data-primary-action disabled={!canCheck()} onClick={() => void check()}>
                {ctx.t(props.state.kind === "checking" ? "failure.checking" : "failure.check")}
              </Button>
            </Show>
            <Show when={!acceptWriteID() && !accepted()}>
              <Button
                type="button"
                data-primary-action={pendingCheck() ? undefined : ""}
                variant={pendingCheck() ? "outline" : "submit"}
                disabled={props.busy || connection() !== "ready" || !canRetry(props.failure, props.state, props.retry)}
                onClick={() => void retry()}
              >
                {ctx.t("failure.retry")}
              </Button>
            </Show>
            <Button
              type="button"
              variant="outline"
              disabled={connection() === "checking" || !props.session.server.connected}
              onClick={(event: MouseEvent & { currentTarget: HTMLButtonElement }) => void checkConnection(event.currentTarget)}
            >
              {ctx.t("failure.checkConnection")}
            </Button>
            <Button type="button" variant="ghost" onClick={() => void copyError()}>
              {ctx.t("failure.copy")}
            </Button>
          </div>
        </Show>
      </section>
    </Show>
  )
}

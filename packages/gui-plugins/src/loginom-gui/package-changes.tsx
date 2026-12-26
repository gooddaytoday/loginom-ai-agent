import { createKeyed, usePlugin, type MountedSession } from "@opencode/plugin/gui"
import { nodeCounts } from "@loginom-ai-agent/loginom-host/package-review"
import { Button } from "@opencode/ui/button"
import { actionCardFocusClass, holdActionFocus, preserveFocusOnUnmount } from "@opencode/ui/focus"
import { Collapsible } from "@opencode/ui/collapsible"
import { Option } from "effect"
import { For, Match, Show, Switch, batch, createMemo, createRoot, createSignal, getOwner, onCleanup, onMount, runWithOwner } from "solid-js"
import type definition from "./index"
import { stageDEntriesEnabled } from "./catalog"
import { PackageViewButton, type PackageViewConnection } from "./package-view"
import type { PackageSchemaNavigation } from "./package-schema/renderer"
import {
  canRecover, loadedOutcome, transition, verifyViewer, type Action, type Outcome, type Replacement, type ViewerVerification,
} from "./package-changes-machine"
import { createPackageChangeActions, type PackageChangeActions, watchDraftReview } from "./package-changes-model"
import { comparisonRows, copyLabel, nodeRows, packageChangeDiagram, shownCounts, type ChangesWithSchema, type PackageChanges } from "./package-changes-data"
import type { FactRow } from "./package-changes-facts"
import type { JournalCheck, ReplacementRequests } from "./package-changes-replacements"
import {
  decodeEmpty,
  decodeRestored,
  decodeRpcError,
  decodeSaveCheck,
  decodeSaved,
  decodeStatus,
  packageCopy,
  rpcFailure,
} from "./package-changes-rpc"
import { uncheckedEdits } from "./package-review-machine"

async function latestReview(client: MountedSession["server"]["client"], sessionID: string, signal: AbortSignal) {
  let cursor: string | undefined
  let interrupted: boolean | undefined
  let aborted: boolean | undefined

  do {
    const page = await client.message.list(
      cursor ? { sessionID, cursor } : { sessionID, limit: 20, order: "desc" },
      { signal },
    )

    for (const message of page.data) {
      // An idle marker describes the whole turn, including multiple prompts steered into it.
      if (message.type === "idle") {
        interrupted = message.outcome === "interrupted"
        continue
      }

      if (message.type === "user" || message.type === "synthetic") {
        if (!(interrupted ?? aborted)) return
        aborted = undefined
        continue
      }

      if (message.type !== "assistant") continue

      const hasReview = message.content.some((part) =>
        part.type === "tool" && part.state.status === "completed" && Boolean(part.state.metadata?.loginomPackageChanges),
      )

      if (hasReview) return message.time.completed === undefined ? undefined : message.id

      // Older history can have an aborted assistant reply without a terminal marker.
      aborted ??= message.error?.type === "aborted" || message.error?.type === "MessageAbortedError"
    }

    cursor = page.cursor.next ?? undefined
  } while (cursor && !signal.aborted)
}

async function readCopyOutcome(
  session: MountedSession,
  { copyPath, revision }: Pick<PackageChanges, "copyPath" | "revision">,
  signal: AbortSignal,
  client = session.server.client,
) {
  const reply = await client.rpc(packageCopy).status({ sessionID: session.id, copyPath, revision }, {
    signal, location: { directory: session.directory },
  })

  return loadedOutcome(decodeStatus(reply))
}

const countStyles = {
  added: { sign: "+", color: "text-text-diff-add-base" },
  changed: { sign: "~", color: "text-text-strong" },
  removed: { sign: "−", color: "text-text-diff-delete-base" },
}

export function PackageChangesCard(props: {
  changes: PackageChanges
  session: MountedSession
  actions?: PackageChangeActions
  replacements: ReplacementRequests
  actionsOnly?: boolean
  onSaved?: () => void
  openSchema?: (session: MountedSession, changes: ChangesWithSchema, actions: PackageChangeActions, button: HTMLButtonElement) => void
  connection?: PackageViewConnection
  connectionPending?: (serverID: string) => boolean
  openStoredSchema?: PackageSchemaNavigation["openPackage"]
}) {
  const ctx = usePlugin<typeof definition>()
  const cardOwner = getOwner()
  const card = () => props.changes
  const schemaOpenerID = () => `loginom-changes-schema-${card().turnID}`
  const actions = props.actions ?? createPackageChangeActions()

  const unchecked = createMemo(() => {
    const data = props.session.server.data.session

    return uncheckedEdits(data.message.list(props.session.id), card().originalPath, data.get(props.session.id)?.revert?.messageID)
  })

  const { state, send, setState } = actions

  const session = () => {
    if (props.actionsOnly) {
      const owner = props.session
      const tab = ctx.sessions.list().find((tab) => tab.key === owner.key)

      if (!tab?.pending && tab?.server.client === owner.server.client && tab.location?.directory === owner.directory)
        return owner

      return
    }

    const current = ctx.sessions.current()

    if (current?.key === props.session.key && !current.pending &&
        current.directory === props.session.directory && current.server.client === props.session.server.client)
      return current
  }

  const editing = () => props.session.server.data.session.status(props.session.id) === "running"
  const controller = new AbortController()
  let closeConfirmation: (() => void) | undefined
  let readGeneration = 0
  let outcomeGeneration = 0
  const [checkedOutcome, setCheckedOutcome] = createSignal<Outcome>()
  const [journal, setJournal] = createSignal<"checking" | "fresh" | "failed">("checking")
  const [initialJournal, setInitialJournal] = createSignal<"checking" | "fresh" | "failed">("checking")
  let cardElement: HTMLElement | undefined
  let actionButtons: HTMLDivElement | undefined
  let finishFocus: ReturnType<typeof holdActionFocus> | undefined

  const holdFocus = (button?: HTMLButtonElement) => {
    finishFocus = holdActionFocus(cardElement, button)
  }

  const showsActions = (value: Outcome) => value.kind !== "discarded" && value.kind !== "stale" && value.kind !== "unavailable"

  const replacementRequest = createMemo(() => props.replacements.request(props.session, card()))
  const pendingReplacement = () => replacementRequest() !== undefined

  onCleanup(() => {
    controller.abort()

    if (closeConfirmation && state().kind === "confirming") send({ kind: "cancel" })
    closeConfirmation?.()
  })

  createKeyed(() => replacementRequest()?.check(), (checked) => void readStatus(checked))

  const connection = createMemo(() => {
    const server = props.session.server
    const current = props.connection?.(server.id)

    if (current) return { ...current, client: server.client }
  }, undefined, {
    equals: (prior, next) => prior?.generation === next?.generation && prior?.url === next?.url &&
      prior?.username === next?.username && prior?.client === next?.client,
  })

  type Connection = NonNullable<ReturnType<typeof connection>>

  const [viewerVerification, setViewerVerification] = createSignal<ViewerVerification<Connection>>({ kind: "unbound" })

  const originalConnection = createMemo(() => {
    const verification = viewerVerification()

    if (verification.kind !== "unbound") return verification.owner
  })

  const viewerVerified = createMemo(() => viewerVerification().kind === "verified")

  createKeyed(connection, (owner) => setViewerVerification((state) => verifyViewer(state, { kind: "bind", owner })))

  // Retry viewer verification when the journal recovers, without rebinding the card.
  createKeyed(() => {
    const owner = originalConnection()
    const outcome = checkedOutcome()

    if (!owner || connection() !== owner || viewerVerified() || journal() !== "fresh" || !outcome ||
        !showsActions(outcome)) return

    return { owner, outcome }
  }, (check) => {
    setViewerVerification((state) => verifyViewer(state, { kind: "check", check }))
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)])

    void readCopyOutcome(props.session, card(), signal, check.owner.client).catch((): Outcome => ({ kind: "unavailable" }))
      .then((outcome) => {
        if (controller.signal.aborted) return

        const current = connection() === check.owner && checkedOutcome() === check.outcome
        setViewerVerification((state) => verifyViewer(state, {
          kind: "checked", check, outcome: current ? outcome : { kind: "unavailable" },
        }))
      })
  })

  const draftOwner = createMemo(() => {
    const original = originalConnection()
    const current = connection()

    if (current && original && current.client === original.client &&
        current.url === original.url && current.username === original.username) return current
  })

  onMount(() => {
    const mountedState = state()

    if (mountedState.kind === "working" || mountedState.kind === "opening") send({ kind: "refresh" })

    if (mountedState.kind !== "loading" && !replacementRequest()?.check()) void readStatus()

    createKeyed(() => state().kind === "loading" && !replacementRequest()?.check(), () => void readStatus())

    const refresh = () => {
      if (document.visibilityState === "visible") void readStatus()
    }

    window.addEventListener("focus", refresh)
    document.addEventListener("visibilitychange", refresh)
    onCleanup(() => {
      window.removeEventListener("focus", refresh)
      document.removeEventListener("visibilitychange", refresh)
    })
  })

  async function readStatus(check?: Promise<JournalCheck>) {
    // The post-write check supersedes snapshots started while the write was still unresolved.
    if (check) outcomeGeneration = readGeneration

    const generation = ++readGeneration
    const focused = cardElement?.ownerDocument.activeElement

    if (focused instanceof HTMLButtonElement && cardElement?.contains(focused) && focused.hasAttribute("data-journal-action"))
      holdFocus(focused)

    setJournal("checking")

    const { outcome, failure } = await (check ?? readCopyOutcome(props.session, card(), controller.signal).then(
      (outcome): JournalCheck => ({ outcome }),
      (): JournalCheck => ({ outcome: { kind: "unavailable" } }),
    ))

    if (controller.signal.aborted) return

    const latest = generation === readGeneration
    const failed = outcome.kind === "unavailable"

    batch(() => {
      // Returning from comparison belongs to the initial journal request.
      if (generation === 1) setInitialJournal(failed ? "failed" : "fresh")

      if (latest) setJournal(failed ? "failed" : "fresh")

      // Only a newer successful snapshot can advance the outcome.
      if (generation <= outcomeGeneration || (failed && !latest)) return

      const current = state()
      const previous = checkedOutcome()

      const confirmed = previous?.kind === "replaced" || previous?.kind === "restored" ? previous
        : !check && current.outcome.kind === "saved" ? current.outcome
        : undefined

      const next = failed && confirmed ? confirmed : outcome
      const unchanged = JSON.stringify(next) === JSON.stringify(current.outcome)

      if (!failed) {
        outcomeGeneration = generation
        setCheckedOutcome(outcome)
      }

      // An interrupted Save, Undo or Discard can still be awaiting admission.
      if (!check && !replacementOutcome(next) &&
          (current.outcome.kind === "pendingSave" || current.outcome.kind === "pendingUndo" ||
            current.outcome.kind === "pendingDiscard")) return

      if (current.kind === "working" &&
          (current.action !== "replace" && current.action !== "restore" || unchanged && !failed)) return

      if (current.kind === "confirming") {
        if (unchanged && !failed) return
        closeConfirmation?.()
      }

      if (!check && !failed && unchanged && (current.kind === "ready" || current.kind === "opening")) return

      if (!showsActions(next) && actionButtons?.contains(actionButtons.ownerDocument.activeElement)) holdFocus()

      setState({
        kind: current.kind === "opening" ? "opening" : "ready",
        outcome: next,
        openFailed: current.openFailed,
        failure: failed || failure === "unconfirmed" ? undefined : failure,
      })
    })
  }

  const replacementOutcome = (value: Outcome) =>
    value.kind === "replaced" || value.kind === "restored" || value.kind === "pendingReplace" || value.kind === "pendingRestore"

  const outcome = (): Outcome => {
    const checked = checkedOutcome()

    if (checked && replacementOutcome(checked)) return checked
    const current = state().outcome

    return replacementOutcome(current) ? { kind: "unavailable" } : current
  }

  const reviewKey = createMemo(() => {
    const kind = outcome().kind
    const owner = draftOwner()

    if (owner && (kind === "draft" || kind === "saved" || kind === "replaced" || kind === "restored"))
      return { owner, kind, revision: card().revision }
  }, undefined, {
    equals: (prior, next) => prior?.owner === next?.owner && prior?.kind === next?.kind && prior?.revision === next?.revision,
  })

  type ReviewKey = NonNullable<ReturnType<typeof reviewKey>>

  const [draftStatus, setDraftStatus] = createSignal<{ key: ReviewKey; value: ReturnType<typeof decodeStatus> }>()

  const checkedDraft = () => {
    const status = draftStatus()

    if (status && status.key === reviewKey()) return status.value
  }

  const savedReview = () => {
    const status = checkedDraft()

    if (status?.kind === "draft") return status.review
  }

  const display = () => {
    const review = savedReview()
    const { v, sessionID, turnID } = card()

    return review?.kind === "changed" ? { ...review.value, v, sessionID, turnID } : card()
  }

  const rows = createMemo(() => nodeRows(display(), ctx.t, ctx.locale.locale()))
  const counts = createMemo(() => display().summary ?? nodeCounts(rows()))
  const comparison = createMemo(() => savedReview() ? undefined : comparisonRows(card().comparison))
  const diagram = createMemo(() => props.openSchema && packageChangeDiagram(display()))

  const viewPath = () => {
    const value = outcome()

    if (value.kind === "draft") return card().copyPath

    if (value.kind === "saved" || value.kind === "replaced" || value.kind === "restored" || value.kind === "recovered") return value.path
  }

  const connected = () => {
    const verification = viewerVerification()

    if (verification.kind === "verified" && connection() === verification.owner) return verification.owner
  }

  const viewerChecking = () => {
    const verification = viewerVerification()

    return (verification.kind === "checking" || verification.kind === "waiting" && journal() !== "failed") &&
      connection() === verification.owner
  }

  const fallbackViewer = createMemo(() => {
    const path = viewPath()

    if (outcome().kind === "saved" || originalConnection() || !path) return

    return {
      disabled: !session(),
      primary: outcome().kind !== "draft",
      open(button: HTMLButtonElement) {
        if (!connection()) void openPackage(path, button)
      },
    }
  })

  const saved = () => {
    const value = outcome()

    if (value.kind === "saved") return value
  }

  const failure = () => {
    const value = state()

    if (value.kind === "ready" || value.kind === "opening" || value.kind === "confirming") return value.failure
  }

  const recoveryWarning = () =>
    outcome().kind === "pendingReplace" || outcome().kind === "pendingRestore" ||
    (["pendingDiscard", "pendingUndo"].includes(outcome().kind) && failure() === "unconfirmed")

  const ready = () => state().kind === "ready" && !pendingReplacement() && journal() !== "checking"
  const freshActions = () => journal() === "fresh" && !pendingReplacement()
  const canRestoreFocus = () => ready() && !editing() && !!session()

  // The action and the journal can settle independently. Wait until the card's controls render again.
  createKeyed(canRestoreFocus, () => {
    const finish = finishFocus

    if (!finish) return

    queueMicrotask(() => {
      if (controller.signal.aborted || finishFocus !== finish || !canRestoreFocus()) return

      finishFocus = undefined
      finish()
    })
  })

  const draftIssue = () => {
    if (outcome().kind !== "draft" || !originalConnection()) return

    if (!draftOwner()) return "changes.draftConnectionChanged"
    const checked = checkedDraft()

    if (checked && checked.kind !== "draft") return "changes.draftNotConfirmed"
  }

  const disabled = (action?: Action) => {
    const value = state()

    if (pendingReplacement()) return true

    // The dialog restores focus to its opener, which must stay enabled.
    if (value.kind === "confirming") return action !== value.action

    return !session() || editing() || !ready() || journal() !== "fresh" || failure() === "stale" ||
      (outcome().kind === "draft" && !!originalConnection() && checkedDraft()?.kind !== "draft") ||
      (failure() === "unconfirmed" && !canRecover(outcome(), action))
  }

  async function openPackage(path: string, button: HTMLButtonElement) {
    const current = session()

    if (!current || editing() || !ready()) return

    holdFocus(button)
    send({ kind: "open" })

    try {
      const reply = await current.server.client.rpc(packageCopy).open({ sessionID: current.id, path }, {
        location: { directory: current.directory },
        signal: ctx.signal,
      })

      send({ kind: "opened", ok: decodeRestored(reply).path === path })
    } catch {
      send({ kind: "opened", ok: false })
    }
  }

  let reviewRead: { key: ReviewKey; result: Promise<ReturnType<typeof decodeStatus>> } | undefined

  function refreshReview(key: ReviewKey) {
    if (reviewRead?.key === key) return reviewRead.result

    const { owner, revision } = key
    const { copyPath } = card()
    const current = props.session

    const result = owner.client.rpc(packageCopy).status({ sessionID: current.id, copyPath, revision, generation: owner.generation }, {
      signal: controller.signal, location: { directory: current.directory },
    }).then(decodeStatus).catch(() => ({ kind: "unavailable" } as const)).then((status) => {
      if (!controller.signal.aborted && reviewKey() === key && key.kind === "draft")
        setDraftStatus({ key, value: status })

      return status
    }).finally(() => {
      if (reviewRead?.result === result) reviewRead = undefined
    })

    reviewRead = { key, result }

    return result
  }

  createKeyed(reviewKey, (key) => {
    if (key.kind !== "draft") {
      void refreshReview(key)

      return
    }

    const stop = watchDraftReview(() => void refreshReview(key))
    onCleanup(() => {
      setDraftStatus(undefined)
      stop()
    })
  })

  async function act(action: Action, opener?: HTMLButtonElement) {
    const current = session()

    if (!current || !ready() || disabled(action)) return

    let actionState = transition(state(), { kind: "start", action })

    // Let dialog dismissal return to the card even if a journal read hides its opener.
    if (actionState.kind === "confirming") holdFocus(opener)
    else if (actionState.kind === "working") holdFocus()

    setState(actionState)
    let dispatched = false
    let saveFingerprint: string | undefined

    try {
      if (actionState.kind === "confirming") {
        const restoring = actionState.action === "restore"
        const detail = ctx.t(restoring ? "changes.restoreDetail" : "changes.confirmDetail", { name: card().packageName })

        const description = !restoring && stageDEntriesEnabled()
          ? `${detail} ${ctx.t("changes.dependencyReport")} · ${ctx.t("catalog.soon")}`
          : detail

        // The click has no Solid owner. Open under the card so its cleanup also closes the dialog.
        const confirmed = await runWithOwner(cardOwner, () => createRoot((dispose) => {
          closeConfirmation = dispose

          return ctx.dialogs.confirm({
            title: ctx.t(restoring ? "changes.restoreTitle" : "changes.confirmTitle"),
            description,
            confirm: ctx.t(restoring ? "changes.restore" : "changes.confirmReplace"),
            danger: true,
          }).finally(() => {
            dispose()

            if (closeConfirmation === dispose) closeConfirmation = undefined
          })
        }))

        if (state() !== actionState || controller.signal.aborted) return

        if (!confirmed || journal() !== "fresh" || session()?.visit !== current.visit || editing()) {
          send({ kind: "cancel" })

          return
        }

        holdFocus()
        actionState = send({ kind: "confirmed" })
      }

      if (actionState.kind !== "working") return

      const draft = actionState.outcome.kind === "draft"
      const owner = draft ? draftOwner() : connected()
      const previous = display().revision
      const key = draft ? reviewKey() : undefined
      const checked = key?.kind === "draft" ? await refreshReview(key) : undefined
      const refreshed = checked?.kind === "draft" ? checked.review : undefined
      // Runtime checks these exact bytes again before publishing, even if the separate review read failed.
      const saveWithExistingReview = action === "save" && refreshed?.kind === "unavailable"

      const fingerprint = refreshed?.kind === "changed" ? refreshed.value.revision
        : saveWithExistingReview && previous !== card().revision ? previous : undefined

      if (draft && originalConnection() && (!owner || connection() !== owner || checked?.kind !== "draft")) {
        send({ kind: "failure", failure: "preflight" })

        return
      }

      if (owner && !saveWithExistingReview && (refreshed?.kind === "unavailable" || previous !== display().revision)) {
        send({ kind: "cancel" })

        return
      }

      const client = current.server.client
      const sessionID = current.id
      const revision = card().revision

      const mutatesCopy = action === "save" || (action === "replace" && actionState.outcome.kind === "draft") ||
        (action === "discard" && !(actionState.outcome.kind === "pendingDiscard" && actionState.outcome.recorded))

      if (controller.signal.aborted || editing()) {
        send({ kind: "cancel" })

        return
      }

      const latest = mutatesCopy ? await latestReview(client, sessionID, controller.signal) : undefined

      const active = state()

      if (active.kind !== "working" || active.action !== action) return

      if (controller.signal.aborted || editing() || pendingReplacement() || journal() !== "fresh") {
        send({ kind: "cancel" })

        return
      }

      if (
        session()?.visit !== current.visit ||
        current.server.client !== client ||
        (mutatesCopy && latest !== card().turnID)
      ) {
        send({ kind: "failure", failure: "stale" })

        return
      }

      if (owner && connection() !== owner) {
        // Draft actions already wait for the journal to confirm the new generation.
        send(draft ? { kind: "cancel" } : { kind: "failure", failure: "stale" })

        return
      }

      const rpc = client.rpc(packageCopy)
      const options = { location: { directory: current.directory } }
      dispatched = true

      if (action === "replace" || action === "restore") {
        const from = actionState.outcome

        const write = async () => {
          if (action === "restore") {
            if (from.kind === "replaced" || from.kind === "pendingRestore")
              return rpc["restore-previous"]({ sessionID, backupPath: from.backupPath, recordID: from.recordID }, options)

            return
          }

          let selection: Replacement | undefined

          if (from.kind === "pendingReplace") selection = from.selection

          if (from.kind === "draft") selection = { sourcePath: card().copyPath, fingerprint: fingerprint ?? revision }

          if (from.kind === "saved" && from.fingerprint)
            selection = { sourcePath: from.path, fingerprint: from.fingerprint, recordID: from.recordID }

          if (selection) return rpc["replace-original"]({ sessionID, ...selection, confirmed: true }, options)
        }

        const receipt = card()
        batch(() => {
          void props.replacements.track(current, receipt, write, () => readCopyOutcome(current, receipt, ctx.signal, client))
          send({ kind: "cancel" })
        })

        return
      }

      const result = await (async (): Promise<Outcome> => {
        switch (action) {
          case "save":
            saveFingerprint = fingerprint

            return { kind: "saved", ...decodeSaved(await rpc["save-version"]({ sessionID, revision, ...(fingerprint && { fingerprint }) }, options)) }
          case "checkSave": {
            const pending = actionState.outcome

            if (pending.kind !== "pendingSave") return pending

            return decodeSaveCheck(await rpc["check-save"]({
              sessionID, revision, copyPath: card().copyPath, ...(pending.fingerprint && { fingerprint: pending.fingerprint }),
            }, options))
          }

          case "undo":
            if (actionState.outcome.kind !== "saved" && actionState.outcome.kind !== "pendingUndo") return actionState.outcome
            decodeEmpty(await rpc["undo-save"]({
              sessionID, path: actionState.outcome.path, recordID: actionState.outcome.recordID,
            }, options))

            return { kind: "draft" }
          case "discard":
            decodeEmpty(await rpc.discard({ sessionID, revision, ...(fingerprint && { fingerprint }) }, options))

            return { kind: "discarded" }
        }
      })()

      if (ctx.signal.aborted) return

      // Reads started before the direct write result may still describe its prior state.
      outcomeGeneration = readGeneration
      send({ kind: "success", outcome: result })

      if (!controller.signal.aborted && (action === "save" || action === "checkSave") && result.kind === "saved")
        props.onSaved?.()
    } catch (error) {
      if (ctx.signal.aborted) return

      if (!dispatched) {
        const cancelled = state().kind === "confirming" || controller.signal.aborted
        send(cancelled ? { kind: "cancel" } : { kind: "failure", failure: "preflight" })

        return
      }

      const failure = rpcFailure(Option.getOrUndefined(decodeRpcError(error)), action)
      send({ kind: "failure", failure, saveFingerprint })
    }
  }

  const status = () => {
    const value = outcome()

    if (pendingReplacement() && value.kind !== "replaced" && value.kind !== "restored") return ctx.t("changes.loading")

    if ("recovered" in value && value.recovered) return ctx.t("changes.recovered")

    switch (value.kind) {
      case "draft":
        return copyLabel(card().copyPath)
      case "saved":
        return ctx.t("changes.saved", { name: copyLabel(value.name) })
      case "replaced":
        return ctx.t("changes.replaced", { path: copyLabel(value.backupPath) })
      case "restored":
        return ctx.t("changes.restored")
      case "recovered":
        return ctx.t("changes.error.originalRecovered")
      case "discarded":
        return ctx.t("changes.discarded")
      case "stale":
        return ctx.t("changes.stale")
      case "unavailable":
        return ctx.t(journal() === "checking" ? "changes.loading" : "changes.unavailable")
      case "pendingDiscard":
        return ctx.t("changes.pendingDiscard")
      case "pendingSave":
        return ctx.t("changes.pendingSave")
      case "pendingUndo":
        return ctx.t("changes.pendingUndo")
      case "pendingReplace":
        return ctx.t("changes.pendingReplace")
      case "pendingRestore":
        return ctx.t("changes.pendingRestore")
    }
  }

  // The full place on the server, for whoever needs it.
  const statusPath = () => {
    const value = outcome()

    if (value.kind === "draft") return card().copyPath

    if (value.kind === "saved") return value.path

    if (value.kind === "replaced") return value.backupPath
  }

  return (
    <section
      ref={(element) => {
        cardElement = element
        preserveFocusOnUnmount(element)
      }}
      tabIndex={-1}
      data-focus-fallback
      aria-label={ctx.t("changes.title")}
      aria-busy={!ready()}
      data-loginom-schema-journal={diagram() ? schemaOpenerID() : undefined}
      data-loginom-initial-journal={diagram() ? initialJournal() : undefined}
      class={`grid min-w-0 gap-3 rounded-lg border border-border-weak-base bg-surface-base p-4 text-13-regular ${actionCardFocusClass}`}
    >
      <Show when={!props.actionsOnly}>
        <header class="flex flex-wrap items-center gap-x-2 gap-y-1">
          <strong class="min-w-0 break-all text-text-strong">{saved()?.name ?? card().packageName}</strong>
          <Show when={outcome().kind === "draft"}>
            <span class="rounded-md bg-surface-raised-base px-2 py-0.5 text-12-regular text-text-weak">
              {ctx.t("changes.copy")}
            </span>
          </Show>
          <Show when={outcome().kind !== "discarded"}>
            <ul aria-label={ctx.t("changes.counts")} class="flex flex-wrap gap-x-2 sm:ms-auto">
              <For each={shownCounts(counts())}>
                {(counter) => (
                  <li class={countStyles[counter.kind].color}>
                    {countStyles[counter.kind].sign}
                    {counter.number} {ctx.t(`changes.${counter.kind}`)}
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </header>
      </Show>
      <p role={recoveryWarning() ? "alert" : "status"} title={statusPath()} class="break-words text-text-weak">
        {status()}
      </p>
      <Show when={journal() === "failed" || (journal() === "fresh" && savedReview()?.kind === "unavailable")}>
        <Button
          size="small"
          class="justify-self-start"
          data-primary-action
          data-journal-action
          onClick={() => {
            holdFocus()
            void readStatus().then(() => {
              const key = reviewKey()

              if (key) return refreshReview(key)
            })
          }}
        >
          {ctx.t("changes.retryStatus")}
        </Button>
      </Show>
      <Show when={!props.actionsOnly && outcome().kind !== "discarded"}>
        <Show when={savedReview()}>
          {(review) => <p role="status" class="text-text-weak">{ctx.t(
            review().kind === "changed" ? "changes.verificationStale" : "changes.reviewUnavailable",
          )}</p>}
        </Show>
        <Show when={comparison()}>
          {(values) => (
            <section aria-label={ctx.t("verified.title")} class="grid gap-1 text-text-weak">
              <strong class="text-text-strong">{ctx.t("verified.title")}</strong>
              <p>
                {ctx.t(values().outputName ? "changes.rowsAtOutput" : "changes.rowsAtSameOutput", {
                  output: values().outputName ?? "",
                  before: values().original,
                  after: values().copy,
                })}
              </p>
              <p>{ctx.t("changes.rowsCaveat")}</p>
            </section>
          )}
        </Show>
      </Show>
      <Show when={state().openFailed}>
        <p role="alert" class="text-text-danger-base">{ctx.t("changes.openFailed")}</p>
      </Show>
      <Show when={draftIssue()}>
        {(issue) => <p role="alert" class="text-text-danger-base">{ctx.t(issue())}</p>}
      </Show>
      {/* D42: Save waits for the draft check; say so instead of leaving a silently disabled button. */}
      <Show when={!editing() && outcome().kind === "draft" && !!draftOwner() && !checkedDraft()}>
        <p class="text-text-weak">{ctx.t("changes.draftChecking")}</p>
      </Show>
      {/* The agent changed these and could not show the result: the person decides on the copy knowing it. */}
      <Show when={!editing() && outcome().kind === "draft" && unchecked().length > 0}>
        <p role="note" class="text-v2-state-fg-warning wrap-anywhere">
          {ctx.t("changes.unchecked", { titles: unchecked().map((title) => `«${title}»`).join(", ") })}
        </p>
      </Show>
      <Show when={recoveryWarning() || draftIssue() ? undefined : failure()}>
        {(issue) => (
          <p role="alert" class="text-text-danger-base">
            {ctx.t(`changes.error.${issue()}`, {
              folder: card().originalPath.slice(0, Math.max(1, card().originalPath.lastIndexOf("/"))),
            })}
          </p>
        )}
      </Show>
      <Show when={!editing() && showsActions(outcome())}>
        <div
          ref={(element) => {
            actionButtons = element
            preserveFocusOnUnmount(element)
          }}
          class="flex flex-wrap items-center gap-2"
        >
          <Switch>
            <Match when={outcome().kind === "draft"}>
              <Button size="small" variant="contrast" data-primary-action data-journal-action disabled={disabled()} onClick={() => void act("save")}>
                {ctx.t("changes.save")}
              </Button>
            </Match>
            <Match when={outcome().kind === "pendingSave"}>
              <Button size="small" variant="contrast" data-primary-action data-journal-action disabled={disabled("checkSave")} onClick={() => void act("checkSave")}>
                {ctx.t("changes.checkSave")}
              </Button>
            </Match>
            <Match when={outcome().kind === "pendingReplace" && freshActions()}>
              <Button size="small" variant="contrast" data-primary-action data-journal-action disabled={disabled("replace")} onClick={() => void act("replace")}>
                {ctx.t("changes.resumeReplace")}
              </Button>
            </Match>
            <Match when={outcome().kind === "pendingRestore" && freshActions()}>
              <Button size="small" variant="contrast" data-primary-action data-journal-action disabled={disabled("restore")} onClick={() => void act("restore")}>
                {ctx.t("changes.resumeRestore")}
              </Button>
            </Match>
          </Switch>
          <Show when={diagram()}>
            {(schemaDiff) => (
              <Button
                id={schemaOpenerID()}
                size="small"
                disabled={!session()}
                onClick={(event: MouseEvent & { currentTarget: HTMLButtonElement }) => {
                  const current = session()

                  if (current) props.openSchema?.(current, { ...display(), schemaDiff: schemaDiff() }, actions, event.currentTarget)
                }}
              >
                {ctx.t("changes.schema")}
              </Button>
            )}
          </Show>
          <Show when={saved()?.path} keyed>
            {(path) => (
              <Button
                size="small"
                data-primary-action
                data-journal-action
                disabled={!session() || !ready()}
                onClick={(event: MouseEvent & { currentTarget: HTMLButtonElement }) => void openPackage(path, event.currentTarget)}
              >
                {ctx.t("changes.open")}
              </Button>
            )}
          </Show>
          {/* Reserve the stored schema action's space while its connection is being verified. */}
          <Show when={!diagram() && !props.actionsOnly && props.openStoredSchema && viewPath() &&
              (connected() || viewerChecking() || !originalConnection() && props.connectionPending?.(props.session.server.id))}>
            <Button size="small" classList={{ invisible: !connected() }} disabled={!connected()} onClick={() => {
              const owner = session()
              const path = viewPath()
              const connection = connected()

              if (owner && path && connection) props.openStoredSchema?.(owner, path, connection)
            }}>
              {ctx.t("changes.schema")}
            </Button>
          </Show>
          <PackageViewButton
            server={session()?.server}
            path={viewPath()}
            generation={connected()?.generation}
            disabled={!ready()}
            checking={!!viewPath() && viewerChecking()}
            fallback={fallbackViewer()}
          />
          <Show when={outcome().kind === "draft" || saved()?.fingerprint}>
            <Button
              size="small"
              variant="ghost"
              data-journal-action
              disabled={disabled("replace")}
              onClick={(event: MouseEvent & { currentTarget: HTMLButtonElement }) => void act("replace", event.currentTarget)}
            >
              {ctx.t("changes.replace")}
            </Button>
          </Show>
          <Switch>
            <Match when={outcome().kind === "pendingUndo"}>
              <Button size="small" variant="ghost" data-journal-action disabled={disabled("undo")} onClick={() => void act("undo")}>
                {ctx.t("changes.resumeUndo")}
              </Button>
            </Match>
            <Match when={outcome().kind === "pendingDiscard"}>
              <Button size="small" variant="ghost" data-journal-action disabled={disabled("discard")} onClick={() => void act("discard")}>
                {ctx.t("changes.resumeDiscard")}
              </Button>
            </Match>
            <Match when={outcome().kind === "draft"}>
              <Button size="small" variant="ghost" data-journal-action disabled={disabled()} onClick={() => void act("discard")}>
                {ctx.t("changes.discard")}
              </Button>
            </Match>
            <Match when={outcome().kind === "saved"}>
              <Button size="small" variant="ghost" data-journal-action disabled={disabled()} onClick={() => void act("undo")}>
                {ctx.t("changes.undo")}
              </Button>
            </Match>
            <Match when={outcome().kind === "replaced"}>
              <Button
                size="small"
                variant="ghost"
                data-journal-action
                hidden={!freshActions()}
                disabled={!freshActions() || disabled("restore")}
                onClick={(event: MouseEvent & { currentTarget: HTMLButtonElement }) => void act("restore", event.currentTarget)}
              >
                {ctx.t("changes.restore")}
              </Button>
            </Match>
          </Switch>
        </div>
      </Show>
      <Show when={!props.actionsOnly && outcome().kind !== "discarded"}>
        <Collapsible ref={preserveFocusOnUnmount} variant="ghost">
          <Collapsible.Trigger class="gap-1">
            <Collapsible.Arrow class="!opacity-100" />
            {ctx.t("changes.nodeList", { count: String(counts().added + counts().changed + counts().removed) })}
          </Collapsible.Trigger>
          <Collapsible.Content>
            <ul aria-label={ctx.t("changes.nodes")} class="mt-2 grid gap-2">
              <For each={rows()}>
                {(row) => (
                  <li class="flex min-w-0 gap-2 break-words">
                    <span class="w-3 shrink-0">
                      <span aria-hidden="true">{{ added: "+", changed: "~", removed: "−" }[row.kind]}</span>
                      <span class="sr-only">{ctx.t(`facts.status.${row.kind}`)}</span>
                    </span>
                    <div class="min-w-0 flex-1">
                      <span>
                        <strong class="font-medium">
                          <Switch fallback={row.label}>
                            <Match when={row.steps}>
                              {(count) => ctx.plural(row.kind === "removed" ? "changes.expanded" : "changes.collapsed", count(), { name: row.label })}
                            </Match>
                            <Match when={row.kind === "removed"}>
                              <del>{row.label}</del>
                            </Match>
                          </Switch>
                        </strong>
                        <Show when={row.reasons.length > 0}>
                          <span class="text-text-weak">
                            {" — "}
                            {row.reasons
                              .map((reason) =>
                                reason.kind === "renamed"
                                  ? ctx.t("changes.renamed", { name: reason.from })
                                  : ctx.t(`changes.${reason.kind}`),
                              )
                              .join("; ")}
                          </span>
                        </Show>
                      </span>
                      <details class="mt-1">
                        <summary class="w-fit cursor-pointer text-text-weak">{ctx.t("facts.title")}</summary>
                        <Show when={row.facts.length}>
                          <FactsTable facts={row.facts} component={row.component} />
                        </Show>
                        <Show when={row.settingsUnavailable}>
                          <p class="mt-1 text-text-weak">{ctx.t("facts.settingsUnavailable")}</p>
                        </Show>
                        <Show when={row.linkChanges.length}>
                          <ul aria-label={ctx.t("facts.linkChanges")} class="mt-1 grid gap-1">
                            <For each={row.linkChanges}>{(change) => <li>{change}</li>}</For>
                          </ul>
                        </Show>
                      </details>
                    </div>
                  </li>
                )}
              </For>
            </ul>
            <Show when={card().summary}>
              <p class="text-text-weak">{ctx.t("changes.partialDetails")}</p>
            </Show>
          </Collapsible.Content>
        </Collapsible>
      </Show>
    </section>
  )
}

export function FactsTable(props: { facts: FactRow[]; component?: string }) {
  const { t } = usePlugin<typeof definition>()

  return (
    <table
      role="table"
      aria-label={t("facts.title")}
      class="mt-1 w-full table-fixed border-collapse text-left max-[560px]:block"
    >
      <Show when={props.component}>
        {(component) => (
          <caption class="pb-1 text-left text-text-weak max-[560px]:block">
            {t("facts.component", { name: component() })}
          </caption>
        )}
      </Show>
      <thead class="max-[560px]:sr-only">
        <tr>
          <th scope="col" class="w-1/3 px-2 py-1 font-medium text-text-weak">
            {t("facts.settingOrPort")}
          </th>
          <th scope="col" class="px-2 py-1 font-medium text-text-weak">
            {t("facts.before")}
          </th>
          <th scope="col" class="px-2 py-1 font-medium text-text-weak">
            {t("facts.after")}
          </th>
        </tr>
      </thead>
      <tbody role="rowgroup" class="max-[560px]:block">
        <For each={props.facts}>
          {(fact) => (
            <tr
              role="row"
              class="border-t border-border-weak-base align-top [overflow-wrap:anywhere] max-[560px]:grid max-[560px]:grid-cols-2"
            >
              <th role="rowheader" scope="row" class="px-2 py-1 font-medium text-text-weak max-[560px]:col-span-2">
                {fact.label}
              </th>
              <Show
                when={fact.same}
                fallback={
                  <>
                    <td role="cell" class="px-2 py-1 text-text-diff-delete-base">
                      <span aria-hidden="true" class="hidden text-text-weak max-[560px]:inline">
                        {t("facts.beforeLabel")}{" "}
                      </span>
                      {fact.before ?? "—"}
                    </td>
                    <td role="cell" class="px-2 py-1 text-text-diff-add-base">
                      <span aria-hidden="true" class="hidden text-text-weak max-[560px]:inline">
                        {t("facts.afterLabel")}{" "}
                      </span>
                      {fact.after ?? "—"}
                    </td>
                  </>
                }
              >
                <td role="cell" colspan={2} class="px-2 py-1 max-[560px]:col-span-2">
                  {fact.before} <span class="text-text-weak">{t("facts.same")}</span>
                </td>
              </Show>
            </tr>
          )}
        </For>
      </tbody>
    </table>
  )
}

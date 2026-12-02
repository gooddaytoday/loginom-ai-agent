import { createKeyed, usePlugin, type MountedSession } from "@opencode/plugin/gui"
import { nodeCounts } from "@loginom-ai-agent/loginom-host/package-review"
import { Button } from "@opencode/ui/button"
import { Collapsible } from "@opencode/ui/collapsible"
import { Option } from "effect"
import { For, Match, Show, Switch, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import type definition from "./index"
import { PackageViewButton, type PackageViewConnection } from "./package-view"
import type { PackageSchemaNavigation } from "./package-schema/renderer"
import { canRecover, initial, loadedOutcome, transition, type Action, type Outcome, type Replacement } from "./package-changes-machine"
import { comparisonRows, nodeRows, type PackageChanges } from "./package-changes-data"
import type { FactRow } from "./package-changes-facts"
import {
  decodeEmpty,
  decodeReplaced,
  decodeRestored,
  decodeRpcError,
  decodeSaveCheck,
  decodeSaved,
  decodeStatus,
  packageCopy,
  rpcFailure,
} from "./package-changes-rpc"

type SavedReview = Extract<ReturnType<typeof decodeStatus>, { kind: "draft" }>["review"]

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

export function PackageChangesCard(props: {
  changes: PackageChanges
  session: MountedSession
  connection: PackageViewConnection
  openSchema: PackageSchemaNavigation["openPackage"]
}) {
  const ctx = usePlugin<typeof definition>()
  const card = () => props.changes
  const [state, setState] = createSignal(initial)
  const send = (event: Parameters<typeof transition>[1]) => setState((value) => transition(value, event))

  const session = () => {
    const current = ctx.sessions.current()

    if (current?.key === props.session.key && !current.pending) return current
  }

  const editing = () => props.session.server.data.session.status(props.session.id) === "running"
  const controller = new AbortController()
  onCleanup(() => controller.abort())

  const [previewOwner, setPreviewOwner] = createSignal<{
    generation: number
    username: string
    client: MountedSession["server"]["client"]
  }>()

  const readStatus = async (owner: MountedSession, client: MountedSession["server"]["client"]) => {
    const { copyPath, revision } = card()

    const reply = await client.rpc(packageCopy).status({ sessionID: owner.id, copyPath, revision }, {
      signal: controller.signal, location: { directory: owner.directory },
    })

    return loadedOutcome(decodeStatus(reply))
  }

  let initialRead: Promise<Outcome> | undefined
  const loadInitial = () => initialRead ??= readStatus(props.session, props.session.server.client)

  const sameConnection = (owner: NonNullable<ReturnType<typeof previewOwner>>) => {
    const server = props.session.server
    const current = props.connection(server.id)

    return current?.generation === owner.generation && current.username === owner.username && server.client === owner.client
  }

  let previewChecked = false
  createKeyed(() => props.connection(props.session.server.id), (connection) => {
    if (previewChecked) return
    const owner = props.session
    previewChecked = true
    // The card may have loaded before the connection status. Bind a fresh journal read once.
    const bound = { ...connection, client: owner.server.client }
    void Promise.all([loadInitial(), readStatus(owner, bound.client)]).then(([initial, outcome]) => {
      if (!controller.signal.aborted && sameConnection(bound) &&
          initial.kind === outcome.kind && (!("path" in initial) || "path" in outcome && initial.path === outcome.path) &&
          outcome.kind !== "unavailable" && outcome.kind !== "stale" && outcome.kind !== "discarded")
        setPreviewOwner(bound)
    }).catch(() => undefined)
  })
  onMount(async () => {
    try {
      const outcome = await loadInitial()

      if (controller.signal.aborted) return
      send({ kind: "loaded", outcome })
    } catch {
      if (!controller.signal.aborted) send({ kind: "loaded", outcome: { kind: "unavailable" } })
    }
  })
  const [savedReview, setSavedReview] = createSignal<SavedReview>()

  const display = () => {
    const review = savedReview()
    const { v, sessionID, turnID } = card()

    return review?.kind === "changed" ? { ...review.value, v, sessionID, turnID } : card()
  }

  const rows = createMemo(() => nodeRows(display(), ctx.t))
  const counts = createMemo(() => display().summary ?? nodeCounts(rows()))
  const comparison = createMemo(() => savedReview() ? undefined : comparisonRows(card().comparison))
  const outcome = () => state().outcome

  const viewPath = () => {
    const value = outcome()

    if (value.kind === "draft") return card().copyPath

    if (value.kind === "saved" || value.kind === "replaced" || value.kind === "restored") return value.path
  }

  const connected = () => {
    const owner = previewOwner()

    if (owner && sameConnection(owner)) return owner
  }

  const saved = () => {
    const value = outcome()

    if (value.kind === "saved") return value
  }

  const failure = () => {
    const value = state()

    if (value.kind === "ready") return value.failure
  }

  const recoveryWarning = () =>
    ["pendingDiscard", "pendingUndo", "pendingReplace", "pendingRestore"].includes(outcome().kind) && failure() === "unconfirmed"

  const ready = () => state().kind === "ready"

  let reviewRead: Promise<SavedReview> | undefined

  function refreshReview(owner: NonNullable<ReturnType<typeof connected>>) {
    if (reviewRead) return reviewRead

    const { copyPath, revision } = card()
    const current = props.session

    return reviewRead = owner.client.rpc(packageCopy).status({ sessionID: current.id, copyPath, revision, generation: owner.generation }, {
      signal: controller.signal, location: { directory: current.directory },
    }).then((reply): SavedReview => {
      const status = decodeStatus(reply)

      return status.kind === "draft" ? status.review : { kind: "unavailable" }
    }).catch((): SavedReview => ({ kind: "unavailable" })).then((review) => {
      if (!controller.signal.aborted && sameConnection(owner) && card().revision === revision) setSavedReview(review)

      return review
    }).finally(() => { reviewRead = undefined })
  }

  createKeyed(() => outcome().kind === "draft" && connected(), (owner) => {
    const refresh = () => {
      if (!document.hidden) void refreshReview(owner)
    }

    refresh()
    window.addEventListener("focus", refresh)
    document.addEventListener("visibilitychange", refresh)
    onCleanup(() => {
      window.removeEventListener("focus", refresh)
      document.removeEventListener("visibilitychange", refresh)
    })
  })

  const disabled = (action?: Action) =>
    !session() || editing() || !ready() || failure() === "stale" ||
    (failure() === "unconfirmed" && !canRecover(outcome(), action))

  async function act(action: Action) {
    const current = session()

    if (!current || disabled(action)) return
    const before = state()
    const working = transition(before, { kind: "start", action })

    if (working.kind !== "working" || working === before) return
    send({ kind: "start", action })
    let replacement: Replacement | undefined
    let saveFingerprint: string | undefined

    try {
      const owner = connected()
      const previous = display().revision
      const refreshed = owner && working.outcome.kind === "draft" ? await refreshReview(owner) : undefined
      // Runtime checks these exact bytes again before publishing, even if the separate review read failed.
      const saveWithExistingReview = action === "save" && refreshed?.kind === "unavailable"

      const fingerprint = refreshed?.kind === "changed" ? refreshed.value.revision
        : saveWithExistingReview && previous !== card().revision ? previous : undefined

      if ((!owner && previewOwner() && working.outcome.kind === "draft") ||
          (owner && (!sameConnection(owner) || (!saveWithExistingReview &&
            (refreshed?.kind === "unavailable" || previous !== display().revision))))) {
        send({ kind: "cancel" })

        return
      }

      if (
        action === "replace" && working.outcome.kind !== "pendingReplace" &&
        !(await ctx.dialogs.confirm({
          title: ctx.t("changes.confirmTitle"),
          description: ctx.t("changes.confirmDetail", { name: card().packageName }),
          confirm: ctx.t("changes.confirmReplace"),
          danger: true,
        }))
      ) {
        send({ kind: "cancel" })

        return
      }

      const client = current.server.client
      const sessionID = current.id
      const revision = card().revision

      const mutatesCopy = action === "save" || (action === "replace" && working.outcome.kind === "draft") ||
        (action === "discard" && !(working.outcome.kind === "pendingDiscard" && working.outcome.recorded))

      if (editing()) {
        send({ kind: "cancel" })

        return
      }

      const latest = mutatesCopy ? await latestReview(client, sessionID, controller.signal) : undefined

      if (editing()) {
        send({ kind: "cancel" })

        return
      }

      if (
        session()?.visit !== current.visit ||
        current.server.client !== client ||
        (owner && !sameConnection(owner)) ||
        (mutatesCopy && latest !== card().turnID)
      ) {
        send({ kind: "failure", failure: "stale" })

        return
      }

      const rpc = client.rpc(packageCopy)
      const options = { location: { directory: current.directory } }

      const result = await (async (): Promise<Outcome> => {
        switch (action) {
          case "save":
            saveFingerprint = fingerprint

            return { kind: "saved", ...decodeSaved(await rpc["save-version"]({ sessionID, revision, ...(fingerprint && { fingerprint }) }, options)) }
          case "checkSave": {
            const pending = working.outcome

            if (pending.kind !== "pendingSave") return pending

            return decodeSaveCheck(await rpc["check-save"]({
              sessionID, revision, copyPath: card().copyPath, ...(pending.fingerprint && { fingerprint: pending.fingerprint }),
            }, options))
          }

          case "undo":
            if (working.outcome.kind !== "saved" && working.outcome.kind !== "pendingUndo") return working.outcome
            decodeEmpty(await rpc["undo-save"]({
              sessionID, path: working.outcome.path, recordID: working.outcome.recordID,
            }, options))

            return { kind: "draft" }
          case "replace": {
            const from = working.outcome

            if (from.kind === "pendingReplace") replacement = from.selection

            if (from.kind === "draft") replacement = { sourcePath: card().copyPath, fingerprint: fingerprint ?? revision }

            if (from.kind === "saved" && from.fingerprint)
              replacement = { sourcePath: from.path, fingerprint: from.fingerprint, recordID: from.recordID }

            if (!replacement) return from

            return {
              kind: "replaced",
              ...decodeReplaced(await rpc["replace-original"]({
                sessionID, ...replacement, confirmed: true,
              }, options)),
            }
          }

          case "restore":
            if (working.outcome.kind !== "replaced" && working.outcome.kind !== "pendingRestore") return working.outcome

            return {
              kind: "restored",
              ...decodeRestored(
                await rpc["restore-previous"]({
                  sessionID, backupPath: working.outcome.backupPath, recordID: working.outcome.recordID,
                }, options),
              ),
            }
          case "discard":
            decodeEmpty(await rpc.discard({ sessionID, revision, ...(fingerprint && { fingerprint }) }, options))

            return { kind: "discarded" }
        }
      })()

      send({ kind: "success", outcome: result })
    } catch (error) {
      send({ kind: "failure", failure: rpcFailure(Option.getOrUndefined(decodeRpcError(error))), replacement, saveFingerprint })
    }
  }

  const status = () => {
    const value = outcome()

    switch (value.kind) {
      case "draft":
        return card().copyPath
      case "saved":
        return ctx.t("changes.saved", { name: value.name })
      case "replaced":
        return ctx.t("changes.replaced", { path: value.backupPath })
      case "restored":
        return ctx.t("changes.restored")
      case "discarded":
        return ctx.t("changes.discarded")
      case "stale":
        return ctx.t("changes.error.stale")
      case "unavailable":
        return ctx.t(state().kind === "loading" ? "changes.loading" : "changes.unavailable")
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

  return (
    <section
      aria-label={ctx.t("changes.title")}
      aria-busy={!ready()}
      class="grid min-w-0 gap-3 rounded-lg border border-border-weak-base bg-surface-base p-4 text-13-regular"
    >
      <header class="flex flex-wrap items-center gap-x-2 gap-y-1">
        <strong class="min-w-0 break-all text-text-strong">{saved()?.name ?? card().packageName}</strong>
        <Show when={outcome().kind === "draft"}>
          <span class="rounded-md bg-surface-raised-base px-2 py-0.5 text-12-regular text-text-weak">
            {ctx.t("changes.copy")}
          </span>
        </Show>
        <Show when={outcome().kind !== "discarded"}>
          <ul aria-label={ctx.t("changes.counts")} class="flex flex-wrap gap-x-2 sm:ms-auto">
            <For
              each={[
                { kind: "added", sign: "+", color: "text-text-diff-add-base" },
                { kind: "changed", sign: "~", color: "text-text-strong" },
                { kind: "removed", sign: "−", color: "text-text-diff-delete-base" },
              ] satisfies readonly { kind: keyof ReturnType<typeof nodeCounts>; sign: string; color: string }[]}
            >
              {(counter) => (
                <li class={counter.color}>
                  {counter.sign}
                  {counts()[counter.kind]} {ctx.t(`changes.${counter.kind}`)}
                </li>
              )}
            </For>
          </ul>
        </Show>
      </header>
      <p role={recoveryWarning() ? "alert" : "status"} class="break-words text-text-weak">
        {status()}
      </p>
      <Show when={outcome().kind !== "discarded"}>
        <Show when={savedReview()}>
          {(review) => <p role="status" class="text-text-weak">{ctx.t(
            review().kind === "changed" ? "changes.verificationStale" : "changes.reviewUnavailable",
          )}</p>}
        </Show>
        <Show when={comparison()}>
          {(values) => (
            <p class="text-text-weak">
              {values().original === values().copy
                ? ctx.t("changes.sameRows", { rows: String(values().copy) })
                : ctx.t("changes.differentRows", { before: String(values().original), after: String(values().copy) })}
            </p>
          )}
        </Show>
      </Show>
      <Show when={recoveryWarning() ? undefined : failure()}>
        {(issue) => (
          <p role="alert" class="text-text-danger-base">
            {ctx.t(`changes.error.${issue()}`)}
          </p>
        )}
      </Show>
      <Show when={!editing() && outcome().kind !== "discarded" && outcome().kind !== "stale" && outcome().kind !== "unavailable"}>
        <div class="flex flex-wrap items-center gap-2">
          <Switch>
            <Match when={outcome().kind === "draft"}>
              <Button size="small" variant="contrast" disabled={disabled()} onClick={() => void act("save")}>
                {ctx.t("changes.save")}
              </Button>
            </Match>
            <Match when={outcome().kind === "pendingSave"}>
              <Button size="small" variant="contrast" disabled={disabled("checkSave")} onClick={() => void act("checkSave")}>
                {ctx.t("changes.checkSave")}
              </Button>
            </Match>
            <Match when={outcome().kind === "pendingReplace"}>
              <Button size="small" variant="contrast" disabled={disabled("replace")} onClick={() => void act("replace")}>
                {ctx.t("changes.resumeReplace")}
              </Button>
            </Match>
            <Match when={outcome().kind === "pendingRestore"}>
              <Button size="small" variant="contrast" disabled={disabled("restore")} onClick={() => void act("restore")}>
                {ctx.t("changes.resumeRestore")}
              </Button>
            </Match>
          </Switch>
          <Show when={webUrl(card().schemaUrl) || (connected() && viewPath())}>
            <Button size="small" onClick={() => {
              const url = webUrl(card().schemaUrl)
              const owner = session()
              const path = viewPath()
              const connection = connected()

              if (url) ctx.system.openExternal(url)
              else if (owner && path && connection) props.openSchema(owner, path, connection)
            }}>
              {ctx.t("changes.schema")}
            </Button>
          </Show>
          <PackageViewButton
            server={session()?.server}
            path={viewPath()}
            generation={connected()?.generation}
            disabled={state().kind === "working"}
          />
          <Show when={outcome().kind === "draft" || saved()?.fingerprint}>
            <Button size="small" variant="ghost" disabled={disabled()} onClick={() => void act("replace")}>
              {ctx.t("changes.replace")}
            </Button>
          </Show>
          <Switch>
            <Match when={outcome().kind === "pendingUndo"}>
              <Button size="small" variant="ghost" disabled={disabled("undo")} onClick={() => void act("undo")}>
                {ctx.t("changes.resumeUndo")}
              </Button>
            </Match>
            <Match when={outcome().kind === "pendingDiscard"}>
              <Button size="small" variant="ghost" disabled={disabled("discard")} onClick={() => void act("discard")}>
                {ctx.t("changes.resumeDiscard")}
              </Button>
            </Match>
            <Match when={outcome().kind === "draft"}>
              <Button size="small" variant="ghost" disabled={disabled()} onClick={() => void act("discard")}>
                {ctx.t("changes.discard")}
              </Button>
            </Match>
            <Match when={outcome().kind === "saved"}>
              <Button size="small" variant="ghost" disabled={disabled()} onClick={() => void act("undo")}>
                {ctx.t("changes.undo")}
              </Button>
            </Match>
            <Match when={outcome().kind === "replaced"}>
              <Button size="small" variant="ghost" disabled={disabled()} onClick={() => void act("restore")}>
                {ctx.t("changes.restore")}
              </Button>
            </Match>
          </Switch>
        </div>
      </Show>
      <Show when={outcome().kind !== "discarded"}>
        <Collapsible variant="ghost">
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
                          <Show when={row.kind === "removed"} fallback={row.label}>
                            <del>{row.label}</del>
                          </Show>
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
                        <summary class="w-fit cursor-pointer text-text-interactive-base">{ctx.t("facts.title")}</summary>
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

function FactsTable(props: { facts: FactRow[]; component?: string }) {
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

function webUrl(value: string | undefined) {
  if (!value) return
  const url = URL.parse(value)

  if (url && (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) return url.href
}

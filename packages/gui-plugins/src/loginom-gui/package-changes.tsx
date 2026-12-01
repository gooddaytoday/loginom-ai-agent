import { usePlugin, type MountedSession } from "@opencode/plugin/gui"
import { nodeCounts } from "@loginom-ai-agent/loginom-host/package-review"
import { Button } from "@opencode/ui/button"
import { Collapsible } from "@opencode/ui/collapsible"
import { For, Match, Show, Switch, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import type definition from "./index"
import { canRecover, initial, transition, type Action, type Outcome } from "./package-changes-machine"
import { comparisonRows, nodeRows, type PackageChanges } from "./package-changes-data"
import type { FactRow } from "./package-changes-facts"
import {
  decodeEmpty,
  decodeReplaced,
  decodeRestored,
  decodeSaveCheck,
  decodeSaved,
  decodeStatus,
  packageCopy,
  rpcFailure,
} from "./package-changes-rpc"

export function PackageChangesCard(props: { changes: PackageChanges; session: MountedSession }) {
  const ctx = usePlugin<typeof definition>()
  const card = () => props.changes
  const [state, setState] = createSignal(initial)
  const send = (event: Parameters<typeof transition>[1]) => setState((value) => transition(value, event))
  const session = () => {
    const current = ctx.sessions.current()

    if (current?.key === props.session.key && !current.pending) return current
  }

  const controller = new AbortController()
  onCleanup(() => controller.abort())
  onMount(async () => {
    const owner = props.session

    try {
      const { copyPath, revision } = card()

      const reply = await owner.server.client.rpc(packageCopy).status(
        { sessionID: owner.id, copyPath, revision },
        {
          signal: controller.signal,
          location: { directory: owner.directory },
        },
      )

      if (controller.signal.aborted) return
      const known = decodeStatus(reply)
      const loaded: Outcome = known.kind !== "pending" ? known
        : known.action === "discard" ? { kind: "pendingDiscard", recorded: true }
        : known.action === "undo-save" ? { kind: "pendingUndo", path: known.path }
        : { kind: known.action === "save-version" ? "pendingSave" : "unavailable" }
      send({ kind: "loaded", outcome: loaded })
    } catch {
      if (!controller.signal.aborted) send({ kind: "loaded", outcome: { kind: "unavailable" } })
    }
  })
  const rows = createMemo(() => nodeRows(card(), ctx.t))
  const counts = createMemo(() => card().summary ?? nodeCounts(rows()))
  const comparison = createMemo(() => comparisonRows(card().comparison))
  const outcome = () => state().outcome

  const saved = () => {
    const value = outcome()

    if (value.kind === "saved") return value
  }

  const failure = () => {
    const value = state()
    if (value.kind === "ready" || value.kind === "opening") return value.failure
  }
  const recoveryWarning = () =>
    (outcome().kind === "pendingDiscard" || outcome().kind === "pendingUndo") && failure() === "unconfirmed"
  const ready = () => state().kind === "ready"
  const disabled = (action?: Action) =>
    !session() || !ready() || failure() === "stale" ||
    (failure() === "unconfirmed" && !canRecover(outcome(), action))

  async function openPackage(path: string) {
    const current = session()

    if (!current || !ready()) return
    send({ kind: "open" })
    try {
      const reply = await current.server.client
        .rpc(packageCopy)
        .open({ sessionID: current.id, path }, { location: { directory: current.directory } })
      send({ kind: "opened", ok: decodeRestored(reply).path === path })
    } catch {
      send({ kind: "opened", ok: false })
    }
  }

  async function act(action: Action) {
    const current = session()
    if (!current || disabled(action)) return
    const before = state()
    const working = transition(before, { kind: "start", action })

    if (working.kind !== "working" || working === before) return
    send({ kind: "start", action })

    try {
      if (
        action === "replace" &&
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
      let outdated = false
      if (mutatesCopy) {
        const latest = await client.message.list({ sessionID, limit: 20, order: "desc" })
        const boundary = latest.data.findIndex((message) => message.type === "user")
        const last = latest.data
          .slice(0, boundary < 0 ? undefined : boundary)
          .find(
            (message) =>
              message.type === "assistant" &&
              message.content.some(
                (part) =>
                  part.type === "tool" &&
                  part.state.status === "completed" &&
                  Boolean(part.state.metadata?.loginomPackageChanges),
              ),
          )
        outdated = current.server.data.session.status(sessionID) === "running" ||
          last?.type !== "assistant" || last.id !== card().turnID || last.time.completed === undefined
      }
      if (
        session()?.visit !== current.visit ||
        current.server.client !== client ||
        outdated
      ) {
        send({ kind: "failure", failure: "stale" })

        return
      }

      const rpc = client.rpc(packageCopy)
      const options = { location: { directory: current.directory } }

      const result = await (async (): Promise<Outcome> => {
        switch (action) {
          case "save":
            return { kind: "saved", ...decodeSaved(await rpc["save-version"]({ sessionID, revision }, options)) }
          case "checkSave":
            return decodeSaveCheck(await rpc["check-save"]({ sessionID, revision, copyPath: card().copyPath }, options))
          case "undo":
            if (working.outcome.kind !== "saved" && working.outcome.kind !== "pendingUndo") return working.outcome
            decodeEmpty(await rpc["undo-save"]({ sessionID, path: working.outcome.path }, options))

            return { kind: "draft" }
          case "replace": {
            const published = working.outcome.kind === "saved" ? working.outcome : undefined
            const fingerprint = published ? published.fingerprint : revision

            if (!fingerprint) return working.outcome

            return {
              kind: "replaced",
              ...decodeReplaced(
                await rpc["replace-original"](
                  {
                    sessionID,
                    sourcePath: published?.path ?? card().copyPath,
                    fingerprint,
                    confirmed: true,
                  },
                  options,
                ),
              ),
            }
          }

          case "restore":
            if (working.outcome.kind !== "replaced") return working.outcome

            return {
              kind: "restored",
              ...decodeRestored(
                await rpc["restore-previous"]({ sessionID, backupPath: working.outcome.backupPath }, options),
              ),
            }
          case "discard":
            decodeEmpty(await rpc.discard({ sessionID, revision }, options))

            return { kind: "discarded" }
        }
      })()

      send({ kind: "success", outcome: result })
    } catch (error) {
      send({ kind: "failure", failure: rpcFailure(error) })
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
    }
  }

  const viewedPackage = () => {
    const value = outcome()

    if (value.kind === "saved" || value.kind === "replaced" || value.kind === "restored") return value.path

    return card().copyPath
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
      <Show when={state().openFailed}>
        <p role="alert" class="text-text-danger-base">
          {ctx.t("changes.openFailed")}
        </p>
      </Show>
      <Show when={outcome().kind !== "discarded" && outcome().kind !== "stale" && outcome().kind !== "unavailable"}>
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
            <Match when={outcome().kind === "saved"}>
              <Button
                size="small"
                disabled={!session() || !ready()}
                onClick={() => void openPackage(viewedPackage())}
              >
                {ctx.t("changes.open")}
              </Button>
            </Match>
          </Switch>
          <Show when={webUrl(card().schemaUrl)}>
            {(url) => (
              <Button size="small" onClick={() => ctx.system.openExternal(url())}>
                {ctx.t("changes.schema")}
              </Button>
            )}
          </Show>
          <Show when={["draft", "replaced", "restored"].includes(outcome().kind)}>
            <Button
              size="small"
              disabled={!session() || !ready()}
              onClick={() => void openPackage(viewedPackage())}
            >
              {ctx.t("changes.loginom")}
            </Button>
          </Show>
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

import { usePlugin, type MountedSession } from "@opencode/plugin/gui"
import { nodeCounts, nodeRows } from "@loginom-ai-agent/loginom-host/package-review"
import { Button } from "@opencode/ui/button"
import { Collapsible } from "@opencode/ui/collapsible"
import { For, Match, Show, Switch, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import type definition from "./index"
import { canRecover, initial, transition, type Action, type Outcome, type Replacement } from "./package-changes-machine"
import { comparisonRows, type PackageChanges } from "./package-changes-data"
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
      const reply = await owner.server.client.rpc(packageCopy).status({ sessionID: owner.id, copyPath, revision }, {
        signal: controller.signal, location: { directory: owner.directory },
      })
      if (controller.signal.aborted) return
      const known = decodeStatus(reply)
      const loaded: Outcome = known.kind !== "pending" ? known
        : known.action === "discard" ? { kind: "pendingDiscard", recorded: true }
        : known.action === "undo-save" ? { kind: "pendingUndo", path: known.path }
        : known.action === "replace-original"
          ? { kind: "pendingReplace", selection: { sourcePath: known.sourcePath, fingerprint: known.fingerprint } }
        : known.action === "restore-previous" ? { kind: "pendingRestore", backupPath: known.backupPath }
        : { kind: "pendingSave" }
      send({ kind: "loaded", outcome: loaded })
    } catch {
      if (!controller.signal.aborted) send({ kind: "loaded", outcome: { kind: "unavailable" } })
    }
  })
  const rows = createMemo(() => nodeRows(card().edits))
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
    ["pendingDiscard", "pendingUndo", "pendingReplace", "pendingRestore"].includes(outcome().kind) && failure() === "unconfirmed"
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
    let replacement: Replacement | undefined
    try {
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
            const from = working.outcome
            if (from.kind === "pendingReplace") replacement = from.selection
            if (from.kind === "draft") replacement = { sourcePath: card().copyPath, fingerprint: revision }
            if (from.kind === "saved" && from.fingerprint)
              replacement = { sourcePath: from.path, fingerprint: from.fingerprint }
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
      send({ kind: "failure", failure: rpcFailure(error), replacement })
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
            <ul aria-label={ctx.t("changes.nodes")} class="grid gap-1 border-t border-border-weak-base pt-3">
              <For each={rows()}>
                {(row) => (
                  <li class="flex min-w-0 gap-2 break-words">
                    <span aria-hidden="true" class="w-3 shrink-0">
                      {{ added: "+", changed: "~", removed: "−" }[row.kind]}
                    </span>
                    <span class="min-w-0">
                      <Show when={row.kind === "removed"} fallback={row.label}>
                        <del>{row.label}</del>
                      </Show>
                      <Show when={row.reasons.length > 0}>
                        <span class="text-text-weak">
                          {" "}
                          —{" "}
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
                  </li>
                )}
              </For>
            </ul>
            <Show when={card().summary}>
              <p class="text-text-weak">{ctx.t("changes.partialDetails")}</p>
            </Show>
          </Collapsible.Content>
        </Collapsible>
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
    </section>
  )
}

function webUrl(value: string | undefined) {
  if (!value) return
  const url = URL.parse(value)
  if (url && (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) return url.href
}

import { usePlugin } from "@opencode/plugin/gui"
import { Button } from "@opencode/ui/button"
import { For, Match, Show, Switch, createMemo, createSignal } from "solid-js"
import type definition from "./index"
import { initial, transition, type Action, type Outcome } from "./package-changes-machine"
import { comparisonRows, nodeRows, packageChangesTools, type PackageChanges } from "./package-changes-data"
import {
  decodeEmpty,
  decodeReplaced,
  decodeRestored,
  decodeSaved,
  packageCopy,
  rpcFailure,
} from "./package-changes-rpc"

export function PackageChangesCard(props: { changes: PackageChanges }) {
  const ctx = usePlugin<typeof definition>()
  const card = () => props.changes
  const [memory, update] = ctx.storage.memory(
    `package-changes:${ctx.sessions.current()?.key ?? card().sessionID}:${card().revision}`,
    {
      initial: { state: initial },
    },
  )
  const state = () => memory.state
  const send = (event: Parameters<typeof transition>[1]) =>
    update((draft) => {
      draft.state = transition(draft.state, event)
    })
  const session = () => {
    const current = ctx.sessions.current()
    if (current?.id === card().sessionID && !current.pending) return current
  }
  const rows = createMemo(() => nodeRows(card().edits))
  const comparison = createMemo(() => comparisonRows(card().comparison))
  const outcome = () => state().outcome
  const saved = () => {
    const value = outcome()
    if (value.kind === "saved") return value
  }
  const failure = () => {
    const value = state()
    if (value.kind === "ready") return value.failure
  }
  const [opening, setOpening] = createSignal(false)
  const [openFailed, setOpenFailed] = createSignal(false)
  const disabled = () =>
    !session() || opening() || state().kind === "working" || failure() === "stale" || failure() === "unconfirmed"

  async function openPackage(path: string) {
    const current = session()

    if (!current || opening() || state().kind === "working") return
    setOpenFailed(false)
    setOpening(true)
    try {
      const reply = await current.server.client
        .rpc(packageCopy)
        .open({ sessionID: current.id, path }, { location: { directory: current.directory } })
      setOpenFailed(decodeRestored(reply).path !== path)
    } catch {
      setOpenFailed(true)
    } finally {
      setOpening(false)
    }
  }

  async function act(action: Action) {
    const current = session()
    if (!current || disabled()) return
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
      const mutatesCopy = action === "save" || action === "replace" || action === "discard"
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
                packageChangesTools.includes(part.name) &&
                part.state.status === "completed" &&
                Boolean(part.state.metadata?.loginomPackageChanges),
            ),
        )
      if (
        session()?.visit !== current.visit ||
        current.server.client !== client ||
        (mutatesCopy &&
          (current.server.data.session.status(sessionID) === "running" ||
            last?.type !== "assistant" ||
            last.id !== card().turnID ||
            last.time.completed === undefined))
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
          case "undo":
            if (working.outcome.kind !== "saved") return working.outcome
            decodeEmpty(await rpc["undo-save"]({ sessionID, path: working.outcome.path }, options))
            return { kind: "draft" }
          case "replace":
            return {
              kind: "replaced",
              ...decodeReplaced(await rpc["replace-original"]({ sessionID, revision, confirmed: true }, options)),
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
      aria-busy={state().kind === "working"}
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
              ]}
            >
              {(counter) => (
                <li class={counter.color}>
                  {counter.sign}
                  {rows().filter((row) => row.kind === counter.kind).length} {ctx.t(`changes.${counter.kind}`)}
                </li>
              )}
            </For>
          </ul>
        </Show>
      </header>
      <p role="status" class="break-words text-text-weak">
        {status()}
      </p>
      <Show when={outcome().kind !== "discarded"}>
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
      <Show when={failure()}>
        {(issue) => (
          <p role="alert" class="text-text-danger-base">
            {ctx.t(`changes.error.${issue()}`)}
          </p>
        )}
      </Show>
      <Show when={openFailed()}>
        <p role="alert" class="text-text-danger-base">
          {ctx.t("changes.openFailed")}
        </p>
      </Show>
      <Show when={outcome().kind !== "discarded"}>
        <div class="flex flex-wrap items-center gap-2">
          <Switch>
            <Match when={outcome().kind === "draft"}>
              <Button size="small" variant="contrast" disabled={disabled()} onClick={() => void act("save")}>
                {ctx.t("changes.save")}
              </Button>
            </Match>
            <Match when={outcome().kind === "saved"}>
              <Button
                size="small"
                disabled={!session() || opening() || state().kind === "working"}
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
          <Show when={outcome().kind !== "saved"}>
            <Button
              size="small"
              disabled={!session() || opening() || state().kind === "working"}
              onClick={() => void openPackage(viewedPackage())}
            >
              {ctx.t("changes.loginom")}
            </Button>
          </Show>
          <Show when={outcome().kind === "draft" || outcome().kind === "saved"}>
            <Button size="small" variant="ghost" disabled={disabled()} onClick={() => void act("replace")}>
              {ctx.t("changes.replace")}
            </Button>
          </Show>
          <Switch>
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
    </section>
  )
}

function webUrl(value: string | undefined) {
  if (!value) return
  const url = URL.parse(value)
  if (url && (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) return url.href
}

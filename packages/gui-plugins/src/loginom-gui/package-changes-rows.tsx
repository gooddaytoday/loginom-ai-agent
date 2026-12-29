import { usePlugin } from "@opencode/plugin/gui"
import { For, Match, Show, Switch } from "solid-js"
import type definition from "./index"
import type { nodeRows } from "./package-changes-data"
import type { FactRow } from "./package-changes-facts"

export type ChangedRow = ReturnType<typeof nodeRows>[number]

/** A node of the comparison and what became of it. Its settings and links are a press away or, with `open`, in sight. */
export function ChangedNode(props: { row: ChangedRow; open?: boolean }) {
  const ctx = usePlugin<typeof definition>()

  const details = () => (
    <>
      <Show when={props.row.facts.length}>
        <FactsTable facts={props.row.facts} component={props.row.component} />
      </Show>
      <Show when={props.row.settingsUnavailable}>
        <p class="mt-1 text-text-weak">
          {ctx.t(props.open && props.row.kind === "changed" ? "packageReview.hiddenSetting" : "facts.settingsUnavailable")}
        </p>
      </Show>
      <Show when={props.row.linkChanges.length}>
        <ul aria-label={ctx.t("facts.linkChanges")} class="mt-1 grid gap-1">
          <For each={props.row.linkChanges}>{(change) => <li>{change}</li>}</For>
        </ul>
      </Show>
    </>
  )

  return (
    <li class="flex min-w-0 gap-2 break-words">
      <span class="w-3 shrink-0">
        <span aria-hidden="true">{{ added: "+", changed: "~", removed: "−" }[props.row.kind]}</span>
        <span class="sr-only">{ctx.t(`facts.status.${props.row.kind}`)}</span>
      </span>
      <div class="min-w-0 flex-1">
        <span>
          <strong class="font-medium">
            <Switch fallback={props.row.label}>
              <Match when={props.row.steps}>
                {(count) => ctx.plural(props.row.kind === "removed" ? "changes.expanded" : "changes.collapsed", count(), { name: props.row.label })}
              </Match>
              <Match when={props.row.kind === "removed"}>
                <del>{props.row.label}</del>
              </Match>
            </Switch>
          </strong>
          <Show when={props.row.reasons.length > 0}>
            <span class="text-text-weak">
              {" — "}
              {props.row.reasons
                .map((reason) =>
                  reason.kind === "renamed"
                    ? ctx.t("changes.renamed", { name: reason.from })
                    : ctx.t(`changes.${reason.kind}`),
                )
                .join("; ")}
            </span>
          </Show>
        </span>
        <Show when={!props.open} fallback={details()}>
          <details class="mt-1">
            <summary class="w-fit cursor-pointer text-text-weak">{ctx.t("facts.title")}</summary>
            {details()}
          </details>
        </Show>
      </div>
    </li>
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

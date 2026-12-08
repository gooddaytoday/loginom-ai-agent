import { usePlugin } from "@opencode/plugin/gui"
import { For, Match, Show, Switch } from "solid-js"
import { checkAction, stageDEntriesEnabled, upcomingPackageActions } from "./catalog"
import type { PackageAction, PackageSelection } from "./contract"
import type definition from "./index"
import type { watchPackageVariables } from "./package-selection"
import { PackageVariables } from "./package-variables"
import { SelectedPackageDiagram } from "./package-schema/page"
import { PackageViewButton } from "./package-view"

export default function Packages(props: {
  selected?: PackageSelection
  emptyHint: string
  uploadInterrupted: boolean
  actions: readonly PackageAction[]
  choose: () => void
  openChat: (entry: Extract<PackageSelection, { kind: "loginom" }>) => void
  upload: (file?: File) => void
  variables: ReturnType<typeof watchPackageVariables>
  run: (action: PackageAction, entry: Extract<PackageSelection, { kind: "loginom" }>) => void
}) {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui
  const stageD = stageDEntriesEnabled()
  const local = () => props.selected?.kind === "file" ? props.selected : undefined
  const remote = () => props.selected?.kind === "loginom" ? props.selected : undefined
  const actions = () => remote() ? props.actions : props.actions.filter((action) => action.id === checkAction.id)

  const uploadWarning = () => (
    <Show when={props.uploadInterrupted}>
      <p role="alert" class="text-13-regular text-v2-state-fg-danger">
        {ctx.t("packages.uploadUncertain")}
      </p>
    </Show>
  )

  const diagram = (entry: PackageSelection) => (
    <SelectedPackageDiagram
      entry={entry}
      renderVariables={(nodeAction) => (
        <PackageVariables
          state={props.variables.state(entry)}
          toggle={(open) => props.variables.toggle(entry, open)}
          retry={() => props.variables.retry(entry)}
          nodeAction={(usage) => nodeAction(usage.nodeId)}
        />
      )}
    />
  )

  return (
    <main class="h-full min-h-0 w-full overflow-auto">
      <div class="mx-auto flex w-full max-w-[960px] flex-col gap-5 px-4 py-6 sm:px-8">
        <header class="flex flex-wrap items-center justify-between gap-3">
          <h1 class="text-xl font-semibold">{ctx.t("packages.title")}</h1>
          <div class="flex flex-wrap gap-2">
            <ui.Button variant="contrast" onClick={props.choose}>
              {ctx.t("packages.fromLoginom")}
            </ui.Button>
            <ui.Button onClick={() => props.upload(local()?.file)}>{ctx.t("packages.fromComputer")}</ui.Button>
          </div>
        </header>
        <Show when={!local()}>{uploadWarning()}</Show>
        <Switch fallback={<p class="text-text-weak">{props.emptyHint}</p>}>
          <Match when={local()} keyed>
            {(entry) => (
              <section class="rounded-xl border border-border-weak-base p-4">
                <div class="flex flex-wrap items-center gap-2">
                  <h2 class="min-w-0 break-all">{entry.file.name}</h2>
                  <ui.Button onClick={() => props.upload(entry.file)}>{ctx.t("packages.copy")}</ui.Button>
                  <Show when={stageD}>
                    <ui.Button disabled>{ctx.t("packages.downloadCopy")} · {ctx.t("catalog.soon")}</ui.Button>
                  </Show>
                </div>
                <div class="mt-4 flex flex-col gap-4">
                  {uploadWarning()}
                  {diagram(entry)}
                </div>
              </section>
            )}
          </Match>
          <Match when={remote()} keyed>
            {(entry) => (
              <section class="rounded-xl border border-border-weak-base p-4">
                <div class="flex flex-wrap items-start gap-3">
                  <ui.Icon name="file-document" />
                  <div class="min-w-0 break-all">
                    <h2 class="text-16-medium">{entry.package.name}</h2>
                    <p class="text-12-regular text-text-weak">{entry.package.path}</p>
                  </div>
                  <Show when={stageD}>
                    <ui.Button onClick={() => props.openChat(entry)}>{ctx.t("packages.openChat")}</ui.Button>
                  </Show>
                  <PackageViewButton
                    server={ctx.servers.get(entry.connection.server)}
                    path={entry.package.path}
                    generation={entry.connection.generation}
                  />
                </div>
                <div class="mt-4">
                  {diagram(entry)}
                </div>
              </section>
            )}
          </Match>
        </Switch>
        <section class="flex flex-col gap-2" aria-label={ctx.t("packages.actions")}>
          <h2 class="text-16-medium">{ctx.t("packages.actions")}</h2>
          <Show when={stageD ? props.selected : remote()}>
            <div class="grid gap-2 sm:grid-cols-2">
              <For each={actions()} fallback={<Show when={remote()}><p class="text-text-weak">{ctx.t("packages.noActions")}</p></Show>}>
                {(action) => (
                  <button
                    type="button"
                    class="rounded-lg border border-border-weak-base p-3 text-start hover:bg-surface-base-hover"
                    onClick={() => {
                      const entry = props.selected

                      if (entry?.kind === "loginom") props.run(action, entry)

                      if (entry?.kind === "file") action.run(entry)
                    }}
                  >
                    <span class="block text-13-medium">{action.title}</span>
                    <Show when={action.description}>
                      <span class="text-12-regular text-text-weak">{action.description}</span>
                    </Show>
                  </button>
                )}
              </For>
              <For each={stageD ? upcomingPackageActions : []}>
                {(action) => (
                  <button
                    type="button"
                    class="rounded-lg border border-border-weak-base p-3 text-start disabled:opacity-70"
                    disabled
                  >
                    <span class="block text-13-medium">{ctx.t(action.packageLabel)}</span>
                    <span class="text-12-regular text-text-weak">{ctx.t("catalog.soon")}</span>
                  </button>
                )}
              </For>
            </div>
          </Show>
          <a class="w-fit text-13-medium underline" href={`/page/${encodeURIComponent(ctx.id)}/catalog`}>
            {ctx.t("packages.moreActions")}
          </a>
        </section>
      </div>
    </main>
  )
}

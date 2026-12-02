import {
  BuiltinSlot,
  builtinContext,
  ComposerAddItem,
  ComposerFileType,
  type ComposerSlotInput,
} from "@opencode/plugin/gui/builtin"
import type { Plugin } from "@opencode/plugin/gui"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { Tooltip } from "@opencode/ui/tooltip"
import { getDirectory, getFilename } from "@opencode/util/path"
import { createMemo, createSignal, For, onCleanup, Show, type Accessor, type Signal } from "solid-js"
import { stageDEntriesEnabled, upcomingPackageActions } from "./catalog"
import type { PackageAction, PackageSelection, RemotePackageSelection } from "./contract"
import type definition from "./index"
import { watchPackageSelection } from "./package-selection"

const packageFile = {
  mime: "application/vnd.loginom.package",
  matches: (filename: string) => filename.toLowerCase().endsWith(".lgp"),
} satisfies ComposerFileType

const check = { label: "composerCheck", skill: "package-linter", prompt: "composerCheckPrompt" } as const

const legacyCatalogActions = ["composerImprove", "composerCompare"] as const

const upcomingLocalActions = upcomingPackageActions.filter((item) => item.id !== check.skill)

export function registerComposer(
  ctx: Parameters<Plugin.Setup<typeof definition>>[0],
  packages: {
    actions: Accessor<readonly PackageAction[]>
    refresh: Accessor<number>
    choose(select: (selection: PackageSelection) => void, showPage: () => void): void
    selected: Accessor<PackageSelection | undefined>
    showDiagram(selection: PackageSelection): void
    run(action: PackageAction, selection: RemotePackageSelection): void
  },
) {
  // A package from Loginom stays with its draft only while this window runs, like the draft's other unsent state.
  const drafts = new WeakMap<object, Signal<RemotePackageSelection | undefined>>()
  const stageD = stageDEntriesEnabled(ctx.app.channel)

  const draftPackage = (draft: ComposerSlotInput["draft"]) => {
    const existing = drafts.get(draft)

    if (existing) return existing
    const selection = createSignal<RemotePackageSelection>()
    drafts.set(draft, selection)

    return selection
  }

  const catalog = (input: ComposerSlotInput) => input.openPage(ctx.id, "catalog")
  const router = builtinContext(ctx).router

  // The latest diagram request wins across both attachment sources.
  let reading: AbortController | undefined

  // However it was attached, an .lgp in the draft is a path on the server that runs the draft, a new one included. Its
  // bytes come back through that server's file API, scoped to the file's own folder like an attached image, and the
  // packages page reads them as a file picked on this computer.
  async function showAttached(input: ComposerSlotInput, file: ComposerSlotInput["files"][number], lifetime: AbortSignal) {
    reading?.abort()
    const attempt = new AbortController()
    reading = attempt
    const signal = AbortSignal.any([ctx.signal, attempt.signal, lifetime])

    const bytes = await ctx.servers
      .get(input.server)
      ?.client.file.read(
        { path: getFilename(file.path), location: { directory: getDirectory(file.path) } },
        { signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) },
      )
      .catch(() => undefined)

    if (reading === attempt) reading = undefined

    if (signal.aborted) return

    if (!bytes) {
      ctx.toast.show({ variant: "error", title: ctx.t("failed") })

      return
    }

    packages.showDiagram({ kind: "file", file: new File([new Uint8Array(bytes)], file.filename) })
    input.openPage(ctx.id, "packages")
  }

  function PackageCard(props: {
    input: ComposerSlotInput
    name: string
    source: "file" | "loginom"
    actions: readonly PackageAction[]
    run(action: PackageAction): void
    diagram?(): void
    remove(): void
  }) {
    const available = () => props.input.hasSkill(check.skill)
    const hint = () => ctx.t("composerSkillUnavailable", { skill: check.skill })

    return (
      <div class="flex min-w-0 flex-col gap-2 text-v2-text-text-base">
        <div class="flex min-w-0 items-center gap-2 rounded-lg border border-v2-border-border-base px-2 py-1">
          <Icon name="file-document" class="shrink-0" />
          <div class="min-w-0 flex-1">
            <div class="truncate text-sm font-semibold" title={props.name}>
              {props.name}
            </div>
            <div class="text-xs text-v2-text-text-muted">
              {ctx.t(props.source === "file" ? "composerFile" : "title")}
            </div>
          </div>
          <Show when={props.diagram}>
            {(diagram) => (
              <Button type="button" variant="ghost-muted" size="small" onClick={() => diagram()()}>
                {ctx.t("packages.diagram")}
              </Button>
            )}
          </Show>
          <IconButton
            type="button"
            variant="ghost-muted"
            icon={<Icon name="close" />}
            aria-label={ctx.t("composerRemove", { name: props.name })}
            onClick={props.remove}
          />
        </div>
        <div role="group" aria-label={ctx.t("packages.actions")} class="flex flex-wrap items-center gap-1">
          <span class="text-xs text-v2-text-text-muted">{ctx.t("packages.actions")}:</span>
          <For each={props.actions}>
            {(action) => (
              <Button
                type="button"
                variant="ghost-muted"
                size="small"
                title={action.description}
                onClick={() => props.run(action)}
              >
                {action.title}
              </Button>
            )}
          </For>
          <Show when={props.source === "file"}>
            <Tooltip value={hint()} inactive={available()} triggerTabIndex={0}>
              <Button
                type="button"
                variant="ghost-muted"
                size="small"
                disabled={!available()}
                aria-description={available() ? undefined : hint()}
                onClick={() => props.input.appendSkillPrompt(check.skill, ctx.t(check.prompt, { name: props.name }))}
              >
                {ctx.t(check.label)}
              </Button>
            </Tooltip>
          </Show>
          <Show
            when={stageD}
            fallback={
              <For each={legacyCatalogActions}>
                {(action) => (
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="small"
                    title={ctx.t("composerAddAction")}
                    onClick={() => catalog(props.input)}
                  >
                    <Icon name="plus" size="small" />
                    {ctx.t(action)}
                  </Button>
                )}
              </For>
            }
          >
            <For each={props.source === "file" ? upcomingLocalActions : upcomingPackageActions}>
              {(action) => (
                <Button type="button" variant="ghost-muted" size="small" disabled>
                  {ctx.t(action.packageLabel)} · {ctx.t("catalog.soon")}
                </Button>
              )}
            </For>
          </Show>
          <Button type="button" variant="ghost-muted" size="small" onClick={() => catalog(props.input)}>
            {ctx.t("composerMore")}
          </Button>
          <Show when={props.source === "loginom"}>
            <div class="flex w-full flex-wrap items-center gap-1">
              <Show when={!stageD}>
                <span class="text-xs text-v2-text-text-muted">{ctx.t("composerLocalPackageRequired")}</span>
              </Show>
              <Button type="button" variant="ghost-muted" size="small" onClick={() => props.input.attach()}>
                {ctx.t("composerChooseLocalPackage")}
              </Button>
            </div>
          </Show>
        </div>
      </div>
    )
  }

  ctx.add(ComposerFileType, packageFile)
  ctx.add(ComposerAddItem, {
    get title() {
      return ctx.t("packages.pickFromLoginom")
    },
    icon: "folder",
    run(input) {
      packages.choose(
        (selection) => {
          if (selection.kind === "file") return input.attach(selection.file)

          draftPackage(input.draft)[1](selection)
        },
        () => input.openPage("packages"),
      )
    },
  })
  ctx.add(ComposerAddItem, {
    get title() {
      return ctx.t("composerFile")
    },
    icon: "file-document",
    get keys() {
      return ctx.keybinds.keybind("file.attach")
    },
    replacesAttachment: true,
    run: (input) => input.attach(),
  })
  ctx.add(ComposerAddItem, {
    get title() {
      return ctx.t("composerCatalog")
    },
    run: (input) => input.openPage("catalog"),
  })
  ctx.add(BuiltinSlot, {
    at: "composer.above",
    render: (input) => {
      const [selection, setSelection] = draftPackage(input.draft)
      // The guard shows a Loginom package only after the current connection confirms it and drops it on another one.
      const guard = watchPackageSelection(ctx, selection, () => setSelection(undefined), packages.refresh)

      const remote = () => {
        const entry = guard.visible()

        return entry?.kind === "loginom" ? entry : undefined
      }

      return (
        <>
          <Show when={remote()}>
            {(item) => (
              <PackageCard
                input={input}
                name={item().package.name}
                source="loginom"
                actions={packages.actions()}
                run={async (action) => {
                  const entry = item()

                  if ((await guard.verify(entry)) && selection() === entry) packages.run(action, entry)
                }}
                diagram={() => {
                  reading?.abort()
                  packages.showDiagram(item())
                  input.openPage(ctx.id, "packages")
                }}
                remove={() => setSelection(undefined)}
              />
            )}
          </Show>
          <For each={input.files.filter((file) => file.mime === packageFile.mime)}>
            {(file) => {
              const lifetime = createMemo(() => {
                router.path()
                packages.selected()
                const controller = new AbortController()
                onCleanup(() => controller.abort())

                return controller.signal
              })

              return (
                <PackageCard
                  input={input}
                  name={file.filename}
                  source="file"
                  actions={packages.actions().filter((action) => action.acceptsFile)}
                  run={(action) => action.run({ kind: "path", name: file.filename, path: file.path })}
                  diagram={() => void showAttached(input, file, lifetime())}
                  remove={() => input.removeFile(file.id)}
                />
              )
            }}
          </For>
        </>
      )
    },
  })
}

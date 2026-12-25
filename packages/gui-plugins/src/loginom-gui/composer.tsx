import {
  BuiltinSlot,
  builtinContext,
  ComposerAddItem,
  ComposerFileType,
  type ComposerSlotInput,
} from "@opencode/plugin/gui/builtin"
import { createKeyed, type Plugin } from "@opencode/plugin/gui"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { uuid } from "@opencode/util/uuid"
import { createMemo, createSignal, For, onCleanup, Show, type Accessor, type Signal } from "solid-js"
import { dashboardAction, improveAction, reviewAction, stageDEntriesEnabled } from "./catalog"
import type { MessageRequest, PackageAction, PackageSelection, RemotePackageSelection } from "./contract"
import type definition from "./index"
import { readPackageFile } from "./local-package"
import type { createMessageRequests } from "./message-request"
import { watchPackageSelection } from "./package-selection"

const packageFile = {
  mime: "application/vnd.loginom.package",
  matches: (filename: string) => filename.toLowerCase().endsWith(".lgp"),
} satisfies ComposerFileType

const legacyCatalogActions = ["composerImprove"] as const

type Context = Parameters<Plugin.Setup<typeof definition>>[0]

// The dashboard skill alone gives no access to Loginom, so the package would have nothing to open it.
const dashboardSkills = [dashboardAction.id, "loginom-automation"]

/** The request a package button sends at once. «Улучшить» has none: its text waits for the person's own words. */
export function packageRequest(ctx: Context, action: string, entry: RemotePackageSelection): MessageRequest | undefined {
  const { name } = entry.package
  const { server } = entry.connection
  const path = JSON.stringify(entry.package.path)

  if (action === reviewAction.id)
    return {
      server,
      skills: [reviewAction.id],
      text: ctx.t("composerReviewPrompt", { path }),
      shown: ctx.t("packageReview.request", { name }),
    }

  if (action === dashboardAction.id)
    return {
      server,
      skills: dashboardSkills,
      text: ctx.t("composerDashboardPrompt", { path }),
      shown: ctx.t("composerDashboardShown", { name }),
    }
}

export function registerComposer(
  ctx: Context,
  packages: {
    actions: Accessor<readonly PackageAction[]>
    refresh: Accessor<number>
    choose(select: (selection: PackageSelection) => void, showPage: () => void): void
    selected: Accessor<PackageSelection | undefined>
    opened: Accessor<{ server: string; sessionID: string; selection: RemotePackageSelection } | undefined>
    clearOpened(): void
    showDiagram(selection: PackageSelection, localPath?: string): void
    run(action: PackageAction, selection: RemotePackageSelection): void
    requests: ReturnType<typeof createMessageRequests>
  },
) {
  // A package from Loginom stays with its draft only while this window runs, like the draft's other unsent state.
  const drafts = new WeakMap<object, Record<"selection" | "confirmed", Signal<RemotePackageSelection | undefined>>>()
  const stageD = stageDEntriesEnabled()

  const draftPackage = (draft: ComposerSlotInput["draft"]) => {
    const existing = drafts.get(draft)

    if (existing) return existing

    const created = {
      selection: createSignal<RemotePackageSelection>(),
      confirmed: createSignal<RemotePackageSelection>(),
    }

    drafts.set(draft, created)

    return created
  }

  const catalog = (input: ComposerSlotInput) => input.openPage(ctx.id, "catalog")
  const router = builtinContext(ctx).router
  const openPackages = (ownerPath: string) => router.openPage("packages", new URLSearchParams({ from: ownerPath }))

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
    const ownerPath = router.path()

    const server = ctx.servers.get(input.server)
    const localFile = server && await readPackageFile(server.client, { path: file.path, name: file.filename }, signal)

    if (reading === attempt) reading = undefined

    if (signal.aborted) return

    if (!localFile) {
      ctx.toast.show({ variant: "error", title: ctx.t("failed") })

      return
    }

    packages.showDiagram({ kind: "file", file: localFile }, server?.local ? file.path : undefined)
    openPackages(ownerPath)
  }

  // The card goes with the send: a request names its own subject, and what was asked is in the conversation now.
  function send(input: ComposerSlotInput, setSelection: (selection: undefined) => void, request: MessageRequest) {
    if (!request.skills.every(input.hasSkill)) {
      ctx.toast.show({ variant: "error", title: ctx.t("composerRequestFailed") })

      return
    }

    setSelection(undefined)
    input.sendSkillPrompt(request.skills, request.text, request.shown)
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
            onClick={() => {
              props.remove()
              props.input.focusEditor()
            }}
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
          <Show when={!stageD}>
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
          </Show>
          {/* The package's own page keeps the choice; the catalog starts over without it. */}
          <Button
            type="button"
            variant="ghost-muted"
            size="small"
            onClick={() => (props.diagram ? props.diagram() : catalog(props.input))}
          >
            {ctx.t("composerMore")}
          </Button>
        </div>
      </div>
    )
  }

  ctx.add(ComposerFileType, packageFile)
  ctx.add(ComposerAddItem, {
    get title() {
      return ctx.t("packages.pickFromLoginom")
    },
    get description() {
      return ctx.t("packages.pickFromLoginom.description")
    },
    icon: "cube",
    run(input) {
      const ownerPath = router.path()

      packages.choose(
        (selection) => {
          if (selection.kind === "file") return input.attach(selection.file)

          draftPackage(input.draft).selection[1](selection)
        },
        () => openPackages(ownerPath),
      )
    },
  })
  ctx.add(ComposerAddItem, {
    get title() {
      return ctx.t("composerFile")
    },
    get description() {
      return ctx.t("composerFileHint")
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
    get description() {
      return ctx.t("composerCatalogHint")
    },
    icon: "grid-plus",
    run: (input) => input.openPage("catalog"),
  })
  ctx.add(BuiltinSlot, {
    at: "composer.above",
    render: (input) => {
      const {
        selection: [selection, setSelection],
        confirmed,
      } = draftPackage(input.draft)

      createKeyed(
        () => {
          const opened = packages.opened()
          const session = ctx.sessions.current()

          if (opened && !input.isNewSession && session?.id === opened.sessionID && input.server === opened.server)
            return opened.selection
        },
        (entry) => {
          setSelection(entry)
          packages.clearOpened()
        },
      )
      // A request asked outside the field, such as on the packages page, is sent by the field the person returns to.
      createKeyed(
        () => {
          const request = packages.requests.pending()

          if (!request || input.server !== request.server || !request.skills.every(input.hasSkill)) return

          if (request.session && (input.isNewSession || ctx.sessions.current()?.id !== request.session)) return

          return request
        },
        (request) => {
          packages.requests.taken()
          send(input, setSelection, request)
        },
      )
      // The person's own message about the package names it for the agent; a ready request already does.
      input.accompany((text) => {
        const entry = remote()

        if (!entry) return
        const { name, path } = entry.package

        const sent = () => {
          if (selection() === entry) setSelection(undefined)
        }

        if (text.includes(JSON.stringify(path))) return { sent }

        return {
          note: {
            type: "note",
            origin: ctx.id,
            commentID: uuid(),
            label: name,
            subtitle: ctx.t("packages.pickFromLoginom"),
            icon: "cube",
            subject: `the saved package on the Loginom server ${JSON.stringify({ name, path })}`,
            comment: "",
          },
          sent,
        }
      })
      // The guard shows a Loginom package once the connection confirms it and drops it on another one.
      const guard = watchPackageSelection(ctx, selection, () => setSelection(undefined), packages.refresh, confirmed)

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
                  const current = input.isNewSession ? undefined : ctx.sessions.current()

                  if (!(await guard.stays(entry))) return

                  if (current && ctx.sessions.current()?.visit !== current.visit) return

                  const request = packageRequest(ctx, action.id, entry)

                  // It starts at once, sent by this field like the person's own message.
                  if (request) return send(input, setSelection, request)

                  if (action.id === improveAction.id) {
                    const prompt = ctx.t("composerImprovePrompt", { path: JSON.stringify(entry.package.path) })
                    const skill = ["workflow-refactor", "loginom-automation"].find((id) => input.hasSkill(id))

                    if (skill) {
                      input.appendSkillPrompt(skill, prompt)

                      return
                    }

                    const screen = !input.isNewSession && ctx.screen.current()

                    if (screen) {
                      screen.composer.insert(prompt)
                      screen.composer.focus()

                      return
                    }
                  }

                  packages.run(action, entry)
                }}
                diagram={() => {
                  reading?.abort()
                  packages.showDiagram(item())
                  openPackages(router.path())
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
                  actions={packages
                    .actions()
                    .filter((action) => action.acceptsFile || action.id === dashboardAction.id)}
                  run={(action) => {
                    if (action.id !== dashboardAction.id)
                      return action.run({ kind: "path", name: file.filename, path: file.path, server: input.server })

                    // The file goes with the message as its attachment.
                    send(input, setSelection, {
                      server: input.server,
                      skills: dashboardSkills,
                      text: ctx.t("composerDashboardFilePrompt", { name: JSON.stringify(file.filename) }),
                      shown: ctx.t("composerDashboardShown", { name: file.filename }),
                    })
                  }}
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

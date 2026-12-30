import { createPromptProjectController } from "@/new-session/project/selector"
import { useNewSessionLocationDialog } from "@/new-session/location/dialog"
import { useTabs, type DraftTab } from "@/shell/tabs/tabs"
import { useLayout } from "@/shell/state/layout"
import { useSearchParams } from "@solidjs/router"
import { createEffect, createMemo, createResource, on, onCleanup, onMount, untrack } from "solid-js"
import { createComposerModel } from "@/composer/model"
import { useComposerCommands } from "@/composer/commands"
import { createNewSessionComposerAdapter, createNewSessionStartStore } from "./composer-adapter"
import { NewSessionView } from "./view"
import { createNewSessionWorkspaceController } from "./workspace/controller"
import { useNewSessionCommands } from "./commands"
import { createDraftMcpControls } from "./mcp"
import { createNewSessionConversations } from "./conversations"
import { useServer } from "@/runtime/server/current"
import { useWorkspaceLocation } from "@/workspaces/location"
import {
  hiddenWorkspace,
  useLeaveNavigationProject,
  useNavigationProjectActions,
  useShellNavigation,
} from "@/runtime/plugin/navigation"
import { ServerConnection } from "@/runtime/server/registry"
import { showToast } from "@/shell/notifications/toast"
import { useLanguage } from "@/runtime/i18n/language"
import { createDraftStart } from "./draft-start"

/** The draft-only Session page. Submitting promotes the draft into a real Session. */
export default function NewSessionPage(props: { draftId: string }) {
  const [search, setSearch] = useSearchParams<{ draftId?: string; prompt?: string }>()
  const tabs = useTabs()
  const layout = useLayout()
  const language = useLanguage()

  const draftTab = createMemo(() =>
    tabs.store.find((tab): tab is DraftTab => tab.type === "draft" && tab.draftID === search.draftId),
  )

  const projectPageDirectory = () => (draftTab()?.projectPage ? draftTab()?.directory : undefined)

  const workspace = createNewSessionWorkspaceController({
    selectedWorktree: () => draftTab()?.worktree,
    selectedBranch: () => draftTab()?.branch,
    setSelectedWorktree: (worktree) => {
      if (search.draftId) tabs.updateDraft(search.draftId, { worktree })
    },
    setSelectedBranch: (branch) => {
      if (search.draftId) tabs.updateDraft(search.draftId, { branch })
    },
  })

  const draft = tabs.draft(props.draftId)
  const start = tabs.state(draft, "new-session-start", createNewSessionStartStore)
  const started = new Set<(origin: string | undefined) => void>()

  const mcp = createDraftMcpControls({
    draftID: props.draftId,
    worktree: workspace.selection.value,
    preparing: () => start.view().preparingMcp,
  })

  const composer = createNewSessionComposerAdapter({
    draftID: props.draftId,
    worktree: workspace.selection.value,
    root: workspace.project.root,
    branch: workspace.bar.branch,
    submitted: workspace.selection.remember,
    captureStarted: () => {
      const origin = draftTab()?.promptOrigin
      const listeners = [...started]

      return () => listeners.forEach((listener) => listener(origin))
    },
    mcp,
    start,
  })

  const model = createComposerModel(composer.adapter)
  const hasPromptText = () => model.value().trim().length > 0
  useComposerCommands({ model: composer.model })
  createEffect(
    on(
      () => composer.ready() && !hasPromptText(),
      (blank) => {
        if (blank && draftTab()?.promptOrigin) tabs.updateDraft(props.draftId, { promptOrigin: undefined })
      },
    ),
  )

  const project = createPromptProjectController({ controls: composer.project })
  const server = useServer()
  const navigation = useShellNavigation()
  const product = () => (server.conn.type === "sidecar" ? navigation()?.value : undefined)
  const serverKey = () => ServerConnection.key(server.conn)
  const leaveProject = useLeaveNavigationProject()
  // A project created from the field becomes this draft's project; its page is not opened.
  const projectActions = useNavigationProjectActions(serverKey, () => {})

  const location = useNewSessionLocationDialog({
    project,
    workspace,
    onDone: model.restoreFocus,
    product() {
      const entry = product()

      if (!entry) return

      return {
        leave() {
          if (hiddenWorkspace(server.ctx, draftTab()?.directory) !== true) leaveProject(serverKey(), props.draftId)
        },
        create:
          entry.newProject &&
          (() =>
            void entry
              .newProject?.(projectActions)
              .then((directory) => directory && project.select({ worktree: directory }))
              .catch(() => showToast({ variant: "error", title: language.t("common.requestFailed") }))),
      }
    },
  })

  useNewSessionCommands({
    restoreFocus: model.restoreFocus,
    project: {
      // The product's dialog has rows of its own, so it is worth opening with no projects at all.
      empty: () => !!projectPageDirectory() || (!product() && project.empty()),
      open: () => location(),
    },
    workspace: {
      // The product never says where a copy of the folder would go, so its shortcut must not make one.
      enabled: () => !projectPageDirectory() && !product() && workspace.bar.visible(),
      cycle: workspace.selection.cycle,
    },
  })
  // Focus once the draft loads. restoreFocus reads the stored cursor, so tracking it here would reapply
  // a stale cursor a frame after every key-up and yank the caret from a key pressed in that frame.
  createEffect(
    on(composer.ready, (ready) => {
      if (!ready) return

      // Search projects opened this draft; the picker returns focus to the composer when it closes.
      if (layout.draft.projectSearch.take(props.draftId)) location()
      else model.restoreFocus()
    }),
  )
  let root!: HTMLDivElement

  // The shell takes the page out and puts it back once the data of a newly opened folder is in, and the browser drops
  // the cursor on the way. Every conversation without a project, and every new project, starts in such a folder.
  onMount(() => {
    if (!product()) return

    const observer = new MutationObserver((changes) => {
      if (document.activeElement !== document.body) return

      if (changes.some((change) => [...change.addedNodes].includes(root))) model.restoreFocus()
    })

    let frame = 0

    // The page can be ready before it is in the window.
    const watch = () => {
      if (root.parentElement) observer.observe(root.parentElement, { childList: true })
      else frame = requestAnimationFrame(watch)
    }

    watch()
    onCleanup(() => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    })
  })
  createEffect(() => {
    if (!composer.ready()) return
    untrack(() => {
      const text = search.prompt

      if (!text) return
      tabs.updateDraft(props.draftId, { promptOrigin: undefined })
      composer.adapter.state.set([{ type: "text", content: text, start: 0, end: text.length }], text.length)
      setSearch({ ...search, prompt: undefined })
    })
  })
  const recent = createNewSessionConversations()
  const workspaceLocation = useWorkspaceLocation()

  const insertPrompt = (text: string, origin: string) => {
    tabs.updateDraft(props.draftId, { promptOrigin: origin })
    model.onInput(text, [{ type: "text", content: text, start: 0, end: text.length }, ...model.attachments()], text.length)
    model.restoreFocus()
  }

  const startDraft = createDraftStart(model, insertPrompt)
  const ready = Promise.resolve()

  const [suspendUntilPromptReady] = createResource(
    () => composer.ready.promise ?? ready,
    (promise) => promise.then(() => true),
  )

  return (
    <div ref={root} data-component="new-session-page" class="relative size-full overflow-hidden flex flex-col">
      {suspendUntilPromptReady()}
      <div class="flex-1 min-h-0 flex flex-col gap-2 px-[var(--shell-inline-inset,8px)] pb-[var(--shell-bottom-inset,8px)] pt-[var(--shell-top-inset,8px)]">
        <NewSessionView
          composer={model}
          project={project}
          workspace={workspace}
          location={location}
          projectPageDirectory={projectPageDirectory()}
          below={{
            draftState: (key, init) => tabs.state(draft, `new-session-below:${key}`, init),
            hasPromptText,
            insertPrompt,
            start: startDraft,
            skill: () => model.draftSkill?.(),
            send: () => void model.submit(),
            onStarted: (listener) => {
              started.add(listener)

              return () => started.delete(listener)
            },
            get server() {
              return server.key
            },
            get directory() {
              return workspaceLocation().directory
            },
            files: () =>
              model.attachments().map((item) => ({
                id: item.id,
                filename: item.filename,
                path: item.type === "path" ? item.path : undefined,
              })),
            conversations: recent.conversations,
            openSession: recent.openSession,
          }}
        />
      </div>
    </div>
  )
}

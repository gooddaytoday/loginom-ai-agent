import { Button } from "@opencode/ui/button"
import { createKeyed } from "@opencode/plugin/gui"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { TextInput } from "@opencode/ui/text-input"
import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { Predicate } from "effect"
import { For, Show, createMemo, createSignal, onCleanup, type Accessor, type JSX } from "solid-js"
import en from "./i18n/en"
import { ConversationMenu, ProjectMenu, SidebarActionDialog, type SidebarActions } from "./sidebar-actions"
import { projectPin, sessionPin } from "./sidebar-pins"
import { sameDirectory } from "@opencode/util/path"
import {
  projectHistoryView,
  transitionProjectConversations,
  transitionProjectForm,
  type ProjectForm,
  type ProjectHistory,
} from "./machine"

export type SidebarActivity = "input" | "running" | "idle"

export type SidebarConversation = {
  id: string
  title: string
  created: number
  active: boolean
  activity: SidebarActivity
  done?: boolean
}

export type SidebarProject = {
  id: string
  directory: string
  title: string
  pageOpen?: boolean
  conversations: readonly SidebarConversation[]
}

export type SidebarText = (key: keyof typeof en, params?: Record<string, string>) => string

const row =
  "flex min-w-0 min-h-8 w-full items-center gap-2.5 rounded-lg px-2.5 py-1 text-start text-[14px] leading-5 hover:bg-v2-overlay-simple-overlay-hover focus-visible:bg-v2-overlay-simple-overlay-hover"

const heading = "px-2.5 pb-1 text-[13px] leading-5 font-normal text-v2-text-text-muted"

const newInProject =
  "size-7 shrink-0 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"

function newest(items: readonly SidebarConversation[]) {
  return items.toSorted((left, right) => right.created - left.created || right.id.localeCompare(left.id))
}

export function folderActivity(items: readonly SidebarConversation[]): SidebarActivity {
  if (items.some((item) => item.activity === "input")) return "input"

  return items.some((item) => item.activity === "running") ? "running" : "idle"
}

function Activity(props: { value: SidebarActivity; text: SidebarText }) {
  return (
    <Show when={props.value !== "idle"}>
      <span
        role="img"
        aria-label={props.text(props.value === "input" ? "conversationWaiting" : "conversationRunning")}
        title={props.text(props.value === "input" ? "conversationWaiting" : "conversationRunning")}
        class="size-2 shrink-0 rounded-full"
        classList={{ "motion-safe:animate-pulse": props.value === "running" }}
        style={{
          "background-color": props.value === "input" ? "var(--v2-state-fg-warning)" : "var(--v2-state-fg-info)",
        }}
      />
    </Show>
  )
}

function NewProjectDialog(props: { text: SidebarText; onCreate(name: string, signal: AbortSignal): Promise<void> }) {
  const dialog = useDialog()
  const [form, setForm] = createSignal<ProjectForm>({ type: "editing" })
  let attempt: AbortController | undefined

  const send = (event: Parameters<typeof transitionProjectForm>[1]) =>
    setForm((state) => transitionProjectForm(state, event))

  const issue = () => {
    const state = form()

    return state.type === "editing" ? state.issue : undefined
  }

  const cancel = () => {
    const current = attempt
    attempt = undefined
    current?.abort()
  }

  onCleanup(cancel)
  createKeyed(() => (dialog.closing ? true : undefined), cancel)

  const submit: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async (event) => {
    event.preventDefault()

    const name = new FormData(event.currentTarget).get("name")

    if (form().type !== "editing" || !Predicate.isString(name)) return

    const next = send({ type: "submit", name })

    if (next.type !== "saving") return

    const controller = new AbortController()
    attempt = controller

    const timer = setTimeout(() => {
      cancel()
      send({ type: "timedOut" })
    }, 15_000)

    controller.signal.addEventListener("abort", () => clearTimeout(timer), { once: true })

    try {
      await props.onCreate(next.name, controller.signal)

      if (!controller.signal.aborted) dialog.close()
    } catch {
      if (!controller.signal.aborted) send({ type: "failed" })
    } finally {
      clearTimeout(timer)

      if (attempt === controller) attempt = undefined
    }
  }

  return (
    <Dialog fit containerClass="!max-w-[calc(100vw-32px)]">
      <DialogHeader hideClose>
        <DialogTitleGroup title={props.text("newProject")} />
      </DialogHeader>
      <form class="contents" onSubmit={submit}>
        <DialogBody class="gap-2 px-4">
          <TextInput
            appearance="large"
            class="!w-full self-stretch"
            name="name"
            autofocus
            required
            maxLength={120}
            disabled={form().type === "saving"}
            aria-label={props.text("projectName")}
            placeholder={props.text("projectName")}
            autocomplete="off"
          />
          <Show when={issue()}>
            {(reason) => (
              <p role="alert" class="text-v2-state-fg-danger">
                {props.text(reason() === "timedOut" ? "projectCreateTimedOut" : "projectCreateFailed")}
              </p>
            )}
          </Show>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => dialog.close()}>
            {props.text("cancelProject")}
          </Button>
          <Button type="submit" variant="contrast" disabled={form().type === "saving"}>
            {props.text("createProject")}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}

export function ConversationSidebar(props: {
  projects: readonly SidebarProject[]
  conversations: readonly SidebarConversation[]
  text: SidebarText
  actions?: SidebarActions
  onCreate(name: string, signal: AbortSignal): Promise<void>
  onLoadProjectSessions(id: string, limit: number, signal: AbortSignal): Promise<boolean>
  onOpenProject(directory: string): void
  onNewConversation(directory: string): void
  onOpenConversation(id: string): void
  renderAttention?(item: Accessor<SidebarConversation>): JSX.Element
}) {
  const dialog = useDialog()
  const [expanded, setExpanded] = createSignal<ReadonlyMap<string, ProjectHistory>>(new Map())

  const expand = (input: Parameters<typeof transitionProjectConversations>[1]) =>
    setExpanded((current) => transitionProjectConversations(current, input))

  const open = (id: string) => expand({ type: "open", id })
  const loose = createMemo(() => newest(props.conversations))
  const projects = createMemo(() => new Map(props.projects.map((project) => [project.id, project])))

  const pinned = (id: string) => props.actions?.pinned(id) ?? false
  const pinnedProjects = createMemo(() => props.projects.filter((project) => pinned(projectPin(project.directory))))
  const pinnedSessions = createMemo(() =>
    newest(
      [...loose(), ...props.projects.flatMap((project) => project.conversations)].filter((item) =>
        pinned(sessionPin(item.id)),
      ),
    ),
  )
  const projectsBySession = createMemo(
    () =>
      new Map(
        props.projects.flatMap((project) => project.conversations.map((session) => [session.id, project.id] as const)),
      ),
  )

  createKeyed(
    () => props.actions?.movedProject(),
    ({ directory }) => {
      const project = props.projects.find((item) => sameDirectory(item.directory, directory))

      if (project) open(project.id)
    },
  )

  const conversation = (
    item: Accessor<SidebarConversation>,
    owner?: Accessor<string | undefined>,
    inPinned = false,
  ) => {
    const project = () => projects().get(owner?.() ?? "")

    return (
      <div class="group flex min-w-0 items-center">
        <button
          type="button"
          class={row}
          classList={{ "ps-9": !!project() && !inPinned, "bg-v2-background-bg-layer-02": item().active }}
          aria-current={item().active ? "page" : undefined}
          onClick={() => {
            const id = owner?.()

            if (id) open(id)
            props.onOpenConversation(item().id)
          }}
        >
          <span class="min-w-0 flex-1" dir="auto">
            <span class="block truncate" title={item().title}>
              {item().title}
            </span>
            <Show when={inPinned && project()}>
              <span class="block truncate text-xs text-v2-text-text-muted">{project()?.title}</span>
            </Show>
            <Show when={item().activity !== "idle"}>
              <span class="block truncate text-xs text-v2-text-text-muted" aria-hidden="true">
                {props.text(item().activity === "input" ? "conversationWaiting" : "conversationRunning")}
              </span>
            </Show>
            <Show when={item().activity === "idle" && item().done}>
              <span class="block truncate text-xs text-v2-text-text-muted">{props.text("conversationDone")}</span>
            </Show>
          </span>
          {props.renderAttention?.(item)}
          <Show when={inPinned || !project()}>
            <Activity value={item().activity} text={props.text} />
          </Show>
        </button>
        <Show when={props.actions}>
          {(actions) => (
            <ConversationMenu
              item={item()}
              project={project()}
              projects={props.projects}
              actions={actions()}
              text={props.text}
            />
          )}
        </Show>
      </div>
    )
  }

  const conversations = (items: Accessor<readonly SidebarConversation[]>, owner?: string, inPinned = false) => {
    const byID = createMemo(() => new Map(items().map((item) => [item.id, item])))

    return (
      <For each={[...byID().keys()]}>
        {(id) => (
          <Show when={byID().get(id)}>
            {(item) => conversation(item, () => (inPinned ? projectsBySession().get(id) : owner), inPinned)}
          </Show>
        )}
      </For>
    )
  }

  const projectRows = (ids: Accessor<string[]>) => (
    <For each={ids()}>
      {(id) => (
        <Show when={projects().get(id)}>
          {(project) => {
            createKeyed(
              () => project().conversations.find((item) => item.active)?.id,
              () => open(id),
            )
            const unpinned = createMemo(() => project().conversations.filter((item) => !pinned(sessionPin(item.id))))
            const page = createMemo(() => projectHistoryView(expanded().get(id), unpinned().length))
            const limit = () => page().limit

            const ordered = createMemo(() => newest(unpinned()).slice(0, limit()))

            createKeyed(
              () => page().request,
              (request) => {
                const controller = new AbortController()
                onCleanup(() => controller.abort())

                void props.onLoadProjectSessions(id, request.requested, controller.signal).then(
                  (more) => {
                    if (!controller.signal.aborted) expand({ id, type: "loaded", request, more })
                  },
                  () => {
                    if (!controller.signal.aborted) expand({ id, type: "failed", request })
                  },
                )
              },
            )

            return (
              <div>
                <div class="group flex items-center">
                  <button
                    type="button"
                    class="grid size-8 shrink-0 place-items-center rounded-lg hover:bg-v2-overlay-simple-overlay-hover focus-visible:bg-v2-overlay-simple-overlay-hover"
                    aria-expanded={limit() > 0}
                    aria-label={props.text("projectConversations", { name: project().title })}
                    onClick={() => expand({ type: "toggle", id })}
                  >
                    <Icon
                      name="chevron-down"
                      size="small"
                      classList={{ "-rotate-90 rtl:rotate-90": !limit() }}
                    />
                  </button>
                  <button
                    type="button"
                    class={`${row} !ps-1`}
                    classList={{ "bg-v2-background-bg-layer-02": project().pageOpen }}
                    aria-current={project().pageOpen ? "page" : undefined}
                    onClick={() => props.onOpenProject(project().directory)}
                  >
                    <span class="min-w-0 flex-1 truncate" dir="auto" title={project().title}>
                      {project().title}
                    </span>
                    <Show when={!limit()}>
                      <Activity value={folderActivity(project().conversations)} text={props.text} />
                    </Show>
                  </button>
                  <IconButton
                    icon={<Icon name="plus" size="small" />}
                    size="small"
                    variant="ghost"
                    class={newInProject}
                    aria-label={props.text("projectPrompt", { name: project().title })}
                    title={props.text("projectPrompt", { name: project().title })}
                    onClick={() => props.onNewConversation(project().directory)}
                  />
                  <Show when={props.actions}>
                    {(actions) => <ProjectMenu project={project()} actions={actions()} text={props.text} />}
                  </Show>
                </div>
                <Show when={limit() > 0}>
                  {conversations(ordered, id)}
                  <Show when={page().more}>
                    <Button
                      variant="ghost-muted"
                      size="small"
                      class="ms-5"
                      disabled={!!page().request}
                      onClick={() => expand({ type: "more", id })}
                    >
                      {props.text("showMoreConversations")}
                    </Button>
                  </Show>
                </Show>
              </div>
            )
          }}
        </Show>
      )}
    </For>
  )

  return (
    <nav
      aria-label={props.text("conversationNavigation")}
      class="flex min-h-0 min-w-0 flex-col gap-4 overflow-y-auto pb-2"
    >
      <Show when={pinnedProjects().length || pinnedSessions().length}>
        <section aria-label={props.text("pinned")}>
          <h2 class={heading}>{props.text("pinned")}</h2>
          {projectRows(() => pinnedProjects().map((project) => project.id))}
          {conversations(pinnedSessions, undefined, true)}
        </section>
      </Show>
      <section aria-label={props.text("projects")}>
        <h2 class={heading}>{props.text("projects")}</h2>
        <button
          type="button"
          class={row}
          aria-haspopup="dialog"
          onClick={() => dialog.show(() => <NewProjectDialog text={props.text} onCreate={props.onCreate} />)}
        >
          <Icon name="folder-add-left" class="shrink-0" />
          {props.text("newProject")}
        </button>
        {projectRows(() =>
          props.projects.filter((project) => !pinned(projectPin(project.directory))).map((project) => project.id),
        )}
      </section>
      <section aria-label={props.text("conversations")}>
        <h2 class={heading}>{props.text("conversations")}</h2>
        {conversations(() => loose().filter((item) => !pinned(sessionPin(item.id))))}
      </section>
      <Show when={props.actions}>{(actions) => <SidebarActionDialog actions={actions()} text={props.text} />}</Show>
    </nav>
  )
}

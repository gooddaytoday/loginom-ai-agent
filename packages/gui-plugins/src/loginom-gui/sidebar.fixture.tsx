import { DialogProvider, useDialog } from "@opencode/ui/context/dialog"
import { Predicate } from "effect"
import { render } from "solid-js/web"
import { createSignal, onCleanup } from "solid-js"
import { createSidebarActionController } from "./sidebar-action-controller"
import type { SidebarActions } from "./sidebar-actions"
import { SidebarActionError } from "./sidebar-operations"
import { ConversationSidebar, type SidebarConversation } from "./sidebar"
import { askNewProject } from "./new-project"

export function mountSidebar(mode: "retry" | "timeout" | "history-error" | "actions" = "retry") {
  const host = document.createElement("div")
  host.className = "p-3 bg-v2-background-bg-deep text-v2-text-text-base"
  host.style.width = "min(280px, 100vw)"
  document.body.replaceChildren(host)

  const items = Array.from(
    { length: mode === "history-error" ? 14 : 8 },
    (_, index): SidebarConversation => ({
      id: `report-${index}`,
      title: `Отчёт ${index + 1}`,
      created: index,
      active: false,
      activity: index === 7 ? "input" : "idle",
    }),
  )

  function SidebarFixture() {
    const [refresh, setRefresh] = createSignal(false)
    const [loaded, setLoaded] = createSignal(items.slice(-1))
    const [pins, setPins] = createSignal<string[]>([])
    const controller = createSidebarActionController({
      operations: {
        async count(id) {
          return id === "loose" ? 1 : undefined
        },
        async execute(action) {
          switch (action.type) {
            case "rename":
              host.dataset.renamed = action.title
              break
            case "renameProject":
              host.dataset.renamedProject = action.title
              break
            case "move":
              if (action.target.type === "new") throw new SidebarActionError("actionUnavailable")
              host.dataset.moved = action.target.type
              break
            case "deleteConversation":
              host.dataset.removeFiles = String(action.files)
              break
            case "deleteProject":
              host.dataset.removedProject = action.id
              break
          }
        },
      },
      notify(issue) {
        host.dataset.actionIssue = typeof issue === "string" ? issue : issue.reason
      },
      moved() {},
    })
    const actions: SidebarActions = {
      ...controller,
      movedProject: () => undefined,
      pinned: (id) => pins().includes(id),
      togglePin(id) {
        setPins((previous) => (previous.includes(id) ? previous.filter((item) => item !== id) : [...previous, id]))
      },
      canManage: () => true,
      confirmText: (key, name) => `${key} ${name}`,
      issueText: (issue) => (typeof issue === "string" ? issue : issue.reason),
      locale: () => "ru-RU",
      filesLabel: (key, count) => `${key} ${count}`,
    }
    const [active, setActive] = createSignal<string>()
    const [pageOpen, setPageOpen] = createSignal(false)
    const refreshRows = () => setRefresh(true)
    document.addEventListener("sidebar-refresh", refreshRows)
    onCleanup(() => document.removeEventListener("sidebar-refresh", refreshRows))

    const select = (event: Event) => {
      if (event instanceof CustomEvent && Predicate.isString(event.detail)) setActive(event.detail)
    }

    document.addEventListener("sidebar-select", select)
    onCleanup(() => document.removeEventListener("sidebar-select", select))

    const openPage = () => setPageOpen(true)
    document.addEventListener("sidebar-page", openPage)
    onCleanup(() => document.removeEventListener("sidebar-page", openPage))

    return (
      <ConversationSidebar
        text={(key, params) => (params?.name ? `${key} ${params.name}` : key)}
        actions={mode === "actions" ? actions : undefined}
        projects={[
          {
            id: "reports",
            directory: "/reports",
            title: "Отчёты",
            pageOpen: pageOpen(),
            conversations:
              refresh() || active() ? loaded().map((item) => ({ ...item, active: active() === item.id })) : loaded(),
          },
          { id: "other", directory: "/other", title: "Другой проект", conversations: [] },
        ]}
        conversations={[
          {
            id: "loose",
            title: "Разговор без проекта",
            created: 0,
            active: false,
            activity: mode === "actions" ? "idle" : "running",
          },
        ]}
        onLoadProjectSessions={async (id, limit) => {
          if (id !== "reports") return false

          if (mode === "history-error" && limit > 6 && !host.dataset.historyFailed) {
            host.dataset.historyFailed = "true"
            throw new Error("Couldn't load more conversations")
          }

          const page = items.slice(-limit)
          setLoaded(page)

          return page.length < items.length
        }}
        onCreate={async ({ name }, signal) => {
          if (mode === "timeout")
            return new Promise<void>((_, reject) => {
              signal.addEventListener(
                "abort",
                () => {
                  host.dataset.cancelled = name
                  reject(signal.reason)
                },
                { once: true },
              )
            })

          if (!host.dataset.attempted) {
            host.dataset.attempted = "true"
            throw new Error("Couldn't create project")
          }

          host.dataset.created = name
        }}
        onOpenProject={(directory) => {
          host.dataset.openedProject = directory
        }}
        onNewConversation={(directory) => {
          host.dataset.newConversation = directory
        }}
        onOpenConversation={(id) => {
          host.dataset.opened = id
        }}
      />
    )
  }

  render(
    () => (
      <DialogProvider>
        <SidebarFixture />
      </DialogProvider>
    ),
    host,
  )
}

export function mountNewProject() {
  const host = document.createElement("div")
  document.body.replaceChildren(host)

  function Ask() {
    const dialog = useDialog()
    const [answer, setAnswer] = createSignal<string>()

    return (
      <>
        <button
          type="button"
          onClick={() =>
            void askNewProject({
              open: (render) => void dialog.show(() => render()),
              text: (key) => key,
              async create({ name }) {
                host.dataset.created = name

                return `/projects/${name}`
              },
            }).then((directory) => setAnswer(directory ?? "nothing"))
          }
        >
          ask
        </button>
        <output data-answer={answer()}>{answer()}</output>
      </>
    )
  }

  render(
    () => (
      <DialogProvider>
        <Ask />
      </DialogProvider>
    ),
    host,
  )
}

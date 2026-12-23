import { createKeyed } from "@opencode/plugin/gui"
import { Button } from "@opencode/ui/button"
import { TextInput } from "@opencode/ui/text-input"
import { Icon } from "@opencode/ui/icon"
import { Menu } from "@opencode/ui/menu"
import { createSignal, For, Show, type JSX } from "solid-js"
import type { SidebarActionEvent, SidebarActionIssue, SidebarActionPrompt, SidebarActionState } from "./machine"
import type { SidebarConversation, SidebarProject, SidebarText } from "./sidebar"
import { projectPin, sessionPin } from "./sidebar-pins"
import { fileCountKey } from "./sidebar-text"
import { ProjectFields, readNewProject } from "./new-project"

export type SidebarActions = {
  state(): SidebarActionState
  movedProject(): { directory: string } | undefined
  pathForFile?(file: File): string | undefined
  dispatch(event: SidebarActionEvent): void
  pinned(id: string): boolean
  togglePin(id: string): void
  canManage(directory: string): boolean
  confirmText(key: "confirmProject" | "confirmConversation", name: string): string
  issueText(issue: SidebarActionIssue): string
  locale(): string
  filesLabel(key: ReturnType<typeof fileCountKey>, count: number): string
}

const menuTrigger =
  "grid size-7 shrink-0 place-items-center rounded-md hover:bg-v2-overlay-simple-overlay-hover opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 data-[expanded]:opacity-100 [@media(hover:none)]:opacity-100"

function ActionsMenu(props: {
  label: string
  children: JSX.Element
  reset?: () => void
  onCloseAutoFocus?: () => void
}) {
  return (
    <Menu
      placement="bottom-end"
      onOpenChange={(open) => {
        if (!open) props.reset?.()
      }}
    >
      <Menu.Trigger class={menuTrigger} aria-label={props.label}>
        <Icon name="outline-dots" size="small" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          class="min-w-44 max-h-[60dvh] max-w-60 overflow-y-auto"
          onCloseAutoFocus={props.onCloseAutoFocus}
        >
          {props.children}
        </Menu.Content>
      </Menu.Portal>
    </Menu>
  )
}

function PinItem(props: { id: string; actions: SidebarActions; text: SidebarText }) {
  return (
    <Menu.Item onSelect={() => props.actions.togglePin(props.id)}>
      <Icon name={props.actions.pinned(props.id) ? "check-small" : "plus"} size="small" />
      {props.text(props.actions.pinned(props.id) ? "unpin" : "pin")}
    </Menu.Item>
  )
}

export function ConversationMenu(props: {
  item: SidebarConversation
  project?: SidebarProject
  projects: readonly SidebarProject[]
  actions: SidebarActions
  text: SidebarText
}) {
  const [choosing, setChoosing] = createSignal(false)
  let back: HTMLElement | undefined
  let choose: HTMLElement | undefined
  let pendingPrompt: SidebarActionPrompt | undefined

  function showTargets(open: boolean) {
    setChoosing(open)
    queueMicrotask(() => (open ? back : choose)?.focus())
  }

  const disabled = () => props.item.activity !== "idle" || props.actions.state().type !== "closed"

  return (
    <ActionsMenu
      label={`${props.text("actions")} — ${props.item.title}`}
      reset={() => setChoosing(false)}
      onCloseAutoFocus={() => {
        const prompt = pendingPrompt
        pendingPrompt = undefined

        // Let the menu restore its trigger before the native dialog remembers where to return focus.
        if (prompt) queueMicrotask(() => props.actions.dispatch({ type: "ask", prompt }))
      }}
    >
      <Show
        when={!choosing()}
        fallback={
          <>
            <Menu.Item ref={(el: HTMLElement) => (back = el)} closeOnSelect={false} onSelect={() => showTargets(false)}>
              <Icon name="chevron-left" size="small" />
              {props.text("actionBack")}
            </Menu.Item>
            <For
              each={props.projects.filter(
                (item) => item.id !== props.project?.id && props.actions.canManage(item.directory),
              )}
            >
              {(project) => (
                <Menu.Item
                  onSelect={() =>
                    props.actions.dispatch({
                      type: "run",
                      action: { type: "move", id: props.item.id, target: { type: "project", id: project.id } },
                    })
                  }
                >
                  <Icon name="folder" size="small" />
                  <span class="truncate">{project.title}</span>
                </Menu.Item>
              )}
            </For>
            <Menu.Item
              onSelect={() =>
                props.actions.dispatch({
                  type: "ask",
                  prompt: { type: "moveNew", id: props.item.id, title: props.item.title },
                })
              }
            >
              <Icon name="folder-add-left" size="small" />
              {props.text("moveNew")}
            </Menu.Item>
          </>
        }
      >
        <Menu.Item
          onSelect={() => (pendingPrompt = { type: "rename", id: props.item.id, title: props.item.title })}
        >
          <Icon name="edit" size="small" />
          {props.text("rename")}
        </Menu.Item>
        <PinItem id={sessionPin(props.item.id)} actions={props.actions} text={props.text} />
        <Menu.Item
          ref={(el: HTMLElement) => (choose = el)}
          closeOnSelect={false}
          disabled={disabled()}
          onSelect={() => showTargets(true)}
        >
          <Icon name="folder" size="small" />
          {props.text("move")}
        </Menu.Item>
        <Show when={props.project}>
          <Menu.Item
            disabled={disabled()}
            onSelect={() =>
              props.actions.dispatch({
                type: "run",
                action: { type: "move", id: props.item.id, target: { type: "loose" } },
              })
            }
          >
            <Icon name="close" size="small" />
            {props.text("detach")}
          </Menu.Item>
        </Show>
        <Menu.Item
          class="!text-v2-state-fg-danger"
          onSelect={() => (pendingPrompt = { type: "deleteConversation", id: props.item.id, title: props.item.title })}
        >
          <Icon name="trash" size="small" />
          {props.text("deleteConversation")}
        </Menu.Item>
      </Show>
    </ActionsMenu>
  )
}

export function ProjectMenu(props: { project: SidebarProject; actions: SidebarActions; text: SidebarText }) {
  return (
    <ActionsMenu label={`${props.text("actions")} — ${props.project.title}`}>
      <PinItem id={projectPin(props.project.directory)} actions={props.actions} text={props.text} />
      <Menu.Item
        onSelect={() =>
          props.actions.dispatch({
            type: "ask",
            prompt: { type: "renameProject", id: props.project.id, title: props.project.title },
          })
        }
      >
        <Icon name="edit" size="small" />
        {props.text("rename")}
      </Menu.Item>
      <Show when={props.actions.canManage(props.project.directory)}>
        <Menu.Item
          class="!text-v2-state-fg-danger"
          onSelect={() =>
            props.actions.dispatch({
              type: "ask",
              prompt: { type: "deleteProject", id: props.project.id, title: props.project.title },
            })
          }
        >
          <Icon name="trash" size="small" />
          {props.text("deleteProject")}
        </Menu.Item>
      </Show>
    </ActionsMenu>
  )
}

export function SidebarActionDialog(props: { actions: SidebarActions; text: SidebarText }) {
  let dialog: HTMLDialogElement | undefined

  const view = () => {
    const state = props.actions.state()

    return "dialog" in state ? state.dialog : undefined
  }

  const blocked = () => props.actions.state().type !== "editing"

  const visible = () => {
    const prompt = view()?.prompt

    // The shell can open the unsaved-package dialog while deletion is pending.
    return !!prompt && !(props.actions.state().type === "working" && isDeletePrompt(prompt))
  }

  createKeyed(
    visible,
    () =>
      queueMicrotask(() => {
        if (visible() && dialog?.isConnected && !dialog.open) dialog.showModal()
      }),
    {
      otherwise: () => {
        if (dialog?.open) dialog.close()
      },
    },
  )

  return (
    <dialog
      ref={dialog}
      aria-label={props.text(dialogName(view()?.prompt.type))}
      class="pointer-events-auto m-auto w-[min(480px,calc(100%-2rem))] rounded-[6px] bg-v2-background-bg-layer-01 p-4 text-v2-text-text-base shadow-lg backdrop:bg-black/40"
      onCancel={(event) => {
        event.preventDefault()
        props.actions.dispatch({ type: "cancel" })
      }}
    >
      <Show when={view()?.prompt} keyed>
        {(prompt) => {
          const deleting = isDeletePrompt(prompt)
          const title = props.text(dialogName(prompt.type))
          const count = () => view()?.count
          const issue = () => view()?.issue

          return (
            <form
              class="flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault()
                if (prompt.type === "moveNew") {
                  const { name, ...content } = readNewProject(event.currentTarget)

                  return props.actions.dispatch({ type: "submit", value: name, files: false, content })
                }

                const data = new FormData(event.currentTarget)
                props.actions.dispatch({
                  type: "submit",
                  value: String(data.get("title") ?? ""),
                  files: data.has("files"),
                })
              }}
            >
              <h2 class="text-[15px] font-medium leading-5">{title}</h2>
              <Show
                when={deleting}
                fallback={
                  <Show
                    when={prompt.type === "rename" || prompt.type === "renameProject" ? prompt : undefined}
                    fallback={
                      <ProjectFields text={props.text} disabled={blocked()} pathForFile={props.actions.pathForFile} />
                    }
                  >
                    {(renamed) => (
                      <TextInput
                        appearance="large"
                        class="!w-full self-stretch"
                        name="title"
                        required
                        autofocus
                        maxLength={120}
                        disabled={blocked()}
                        value={renamed().title}
                        aria-label={title}
                        autocomplete="off"
                      />
                    )}
                  </Show>
                }
              >
                <p>
                  {props.actions.confirmText(
                    prompt.type === "deleteProject" ? "confirmProject" : "confirmConversation",
                    prompt.title,
                  )}
                </p>
                <Show when={count() !== undefined}>
                  <label class="flex items-center gap-2">
                    <input type="checkbox" name="files" disabled={blocked()} />
                    {props.actions.filesLabel(fileCountKey(props.actions.locale(), count() ?? 0), count() ?? 0)}
                  </label>
                </Show>
              </Show>
              <Show when={issue()}>
                {(message) => (
                  <p role="alert" class="text-v2-state-fg-danger">
                    {props.actions.issueText(message())}
                  </p>
                )}
              </Show>
              <div class="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={props.actions.state().type === "working"}
                  onClick={() => props.actions.dispatch({ type: "cancel" })}
                >
                  {props.text("cancelProject")}
                </Button>
                <Button type="submit" variant={deleting ? "danger" : "contrast"} disabled={blocked()}>
                  {deleting ? title : props.text(prompt.type === "moveNew" ? "createProject" : "save")}
                </Button>
              </div>
            </form>
          )
        }}
      </Show>
    </dialog>
  )
}

function dialogName(type: SidebarActionPrompt["type"] | undefined) {
  if (type === "moveNew") return "newProject"

  return type === "renameProject" ? "rename" : (type ?? "actions")
}

function isDeletePrompt(prompt: SidebarActionPrompt) {
  return prompt.type === "deleteProject" || prompt.type === "deleteConversation"
}

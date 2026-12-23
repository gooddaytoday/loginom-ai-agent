import { instructionsBytes, instructionsMaxBytes } from "@loginom-ai-agent/loginom-host/settings-rpc"
import { createKeyed } from "@opencode/plugin/gui"
import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { TextInput } from "@opencode/ui/text-input"
import { Predicate } from "effect"
import { createSignal, For, onCleanup, Show, type JSX } from "solid-js"
import { transitionProjectForm, type ProjectContent, type ProjectForm } from "./machine"
import type { SidebarText } from "./sidebar"

export type NewProject = { name: string } & ProjectContent

type FieldsProps = {
  text: SidebarText
  disabled: boolean
  /** Where a picked file lies; without it no documents can be taken. */
  pathForFile?(file: File): string | undefined
}

/** The fields of a new project: its name, and what can as well be given later. */
export function ProjectFields(props: FieldsProps) {
  const [files, setFiles] = createSignal<readonly string[]>([])
  const [tooLong, setTooLong] = createSignal(false)
  const fileName = (file: string) => file.split(/[\\/]/).at(-1) ?? file
  let picker: HTMLInputElement | undefined

  return (
    <>
      <TextInput
        appearance="large"
        class="!w-full self-stretch"
        name="name"
        autofocus
        required
        maxLength={120}
        disabled={props.disabled}
        aria-label={props.text("projectName")}
        placeholder={props.text("projectName")}
        autocomplete="off"
      />
      <details class="min-w-0 self-stretch">
        <summary class="cursor-pointer text-v2-text-text-muted">{props.text("newProjectMore")}</summary>
        <div class="flex flex-col gap-2 pt-2">
          <label class="flex flex-col gap-1">
            {props.text("projectInstructions")}
            <textarea
              name="instructions"
              rows={4}
              disabled={props.disabled}
              class="w-full rounded-md border border-v2-border-border-muted bg-transparent p-2"
              onInput={(event) => {
                const over = instructionsBytes(event.currentTarget.value) > instructionsMaxBytes
                setTooLong(over)
                // The form is not sent while the text would not be saved.
                event.currentTarget.setCustomValidity(over ? props.text("instructionsLimitExceeded") : "")
              }}
            />
          </label>
          <Show when={tooLong()}>
            <p role="alert" class="text-v2-state-fg-danger">
              {props.text("instructionsLimitExceeded")}
            </p>
          </Show>
          <Show when={props.pathForFile}>
            <ul class="flex flex-col gap-1">
              <For each={files()}>
                {(file) => (
                  <li class="flex min-w-0 items-center gap-2">
                    <input type="hidden" name="files" value={file} />
                    <span class="min-w-0 flex-1 break-words" dir="auto">
                      {fileName(file)}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="small"
                      disabled={props.disabled}
                      aria-label={props.text("newProjectDocumentRemove", { name: fileName(file) })}
                      onClick={() => setFiles((current) => current.filter((item) => item !== file))}
                    >
                      {props.text("documentRemove")}
                    </Button>
                  </li>
                )}
              </For>
            </ul>
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                const paths = Array.from(event.currentTarget.files ?? []).flatMap(
                  (file) => props.pathForFile?.(file) ?? [],
                )
                setFiles((current) => [...new Set([...current, ...paths])])
                event.currentTarget.value = ""
              }}
            />
            <Button
              type="button"
              variant="outline"
              class="self-start"
              disabled={props.disabled}
              onClick={() => picker?.click()}
            >
              {props.text("documentsAdd")}
            </Button>
          </Show>
        </div>
      </details>
    </>
  )
}

export function readNewProject(form: HTMLFormElement): NewProject {
  const data = new FormData(form)
  const value = (key: string) => {
    const entry = data.get(key)

    return Predicate.isString(entry) ? entry : ""
  }

  return {
    name: value("name").trim(),
    instructions: value("instructions"),
    files: data.getAll("files").filter(Predicate.isString),
  }
}

export function NewProjectDialog(props: {
  text: SidebarText
  pathForFile?: FieldsProps["pathForFile"]
  onCreate(project: NewProject, signal: AbortSignal): Promise<void>
}) {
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

    if (form().type !== "editing") return

    const project = readNewProject(event.currentTarget)
    const next = send({ type: "submit", name: project.name })

    if (next.type !== "saving") return

    const controller = new AbortController()
    attempt = controller

    const timer = setTimeout(() => {
      cancel()
      send({ type: "timedOut" })
    }, 15_000)

    controller.signal.addEventListener("abort", () => clearTimeout(timer), { once: true })

    try {
      await props.onCreate({ ...project, name: next.name }, controller.signal)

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
        <DialogBody class="max-h-[60dvh] gap-2 overflow-y-auto px-4">
          <ProjectFields text={props.text} pathForFile={props.pathForFile} disabled={form().type === "saving"} />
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

/** Opens the window and answers with the new project's directory, or nothing when it was closed without one. */
export function askNewProject(input: {
  open(render: () => JSX.Element): void
  text: SidebarText
  pathForFile?: FieldsProps["pathForFile"]
  create(project: NewProject, signal: AbortSignal): Promise<string>
}) {
  return new Promise<string | undefined>((resolve) => {
    let directory: string | undefined

    input.open(() => {
      onCleanup(() => resolve(directory))

      return (
        <NewProjectDialog
          text={input.text}
          pathForFile={input.pathForFile}
          onCreate={async (project, signal) => {
            directory = await input.create(project, signal)
          }}
        />
      )
    })
  })
}

import { createLatest, usePlugin, type IpcClient } from "@opencode/plugin/gui"
import type { NavigationProjectPageInput } from "@opencode/plugin/gui/builtin"
import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { Icon } from "@opencode/ui/icon"
import { createSignal, For, Show } from "solid-js"
import type { ManagedFolders } from "./folders"
import type definition from "./index"
import { InstructionsEditor } from "./instructions"
import { ProjectDocuments } from "./project-documents"
import type { ProjectMemory } from "./project-memory"

type Folders = IpcClient<(typeof ManagedFolders)["spec"]>

const pageSize = 20

export default function ProjectPage(props: { input: NavigationProjectPageInput; folders: Folders; memory: ProjectMemory }) {
  const ctx = usePlugin<typeof definition>()

  return (
    <div class="mx-auto flex w-full max-w-[920px] min-w-0 flex-col gap-5 px-4 py-6 md:px-8 md:pt-[max(20px,calc(48px-var(--window-header-height)))] md:pb-12">
      <h1 class="flex items-center gap-3 text-xl font-medium">
        <Icon name="folder" class="shrink-0" />
        <span class="min-w-0 break-words" dir="auto">
          {props.input.project.title}
        </span>
      </h1>
      <section aria-label={ctx.t("projectPrompt", { name: props.input.project.title })}>
        {props.input.composer(ctx.t("projectPrompt", { name: props.input.project.title }))}
      </section>
      {/* The page stays mounted when the window moves to another project. */}
      <Show when={props.input.project.directory} keyed>
        {(directory) => (
          <>
            <Instructions directory={directory} title={props.input.project.title} folders={props.folders} memory={props.memory} />
            <ProjectDocuments directory={directory} folders={props.folders} memory={props.memory} />
            <OtherFiles directory={directory} folders={props.folders} />
            <Conversations input={props.input} />
          </>
        )}
      </Show>
    </div>
  )
}

function Instructions(props: { directory: string; title: string; folders: Folders; memory: ProjectMemory }) {
  const ctx = usePlugin<typeof definition>()
  const dialog = useDialog()
  const [revision, setRevision] = createSignal(0)
  const refresh = () => setRevision((current) => current + 1)

  const text = createLatest(revision, (_, signal) =>
    props.folders.readProjectInstructions(props.directory, { signal }),
  )

  const written = () => (text.error ? undefined : text.latest?.trim())

  const edit = () => {
    const directory = props.directory
    const title = props.title
    const draft = props.memory.instructionsDraft(directory)
    void dialog.show(
      () => (
        <Dialog>
          <DialogHeader>
            <DialogTitleGroup
              title={ctx.t("instructionsProjectTitle")}
              description={ctx.t("instructionsProjectDescription", { name: title })}
            />
          </DialogHeader>
          <DialogBody>
            <InstructionsEditor
              draft={draft}
              read={(signal) => props.folders.readProjectInstructions(directory, { signal })}
              save={async (value, signal) => {
                await props.folders.saveProjectInstructions({ directory, text: value }, { signal })
                refresh()

                return value
              }}
            />
          </DialogBody>
        </Dialog>
      ),
      refresh,
    )
  }

  return (
    <section aria-labelledby="project-instructions" class="flex min-w-0 flex-col items-start gap-1">
      <h2 id="project-instructions" class="font-medium">
        {ctx.t("projectInstructions")}
      </h2>
      <p class="text-xs text-v2-text-text-muted">{ctx.t("projectInstructionsCaption")}</p>
      <Show when={text.error}>
        <div class="flex flex-wrap items-center gap-2">
          <p role="alert">{ctx.t("instructionsLoadFailed")}</p>
          <Button variant="ghost" onClick={refresh}>
            {ctx.t("instructionsRetry")}
          </Button>
        </div>
      </Show>
      <Show when={written()}>
        {(value) => (
          <p class="line-clamp-6 w-full whitespace-pre-wrap break-words" dir="auto">
            {value()}
          </p>
        )}
      </Show>
      <Show when={written() === ""}>
        <p class="text-v2-text-text-muted">{ctx.t("projectInstructionsEmpty")}</p>
      </Show>
      <Button variant="outline" onClick={edit}>
        {ctx.t(written() ? "projectInstructionsEdit" : "projectInstructionsAdd")}
      </Button>
    </section>
  )
}

/** Files lying in the project's folder beside its documents: the agent's results, or what was put there by hand. */
function OtherFiles(props: { directory: string; folders: Folders }) {
  const ctx = usePlugin<typeof definition>()

  const files = createLatest(
    () => props.directory,
    (directory, signal) => props.folders.projectSources(directory, { signal }),
  )

  return (
    <Show when={!files.error && files.latest?.length}>
      <details>
        <summary class="cursor-pointer">{ctx.t("projectOtherFiles")}</summary>
        <ul class="flex flex-col gap-1 pt-2 text-v2-text-text-muted">
          <For each={files.latest}>{(file) => <li class="break-words" dir="auto">{file}</li>}</For>
        </ul>
      </details>
    </Show>
  )
}

function Conversations(props: { input: NavigationProjectPageInput }) {
  const ctx = usePlugin<typeof definition>()
  const [request, setRequest] = createSignal({ limit: pageSize })

  const history = createLatest(request, async ({ limit }, signal) => {
    const rows = await props.input.sessions(limit + 1, signal)

    return { rows: rows.slice(0, limit), more: rows.length > limit }
  })

  return (
    <section aria-labelledby="project-conversations" class="flex min-w-0 flex-col gap-1">
      <h2 id="project-conversations" class="font-medium">
        {ctx.t("conversations")}
      </h2>
      <Show when={history.loading && !history.latest}>
        <p role="status">{ctx.t("projectContentLoading")}</p>
      </Show>
      <Show when={history.error}>
        <div class="flex flex-wrap items-center gap-2">
          <p role="alert">{ctx.t("projectContentFailed")}</p>
          <Button variant="ghost" onClick={() => setRequest({ limit: request().limit })}>
            {ctx.t("instructionsRetry")}
          </Button>
        </div>
      </Show>
      <For each={history.latest?.rows}>
        {(session) => (
          <Button variant="ghost" class="w-full justify-start" onClick={() => props.input.openSession(session.id)}>
            <span class="min-w-0 truncate" dir="auto">{session.title}</span>
          </Button>
        )}
      </For>
      <Show when={history.latest?.rows.length === 0}>
        <p class="text-v2-text-text-muted">{ctx.t("projectNoConversations")}</p>
      </Show>
      <Show when={history.latest?.more && !history.error}>
        <Button
          variant="ghost"
          class="self-start"
          disabled={history.loading}
          onClick={() => setRequest((current) => ({ limit: current.limit + pageSize }))}
        >
          {ctx.t("showMoreConversations")}
        </Button>
      </Show>
    </section>
  )
}

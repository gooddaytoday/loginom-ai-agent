import { createLatest, usePlugin, type IpcClient } from "@opencode/plugin/gui"
import type { NavigationProjectPageInput } from "@opencode/plugin/gui/builtin"
import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogHeader, DialogTitle } from "@opencode/ui/dialog"
import { Icon } from "@opencode/ui/icon"
import { Tabs } from "@opencode/ui/tabs"
import { createSignal, For, onCleanup, Show } from "solid-js"
import type { ManagedFolders } from "./folders"
import type definition from "./index"
import { InstructionsEditor } from "./instructions"

type Folders = IpcClient<(typeof ManagedFolders)["spec"]>

const pageSize = 20

export default function ProjectPage(props: { input: NavigationProjectPageInput; folders: Folders }) {
  const ctx = usePlugin<typeof definition>()
  const dialog = useDialog()
  const [request, setRequest] = createSignal({ limit: pageSize })

  const history = createLatest(request, async ({ limit }, signal) => {
    const rows = await props.input.sessions(limit + 1, signal)

    return { rows: rows.slice(0, limit), more: rows.length > limit }
  })

  const instructions = () => {
    const directory = props.input.project.directory
    void dialog.show(() => (
      <Dialog>
        <DialogHeader>
          <DialogTitle>{ctx.t("instructionsHeading")}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <InstructionsEditor
            read={(signal) => props.folders.readProjectInstructions(directory, { signal })}
            save={async (text, signal) => {
              await props.folders.saveProjectInstructions({ directory, text }, { signal })

              return text
            }}
          />
        </DialogBody>
      </Dialog>
    ))
  }

  return (
    <main class="mx-auto flex w-full max-w-[920px] min-w-0 flex-col gap-5 px-4 py-6 md:px-8 md:py-12">
      <h1 class="flex items-center gap-3 text-xl font-medium">
        <Icon name="folder" class="shrink-0" />
        <span class="min-w-0 break-words" dir="auto">
          {props.input.project.title}
        </span>
      </h1>
      <section aria-label={ctx.t("projectPrompt", { name: props.input.project.title })}>
        {props.input.composer(ctx.t("projectPrompt", { name: props.input.project.title }))}
      </section>
      <Button class="self-start" variant="ghost" onClick={instructions}>
        {ctx.t("instructionsHeading")}
      </Button>
      <Tabs defaultValue="conversations" variant="line">
        <Tabs.List aria-label={ctx.t("projectContent")}>
          <Tabs.Trigger value="conversations">{ctx.t("conversations")}</Tabs.Trigger>
          <Tabs.Trigger value="sources">{ctx.t("projectSources")}</Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="conversations" class="flex min-w-0 flex-col gap-1 py-3">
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
        </Tabs.Content>
        <Tabs.Content value="sources" class="py-3">
          <Sources directory={props.input.project.directory} folders={props.folders} />
        </Tabs.Content>
      </Tabs>
    </main>
  )
}

function Sources(props: { directory: string; folders: Folders }) {
  const ctx = usePlugin<typeof definition>()
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  const [revision, refresh] = createSignal(0)
  const [upload, setUpload] = createSignal<"idle" | "selecting" | "failed">("idle")
  const files = createLatest(revision, (_, signal) => props.folders.projectSources(props.directory, { signal }))

  const add = async () => {
    setUpload("selecting")

    try {
      await props.folders.addProjectSource(props.directory, { signal: controller.signal })

      if (controller.signal.aborted) return

      setUpload("idle")
      refresh((current) => current + 1)
    } catch {
      if (!controller.signal.aborted) setUpload("failed")
    }
  }

  return (
    <div class="flex flex-col gap-2">
      <Show when={files.loading && !files.latest}>
        <p role="status">{ctx.t("projectContentLoading")}</p>
      </Show>
      <Show when={files.error}>
        <div class="flex flex-wrap items-center gap-2">
          <p role="alert">{ctx.t("projectContentFailed")}</p>
          <Button variant="ghost" onClick={() => refresh((current) => current + 1)}>{ctx.t("instructionsRetry")}</Button>
        </div>
      </Show>
      <Show when={files.latest?.length === 0}>
        <p class="text-v2-text-text-muted">{ctx.t("projectNoSources")}</p>
      </Show>
      <ul class="flex flex-col gap-1">
        <For each={files.latest}>{(file) => <li class="break-words" dir="auto">{file}</li>}</For>
      </ul>
      <Button variant="ghost" class="self-start" disabled={upload() === "selecting"} onClick={add}>
        {ctx.t("projectAddSource")}
      </Button>
      <Show when={upload() === "failed"}>
        <p role="alert">{ctx.t("projectAddSourceFailed")}</p>
      </Show>
    </div>
  )
}

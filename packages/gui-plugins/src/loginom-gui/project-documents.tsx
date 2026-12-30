import { projectDocumentsRpc, type ProjectDocument } from "@loginom-ai-agent/loginom-agent/project-documents"
import { createKeyed, usePlugin, type IpcClient } from "@opencode/plugin/gui"
import { builtinContext } from "@opencode/plugin/gui/builtin"
import { Button } from "@opencode/ui/button"
import { createSignal, For, onCleanup, Show } from "solid-js"
import type { ManagedFolders } from "./folders"
import type definition from "./index"
import { profileService } from "./profile-service"
import { documentKind, documentSize, watchDocuments } from "./project-documents-list"
import type { ProjectMemory } from "./project-memory"

const reasons = {
  scan: "documentScan",
  unsupported: "documentUnsupported",
  damaged: "documentDamaged",
  encrypted: "documentEncrypted",
  tooLarge: "documentTooLarge",
} as const

const failures = {
  name: "documentFailedName",
  notFile: "documentFailedNotFile",
  unavailable: "documentFailedUnavailable",
} as const

export function ProjectDocuments(props: {
  directory: string
  folders: IpcClient<(typeof ManagedFolders)["spec"]>
  memory: ProjectMemory
}) {
  const ctx = usePlugin<typeof definition>()
  const lifetime = new AbortController()
  const [documents, setDocuments] = createSignal<readonly ProjectDocument[]>()
  const [failed, setFailed] = createSignal(false)
  const [revision, setRevision] = createSignal(0)
  const [busy, setBusy] = createSignal(false)
  const [dropping, setDropping] = createSignal(false)
  const refresh = () => setRevision((current) => current + 1)

  onCleanup(() => {
    lifetime.abort()
    props.memory.reportDocuments(props.directory, undefined)
  })

  // Every change to the folder, ours or one reported from the outside, starts the reading again.
  createKeyed(
    () => ({ revision: revision(), results: props.memory.documentResults(props.directory) }),
    () => {
      const controller = new AbortController()
      onCleanup(() => controller.abort())
      setFailed(false)

      void watchDocuments({
        async list(signal) {
          const server = profileService(ctx)

          if (!server) throw new Error("Project documents server unavailable")

          return server.client.rpc(projectDocumentsRpc).list(
            {},
            {
              location: { directory: props.directory },
              signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
            },
          )
        },
        publish: setDocuments,
        signal: controller.signal,
      }).catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })
    },
  )

  // One change at a time. A failed one may still have changed the folder, so the list is read after each.
  const change = async (work: () => Promise<void>) => {
    if (busy()) return
    setBusy(true)
    props.memory.reportDocuments(props.directory, undefined)

    try {
      await work()
    } finally {
      if (!lifetime.signal.aborted) {
        setBusy(false)
        refresh()
      }
    }
  }

  const toast = (title: string) => ctx.toast.show({ variant: "error", title })

  const add = (files?: string[]) =>
    change(async () => {
      await props.folders
        .addProjectDocuments({ directory: props.directory, files }, { signal: lifetime.signal })
        .then((changes) => props.memory.reportDocuments(props.directory, changes))
        .catch(() => {
          if (!lifetime.signal.aborted) toast(ctx.t("documentsFailed"))
        })
    })

  const replace = (name: string) =>
    change(async () => {
      await props.folders
        .replaceProjectDocument({ directory: props.directory, name }, { signal: lifetime.signal })
        .then((result) => props.memory.reportDocuments(props.directory, result ? [result] : undefined))
        .catch(() => {
          if (!lifetime.signal.aborted) props.memory.reportDocuments(props.directory, [{ name, status: "failed", reason: "unavailable" }])
        })
    })

  const remove = (name: string) =>
    change(async () => {
      await props.folders.removeProjectDocument({ directory: props.directory, name }).then(
        () => ctx.toast.show({ title: ctx.t("documentRemoved", { name }) }),
        () => toast(ctx.t("documentRemoveFailed", { name })),
      )
    })

  const open = (name: string) =>
    props.folders
      .openProjectDocument({ directory: props.directory, name })
      .catch(() => toast(ctx.t("documentOpenFailed", { name })))

  // The composer takes files dropped anywhere in the window, so a drop on this block must not reach it.
  const carriesFiles = (event: DragEvent) => {
    if (!ctx.desktop || !event.dataTransfer?.types.includes("Files")) return false
    event.preventDefault()
    event.stopPropagation()

    return true
  }

  const state = (document: ProjectDocument) => {
    if (document.text.status === "preparing") return ctx.t("documentPreparing")

    if (document.text.status === "none") return ctx.t(reasons[document.text.reason])
  }

  return (
    <section
      aria-labelledby="project-documents"
      class="flex min-w-0 flex-col gap-2 rounded-lg border border-dashed p-3 -mx-3"
      classList={{
        "border-transparent": !dropping(),
        "border-v2-border-border-focus bg-v2-overlay-simple-overlay-hover": dropping(),
      }}
      onDragOver={(event) => {
        if (carriesFiles(event)) setDropping(true)
      }}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget))
          setDropping(false)
      }}
      onDrop={(event) => {
        if (!carriesFiles(event)) return
        setDropping(false)
        const files = Array.from(event.dataTransfer?.files ?? [], (file) => builtinContext(ctx).desktop?.pathForFile?.(file) ?? file.name)

        if (files.length) void add(files)
      }}
    >
      {/* On the heading's line: a line of its own would move what is under the pointer. */}
      <div class="flex min-w-0 items-baseline justify-between gap-3">
        <h2 id="project-documents" class="font-medium">
          {ctx.t("projectDocuments")}
        </h2>
        <Show when={dropping()}>
          <p role="status" class="min-w-0 truncate">
            {ctx.t("documentsDrop")}
          </p>
        </Show>
      </div>
      <Show when={!documents() && !failed()}>
        <p role="status">{ctx.t("projectContentLoading")}</p>
      </Show>
      <Show when={failed()}>
        <div class="flex flex-wrap items-center gap-2">
          <p role="alert">{ctx.t("projectContentFailed")}</p>
          <Button variant="ghost" onClick={refresh}>
            {ctx.t("instructionsRetry")}
          </Button>
        </div>
      </Show>
      <Show when={documents()?.length === 0}>
        <p class="text-v2-text-text-muted">{ctx.t("projectDocumentsEmpty")}</p>
      </Show>
      <ul class="flex flex-col divide-y divide-v2-border-border-muted">
        <For each={documents()?.map((document) => document.name)}>
          {(name) => (
            <Show when={documents()?.find((document) => document.name === name)}>
              {(document) => (
                <li class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-2">
                  <div class="min-w-48 flex-1">
                    <p class="break-words" dir="auto">
                      {name}
                    </p>
                    <p class="text-xs text-v2-text-text-muted">
                      {documentKind(name) ?? ctx.t("documentFile")} · {documentSize(document().size, ctx.locale.locale())}
                    </p>
                    <Show when={state(document())}>
                      {(text) => <p class="text-xs text-v2-text-text-muted">{text()}</p>}
                    </Show>
                  </div>
                  <div class="flex gap-1">
                    <Button
                      variant="ghost"
                      size="small"
                      aria-label={`${ctx.t("documentOpen")} — ${name}`}
                      onClick={() => void open(name)}
                    >
                      {ctx.t("documentOpen")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="small"
                      disabled={busy()}
                      aria-label={`${ctx.t("documentReplace")} — ${name}`}
                      onClick={() => void replace(name)}
                    >
                      {ctx.t("documentReplace")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="small"
                      disabled={busy()}
                      aria-label={`${ctx.t("documentRemove")} — ${name}`}
                      onClick={() => void remove(name)}
                    >
                      {ctx.t("documentRemove")}
                    </Button>
                  </div>
                </li>
              )}
            </Show>
          )}
        </For>
      </ul>
      <For each={props.memory.documentResults(props.directory)}>
        {(result) => (
          <Show
            when={result.status === "failed" && result}
            fallback={
              <Show when={result.status === "replaced"}>
                <p role="status">{ctx.t("documentReplaced", { name: result.name })}</p>
              </Show>
            }
          >
            {(failure) => (
              <p role="alert" class="text-v2-state-fg-danger">
                {ctx.t(failures[failure().reason], { name: failure().name })}
              </p>
            )}
          </Show>
        )}
      </For>
      <Button class="self-start" variant="outline" disabled={busy()} onClick={() => void add()}>
        {ctx.t("documentsAdd")}
      </Button>
    </section>
  )
}

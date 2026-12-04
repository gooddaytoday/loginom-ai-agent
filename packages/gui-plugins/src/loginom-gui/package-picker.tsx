import { createKeyed, createLatest, usePlugin } from "@opencode/plugin/gui"
import { MAX_PACKAGE_BYTES, PackageName } from "@loginom-ai-agent/loginom-host/package-upload"
import { TextField } from "@opencode/ui/text-field"
import { Schema } from "effect"
import { batch, createMemo, createSignal, For, Match, onCleanup, Show, Switch, type JSX } from "solid-js"
import type { PackageSelection } from "./contract"
import type definition from "./index"
import { transitionUpload, type UploadState } from "./machine"
import { matches, visible, type Folder, type Recent, type Listing, type Package } from "./package-model"
import { packageConnection, packageReadErrorKey, type Connection } from "./package-rpc"
import { profileService } from "./profile-service"

const PERSONAL = "/user"

const SHARED = "/common"

const SessionLimit = Schema.is(Schema.Struct({ type: Schema.Literal("session_limit") }))

const NameTaken = Schema.is(Schema.Struct({ type: Schema.Literal("name_taken") }))

const UploadUncertain = Schema.is(Schema.Struct({ type: Schema.Literal("uncertain") }))

const ConnectionChanged = Schema.is(Schema.Struct({ type: Schema.Literal("connection_changed") }))

const isPackageName = Schema.is(PackageName)

type Search = { text: string; controller: AbortController; search: Connection["search"] }

export default function Picker(props: {
  title: string
  upload: boolean
  initialFile?: File
  acceptsFile: boolean
  chooseLocal?: () => void
  recent: (account: string) => readonly Recent[]
  refreshSelection: () => void
  select: (selection: PackageSelection) => void
  showPage?: () => void
  close: () => void
  connectionCard: () => JSX.Element
  connectionVersion?: number
}) {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui
  const [trail, setTrail] = createSignal<readonly Folder[]>([{ name: "", path: PERSONAL }])
  const [query, setQuery] = createSignal("")
  const [searchRequest, setDeep] = createSignal<Search>()
  const [searchResult, setSearchResult] = createSignal<{ request: Search; items: Listing }>()

  const [searchStatus, setSearchStatus] = createSignal<
    "running" | "done" | "stopped" | "packages.searchFailed" | NonNullable<ReturnType<typeof packageReadErrorKey>>
  >("done")

  const searchError = () => {
    const status = searchStatus()

    if (status !== "running" && status !== "done" && status !== "stopped") return status
  }

  const [byName, setByName] = createSignal(false)
  const [uploadState, setUpload] = createSignal<UploadState>({ kind: "idle", file: props.initialFile })
  const file = () => uploadState().file
  const uploading = () => uploadState().kind === "uploading"

  const fileError = () => {
    const state = uploadState()

    return state.kind === "idle" ? state.failure : undefined
  }

  const [retry, setRetry] = createSignal(0)
  const [retryStatus, setRetryStatus] = createSignal(0)
  const [statusIssue, setStatusIssue] = createSignal<"changed" | "packages.statusFailed">()
  const [checkingSelection, setCheckingSelection] = createSignal(false)
  const selectionLifetime = new AbortController()

  onCleanup(() => {
    selectionLifetime.abort()
    const state = uploadState()

    if (state.kind !== "uploading") return
    state.attempt.abort()
    ctx.toast.show({ variant: "error", title: ctx.t("packages.uploadUncertain") })
  })

  const server = createMemo(() => profileService(ctx))

  const target = createMemo(() => {
    const current = server()

    return current && { current, client: current.client, attempt: retryStatus(), version: props.connectionVersion }
  })

  const connection = createLatest(target, async (request, signal) => {
    const value = await packageConnection(request.current, signal)
      .finally(() => {
        if (!signal.aborted) props.refreshSelection()
      })

    return { value, owns: () => target() === request }
  })

  const connected = () => {
    const latest = connection.latest

    return latest?.owns() && !connection.loading && !connection.error && !statusIssue() ? latest.value : undefined
  }

  const deep = () => {
    const request = searchRequest()

    return request?.search === connected()?.search ? request : undefined
  }

  createKeyed(
    connected,
    (current) => {
      const controller = new AbortController()
      const { signal } = controller

      const check = async () => {
        try {
          const verified = await current.verify(AbortSignal.any([signal, AbortSignal.timeout(12_000)]))

          if (signal.aborted || connected() !== current) return

          if (!verified) return setStatusIssue("changed")
          timer = setTimeout(() => void check(), 5_000)
        } catch {
          if (!signal.aborted && connected() === current) setStatusIssue("packages.statusFailed")
        }
      }

      let timer = setTimeout(() => void check(), 5_000)
      onCleanup(() => {
        controller.abort()
        clearTimeout(timer)
      })
    },
  )

  const folder = () => trail().at(-1)?.path

  const listing = createLatest(
    () => {
      const current = connected()
      const path = folder()

      if (!current || !path || props.upload || deep()) return

      return { current, path, attempt: retry() }
    },
    async ({ current, path }, signal) => ({
      list: current.list,
      path,
      items: await current.list(path, AbortSignal.any([signal, AbortSignal.timeout(145_000)])),
    }),
  )

  createKeyed(
    () => ConnectionChanged(listing.error) ? true : undefined,
    () => { setStatusIssue("changed") },
  )

  createKeyed(
    () => {
      const current = connected()
      const path = folder()
      const search = deep()

      if (current && path && search) return { current, path, search }
    },
    ({ current, path, search }) => {
      const { controller, text } = search
      const signal = controller.signal

      if (signal.aborted) return setSearchStatus("stopped")
      onCleanup(() => controller.abort())
      void (async () => {
        let cursor: string | undefined
        let truncated = false
        let found: Listing = { folders: [], packages: [], slow: false }

        try {
          do {
            const page = await current.search(path, text, cursor, AbortSignal.any([signal, AbortSignal.timeout(145_000)]))

            if (signal.aborted) return
            cursor = page.cursor
            truncated ||= page.truncated === true
            found = { folders: [], packages: [...found.packages, ...page.packages], slow: found.slow || page.slow }
            setSearchResult({ request: search, items: found })
          } while (cursor)

          setSearchStatus(truncated ? "packages.searchFailed" : "done")
        } catch (error) {
          if (signal.aborted) return

          const key = packageReadErrorKey(error)

          if (key === "changed") setStatusIssue(key)
          else setSearchStatus(key ?? "packages.searchFailed")
        }
      })()
    },
  )

  function startSearch() {
    const current = connected()

    if (!current) return

    setSearchResult(undefined)
    setSearchStatus("running")
    setDeep({ text: query().trim(), controller: new AbortController(), search: current.search })
  }

  function stopSearch() {
    deep()?.controller.abort()
    setSearchStatus("stopped")
  }

  const rows = createMemo(() => {
    const current = connected()

    if (!current) return
    const request = deep()
    const found = searchResult()
    const listed = !listing.loading && !listing.error ? listing.latest : undefined

    const latest = request
      ? found?.request === request ? found.items : undefined
      : listed?.list === current.list && listed.path === folder() ? listed.items : undefined

    return latest && visible(latest, query(), byName(), ctx.locale.locale())
  })

  const recent = createMemo(() => {
    const current = connected()

    return current ? props.recent(current.identity.key).filter((item) => matches(item.package.name, query())) : []
  })

  const listError = () => ctx.t(packageReadErrorKey(listing.error) ?? "packages.listFailed")

  const date = (value: number) =>
    Number.isFinite(value) ? new Intl.DateTimeFormat(ctx.locale.locale(), { dateStyle: "medium" }).format(value) : "—"

  const size = (bytes: number) => {
    const [value, unit] =
      bytes < 1024 ? [bytes, "byte"] : bytes < 1024 ** 2 ? [bytes / 1024, "kilobyte"] : [bytes / 1024 ** 2, "megabyte"]

    return new Intl.NumberFormat(ctx.locale.locale(), { maximumFractionDigits: 1, style: "unit", unit }).format(value)
  }

  const navigate = (next: readonly Folder[]) => {
    setDeep(undefined)
    setQuery("")
    setTrail(next)
  }

  function refresh() {
    batch(() => {
      navigate([{ name: "", path: PERSONAL }])
      setRetryStatus((value) => value + 1)
      setStatusIssue(undefined)
    })
  }

  async function choose(entry: Package) {
    const current = connected()
    const { signal } = selectionLifetime

    if (!current || checkingSelection()) return
    setCheckingSelection(true)

    try {
      const verified = await current.verify(AbortSignal.any([signal, AbortSignal.timeout(12_000)]))

      if (signal.aborted || connected() !== current) return

      if (!verified) return setStatusIssue("changed")
      props.select({ kind: "loginom", package: entry, connection: current.identity })
    } catch {
      if (!signal.aborted && connected() === current) setStatusIssue("packages.statusFailed")
    } finally {
      if (!signal.aborted) setCheckingSelection(false)
    }
  }

  function changeFile(input: HTMLInputElement) {
    const candidate = input.files?.item(0)
    input.value = ""

    if (!candidate) return

    if (!isPackageName(candidate.name) || !candidate.size) {
      setUpload((state) => transitionUpload(state, { type: "reject", failure: "invalidFile" }))

      return
    }

    if (!props.upload) return props.select({ kind: "file", file: candidate })

    if (candidate.size > MAX_PACKAGE_BYTES) {
      setUpload((state) => transitionUpload(state, { type: "reject", failure: "fileTooLarge" }))

      return
    }

    setUpload((state) => transitionUpload(state, { type: "choose", file: candidate }))
  }

  async function copy() {
    const candidate = file()
    const current = connected()

    if (!candidate || !current || uploadState().kind !== "idle") return

    if (candidate.size > MAX_PACKAGE_BYTES) {
      setUpload((state) => transitionUpload(state, { type: "reject", failure: "fileTooLarge" }))

      return
    }

    const attempt = new AbortController()
    const signal = AbortSignal.any([attempt.signal, AbortSignal.timeout(150_000)])
    setUpload((state) => transitionUpload(state, { type: "start", attempt }))

    try {
      const entry = await current.upload(candidate, signal)

      if (attempt.signal.aborted) return

      if (connected() !== current) {
        setUpload((state) => transitionUpload(state, { type: "failed", attempt, failure: "uploadUncertain" }))

        return
      }

      const state = setUpload((previous) => transitionUpload(previous, { type: "saved", attempt, entry }))

      if (state.kind === "uploaded") props.select({ kind: "loginom", package: state.entry, connection: current.identity })
    } catch (error) {
      if (attempt.signal.aborted) return

      if (ConnectionChanged(error)) {
        batch(() => {
          if (connected() === current) setStatusIssue("changed")

          setUpload((state) => transitionUpload(state, { type: "failed", attempt }))
        })

        return
      }

      const failure = signal.aborted || UploadUncertain(error)
        ? "uploadUncertain"
        : NameTaken(error) ? "nameTaken" : SessionLimit(error) ? "sessionLimit" : "uploadFailed"

      setUpload((state) => transitionUpload(state, { type: "failed", attempt, failure }))
    }
  }

  function FileButton() {
    let input: HTMLInputElement | undefined

    return (
      <>
        <input ref={input} type="file" accept=".lgp" hidden onChange={(event) => changeFile(event.currentTarget)} />
        <ui.Button disabled={uploading()} onClick={() => input?.click()}>
          {ctx.t("packages.file")}
        </ui.Button>
      </>
    )
  }

  function PackageRow(row: { entry: Package; detail?: string; meta?: boolean }) {
    return (
      <button
        type="button"
        class={rowClass}
        disabled={!connected() || checkingSelection()}
        onClick={() => void choose(row.entry)}
      >
        <ui.Icon name="file-document" />
        <span class="min-w-0 flex-1 break-words">
          <span class="block text-13-medium">{row.entry.name}</span>
          <Show when={row.detail}>
            <small class="text-12-regular text-text-weak">{row.detail}</small>
          </Show>
        </span>
        <Show when={row.meta}>
          <small class="shrink-0 text-12-regular text-text-weak">
            {date(Date.parse(row.entry.modified))} · {size(row.entry.size)}
          </small>
        </Show>
      </button>
    )
  }

  const rowClass =
    "flex w-full items-center gap-2 rounded-md p-2 text-start hover:bg-surface-base-hover focus-visible:bg-surface-base-hover"

  return (
    <ui.Dialog title={props.title} size="large">
      <div class="flex min-w-0 flex-col gap-3">
        <Show when={!props.upload && connected()}>
          <TextField
            label={ctx.t("packages.search")}
            hideLabel
            placeholder={ctx.t("packages.search")}
            value={query()}
            onChange={(value) => {
              setDeep(undefined)
              setQuery(value)
            }}
          />
        </Show>
        <Show when={!props.upload && recent().length}>
          <section aria-label={ctx.t("packages.recent")}>
            <h3 class="mb-1 text-13-medium">{ctx.t("packages.recent")}</h3>
            <div class="rounded-lg border border-border-weak-base">
              <For each={recent()}>
                {(item) => (
                  <PackageRow
                    entry={item.package}
                    detail={`${item.package.folder} · ${item.action ?? ctx.t("packages.opened")}, ${date(item.usedAt)}`}
                  />
                )}
              </For>
            </div>
          </section>
        </Show>
        <Switch>
          <Match when={props.upload}>
            <p class="text-13-regular text-text-weak">{ctx.t("packages.copyInfo")}</p>
            <div class="flex flex-wrap items-center gap-2">
              <FileButton />
              <Show when={file()}>{(entry) => <span class="min-w-0 break-all">{entry().name}</span>}</Show>
            </div>
            <div class="flex flex-wrap gap-2">
              <ui.Button onClick={props.close}>{ctx.t("packages.cancel")}</ui.Button>
              <Show when={connected()}>
                <ui.Button variant="contrast" disabled={!file() || uploading()} onClick={() => void copy()}>
                  {ctx.t(uploading() ? "packages.copying" : "packages.copy")}
                </ui.Button>
              </Show>
            </div>
          </Match>
          <Match when={connected()}>
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex flex-wrap gap-1" role="group" aria-label={ctx.t("packages.roots")}>
                <For each={[PERSONAL, SHARED]}>
                  {(path) => (
                    <button
                      type="button"
                      class="rounded-md px-2 py-1 aria-pressed:bg-surface-base-hover"
                      aria-pressed={trail()[0]?.path === path}
                      onClick={() => navigate([{ name: "", path }])}
                    >
                      {ctx.t(path === PERSONAL ? "packages.personal" : "packages.shared")}
                    </button>
                  )}
                </For>
              </div>
              <ui.Button onClick={() => setByName(!byName())}>
                {ctx.t(byName() ? "packages.byName" : "packages.newest")}
              </ui.Button>
            </div>
            <Show when={trail().length > 1}>
              <nav class="flex flex-wrap gap-2 text-12-regular" aria-label={ctx.t("packages.folder")}>
                <For each={trail()}>
                  {(folder, index) => (
                    <button
                      type="button"
                      onClick={() => navigate(trail().slice(0, index() + 1))}
                      class="break-all underline"
                    >
                      {folder.name || ctx.t(folder.path === PERSONAL ? "packages.personal" : "packages.shared")}
                    </button>
                  )}
                </For>
              </nav>
            </Show>
            <div
              class="min-h-20 max-h-[30vh] overflow-y-auto rounded-lg border border-border-weak-base"
              aria-busy={deep() ? searchStatus() === "running" : listing.loading}
              role="group"
              aria-label={ctx.t("packages.contents")}
            >
              <Switch>
                <Match when={!deep() && listing.loading}>
                  <p class="p-3" role="status">
                    {ctx.t("packages.loading")}
                  </p>
                </Match>
                <Match when={!deep() && listing.error !== undefined}>
                  <div class="p-3">
                    <p role="alert">{listError()}</p>
                    <ui.Button onClick={() => setRetry(retry() + 1)}>{ctx.t("packages.retry")}</ui.Button>
                  </div>
                </Match>
                <Match when={rows()}>
                  {(items) => (
                    <>
                      <For each={items().folders}>
                        {(folder) => (
                          <button type="button" class={rowClass} onClick={() => navigate([...trail(), folder])}>
                            <ui.Icon name="folder" />
                            <span class="min-w-0 break-all">{folder.name}</span>
                          </button>
                        )}
                      </For>
                      <For each={items().packages}>
                        {(entry) => <PackageRow entry={entry} detail={deep() ? entry.folder : undefined} meta />}
                      </For>
                      <Show when={!items().folders.length && !items().packages.length && (!deep() || searchStatus() === "done")}>
                        <p class="p-3 text-text-weak">
                          {ctx.t(query().trim() ? "packages.notFound" : "packages.empty")}
                        </p>
                      </Show>
                    </>
                  )}
                </Match>
              </Switch>
            </div>
            <div class="flex flex-wrap items-center gap-x-2 text-12-regular text-text-weak">
              <Show when={rows()}>
                {(items) => (
                  <span role="status">
                    {ctx.t(deep() ? "packages.deepCount" : query().trim() ? "packages.matchCount" : "packages.count", {
                      packages: items().packages.length,
                      folders: items().folders.length,
                    })}
                  </span>
                )}
              </Show>
              <Show when={query().trim() && !deep()}>
                <button type="button" class="underline" onClick={startSearch}>
                  {ctx.t("packages.deepSearch")}
                </button>
              </Show>
              <Show when={deep()}>
                <Show when={searchStatus() === "running"}>
                  <span role="status">{ctx.t("packages.searching")}</span>
                  <button type="button" class="underline" onClick={stopSearch}>{ctx.t("packages.stopSearch")}</button>
                </Show>
                <Show when={searchStatus() === "stopped"}>
                  <span role="status">{ctx.t("packages.searchStopped")}</span>
                </Show>
                <Show when={searchError()}>
                  {(key) => (
                    <>
                      <span role="alert">{ctx.t(key())}</span>
                      <ui.Button onClick={startSearch}>{ctx.t("packages.retry")}</ui.Button>
                    </>
                  )}
                </Show>
                <button type="button" class="underline" onClick={() => setDeep(undefined)}>
                  {ctx.t("packages.thisFolder")}
                </button>
              </Show>
            </div>
            <Show when={rows()?.slow}>
              <p role="status">{ctx.t("packages.slow")}</p>
            </Show>
          </Match>
        </Switch>
        <Show when={connection.loading}>
          <p role="status">{ctx.t("loading")}</p>
        </Show>
        <Show when={!connection.loading && !connection.error && !statusIssue() && !connected()}>
          {props.connectionCard()}
        </Show>
        <div class="flex flex-wrap items-center gap-2">
          <Show when={!props.upload && props.acceptsFile}>
            <Show when={props.chooseLocal} fallback={<FileButton />}>
              <ui.Button onClick={() => {
                const chooseLocal = props.chooseLocal

                props.close()
                chooseLocal?.()
              }}>
                {ctx.t("packages.file")}
              </ui.Button>
            </Show>
          </Show>
          <Show when={statusIssue() || (connection.error && "packages.statusFailed")}>
            <span role="alert">{ctx.t(statusIssue() ?? "packages.statusFailed")}</span>
            <ui.Button onClick={refresh}>{ctx.t("packages.retry")}</ui.Button>
          </Show>
          <Show when={connected() && props.showPage}>
            {(showPage) => (
              <ui.Button
                onClick={() => {
                  props.close()
                  showPage()()
                }}
              >
                {ctx.t("packages.openPage")}
              </ui.Button>
            )}
          </Show>
        </div>
        <Show when={fileError()}>
          {(error) => (
            <p role="alert" class="text-text-danger-base">
              {ctx.t(`packages.${error()}`)}
            </p>
          )}
        </Show>
      </div>
    </ui.Dialog>
  )
}

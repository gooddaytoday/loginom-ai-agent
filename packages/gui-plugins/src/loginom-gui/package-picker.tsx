import { createKeyed, createLatest, usePlugin } from "@opencode/plugin/gui"
import { MAX_PACKAGE_BYTES, PackageName } from "@loginom-ai-agent/loginom-host/package-upload"
import { SearchHighlight, SearchList, type SearchListField, type SearchListRow } from "@opencode/ui/search-list"
import { TextInput } from "@opencode/ui/text-input"
import { Schema } from "effect"
import { batch, createMemo, createSignal, For, Match, onCleanup, onMount, Show, Switch, type JSX } from "solid-js"
import type { PackageSelection } from "./contract"
import type definition from "./index"
import { transitionUpload, type UploadState } from "./machine"
import {
  matches,
  nextFolder,
  packageAge,
  PERSONAL,
  reachable,
  searchPackages,
  SHARED,
  sortPackages,
  unreadFolders,
  withFolder,
  type Age,
  type Folder,
  type Package,
  type Recent,
} from "./package-model"
import { packageConnection, packageReadErrorKey } from "./package-rpc"
import { profileService } from "./profile-service"

const MAX_ROWS = 300

const SessionLimit = Schema.is(Schema.Struct({ type: Schema.Literal("session_limit") }))

const NameTaken = Schema.is(Schema.Struct({ type: Schema.Literal("name_taken") }))

const UploadUncertain = Schema.is(Schema.Struct({ type: Schema.Literal("uncertain") }))

const ConnectionChanged = Schema.is(Schema.Struct({ type: Schema.Literal("connection_changed") }))

const isPackageName = Schema.is(PackageName)

type Row = { key: string; section: Age | "recent" | "all"; entry: Package; recent?: Recent }

type ReadFailure = NonNullable<ReturnType<typeof packageReadErrorKey>> | "packages.listFailed"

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
  onUploadInterrupted: () => void
  connectionCard: () => JSX.Element
  connectionVersion?: number
}) {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui
  const [folder, setFolder] = createSignal(PERSONAL)
  const [query, setQuery] = createSignal("")
  const [byName, setByName] = createSignal(false)
  // Every folder opened after this moment is read again once.
  const [since, setSince] = createSignal(Date.now())
  const [skipped, setSkipped] = createSignal<ReadonlySet<string>>(new Set())
  const [failure, setFailure] = createSignal<{ path: string; key: ReadFailure }>()
  const [uploadState, setUpload] = createSignal<UploadState>({ kind: "idle", file: props.initialFile })
  const file = () => uploadState().file
  const uploading = () => uploadState().kind === "uploading"

  const fileError = () => {
    const state = uploadState()

    return state.kind === "idle" ? state.failure : undefined
  }

  const [retryStatus, setRetryStatus] = createSignal(0)
  const [statusIssue, setStatusIssue] = createSignal<"changed" | "packages.statusFailed">()
  const [checkingSelection, setCheckingSelection] = createSignal(false)
  const selectionLifetime = new AbortController()

  onCleanup(() => {
    selectionLifetime.abort()
    const state = uploadState()

    if (state.kind !== "uploading") return
    state.attempt.abort()
    props.onUploadInterrupted()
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

  const account = () => connected()?.identity.key

  const folders = () => {
    const stored = ctx.stores.listings.value

    return stored.account === account() ? stored.folders : {}
  }

  const next = createMemo(
    () => {
      const current = connected()
      const stopped = failure()

      if (!current || props.upload || (stopped && !skipped().has(stopped.path))) return
      const path = nextFolder(folders(), folder(), since(), skipped())

      return path ? { current, path } : undefined
    },
    undefined,
    { equals: (left, right) => left?.current === right?.current && left?.path === right?.path },
  )

  // One folder at a time: the open one first, then the rest in the background, so a search answers at once.
  const reading = createLatest(next, async ({ current, path }, signal) => {
    try {
      const listing = await current.list(path, AbortSignal.any([signal, AbortSignal.timeout(145_000)]))

      if (signal.aborted) return
      batch(() => {
        if (failure()?.path === path) setFailure(undefined)
        ctx.stores.listings.update((draft) => {
          const known = draft.account === current.identity.key ? draft.folders : {}
          draft.account = current.identity.key
          draft.folders = withFolder(known, path, listing, Date.now())
        })
      })
    } catch (error) {
      if (signal.aborted) return
      const key = packageReadErrorKey(error) ?? "packages.listFailed"

      if (key === "changed") return setStatusIssue(key)
      // A folder without access leaves the others readable. Before any folder was read, Loginom itself did not answer.
      const denied = key === "packages.readUnavailable" && Object.values(folders()).some((item) => item.readAt >= since())
      batch(() => {
        if (denied) setSkipped((paths) => new Set([...paths, path]))

        if (!denied || path === folder()) setFailure({ path, key })
      })
    }
  })

  const searching = () => !!query().trim()
  const listed = () => folders()[folder()]
  const folderFailure = () => (searching() || failure()?.path === folder() ? failure() : undefined)

  const recent = createMemo(() => {
    const current = connected()

    return current ? props.recent(current.identity.key).filter((item) => matches(item.package.name, query())) : []
  })

  const found = createMemo(() => {
    if (!connected()) return []

    return sortPackages(
      searching() ? searchPackages(folders(), query()) : (listed()?.packages ?? []),
      byName(),
      ctx.locale.locale(),
    )
  })

  const rows = createMemo<Row[]>(() => {
    const now = new Date()
    const recents = searching() ? [] : recent()

    return [
      ...recents.map((item) => ({
        key: `recent:${item.package.path}`,
        section: "recent" as const,
        entry: item.package,
        recent: item,
      })),
      ...found()
        .slice(0, MAX_ROWS)
        .map((entry) => ({
          key: entry.path,
          section: searching() || byName() ? ("all" as const) : packageAge(entry.modified, now),
          entry,
        })),
    ]
  })

  const header = (row: Row) => {
    if (row.section !== "all") return ctx.t(`packages.age.${row.section}`)

    // Names sorted by themselves need a header only to end the recent ones.
    return recent().length && !searching() ? ctx.t("packages.contents") : undefined
  }

  const date = (value: number) => {
    if (!Number.isFinite(value)) return "—"
    const now = new Date()
    const then = new Date(value)

    if (then.toDateString() === now.toDateString())
      return new Intl.DateTimeFormat(ctx.locale.locale(), { timeStyle: "short" }).format(then)

    return new Intl.DateTimeFormat(ctx.locale.locale(), {
      day: "numeric",
      month: "short",
      ...(then.getFullYear() !== now.getFullYear() && { year: "numeric" }),
    }).format(then)
  }

  const size = (bytes: number) => {
    const [value, unit] =
      bytes < 1024 ? [bytes, "byte"] : bytes < 1024 ** 2 ? [bytes / 1024, "kilobyte"] : [bytes / 1024 ** 2, "megabyte"]

    return new Intl.NumberFormat(ctx.locale.locale(), { maximumFractionDigits: 1, style: "unit", unit }).format(value)
  }

  const rootName = (path: string) => ctx.t(path === PERSONAL ? "packages.personal" : "packages.shared")

  /** A folder the way the person sees it: the root's name and the folders under it. */
  const location = (path: string) => {
    const root = [PERSONAL, SHARED].find((item) => path === item || path.startsWith(item + "/"))

    return root ? [rootName(root), ...path.slice(root.length).split("/").filter(Boolean)].join(" / ") : path
  }

  function openFolder(path: string) {
    batch(() => {
      setQuery("")
      setFailure(undefined)
      setSkipped((paths) => new Set([...paths].filter((item) => item !== path)))
      setFolder(path)
    })
  }

  function reload() {
    batch(() => {
      setFailure(undefined)
      setSkipped(new Set<string>())
      setSince(Date.now())
    })
  }

  function refresh() {
    batch(() => {
      openFolder(PERSONAL)
      reload()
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

  function FolderRow(row: { name: string; path: string; depth: number }) {
    const selected = () => !searching() && folder() === row.path

    const children = createMemo(() =>
      folder() === row.path || folder().startsWith(row.path + "/")
        ? (folders()[row.path]?.folders ?? []).toSorted((left, right) =>
            new Intl.Collator(ctx.locale.locale(), { numeric: true }).compare(left.name, right.name),
          )
        : [],
    )

    return (
      <>
        <button
          type="button"
          class="flex h-8 w-full shrink-0 items-center gap-2 rounded-md pe-2 text-start text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover aria-[current]:bg-v2-overlay-simple-overlay-hover aria-[current]:font-medium aria-[current]:text-v2-text-text-base"
          style={{ "padding-inline-start": `${8 + row.depth * 14}px` }}
          aria-current={selected() ? "true" : undefined}
          title={row.name}
          onClick={() => openFolder(row.path)}
        >
          <ui.Icon name="folder" />
          <span class="min-w-0 truncate">{row.name}</span>
        </button>
        <For each={children()}>
          {(child: Folder) => <FolderRow name={child.name} path={child.path} depth={row.depth + 1} />}
        </For>
      </>
    )
  }

  function PackageRow(props: { row: Row; attributes: SearchListRow }) {
    const entry = () => props.row.entry

    return (
      <button
        type="button"
        tabIndex={-1}
        {...props.attributes}
        aria-disabled={checkingSelection() || undefined}
        title={`${location(entry().folder)} / ${entry().name} · ${size(entry().size)}`}
      >
        <span class="flex min-w-0 items-center gap-2">
          <ui.Icon name="cube" class="shrink-0 text-v2-icon-icon-muted" />
          <span class="min-w-0 truncate">
            <SearchHighlight text={entry().name.replace(/\.lgp$/i, "")} />
          </span>
          <Show when={props.row.recent || searching()}>
            <small class="min-w-0 max-w-[50%] shrink-0 truncate text-12-regular text-v2-text-text-muted">
              {location(entry().folder)}
            </small>
          </Show>
        </span>
        <small class="shrink-0 text-12-regular text-v2-text-text-muted">
          {props.row.recent
            ? `${props.row.recent.action ?? ctx.t("packages.opened")}, ${date(props.row.recent.usedAt)}`
            : date(Date.parse(entry().modified))}
        </small>
      </button>
    )
  }

  function Search(props: { field: SearchListField }) {
    let input: HTMLInputElement | undefined
    // The dialog moved focus before the connection check let the field in.
    onMount(() => input?.focus())

    return (
      <div class="flex shrink-0 flex-col gap-2 pb-1">
        <TextInput
          {...props.field}
          ref={input}
          class="w-full"
          value={query()}
          autocomplete="off"
          spellcheck={false}
          appearance="large"
          placeholder={ctx.t("packages.search")}
          aria-label={ctx.t("packages.search")}
          leadingIcon={<ui.Icon name="magnifying-glass" />}
        />
        <Summary />
      </div>
    )
  }

  function Summary() {
    const read = () => reachable(folders()).filter((path) => folders()[path]).length

    return (
      <div class="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 px-3 text-12-regular text-v2-text-text-muted">
        <span role="status" class="min-w-0 flex-1 truncate">
          <Show when={searching()} fallback={`${location(folder())}${listed() ? ` · ${found().length}` : ""}`}>
            {ctx.t("packages.found", { packages: found().length })}
            <Show
              when={reading.loading}
              fallback={
                <Show when={unreadFolders(folders())}>
                  {(count) => ` · ${ctx.t("packages.unread", { folders: count() })}`}
                </Show>
              }
            >
              {" · "}
              {ctx.t("packages.searching", { read: read(), total: reachable(folders()).length })}
            </Show>
          </Show>
          <Show when={!searching() && listed() && reading.loading && next()?.path === folder()}>
            {" · "}
            {ctx.t("packages.updating")}
          </Show>
        </span>
        <Show when={listed() && folderFailure()}>
          {(issue) => (
            <span class="flex items-center gap-2">
              <span role="alert">{ctx.t(issue().key)}</span>
              <button type="button" class="underline" onClick={reload}>
                {ctx.t("packages.retry")}
              </button>
            </span>
          )}
        </Show>
        <div class="flex gap-1" role="group" aria-label={ctx.t("packages.sort")}>
          <For each={[false, true]}>
            {(name) => (
              <button
                type="button"
                class="rounded-md px-2 py-1 hover:bg-v2-overlay-simple-overlay-hover aria-pressed:bg-v2-overlay-simple-overlay-hover aria-pressed:text-v2-text-text-base"
                aria-pressed={byName() === name}
                onClick={() => setByName(name)}
              >
                {ctx.t(name ? "packages.byName" : "packages.newest")}
              </button>
            )}
          </For>
        </div>
      </div>
    )
  }

  function Empty() {
    return (
      <Switch fallback={<p>{ctx.t(searching() ? "packages.notFound" : "packages.empty")}</p>}>
        <Match when={folderFailure()}>
          {(issue) => (
            <div class="flex flex-col items-center gap-3">
              <p role="alert">{ctx.t(issue().key)}</p>
              <ui.Button onClick={reload}>{ctx.t("packages.retry")}</ui.Button>
            </div>
          )}
        </Match>
        <Match when={searching() && reading.loading}>
          <p>{ctx.t("packages.loading")}</p>
        </Match>
        <Match when={!searching() && !listed()}>
          <p class="flex items-center gap-2">
            <ui.Loader size="small" />
            {ctx.t("packages.loading")}
          </p>
        </Match>
      </Switch>
    )
  }

  return (
    <ui.Dialog title={props.title} size={!props.upload && (connection.loading || connected()) ? "x-large" : "large"}>
      <div class="flex min-w-0 flex-col gap-3" classList={{ "h-full": !props.upload }}>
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
            <div class="flex min-h-0 flex-1 gap-3 max-sm:flex-col">
              <nav
                class="no-scrollbar flex w-52 shrink-0 flex-col gap-0.5 overflow-y-auto border-e border-v2-border-border-muted pe-3 text-13-regular max-sm:max-h-32 max-sm:w-full max-sm:border-e-0 max-sm:border-b max-sm:pe-0 max-sm:pb-2"
                aria-label={ctx.t("packages.roots")}
              >
                <For each={[PERSONAL, SHARED]}>{(path) => <FolderRow name={rootName(path)} path={path} depth={0} />}</For>
              </nav>
              <SearchList
                class="min-w-0 ![--search-list-surface:var(--v2-background-bg-layer-01)]"
                query={query()}
                onQuery={setQuery}
                placeholder={ctx.t("packages.search")}
                label={ctx.t("packages.contents")}
                field={(field) => <Search field={field} />}
                items={rows()}
                key={(row) => row.key}
                section={(row) => row.section}
                header={header}
                same={(left, right) => left.entry.path === right.entry.path}
                empty={<Empty />}
                footer={
                  found().length > MAX_ROWS ? ctx.t("packages.truncated", { packages: MAX_ROWS }) : undefined
                }
                onSelect={(row) => void choose(row.entry)}
              >
                {(row, attributes) => <PackageRow row={row()} attributes={attributes} />}
              </SearchList>
            </div>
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

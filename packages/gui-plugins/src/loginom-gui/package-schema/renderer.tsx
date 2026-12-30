import { CodeBlock, Panel, Slot, Style, createKeyed, createLatest, type PanelTab, type MountedSession, type Plugin, type ServerRef } from "@opencode/plugin/gui"
import { Page, builtinContext } from "@opencode/plugin/gui/builtin"
import { Button } from "@opencode/ui/button"
import { focusElement } from "@opencode/ui/focus"
import { uuid } from "@opencode/util/uuid"
import { Predicate } from "effect"
import { createMemo, createResource, createSignal, lazy, onCleanup, onMount, Suspense } from "solid-js"
import { copyText, isInvalidSession, readPackageCopy, reportUnavailableCopy, samePackage } from "../copy"
import type { ChangesWithSchema } from "../package-changes-data"
import { createPackageChangeActions, type PackageChangeActions } from "../package-changes-model"
import type { ReplacementRequests } from "../package-changes-replacements"
import { PackageViewButton, type PackageViewConnection } from "../package-view"
import { packageStateRpc } from "@loginom-ai-agent/loginom-agent/package-state-contract"
import { PackageSchema, readFinding, type Snapshot, type StepNode } from "./contract"
import { transition, type LoadResult, type SessionRequest, type SessionTarget, type State, type StoredRequest } from "./machine"
import { stepTargets, workflowKey } from "./marks"
import { askAgain, createReadQueue } from "./reads"
import { createSchemaModel, readStoredSchema } from "./model"
import type definition from "../index"
import type { BesideTarget, StoredSettings } from "./page"
import styles from "./schema.css?inline"

const pageID = "package-schema"

const SchemaPage = lazy(() => import("./page"))

const BesideSchema = lazy(() => import("./page").then((page) => ({ default: page.BesideSchema })))

const panelID = "schema"

type SchemaPreview = { client: ServerRef["client"]; snapshot: Extract<Snapshot, { source: "saved" }> }

type Comparison = { key: string; changes: ChangesWithSchema; actions: PackageChangeActions }

type ComparisonVisit = Comparison & { session: MountedSession; client: ServerRef["client"] }

type VisitOptions = {
  preview?: SchemaPreview
  comparison?: ComparisonVisit
  button?: HTMLButtonElement
}

function packageWorkflow(state: State) {
  if (state.status !== "ready") return

  return state.snapshot.source === "window" ? state.snapshot.workflow : state.snapshot.target
}

function sessionRequest(session: Pick<MountedSession, "id" | "server" | "directory">) {
  return {
    sessionID: session.id,
    serverID: session.server.id,
    directory: session.directory,
  }
}

function nodeRequest(session: MountedSession, node: StepNode): SessionRequest {
  return { ...sessionRequest(session), node }
}

const openerSelector = "[data-loginom-schema-opener]"

function schemaOpener(button: HTMLButtonElement) {
  const id = button.id

  if (id) return () => button.isConnected ? button : button.ownerDocument.getElementById(id)

  const part = button.closest("[data-timeline-part-id]")
  const partID = part?.getAttribute("data-timeline-part-id")

  if (!part || !partID) return () => button
  const index = Array.from(part.querySelectorAll(openerSelector)).indexOf(button)
  const selector = `[data-timeline-part-id="${CSS.escape(partID)}"] ${openerSelector}`

  return () => button.isConnected ? button : button.ownerDocument.querySelectorAll<HTMLButtonElement>(selector)[index]
}

function setup(ctx: Parameters<Plugin.Setup<typeof definition>>[0], replacements: ReplacementRequests, connected: PackageViewConnection, watchConnection: () => void) {
  ctx.add(Style, styles)
  const { router } = builtinContext(ctx)

  const visits = new Map<string, {
    request: SessionRequest | StoredRequest
    client?: ServerRef["client"]
    preview?: SchemaPreview
    comparison?: ComparisonVisit
    opener?: { path: string; find: ReturnType<typeof schemaOpener>; journalSelector?: string }
  }>()

  // One state of the actions for each comparison, whichever card or diagram has its buttons.
  const actionStates = new Map<string, Pick<ComparisonVisit, "client" | "actions">>()

  const visitAt = (path: string) => visits.get(new URLSearchParams(path.split("?", 2)[1]).get("visit") ?? "")
  let previousPath: string | undefined

  createKeyed(router.path, (path) => {
    const opener = previousPath && visitAt(previousPath)?.opener
    previousPath = path

    if (!opener || opener.path !== path) return

    let stopped = false

    // The composer can take its default focus while the timeline reloads the card.
    const restore = () => {
      if (stopped) return

      const active = document.activeElement
      const claimed = active && active !== document.body && !active.matches('[data-component="composer-editor"]')

      if (router.path() !== path || claimed) return stop()

      if (opener.journalSelector) {
        const card = document.querySelector(opener.journalSelector)
        const initialJournal = card?.getAttribute("data-loginom-initial-journal")

        if (initialJournal === "failed") return stop()

        // An earlier receipt can render the opener while the newer check is still pending.
        if (initialJournal !== "fresh" || card?.getAttribute("aria-busy") === "true") return
      }

      if (focusElement(opener.find())) stop()
    }

    const interaction = ["keydown", "pointerdown", "beforeinput"]

    const stop = () => {
      stopped = true
      observer.disconnect()
      document.removeEventListener("focusin", restore)

      for (const event of interaction) document.removeEventListener(event, stop, true)
    }

    const observer = new MutationObserver(restore)
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-loginom-initial-journal", "aria-busy", "disabled"],
    })
    document.addEventListener("focusin", restore)

    for (const event of interaction) document.addEventListener(event, stop, true)
    queueMicrotask(restore)
    onCleanup(stop)
  })

  const openVisit = (request: SessionRequest | StoredRequest, options: VisitOptions = {}) => {
    const visit = uuid()
    const { button, preview, comparison } = options

    const opener = button && {
      path: router.path(),
      find: schemaOpener(button),
      // The buttons of the copy's card wait for its journal; the review's card has none.
      journalSelector: comparison && button.closest("[data-loginom-schema-journal]")
        ? `[data-loginom-schema-journal="${CSS.escape(button.id)}"]`
        : undefined,
    }

    visits.set(visit, { request, client: ctx.servers.get(request.serverID)?.client, preview, comparison, opener })
    const oldest = visits.keys().next()

    if (visits.size > 32 && !oldest.done) visits.delete(oldest.value)
    router.openPage(pageID, new URLSearchParams({ visit }))
  }

  const open = (
    session: Pick<MountedSession, "id" | "server" | "directory">,
    target: SessionTarget = {},
    options?: VisitOptions,
  ) => openVisit({ ...sessionRequest(session), ...target, generation: connected(session.server.id)?.generation }, options)

  const queued = createReadQueue()

  function readSchema(request: SessionRequest, signal: AbortSignal) {
    return queued(JSON.stringify([request.serverID, request.sessionID]), () => {
      signal.throwIfAborted()

      return fetchSchema(request, signal)
    })
  }

  async function fetchSchema(request: SessionRequest, signal: AbortSignal): Promise<LoadResult> {
    const server = ctx.servers.get(request.serverID)

    if (!server) throw Error("Server unavailable")

    const input = request.finding
      ? { sessionID: request.sessionID, source: "saved" as const }
      : request.node
        ? {
            sessionID: request.sessionID,
            target: { document_id: request.node.document_id, workflow_id: request.node.workflow_id },
          }
        : { sessionID: request.sessionID }

    try {
      return await server.client.rpc(PackageSchema).schema(input, {
        location: { directory: request.directory },
        signal: AbortSignal.any([signal, AbortSignal.timeout(request.node ? 43_000 : 15_000)]),
      })
    } catch (error) {
      if (isInvalidSession(error)) return { snapshot: null, reason: "workspaceUnavailable" }
      throw error
    }
  }

  // One read of the saved package per saved version, shared by every node the person picks.
  const storedPackages = new Map<string, Promise<LoadResult>>()

  // Asked at the end of a turn, when the window may still be busy: one more try, only while the turn stays over.
  function readStoredSettings(
    request: SessionRequest,
    target: { document_id: string; workflow_id: string },
    steps: number,
  ) {
    return askAgain(
      () => readStoredOnce(request, target, steps),
      (result) => !!result.snapshot || !!result.unsaved,
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 2000))

        return !ctx.signal.aborted && ctx.servers.get(request.serverID)?.data.session.status(request.sessionID) === "idle"
      },
    )
  }

  async function readStoredOnce(
    request: SessionRequest,
    target: { document_id: string; workflow_id: string },
    steps: number,
  ): Promise<StoredSettings> {
    const server = ctx.servers.get(request.serverID)

    if (!server) return {}
    const location = { directory: request.directory }

    const state = await server.client
      .rpc(packageStateRpc)
      .snapshot({ sessionID: request.sessionID }, { location, signal: AbortSignal.timeout(6000) })

    if (state.staleForSeconds != null || state.open !== true) return {}
    const owner = JSON.stringify([request.serverID, request.sessionID])

    if (state.modified !== false) {
      for (const key of storedPackages.keys()) if (key.startsWith(owner)) storedPackages.delete(key)

      return { unsaved: state.modified === true }
    }

    const key = owner + JSON.stringify([target, state.path, state.lastSave?.confirmedAt, steps])

    const read =
      storedPackages.get(key) ??
      // In the same line as the diagram's own reads: two at once and the window answers only one.
      queued(owner, () =>
        server.client
          .rpc(PackageSchema)
          .schema(
            { sessionID: request.sessionID, target: { ...target, stored: true } },
            { location, signal: AbortSignal.timeout(20_000) },
          ),
      )

    storedPackages.set(key, read)
    const result = await read.catch(() => undefined)

    if (result?.snapshot?.source === "saved") return { snapshot: result.snapshot }
    // Nothing was read, so a later pick may try again.
    storedPackages.delete(key)

    return { unsaved: result?.reason === "saveRequired" }
  }

  async function readSavedPackage(request: SessionRequest, path: string, steps: number) {
    const connection = connected(request.serverID)

    if (!connection) return null
    const key = JSON.stringify([request.serverID, path, connection.generation, steps])
    const home = `/${connection.username}/`
    const stored = path.startsWith(home) ? "/user/" + path.slice(home.length) : path

    const read =
      savedDiagrams.get(key) ??
      readStoredSchema(
        () => ctx.servers.get(request.serverID),
        { serverID: request.serverID, path: stored, generation: connection.generation },
        ctx.signal,
      )

    savedDiagrams.set(key, read)
    const result = await read.catch(() => undefined)

    if (!result?.snapshot) savedDiagrams.delete(key)

    return result?.snapshot ?? null
  }

  const savedDiagrams = new Map<string, ReturnType<typeof readStoredSchema>>()

  // The diagram beside a conversation survives a window that is busy with the agent's own work.
  const lastRead = new Map<string, LoadResult>()

  async function readBeside(request: SessionRequest, signal: AbortSignal) {
    const key = JSON.stringify([request.serverID, request.sessionID])
    const result = await readSchema(request, signal)

    if (result.snapshot) {
      lastRead.set(key, result)

      return result
    }

    // A request for one node keeps its own answer: an older diagram may not hold it.
    if (request.node || request.finding) return result

    return lastRead.get(key) ?? result
  }

  const previewScope = createMemo(
    () => {
      const session = ctx.sessions.current()

      if (!session) return

      return {
        sessionID: session.id,
        serverID: session.server.id,
        directory: session.directory,
        visit: session.visit,
        client: session.server.client,
        key: session.key,
      }
    },
    undefined,
    {
      equals: (a, b) => a?.visit === b?.visit && a?.directory === b?.directory && a?.client === b?.client,
    },
  )

  type PreviewRead = Promise<LoadResult["snapshot"]>

  type Preview = { scope: NonNullable<ReturnType<typeof previewScope>>; key: symbol; load(): PreviewRead }

  const preview = createMemo<Preview | undefined>((previous) => {
    const scope = previewScope()

    if (!scope) return

    const active = ctx.servers.get(scope.serverID)?.data.session.status(scope.sessionID)

    // Keep an existing preview during the turn. Settling the turn starts a new revision.
    if (active === "running") return previous?.scope === scope ? previous : undefined

    const key = Symbol()
    let snapshot: PreviewRead | undefined

    return {
      scope,
      key,
      load() {
        if (snapshot) return snapshot

        snapshot = Promise.resolve().then(() => {
          if (ctx.signal.aborted || preview()?.key !== key) return null

          return readSchema(scope, ctx.signal).then(({ snapshot }) => snapshot)
        })

        return snapshot
      },
    }
  })

  const availabilityTarget = createMemo(
    () => {
      const session = ctx.sessions.current()

      if (!session?.location || !session.server.connected || session.server.data.session.status(session.id) !== "idle")
        return

      const messages = session.server.data.session.message.list(session.id)
      const latest = messages.findLast((message) => message.type === "assistant")
      const targets = stepTargets(messages)

      if (targets.size)
        return {
          session,
          client: session.server.client,
          location: session.location,
          latest: latest?.id,
          completed: latest?.time.completed,
          signature: JSON.stringify([...targets.keys()]),
          targets,
        }
    },
    undefined,
    {
      equals: (a, b) =>
        a?.session.visit === b?.session.visit &&
        a?.client === b?.client &&
        a?.location.directory === b?.location.directory &&
        a?.location.workspaceID === b?.location.workspaceID &&
        a?.latest === b?.latest &&
        a?.completed === b?.completed &&
        a?.signature === b?.signature,
    },
  )

  const availability = createLatest(availabilityTarget, async (target, signal) => {
    const snapshots = new Map<string, LoadResult>()
    const inSaved = new Set<string>()
    let copy: ReturnType<typeof readPackageCopy> | undefined

    // Runtime has one read at a time. Errors in the same workflow share a snapshot.
    for (const [key, { node, failed }] of target.targets) {
      signal.throwIfAborted()
      // Only a failed step may read the saved package; a successful one is looked up in the window alone.
      const request = failed ? nodeRequest(target.session, node) : sessionRequest(target.session)
      const result = await readSchema(request, signal).catch(() => undefined)

      if (result) snapshots.set(key, result)

      if (failed || (result && opens(target.session, node, result))) continue
      const shown = result?.snapshot?.source === "window" ? result.snapshot.workflow : undefined

      // The window shows this very workflow without the node, so it was removed: there is nothing to offer.
      if (shown?.document_id === node.document_id && shown.workflow_id === node.workflow_id) continue

      // The agent left this workflow: the saved copy names what it holds, and the file is read only on a click.
      copy ??= readPackageCopy(ctx, sessionRequest(target.session))
      const saved = await copy

      // A copy that is behind the window is older than the step and may not hold what it made.
      if (saved && saved !== "workspaceUnavailable" && !saved.lastSave && samePackage(saved, node)) inSaved.add(key)
    }

    return { current: () => availabilityTarget() === target, snapshots, inSaved }
  })

  function opens(session: MountedSession, node: StepNode, result: LoadResult) {
    const request = nodeRequest(session, node)

    const state = transition({ status: "loading", request }, { type: "loaded", request, ...result })

    return state.status === "ready" && !state.absent
  }

  ctx.add(Page, {
    id: pageID,
    get title() {
      return ctx.t("schema")
    },
    render() {
      const visit = () => visitAt(router.path())

      const comparisonTitle = () => {
        const changes = visit()?.comparison?.changes

        if (changes) return ctx.t("schema.changesTitle", { name: changes.packageName })
      }

      const comparisonActions = () => {
        const comparison = visit()?.comparison

        if (comparison) return { ...comparison, replacements }
      }

      const model = createSchemaModel(async (request, signal) => {
        signal.throwIfAborted()

        if ("sessionID" in request) {
          const preview = visit()?.preview

          if (preview) return { snapshot: ctx.servers.get(request.serverID)?.client === preview.client ? preview.snapshot : null }

          return readSchema(request, signal)
        }

        if (!("path" in request)) return Promise.resolve({ snapshot: null })
        const connection = connected(request.serverID)

        if (!connection || connection.generation !== request.generation) return Promise.resolve({ snapshot: null })
        const home = `/${connection.username}/`
        const path = request.path.startsWith(home) ? "/user/" + request.path.slice(home.length) : request.path

        return readStoredSchema(() => ctx.servers.get(request.serverID), { ...request, path }, signal)
      })

      createKeyed(
        () => {
          const current = visit()

          if (!current) return
          const client = current.client

          if (!client || ctx.servers.get(current.request.serverID)?.client === client) return current
        },
        ({ request, comparison }) => {
          watchConnection()

          if (!comparison || !("sessionID" in request)) return model.load({ ...request })

          model.close()
          model.dispatch({ type: "open-changes", request, changes: comparison.changes })
        },
        { otherwise: model.close },
      )

      const [copy, { refetch, mutate }] = createResource(
        () => {
          if (visit()?.preview || visit()?.comparison) return
          const current = model.state()

          if (current.status === "closed" || !("sessionID" in current.request)) return

          if (packageWorkflow(current) || (current.status === "empty" && !current.request.finding)) return current.request
        },
        (request) => readPackageCopy(ctx, request),
      )

      const verifiedCopy = () => {
        const current = model.state()

        if (copy.loading || copy.state === "unresolved") return
        const path = copy()

        if (current.status === "empty" && "sessionID" in current.request && !current.request.finding) return path ?? null
        const workflow = packageWorkflow(current)

        if (!workflow) return

        if (path === "workspaceUnavailable") return path

        return path && samePackage(path, workflow) ? path : null
      }

      const copyPackage = async () => {
        const current = model.state()
        const displayed = verifiedCopy()

        if (current.status === "closed" || !displayed || displayed === "workspaceUnavailable") return
        const workflow = packageWorkflow(current) ?? displayed
        const fresh = await refetch()
        const latest = model.state()

        if (latest.status === "closed" || latest.request !== current.request) return

        if (fresh && fresh !== "workspaceUnavailable" && samePackage(fresh, workflow)) {
          await copyText(ctx, fresh.path)

          return
        }

        if (latest.status === "empty" && fresh && fresh !== "workspaceUnavailable") mutate(null)
        reportUnavailableCopy(ctx, fresh)
      }

      const packageView = createMemo(() => {
        const current = model.state()

        if (current.status === "closed" || !("serverID" in current.request)) return
        const request = current.request
        const generation = connected(request.serverID)?.generation
        const server = ctx.servers.get(request.serverID)

        if (generation === undefined || generation !== request.generation || server?.client !== visit()?.client) return

        if ("path" in request) return { path: request.path, server, generation }
        const copy = verifiedCopy()

        if (copy && copy !== "workspaceUnavailable") return { path: copy.path, server, generation }
      })

      const back = () => {
        const request = visit()?.request

        if (!request) return
        const id = "sessionID" in request ? request.sessionID : request.returnSessionID

        if (id) ctx.tabs.open({ server: request.serverID, id }, { focus: true })
      }

      return (
        <main
          class="loginom-schema-page"
          aria-label={comparisonTitle()}
          tabIndex={-1}
          ref={(element) => {
            onMount(() => {
              if (element.ownerDocument.activeElement === element.ownerDocument.body) focusElement(element)

              // Controls and portaled overlays handle Escape at the document before the schema page.
              const view = element.ownerDocument.defaultView

              const handleEscape = (event: KeyboardEvent) => {
                if (event.key !== "Escape" || event.defaultPrevented) return

                if (!(event.target instanceof Node) || !element.contains(event.target)) return

                event.preventDefault()
                back()
              }

              view?.addEventListener("keydown", handleEscape)
              onCleanup(() => view?.removeEventListener("keydown", handleEscape))
            })
          }}
        >
          <Suspense fallback={<p role="status">{ctx.t("schemaLoading")}</p>}>
            <SchemaPage
              {...model}
              t={ctx.t}
              comparison={comparisonActions()}
              viewConnection={connected}
              packageCopy={verifiedCopy}
              copyPackage={() => void copyPackage()}
              copyText={(text) => void copyText(ctx, text)}
              packageView={<PackageViewButton {...packageView()} />}
              back={back}
            />
          </Suspense>
        </main>
      )
    },
  })

  const panelKey = `${ctx.id}:${panelID}`
  // What the diagram beside each conversation was last asked to point at.
  const [targets, setTargets] = createSignal(new Map<string, BesideTarget>())
  const wholePackage: BesideTarget = {}

  const panelTab: PanelTab = {
    id: panelID,
    closable: "hover",
    get title() {
      return ctx.t("schema.short")
    },
  }

  function diagramBeside(session: () => MountedSession, close?: () => void) {
    return (
      <Suspense fallback={<p class="p-3" role="status">{ctx.t("schemaLoading")}</p>}>
        <BesideSchema
          session={session()}
          target={() => targets().get(session().key) ?? wholePackage}
          read={readBeside}
          readStored={readStoredSettings}
          readSavedPackage={readSavedPackage}
          watchConnection={watchConnection}
          generation={() => connected(session().server.id)?.generation}
          leave={(drawer) => {
            // Where the diagram covers the chat it closes; beside the chat it stays.
            if (close) close()
            else drawer?.close()

            returnFocus(session())
          }}
        />
      </Suspense>
    )
  }

  // A window too narrow to hold both has the diagram over the chat, which stays where it was.
  const overChat = () => window.matchMedia("(max-width: 767px)").matches

  const show = (session: MountedSession) => {
    if (!overChat()) return ctx.layout.open(panelKey, session)

    const dialog = ctx.dialogs.open(() => (
      <ctx.ui.Dialog title={ctx.t("schema.short")}>
        <div class="max-h-[75dvh] overflow-auto">{diagramBeside(() => session, () => dialog.close())}</div>
      </ctx.ui.Dialog>
    ))
  }

  // The button that brought the diagram up in each conversation, to give the focus back to on Escape.
  const openers = new Map<string, () => HTMLElement | null | undefined>()

  const rememberOpener = (session: MountedSession) => {
    const button = document.activeElement

    if (button instanceof HTMLButtonElement) openers.set(session.key, schemaOpener(button))
  }

  // The chat may still be behind the panel, or its row still coming back, for a few frames.
  const returnFocus = (session: MountedSession) => {
    const find = openers.get(session.key)

    if (!find) return
    let tries = 0

    const attempt = () => {
      const button = find()

      if (button && focusElement(button)) return

      if (++tries < 30) requestAnimationFrame(attempt)
    }

    requestAnimationFrame(attempt)
  }

  const beside = (session: MountedSession, target: BesideTarget = {}) => {
    rememberOpener(session)
    setTargets(new Map(targets()).set(session.key, target))
    show(session)
  }

  const besideOpen = (session: MountedSession) => ctx.layout.state(panelKey, session) === "visible"

  const toggleBeside = (session: MountedSession) => {
    if (besideOpen(session)) return ctx.layout.toggle(panelKey, session)

    rememberOpener(session)
    show(session)
  }

  ctx.add(Panel, {
    id: panelID,
    region: "side",
    width: 440,
    mobile: {
      get title() {
        return ctx.t("schema.short")
      },
      kind: "drawer",
      order: 34,
      icon: "branch",
    },
    list: (input) => (input.open.includes(panelID) ? [panelTab] : []),
    render: (props) => diagramBeside(() => props.session),
  })

  ctx.add(Slot, {
    at: "session.location.menu",
    render: (input) => (
      <ctx.ui.MenuItem label={ctx.t("conversationSchema")} icon="branch" onSelect={() => beside(input.session)} />
    ),
  })

  ctx.add(CodeBlock, {
    languages: ["loginom-finding"],
    render(block) {
      const finding = readFinding(block.code)

      if (!finding || !block.session) return

      return (
        <div class="flex flex-col items-start gap-2 p-3">
          <p>{finding.text}</p>
          <Button
            type="button"
            size="small"
            variant="neutral"
            data-loginom-schema-opener
            onClick={(event: MouseEvent & { currentTarget: HTMLButtonElement }) => {
              const session = block.session

              if (session) beside(session, { finding })
            }}
          >
            {ctx.t("showOnSchema")}
          </Button>
        </div>
      )
    },
  })

  return {
    readSchema, readStoredSettings,
    preview,
    openChanges: (session: MountedSession, comparison: Comparison, button: HTMLButtonElement) =>
      open(session, {}, { comparison: { ...comparison, session, client: session.server.client }, button }),
    changeActions(session: MountedSession, key: string) {
      // It outlives the cards: the conversation is unmounted for its diagram.
      const client = session.server.client
      const known = actionStates.get(key)
      const state = known?.client === client ? known : { client, actions: createPackageChangeActions() }
      actionStates.delete(key)
      actionStates.set(key, state)
      const oldest = actionStates.keys().next()

      if (actionStates.size > 32 && !oldest.done) actionStates.delete(oldest.value)

      return state.actions
    },
    openPackage(
      session: MountedSession,
      path: string,
      connection: { generation: number } | undefined = connected(session.server.id),
      button?: HTMLButtonElement,
    ) {
      if (connection)
        openVisit({ serverID: session.server.id, path, generation: connection.generation, returnSessionID: session.id }, { button })
    },
    openNode: (session: MountedSession, node: StepNode | string, preview?: SchemaPreview) =>
      beside(session, { ...(Predicate.isString(node) ? { targetGuid: node } : { node }), preview }),
    toggleBeside,
    besideOpen,
    canOpen(sessionKey: string | undefined, node: StepNode) {
      const target = availabilityTarget()
      const value = availability.latest

      if (!target || target.session.key !== sessionKey || !value?.current()) return false

      if (value.inSaved.has(workflowKey(node))) return true
      const result = value.snapshots.get(workflowKey(node))

      return !!result && opens(target.session, node, result)
    },
  }
}

export type PackageSchemaNavigation = ReturnType<typeof setup>

export default setup

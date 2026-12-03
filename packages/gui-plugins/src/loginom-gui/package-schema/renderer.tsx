import { CodeBlock, Slot, Style, createKeyed, createLatest, type MountedSession, type Plugin, type ServerRef } from "@opencode/plugin/gui"
import { Page, builtinContext } from "@opencode/plugin/gui/builtin"
import { Button } from "@opencode/ui/button"
import { uuid } from "@opencode/util/uuid"
import { Option, Schema } from "effect"
import { createMemo, createResource, lazy, Suspense, untrack } from "solid-js"
import { copyText, isInvalidSession, readPackageCopy, reportUnavailableCopy, samePackage } from "../copy"
import type { ChangesWithSchema } from "../package-changes-data"
import type { PackageChangeActions } from "../package-changes-model"
import type { ReplacementRequests } from "../package-changes-replacements"
import { PackageViewButton, type PackageViewConnection } from "../package-view"
import { PackageSchema, readFinding, type CheckedFinding, type Snapshot, type StepNode } from "./contract"
import { transition, type LoadResult, type SessionRequest, type SessionTarget, type State, type StoredRequest } from "./machine"
import { createSchemaModel, readStoredSchema } from "./model"
import type definition from "../index"
import { decodeFacts, nativeFailure, verifiedFailureNode } from "../step-phrase"
import styles from "./schema.css?inline"

const pageID = "package-schema"

const SchemaPage = lazy(() => import("./page"))

type SchemaPreview = { client: ServerRef["client"]; snapshot: Extract<Snapshot, { source: "saved" }> }

type Comparison = { key: string; changes: ChangesWithSchema; actions: PackageChangeActions }

type ComparisonVisit = Comparison & { session: MountedSession; client: ServerRef["client"] }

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

function workflowKey(node: StepNode) {
  return JSON.stringify([node.document_id, node.workflow_id])
}

function setup(ctx: Parameters<Plugin.Setup<typeof definition>>[0], replacements: ReplacementRequests, connected: PackageViewConnection, watchConnection: () => void) {
  ctx.add(Style, styles)
  const { router, timeline } = builtinContext(ctx)
  const visits = new Map<string, {
    request: SessionRequest | StoredRequest
    client?: ServerRef["client"]
    preview?: SchemaPreview
    comparison?: ComparisonVisit
  }>()

  const openVisit = (request: SessionRequest | StoredRequest, preview?: SchemaPreview, comparison?: ComparisonVisit) => {
    const visit = uuid()
    visits.set(visit, { request, client: ctx.servers.get(request.serverID)?.client, preview, comparison })
    const oldest = visits.keys().next()

    if (visits.size > 32 && !oldest.done) visits.delete(oldest.value)
    router.openPage(pageID, new URLSearchParams({ visit }))
  }

  const open = (
    session: Pick<MountedSession, "id" | "server" | "directory">,
    target: SessionTarget = {},
    preview?: SchemaPreview,
    comparison?: ComparisonVisit,
  ) => openVisit({ ...sessionRequest(session), ...target, generation: connected(session.server.id)?.generation }, preview, comparison)

  const pending = new Map<string, Promise<LoadResult>>()

  function readSchema(request: SessionRequest, signal: AbortSignal) {
    const key = JSON.stringify([request.serverID, request.sessionID])

    const start = () => {
      signal.throwIfAborted()

      return fetchSchema(request, signal)
    }

    // The managed window accepts one schema read at a time, including reads from a previous revision.
    const result = Promise.resolve(pending.get(key)).then(start, start)

    const done = () => {
      if (pending.get(key) === result) pending.delete(key)
    }

    pending.set(key, result)
    void result.then(done, done)

    return result
  }

  async function fetchSchema(request: SessionRequest, signal: AbortSignal): Promise<LoadResult> {
    const server = ctx.servers.get(request.serverID)

    if (!server) throw Error("Server unavailable")

    const input = request.finding
      ? { sessionID: request.sessionID, source: "checked" in request.finding ? "checked" as const : "saved" as const }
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

  const previewScope = createMemo(
    () => {
      const session = ctx.sessions.current()

      if (!session || timeline.detail() !== "detailed") return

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
      const targets = new Map<string, StepNode>()

      for (const message of messages) {
        if (message.type !== "assistant") continue

        for (const part of message.content) {
          if (part.type !== "tool" || !part.name.startsWith("loginom_")) continue

          if (part.state.status !== "error" && part.state.status !== "completed") continue
          const node = verifiedFailureNode(nativeFailure(Option.getOrUndefined(decodeFacts(part.state.metadata?.loginom))))

          if (node) targets.set(workflowKey(node), node)
        }
      }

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

    // Runtime has one read at a time. Errors in the same workflow share a snapshot.
    for (const [key, node] of target.targets) {
      signal.throwIfAborted()
      const request = nodeRequest(target.session, node)
      const result = await readSchema(request, signal).catch(() => undefined)

      if (result) snapshots.set(key, result)
    }

    return { current: () => availabilityTarget() === target, snapshots }
  })

  ctx.add(Page, {
    id: pageID,
    get title() {
      return ctx.t("schema")
    },
    render() {
      const visit = () => visits.get(new URLSearchParams(router.path().split("?", 2)[1]).get("visit") ?? "")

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

      return (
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
            back={() => {
              const current = untrack(model.state)

              if (current.status === "closed" || !("serverID" in current.request)) return
              const { request } = current
              const id = "sessionID" in request ? request.sessionID : request.returnSessionID

              if (id) ctx.tabs.open({ server: request.serverID, id }, { focus: true })
            }}
          />
        </Suspense>
      )
    },
  })

  ctx.add(Slot, {
    at: "session.location.menu",
    render: (input) => (
      <ctx.ui.MenuItem label={ctx.t("conversationSchema")} icon="branch" onSelect={() => open(input.session)} />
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
            onClick={() => {
              const session = block.session

              if (session) open(session, { finding })
            }}
          >
            {ctx.t("showOnSchema")}
          </Button>
        </div>
      )
    },
  })

  return {
    preview,
    openChecked: (session: Pick<MountedSession, "id" | "server" | "directory">, finding: CheckedFinding) =>
      open(session, { finding }),
    openChanges: (session: MountedSession, comparison: Comparison) =>
      open(session, {}, undefined, { ...comparison, session, client: session.server.client }),
    changeActions(session: MountedSession, key: string) {
      // Keep the action state while the conversation is unmounted for its diagram.
      for (const { comparison } of [...visits.values()].reverse()) {
        if (comparison?.key === key && comparison.client === session.server.client) return comparison.actions
      }
    },
    openPackage: (session: MountedSession, path: string, connection: { generation: number }) =>
      openVisit({ serverID: session.server.id, path, generation: connection.generation, returnSessionID: session.id }),
    openNode: (session: MountedSession, node: StepNode | string, preview?: SchemaPreview) =>
      open(session, Schema.is(Schema.String)(node) ? { targetGuid: node } : { node }, preview),
    canOpen(sessionKey: string | undefined, node: StepNode) {
      const target = availabilityTarget()
      const value = availability.latest

      if (!target || target.session.key !== sessionKey || !value?.current()) return false
      const result = value.snapshots.get(workflowKey(node))

      if (!result) return false
      const request = nodeRequest(target.session, node)

      return transition({ status: "loading", request }, { type: "loaded", request, ...result }).status === "ready"
    },
  }
}

export type PackageSchemaNavigation = ReturnType<typeof setup>

export default setup

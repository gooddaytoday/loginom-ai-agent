import { CodeBlock, Slot, Style, createKeyed, createLatest, type MountedSession, type Plugin } from "@opencode/plugin/gui"
import { Page, builtinContext } from "@opencode/plugin/gui/builtin"
import { Button } from "@opencode/ui/button"
import { uuid } from "@opencode/util/uuid"
import { Option } from "effect"
import { createMemo, lazy, Suspense, untrack } from "solid-js"
import { PackageSchema, readFinding } from "./contract"
import { failedNodeSelection, type FailedNode, type SessionRequest } from "./machine"
import { createSchemaModel } from "./model"
import type definition from "../index"
import { decodeFacts, nativeFailure } from "../step-phrase"
import styles from "./schema.css?inline"

const pageID = "package-schema"

const SchemaPage = lazy(() => import("./page"))

async function readSchema(
  client: MountedSession["server"]["client"],
  request: Pick<SessionRequest, "sessionID" | "location" | "finding">,
  signal: AbortSignal,
) {
  const input = request.finding
    ? { sessionID: request.sessionID, source: "saved" as const }
    : { sessionID: request.sessionID }
  const { snapshot } = await client.rpc(PackageSchema).schema(input, {
    location: request.location,
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  })

  return snapshot
}

export function setupPackageSchema(ctx: Parameters<Plugin.Setup<typeof definition>>[0]) {
  ctx.add(Style, styles)
  const router = builtinContext(ctx).router
  const visits = new Map<string, SessionRequest>()

  const open = (session: MountedSession, target?: Pick<SessionRequest, "finding" | "failedNode">) => {
    const visit = uuid()
    visits.set(visit, {
      sessionID: session.id,
      serverID: session.server.id,
      location: { directory: session.directory, workspaceID: session.location?.workspaceID },
      ...target,
    })
    const oldest = visits.keys().next()

    if (visits.size > 32 && !oldest.done) visits.delete(oldest.value)
    router.openPage(pageID, new URLSearchParams({ visit }))
  }

  const request = createMemo(
    () => {
      const session = ctx.sessions.current()

      if (!session?.server.connected || session.server.data.session.status(session.id) !== "idle") return
      const messages = session.server.data.session.message.list(session.id)
      const latest = messages.findLast((message) => message.type === "assistant")
      const hasTarget = messages.some(
        (message) =>
          message.type === "assistant" &&
          message.content.some((part) => {
            if (part.type !== "tool" || !part.name.startsWith("loginom_")) return false
            if (part.state.status !== "error" && part.state.status !== "completed") return false
            const failure = nativeFailure(Option.getOrUndefined(decodeFacts(part.state.metadata?.loginom)))

            return failure?.kind === "node_failed" && !!failure.node
          }),
      )

      if (hasTarget)
        return {
          session,
          client: session.server.client,
          location: { directory: session.directory, workspaceID: session.location?.workspaceID },
          message: latest?.id,
          completed: latest?.time.completed,
        }
    },
    undefined,
    {
      equals: (a, b) =>
        a?.session.visit === b?.session.visit &&
        a?.client === b?.client &&
        a?.location.directory === b?.location.directory &&
        a?.location.workspaceID === b?.location.workspaceID &&
        a?.message === b?.message &&
        a?.completed === b?.completed,
    },
  )

  const availability = createLatest(request, async (target, signal) => ({
    current: () => request() === target,
    snapshot: await readSchema(target.client, { sessionID: target.session.id, location: target.location }, signal),
  }))

  const canOpen = (sessionKey: string | undefined, failedNode: FailedNode) => {
    const target = request()
    const value = availability.latest

    return (
      !!target && target.session.key === sessionKey && !!value?.current() && !!failedNodeSelection(value.snapshot, failedNode)
    )
  }

  ctx.add(Page, {
    id: pageID,
    get title() {
      return ctx.t("schema")
    },
    render() {
      const model = createSchemaModel(async (request, signal) => {
        if (!("sessionID" in request)) return null
        const server = ctx.servers.get(request.serverID)

        if (!server) throw Error("Server unavailable")

        return readSchema(server.client, request, signal)
      })

      createKeyed(
        () => visits.get(new URLSearchParams(router.path().split("?", 2)[1]).get("visit") ?? ""),
        (request) => model.load({ ...request }),
        { otherwise: model.close },
      )

      return (
        <Suspense fallback={<p role="status">{ctx.t("schemaLoading")}</p>}>
          <SchemaPage
            {...model}
            t={ctx.t}
            back={() => {
              const current = untrack(model.state)

              if (current.status === "closed" || !("sessionID" in current.request)) return
              ctx.tabs.open({ server: current.request.serverID, id: current.request.sessionID }, { focus: true })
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
    canOpen,
    open(sessionKey: string | undefined, failedNode: FailedNode) {
      const session = ctx.sessions.current()

      if (session && canOpen(sessionKey, failedNode)) open(session, { failedNode })
    },
  }
}

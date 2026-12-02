import { CodeBlock, Slot, Style, createKeyed, type MountedSession, type Plugin } from "@opencode/plugin/gui"
import { Page, builtinContext } from "@opencode/plugin/gui/builtin"
import { Button } from "@opencode/ui/button"
import { uuid } from "@opencode/util/uuid"
import { createResource, lazy, Suspense, untrack } from "solid-js"
import { copyText, isInvalidSession, readPackageCopy, reportUnavailableCopy, samePackage } from "../copy"
import { PackageSchema, readFinding, type StepNode } from "./contract"
import type { SessionRequest, State } from "./machine"
import { createSchemaModel } from "./model"
import type definition from "../index"
import styles from "./schema.css?inline"

const pageID = "package-schema"

const SchemaPage = lazy(() => import("./page"))

function packageWorkflow(state: State) {
  if (state.status !== "ready") return

  return state.snapshot.source === "window" ? state.snapshot.workflow : state.snapshot.target
}

function setup(ctx: Parameters<Plugin.Setup<typeof definition>>[0]) {
  ctx.add(Style, styles)
  const router = builtinContext(ctx).router
  const visits = new Map<string, SessionRequest>()

  const open = (session: MountedSession, target?: Pick<SessionRequest, "finding" | "node">) => {
    const visit = uuid()
    const request = { sessionID: session.id, serverID: session.server.id, directory: session.directory }
    visits.set(visit, target?.finding ? { ...request, finding: target.finding } : target?.node ? { ...request, node: target.node } : request)
    const oldest = visits.keys().next()

    if (visits.size > 32 && !oldest.done) visits.delete(oldest.value)
    router.openPage(pageID, new URLSearchParams({ visit }))
  }

  ctx.add(Page, {
    id: pageID,
    get title() {
      return ctx.t("schema")
    },
    render() {
      const model = createSchemaModel(async (request, signal) => {
        if (!("sessionID" in request)) return { snapshot: null }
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
      })

      createKeyed(
        () => visits.get(new URLSearchParams(router.path().split("?", 2)[1]).get("visit") ?? ""),
        (request) => model.load({ ...request }),
        { otherwise: model.close },
      )

      const [copy, { refetch, mutate }] = createResource(
        () => {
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

      return (
        <Suspense fallback={<p role="status">{ctx.t("schemaLoading")}</p>}>
          <SchemaPage
            {...model}
            t={ctx.t}
            packageCopy={verifiedCopy}
            copyPackage={() => void copyPackage()}
            copyText={(text) => void copyText(ctx, text)}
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

  return (session: MountedSession, node: StepNode) => open(session, { node })
}

export default setup

import { CodeBlock, Slot, Style, createKeyed, type MountedSession, type Plugin } from "@opencode/plugin/gui"
import { Page, builtinContext } from "@opencode/plugin/gui/builtin"
import { Button } from "@opencode/ui/button"
import { uuid } from "@opencode/util/uuid"
import { lazy, Suspense, untrack } from "solid-js"
import { PackageSchema, readFinding, type Finding } from "./contract"
import type { SessionRequest } from "./machine"
import { createSchemaModel } from "./model"
import type definition from "../index"
import type { ChangesWithSchema } from "../package-changes-data"
import styles from "./schema.css?inline"

const pageID = "package-schema"

const SchemaPage = lazy(() => import("./page"))

type Visit = { request: SessionRequest; changes?: ChangesWithSchema }

const setup = (ctx: Parameters<Plugin.Setup<typeof definition>>[0]) => {
  ctx.add(Style, styles)
  const router = builtinContext(ctx).router
  const visits = new Map<string, Visit>()

  const open = (session: MountedSession, finding?: Finding, changes?: ChangesWithSchema) => {
    const visit = uuid()
    visits.set(visit, {
      request: { sessionID: session.id, serverID: session.server.id, directory: session.directory, finding },
      changes,
    })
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
        if (!("sessionID" in request)) return null
        const server = ctx.servers.get(request.serverID)

        if (!server) throw Error("Server unavailable")

        const input = request.finding
          ? { sessionID: request.sessionID, source: "saved" as const }
          : { sessionID: request.sessionID }

        const { snapshot } = await server.client.rpc(PackageSchema).schema(input, {
          location: { directory: request.directory },
          signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
        })

        return snapshot
      })

      createKeyed(
        () => visits.get(new URLSearchParams(router.path().split("?", 2)[1]).get("visit") ?? ""),
        ({ request, changes }) => {
          if (!changes) return model.load({ ...request })

          model.close()
          model.dispatch({ type: "open-changes", request, changes })
        },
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

              if (session) open(session, finding)
            }}
          >
            {ctx.t("showOnSchema")}
          </Button>
        </div>
      )
    },
  })

  return (session: MountedSession, changes: ChangesWithSchema) => open(session, undefined, changes)
}

export default setup

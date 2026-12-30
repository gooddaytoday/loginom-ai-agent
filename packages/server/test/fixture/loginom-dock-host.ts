import { createHash } from "node:crypto"
import { HostTaskScope } from "../../../loginom-host/src/task-scope"

// A scripted Loginom Host behind the private port of `loginom-host/src/node-client.ts`, for `ServiceHost.start({ connect })`.
// It answers the requests the product plugin sends (`acquire`, `scope`, `tools`, `call`, `admit`, `release`, and the
// dashboard storage requests of B2.9f) with the task binding rules of `loginom-host/src/host-port.ts`, the current
// connection generation in every reply, and a catalog, call results and publications the test scripts. `log` keeps every
// request in order.

type Tool = { name: string; description?: string; inputSchema: Record<string, unknown> }
type Scope = typeof HostTaskScope.Info.Type
type Run = { session: string; scope?: Scope; pending?: Scope; prepared: boolean }
type Request = { method: string; input: Record<string, unknown> & { run: string } }

export function scriptedHost(
  options: {
    catalog?: (generation: number) => Tool[]
    planReadExports?: (request: Record<string, unknown>) => unknown
    call?: (request: Record<string, unknown>, progress: (value: unknown) => void) => unknown
    admit?: (files: { name: string }[]) => unknown
    interrupt?: () => void
    artifactUploadTarget?: { name: string; destination: string; sha256?: string }
    busy?: () => unknown
    acquire?: () => string | undefined
    tools?: () => string | undefined
    /** Runs start with a browser runtime, as after `dock_prepare`. */
    prepared?: boolean
    publicStand?: boolean
    /** Answers a dashboard storage request (`publications`); a thrown error's message is the Host's error code. */
    dashboard?: (method: string, input: Record<string, unknown>) => unknown
    /** Answers `loginom_package_inspect`; a thrown error's message is the Host's error code. */
    packageInspect?: (path: unknown) => unknown
  } = {},
) {
  const listeners: ((event: { data: unknown }) => void)[] = []
  const runs = new Map<string, Run>()
  const state = { generation: 1 }
  const log: Request[] = []
  const send = (data: unknown) => listeners.forEach((listener) => listener({ data }))

  const handle = async (request: Request & { id: string }) => {
    const planReadExports = request.method === "call" && request.input.planReadExports === true
    log.push({ method: planReadExports ? "planReadExports" : request.method, input: request.input })
    const reply = (result: unknown) => send({ id: request.id, result, generation: state.generation })
    const fail = (error: string) => send({ id: request.id, error })
    const input = request.input
    if (request.method === "busy" && options.busy) return reply(options.busy())
    if (request.method === "acquire") {
      const refused = options.acquire?.()
      if (refused) return fail(refused)
      runs.set(input.run, { session: String(input.session), prepared: options.prepared ?? false })
      return reply({ generation: state.generation })
    }
    const run = runs.get(input.run)
    if (!run) return fail("LOGINOM_RUN_INVALID")
    if (request.method === "interrupt") options.interrupt?.()
    if (request.method === "release" || request.method === "interrupt") return reply(true)
    if (request.method === "artifactUploadTarget") return reply(options.artifactUploadTarget)
    if (request.method === "scope") {
      const mode = input.mode
      const scope = input.scope as Scope
      if (mode === "bind") {
        if (
          run.scope &&
          (run.scope.taskMessageID === scope.taskMessageID
            ? run.scope.profile !== scope.profile
            : scope.profile !== "default")
        )
          return fail("LOGINOM_SCOPE_DENIED")
        run.scope = scope
        run.pending = undefined
        return reply(scope)
      }
      if (mode === "request") {
        if (
          !run.scope ||
          run.scope.taskMessageID !== scope.taskMessageID ||
          scope.profile === "default" ||
          !HostTaskScope.permits(run.pending?.profile ?? run.scope.profile, scope.profile)
        )
          return fail("LOGINOM_SCOPE_DENIED")
        run.pending = scope
        return reply(scope)
      }
      const pending = run.pending
      run.pending = undefined
      if (!pending || pending.taskMessageID !== scope.taskMessageID || pending.profile !== scope.profile)
        return fail("LOGINOM_SCOPE_DENIED")
      run.scope = pending
      return reply(scope)
    }
    if (request.method === "tools") {
      const refused = options.tools?.()
      if (refused) return fail(refused)
      return reply({ tools: options.catalog?.(state.generation) ?? [] })
    }
    if (request.method === "packageUploadTarget") {
      const profile = run.scope?.profile
      if (profile !== "package-review" && !HostTaskScope.isAutomationProfile(profile)) return fail("LOGINOM_SCOPE_DENIED")
      const folder = "/sales-user"
      return reply({
        generation: state.generation,
        folder,
        destination: `${folder}/${"a".repeat(64)}-0-${input.name}`,
        ...(!options.publicStand && { approvalScope: "conversation" }),
      })
    }
    if (request.method === "admit") {
      if (!HostTaskScope.isAutomationProfile(run.scope?.profile) || !run.prepared) return fail("LOGINOM_SCOPE_DENIED")
      const files = input.files as { name: string }[]
      return reply(
        options.admit?.(files) ??
          files.map((file, index) => ({ artifact_id: `artifact-${index + 1}`, name: file.name })),
      )
    }
    if (dashboardMethods.includes(request.method)) {
      // As `host-port.ts`: only a run bound to the dashboard's profile reaches the publications.
      if (run.scope?.profile !== "loginom-dashboard" || !options.dashboard) return fail("LOGINOM_SCOPE_DENIED")
      try {
        return reply(options.dashboard(request.method, input))
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error))
      }
    }
    if (request.method === "packageInspect" && options.packageInspect) {
      const profile = run.scope?.profile
      if (profile !== "package-review" && !HostTaskScope.isAutomationProfile(profile)) return fail("LOGINOM_SCOPE_DENIED")
      try {
        return reply(options.packageInspect(input.path))
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error))
      }
    }
    if (request.method === "call") {
      if (input.name === "dock_prepare") run.prepared = true
      try {
        if (planReadExports) return reply((await options.planReadExports?.(input)) ?? [])
        return reply(
          (await options.call?.(input, (progress) => send({ id: request.id, progress }))) ?? { content: [{ type: "text", text: JSON.stringify({ called: input.name }) }] },
        )
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error))
      }
    }
    return fail("LOGINOM_HOST_REQUEST_FAILED")
  }

  const port = {
    postMessage: (value: unknown) => queueMicrotask(() => handle(value as Request & { id: string })),
    on: (event: "message", listener: (event: { data: unknown }) => void) => {
      if (event === "message") listeners.push(listener)
    },
    start: () => {},
  }
  return {
    connect: async () => ({ port, close: async () => {} }),
    state,
    log,
    windowsChanged: () => send({ event: "windows.changed" }),
    // The requests of one kind, in order.
    requests: (method: string) => log.filter((request) => request.method === method).map((request) => request.input),
  }
}

// A catalog tool as the Host lists it: every Dock schema carries the Host's private context token.
export const dockTool = (name: string, description = `${name} tool`): Tool => ({
  name,
  description,
  inputSchema: {
    type: "object",
    properties: { host_context_token: { type: "string" }, path: { type: "string" } },
    required: ["host_context_token", "path"],
  },
})

const dashboardMethods = ["dashboardRead", "dashboardPublish", "dashboardVersions", "dashboardDelete"]

/** The name of a publication the scripted Host writes. */
export const publicationName = "20261115T120000Z.json"

/**
 * A dashboard's publications in Loginom for `scriptedHost({ dashboard })`, as 0.4's `publicationHost` scripted them
 * (`v0.4.0:packages/opencode/test/tool/dashboard.test.ts`): `dashboardRead` reports `latest`, if any; a write fails with
 * `error`, reports `latest` as a newer version when `changed`, and otherwise is written as `publicationName` with the
 * content's hash. The options are read at each request, so a case may change them meanwhile.
 */
export const publications =
  (options: { latest?: { name: string; sourceHash: string }; changed?: boolean; error?: string } = {}) =>
  (method: string, input: Record<string, unknown>) => {
    if (method === "dashboardRead") return options.latest ? { version: options.latest, content: "{}" } : null
    if (method !== "dashboardPublish") throw new Error("LOGINOM_HOST_REQUEST_FAILED")
    if (options.error) throw new Error(options.error)
    if (options.changed) return { status: "changed", latest: options.latest ?? null }
    const sourceHash = createHash("sha256").update(String(input.content)).digest("hex")
    return { status: "written", version: { name: publicationName, sourceHash } }
  }

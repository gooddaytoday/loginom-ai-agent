import { execFile } from "node:child_process"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join, win32 } from "node:path"
import type { DiscoverOptions, Endpoint, Info } from "./service.js"
import { defaultEnsureTiming } from "./service-timing.js"
import { matchesVersion } from "./service-version.js"

// Shared by the Effect and Promise clients. Keep this module free of Effect so the
// Promise client never loads the Effect runtime.

export type LocalService = {
  readonly info: Info
  readonly endpoint: Endpoint
  readonly version?: string
  readonly state: "ready" | "waiting" | "failed"
  readonly compatible: boolean
}

/**
 * What `ensure()` does with a registered service that answered: return it, keep polling while
 * it starts, replace it because its version does not meet the requirement, or fail.
 */
export function decide(service: LocalService, options: DiscoverOptions) {
  if (!matchesVersion(service.version, options))
    return { _tag: "replace", pty: service.state === "ready" ? "handoff" : "clear" } as const
  if (!service.compatible)
    return fail(
      "Background service uses an incompatible health protocol. Update this client or explicitly restart the service.",
    )
  if (service.state === "ready") return { _tag: "reuse" } as const
  if (service.state === "failed") return fail("Background service failed to start")
  return { _tag: "wait" } as const
}

function fail(message: string) {
  return { _tag: "fail" as const, error: new Error(message) }
}

/** The default registration file. */
export function fallback() {
  return join(process.env["XDG_STATE_HOME"] ?? join(homedir(), ".local", "state"), "loginom-ai-agent", "service.json")
}

/** Whether two registrations describe the same service instance. */
export function same(left: Info, right: Info) {
  return (
    left.id === right.id &&
    left.version === right.version &&
    left.url === right.url &&
    left.pid === right.pid &&
    left.processStart === right.processStart
  )
}

export async function isServiceProcessAlive(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM"
  }
  if (process.platform !== "linux") return true
  try {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8")
    const state = stat[stat.lastIndexOf(")") + 2]
    return state !== "Z" && state !== "X"
  } catch {
    return true
  }
}

/** OS creation identity distinguishes a reused PID from the instance in the registration. */
export async function serviceProcessStart(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined

  if (process.platform === "linux") {
    const [boot, stat] = await Promise.all([
      readFile("/proc/sys/kernel/random/boot_id", "utf8"),
      readFile(`/proc/${pid}/stat`, "utf8"),
    ]).catch(() => [])
    if (!boot || !stat) return undefined

    // Field 22, counting after the parenthesized process name, which can contain spaces and parentheses.
    const ticks = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]
    return ticks && /^\d+$/.test(ticks) ? `linux:${boot.trim()}:${ticks}` : undefined
  }

  if (process.platform === "darwin") {
    const date = await processOutput("/bin/ps", ["-p", String(pid), "-o", "lstart="], {
      ...process.env,
      LC_ALL: "C",
      TZ: "UTC",
    })
    return date ? `darwin:${date}` : undefined
  }

  if (process.platform === "win32") {
    const root = process.env.SystemRoot ?? process.env.SYSTEMROOT
    if (!root || !win32.isAbsolute(root)) return undefined

    const ticks = await processOutput(win32.join(root, "System32/WindowsPowerShell/v1.0/powershell.exe"), [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `[Console]::Write([Diagnostics.Process]::GetProcessById(${pid}).StartTime.ToFileTimeUtc())`,
    ])
    return ticks && /^\d+$/.test(ticks) ? `win32:${ticks}` : undefined
  }
}

function processOutput(file: string, args: string[], env?: NodeJS.ProcessEnv) {
  return new Promise<string | undefined>((resolve) => {
    execFile(file, args, { env, windowsHide: true, timeout: 3_000, maxBuffer: 1024 }, (error, stdout) =>
      resolve(error ? undefined : stdout.trim() || undefined),
    )
  })
}

export async function isRegisteredServiceAlive(info: Info) {
  if (!(await isServiceProcessAlive(info.pid))) return false
  if (info.processStart === undefined) return true

  const current = await serviceProcessStart(info.pid)
  return current === undefined ? isServiceProcessAlive(info.pid) : current === info.processStart
}

/** Ask a registered owner for its health and classify the answer. */
export async function probeResult(info: Info, timeout = defaultEnsureTiming.requestTimeout) {
  const endpoint = endpointOf(info)
  const signal = AbortSignal.timeout(timeout)
  const result = await fetch(new URL("/api/info", info.url), { headers: headers(endpoint), redirect: "error", signal })
    .then(async (response) => ({
      response,
      body: response.status === 404 ? undefined : ((await response.json()) as unknown),
    }))
    .catch(() => undefined)
  if (result === undefined) return { service: undefined, timedOut: signal.aborted }
  const response = result.response
  // A missing health endpoint identifies protocol incompatibility, not an older
  // version. Only an unmet version requirement lets ensure replace this owner.
  if (response.status === 404)
    return {
      service: {
        info,
        endpoint,
        version: info.version,
        state: "ready",
        compatible: false,
      } satisfies LocalService,
      timedOut: false,
    }
  const serverInfo = decodeInfo(result.body)
  if (serverInfo === undefined) return { service: undefined, timedOut: false }
  if (serverInfo.pid !== info.pid) return { service: undefined, timedOut: false }
  if (info.version !== undefined && serverInfo.version !== info.version) return { service: undefined, timedOut: false }
  return {
    service: {
      info,
      endpoint,
      version: serverInfo.version,
      state: response.ok ? "ready" : response.status === 500 ? "failed" : "waiting",
      compatible: true,
    } satisfies LocalService,
    timedOut: false,
  }
}

/**
 * Ask a registered owner to close its plugins and exit (Loginom AI Agent, B2.3b). True only when it accepted; awaiting the
 * exit is the caller's part. An older service without the request answers 404, a hung one not at all.
 */
export async function requestStop(info: Info, timeout = defaultEnsureTiming.requestTimeout) {
  return fetch(new URL("/api/experimental/service/stop", info.url), {
    method: "POST",
    headers: headers(endpointOf(info)),
    signal: AbortSignal.timeout(timeout),
  }).then(
    (response) => response.ok,
    () => false,
  )
}

function endpointOf(info: Info) {
  return {
    url: info.url,
    auth: info.password === undefined ? undefined : { type: "basic", username: username(), password: info.password },
  } satisfies Endpoint
}

/**
 * The server's Basic user (Loginom AI Agent, B2.7a11): a copy of `ServerUsername.current()` from packages/schema, since
 * the Promise service entry bundles no module of `schema` (test/import-boundaries.test.ts).
 */
export function username() {
  return process.env.LOGINOM_AI_AGENT_SERVER_USERNAME || "loginom-ai-agent"
}

/** Create HTTP authentication headers for a service endpoint. */
export function headers(endpoint: Endpoint) {
  if (endpoint.auth === undefined) return undefined
  return {
    authorization: "Basic " + Buffer.from(endpoint.auth.username + ":" + endpoint.auth.password).toString("base64"),
  }
}

function decodeInfo(input: unknown) {
  if (typeof input !== "object" || input === null) return
  if (!("version" in input) || typeof input.version !== "string") return
  if (!("pid" in input) || typeof input.pid !== "number" || !Number.isInteger(input.pid) || input.pid < 0) return
  return { version: input.version, pid: input.pid }
}

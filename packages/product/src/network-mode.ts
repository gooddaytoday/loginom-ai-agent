export * as NetworkMode from "./network-mode"

import fs from "node:fs/promises"
import path from "node:path"
import { Effect, Option, Schema, Semaphore } from "effect"
import { parse, type ParseError } from "jsonc-parser"
import { MachinePolicy } from "./policy"
import { Info, LegacyInfo } from "./service-config"

export type Mode = typeof MachinePolicy.Network.Type

export interface Snapshot {
  readonly mode: Mode
  readonly policy: MachinePolicy.Result
}

export function isLoopback(url: URL) {
  return url.hostname === "localhost" || url.hostname === "[::1]" || url.hostname.startsWith("127.") &&
    /^127(?:\.\d{1,3}){3}$/.test(url.hostname)
}

export function destinations(policy: MachinePolicy.Result) {
  return policy.kind === "valid" ? (policy.fields.allowedDestinations ?? []).map((value) => new URL(value).origin) : []
}

export function allows({ mode, policy }: Snapshot, url: URL) {
  if (mode === "online") return true
  const origin = url.origin.replace(/^ws(s?):/, "http$1:")
  return isLoopback(url) || (mode === "intranet" && destinations(policy).includes(origin))
}

// The settings use a separate profile file so they cannot overwrite concurrent edits to permissions and providers.
// Existing global JSON(C) network values still apply until a user chooses a mode in Settings.
const preferenceFile = "network.json"

export async function read(config: string, policy?: MachinePolicy.Result): Promise<Mode> {
  const locked = managedMode(policy ?? (await MachinePolicy.read()))
  if (locked) return locked

  for (const name of [preferenceFile, "loginom-ai-agent.jsonc", "loginom-ai-agent.json"]) {
    const value = await fs.readFile(path.join(config, name), "utf8").then(decode, () => undefined)
    if (value !== undefined) return value
  }
  return "online"
}

const serviceConfig = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Union([Info, LegacyInfo])))

export function live(config: string, readPolicy = MachinePolicy.read) {
  const gate = Semaphore.makeUnsafe(1)
  let online = new AbortController()
  let outbound = new AbortController()
  let admission: string | undefined

  const refresh = async (signal: AbortSignal) => {
    const policy = await readPolicy(signal)
    const mode = await read(config, policy)
    if (mode !== "online") online.abort()
    else if (online.signal.aborted) online = new AbortController()
    const key = JSON.stringify([mode, mode === "intranet" ? [...new Set(destinations(policy))].sort() : []])
    if (admission !== undefined && key !== admission) {
      outbound.abort()
      outbound = new AbortController()
    }
    admission = key
    return { mode, policy, online: online.signal, outbound: outbound.signal }
  }

  return {
    snapshot: () => Effect.runPromise(gate.withPermit(Effect.promise(refresh))),
    save: (mode: Mode) =>
      Effect.runPromise(
        gate.withPermit(
          Effect.gen(function* () {
            const { policy } = yield* Effect.promise(refresh)
            if (managedMode(policy) !== undefined) return "managed" as const
            const result = yield* Effect.tryPromise(() =>
              save(config, mode, async () => managedMode(await readPolicy()) === undefined),
            ).pipe(
              Effect.map((saved) => saved ? "saved" as const : "managed" as const),
              Effect.orElseSucceed(() => "unavailable" as const),
            )
            const current = yield* Effect.promise(refresh)
            return managedMode(current.policy) === undefined ? result : "managed"
          }),
        ),
      ),
  }
}

export type Live = ReturnType<typeof live>

export function closed(signal: AbortSignal) {
  return Effect.callback<void>((resume) => {
    if (signal.aborted) return resume(Effect.void)
    const abort = () => resume(Effect.void)
    signal.addEventListener("abort", abort, { once: true })
    return Effect.sync(() => signal.removeEventListener("abort", abort))
  })
}

export async function readService(config: string, filename: string, policy: MachinePolicy.Result): Promise<Mode> {
  const locked = managedMode(policy)

  if (locked) return locked

  const saved = await fs.readFile(path.join(config, filename), "utf8").catch(() => undefined)
  const env = Option.getOrUndefined(serviceConfig(saved))?.env

  return read(env?.LOGINOM_AI_AGENT_CONFIG_DIR ?? config, policy)
}

export function managedMode(policy: MachinePolicy.Result) {
  if (policy.kind === "invalid") return "device"
  if (policy.kind === "valid") return policy.fields.network
}

export async function save(config: string, network: Mode, canWrite?: () => Promise<boolean>) {
  await fs.mkdir(config, { recursive: true })
  const temporary = await fs.mkdtemp(path.join(config, ".network-"))
  try {
    const source = path.join(temporary, preferenceFile)
    await fs.writeFile(source, JSON.stringify({ network }) + "\n", { mode: 0o600 })
    if (canWrite && !(await canWrite())) return false
    await fs.rename(source, path.join(config, preferenceFile))
    return true
  } finally {
    await fs.rm(temporary, { recursive: true, force: true })
  }
}

function decode(text: string): Mode | undefined {
  const errors: ParseError[] = []
  const input: unknown = parse(text, errors, { allowTrailingComma: true })
  if (errors.length || typeof input !== "object" || input === null || Array.isArray(input)) return "device"
  if (!("network" in input)) return undefined
  return input.network === "online" || input.network === "intranet" ? input.network : "device"
}

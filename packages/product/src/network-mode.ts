export * as NetworkMode from "./network-mode"

import fs from "node:fs/promises"
import path from "node:path"
import { Option, Schema } from "effect"
import { parse, type ParseError } from "jsonc-parser"
import { MachinePolicy } from "./policy"
import { Info, LegacyInfo } from "./service-config"

export type Mode = typeof MachinePolicy.Network.Type

export interface Snapshot {
  readonly mode: Mode
  readonly policy: MachinePolicy.Result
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

export async function save(config: string, network: Mode) {
  await fs.mkdir(config, { recursive: true })
  const temporary = await fs.mkdtemp(path.join(config, ".network-"))
  try {
    const source = path.join(temporary, preferenceFile)
    await fs.writeFile(source, JSON.stringify({ network }) + "\n", { mode: 0o600 })
    await fs.rename(source, path.join(config, preferenceFile))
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

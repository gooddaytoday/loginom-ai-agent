import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
import { parseUpdateAdminPolicy, resolveUpdateNetwork, UpdateAdminPolicyError } from "@loginom-ai-agent/product/update-policy"
import { readFile } from "node:fs/promises"
import { win32 } from "node:path"
import type { DiagnosticsStatus } from "./diagnostics-rpc"

export function policyPath(platform = process.platform, env = process.env) {
  if (platform === "win32") return win32.join(env.ProgramData || "C:\\ProgramData", "Loginom AI Agent", "policy.json")
  if (platform === "darwin") return "/Library/Application Support/Loginom AI Agent/policy.json"
  return "/etc/loginom-ai-agent/policy.json"
}

export async function readAdminPolicy(file: string, signal?: AbortSignal) {
  try {
    return parseUpdateAdminPolicy(JSON.parse(await readFile(file, { encoding: "utf8", signal })))
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
    throw error
  }
}

export async function effectiveNetwork(config: string, file = policyPath()) {
  const [profile, policy] = await Promise.all([
    NetworkMode.read(config),
    readAdminPolicy(file).then((policy) => policy ?? {}, () => undefined),
  ])
  return resolveUpdateNetwork(profile, policy)
}

export async function policyStatus(file: string): Promise<DiagnosticsStatus["policy"]> {
  try {
    return { state: await readAdminPolicy(file) ? "present" : "absent" }
  } catch (error) {
    if (error instanceof UpdateAdminPolicyError) return { state: "invalid", issue: error.field }
    return { state: "invalid", issue: error instanceof SyntaxError ? "syntax" : "unreadable" }
  }
}

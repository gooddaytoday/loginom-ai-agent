import { existsSync } from "node:fs"
import { basename } from "node:path"

export function backgroundCliExecutableName(platform = process.platform) {
  return platform === "win32" ? "loginom-ai-agent-cli.exe" : "loginom-ai-agent-cli"
}

export function supportsBackgroundServiceHelp(output: string) {
  return /\bservice\b/i.test(output) && /\bstatus\b/i.test(output) && /\bstart\b/i.test(output)
}

export async function assertBackgroundCliAvailable(input: {
  bundled: string
  packaged: boolean
  exists?: (path: string) => boolean
  probeHelp: (binary: string) => Promise<string>
}) {
  const name = basename(input.bundled)
  const buildKind = input.packaged ? "packaged" : "unpackaged"
  if (!(input.exists ?? existsSync)(input.bundled)) {
    throw new Error(
      `Experimental LOGINOM_AI_AGENT_SIDECAR_V2=1 is unavailable in this ${buildKind} build because ${name} is missing. Desktop and CLI use independent backend v1 processes and profiles; unset LOGINOM_AI_AGENT_SIDECAR_V2 to use backend v1.`,
    )
  }
  const help = await input.probeHelp(input.bundled).catch(() => undefined)
  if (help === undefined || !supportsBackgroundServiceHelp(help)) {
    throw new Error(
      `Experimental LOGINOM_AI_AGENT_SIDECAR_V2=1 is unavailable because ${name} does not provide the required service commands (service status, service start, service get password). Desktop and CLI use independent backend v1 processes and profiles; unset LOGINOM_AI_AGENT_SIDECAR_V2 to use backend v1.`,
    )
  }
}

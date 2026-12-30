// Loginom AI Agent (C5.2 LOG-01, C5.10 SEC-01): the archive of Desktop's "export debug logs". The secrets of the
// service's profile prime its redaction. On Linux the service's Host erases the secrets of older generations, so the
// archive omits every source begun before they were erased (`secretsRetiredAt`): no secret it no longer knows leaves.
export * as DebugArchive from "./debug-archive"

import path from "node:path"
import { cliCredentials } from "@loginom-ai-agent/loginom-host/connection/cli-credentials"
import { buildDiagnosticsArchive, profileSecrets } from "@loginom-ai-agent/loginom-host/diagnostics-export"

/**
 * `data` is the service's data directory, with the Host's `loginom` profile; `resources` the application's Loginom
 * resources, which the codec needs to open the service's records.
 */
export async function build(input: {
  data: string
  resources?: string
  dockHome: string
  extra: string[]
  logs: NonNullable<Parameters<typeof buildDiagnosticsArchive>[0]["logs"]>
  attachDumps: boolean
  manifest: NonNullable<Parameters<typeof buildDiagnosticsArchive>[0]["manifest"]>
}) {
  const loginom = path.join(input.data, "loginom")

  const known = await profileSecrets({
    loginom,
    data: input.data,
    codec: cliCredentials(process.platform, input.resources ? { root: loginom, resources: input.resources } : undefined),
    dockHome: input.dockHome,
    extra: input.extra,
  })

  return buildDiagnosticsArchive({
    runtime: path.join(loginom, "runtime"),
    writeOutcomes: path.join(loginom, "write-outcomes"),
    logs: [
      ...input.logs,
      {
        dir: path.join(loginom, "validation"),
        prefix: "validation",
        startup: true,
        match: /^validation\/(?:startup-\d+\/)?startup-(?:phases|failures)(?:\.old)?\.jsonl$/,
      },
    ],
    attachDumps: input.attachDumps,
    knownSecrets: known.secrets,
    secretsRetiredAt: known.retiredAt,
    users: known.users,
    manifest: { ...input.manifest, knownSecrets: known.status },
  })
}

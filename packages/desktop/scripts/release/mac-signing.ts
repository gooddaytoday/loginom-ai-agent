import { execFile } from "node:child_process"
import { basename, dirname, join } from "node:path"
import { promisify } from "node:util"
import { buildBlockMap } from "app-builder-lib/out/targets/blockmap/blockmap"

export const macSigningSkipped = "signing: none (как 0.4.5)"
const developerIdPrefix = "Developer ID Application: "
const secretNames = [
  "CSC_LINK",
  "CSC_KEY_PASSWORD",
  "LOGINOM_MAC_SIGNING_IDENTITY",
  "APPLE_TEAM_ID",
  "APPLE_ID",
  "APPLE_APP_SPECIFIC_PASSWORD",
]
const run = promisify(execFile)

export function macSigning(env = process.env) {
  if (!secretNames.some((name) => env[name]))
    return { status: "none", identity: "-", notarized: false, note: macSigningSkipped } as const
  const missing = secretNames.filter((name) => !env[name]?.trim())
  if (missing.length) throw Error(`Incomplete macOS signing configuration (${missing.join(", ")})`)
  const { LOGINOM_MAC_SIGNING_IDENTITY: identity, APPLE_TEAM_ID: teamId } = env
  if (!identity || !teamId || !isDeveloperId(identity, teamId)) throw Error("RELEASE_MAC_SIGNING_CONFIGURATION_INVALID")
  return { status: "developer-id", identity, teamId, notarized: true } as const
}

export function macBuilderEnv(env = process.env) {
  const builderEnv = { ...env }
  // GitHub sets missing secrets to empty strings. electron-builder treats an empty CSC_LINK as a path.
  for (const name of secretNames) {
    if (builderEnv[name] === "") delete builderEnv[name]
  }
  return builderEnv
}

export function isDeveloperId(identity: string, teamId: string) {
  return (
    /^[A-Z0-9]{10}$/.test(teamId) &&
    /^Developer ID Application: [^"\x00-\x1f\\]+ \([A-Z0-9]{10}\)$/.test(identity) &&
    identity.endsWith(`(${teamId})`)
  )
}

export function builderIdentity(identity: string) {
  // electron-builder selects the certificate type itself.
  return identity.slice(developerIdPrefix.length)
}

export async function finalizeMacDmg(
  { dmg, zip, version }: { dmg: string; zip: string; version: string },
  signing: ReturnType<typeof macSigning>,
) {
  if (signing.status === "none") return
  const { APPLE_ID: appleId, APPLE_APP_SPECIFIC_PASSWORD: password } = process.env
  if (!appleId || !password) throw Error("RELEASE_MAC_NOTARY_CREDENTIALS_MISSING")
  // execFile does not log the command. Do not propagate errors containing credential arguments.
  const { stdout } = await run("xcrun", [
    "notarytool",
    "submit",
    dmg,
    "--wait",
    "--output-format",
    "json",
    "--apple-id",
    appleId,
    "--password",
    password,
    "--team-id",
    signing.teamId,
  ]).catch(() => {
    throw Error("RELEASE_MAC_DMG_NOTARY_SUBMISSION_FAILED")
  })
  const result: unknown = JSON.parse(stdout)
  if (!result || typeof result !== "object" || !("status" in result) || result.status !== "Accepted")
    throw Error("RELEASE_MAC_DMG_NOTARIZATION_REJECTED")
  await run("xcrun", ["stapler", "staple", dmg])

  // Stapling changes the DMG bytes, so generate its update metadata after the ticket is attached.
  const [primary, diskImage] = await Promise.all(
    [zip, dmg].map(async (file) => ({
      url: basename(file),
      ...(await buildBlockMap(file, "gzip", file + ".blockmap")),
    })),
  )
  await Bun.write(
    join(dirname(dmg), "latest-mac.yml"),
    Bun.YAML.stringify({
      version,
      files: [primary, diskImage],
      path: primary.url,
      sha512: primary.sha512,
      releaseDate: new Date().toISOString(),
    }),
  )
}

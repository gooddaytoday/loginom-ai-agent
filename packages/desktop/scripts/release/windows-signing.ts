import { execFile } from "node:child_process"
import { basename } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { Product } from "@loginom-ai-agent/product"

const exec = promisify(execFile)
const none = { status: "none", identity: null, notarized: false, note: "signing: none (как 0.4.5)" } as const
const azure = [
  "AZURE_TRUSTED_SIGNING_ENDPOINT",
  "AZURE_TRUSTED_SIGNING_ACCOUNT_NAME",
  "AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE",
  "AZURE_CLIENT_ID",
  "AZURE_TENANT_ID",
  "AZURE_CLIENT_SECRET",
]

export function windowsSigning() {
  const values = azure.map((key) => process.env[key]?.trim())
  if (!values.some(Boolean)) return none
  const publisher = process.env.LOGINOM_WINDOWS_PUBLISHER?.trim()
  if (!values.every(Boolean) || !publisher) throw Error("Incomplete Windows Artifact Signing configuration")
  return { status: "authenticode", identity: publisher, notarized: false } as const
}

export function windowsSigner(executable: string) {
  return async ({ path }: { path: string }) => {
    const name = basename(path)
    // Keep the upstream binaries and the hashes in resources/loginom intact.
    if (
      name !== `${executable}.exe` &&
      name !== `${Product.cliExecutable}.exe` &&
      name !== `${Product.slug}-win-x64.exe` &&
      name !== `${Product.slug}-win-x64.__uninstaller.exe`
    )
      return
    const script = fileURLToPath(new URL("sign-windows.ps1", import.meta.url))
    await exec("pwsh", ["-NoProfile", "-NonInteractive", "-File", script, "-Path", path]).catch(() => {
      throw Error(`Windows Artifact Signing failed for ${name}`)
    })
  }
}

if (import.meta.main) {
  const policy = windowsSigning()
  const [output, candidate] = process.argv.slice(2)
  if (output === "--verify") {
    if (!candidate) throw Error("Required: --verify <windows-signing.json>")
    const actual: unknown = await Bun.file(candidate).json()
    if (
      !actual ||
      typeof actual !== "object" ||
      !("status" in actual) ||
      !("identity" in actual) ||
      actual.status !== policy.status ||
      actual.identity !== policy.identity
    )
      throw Error("RELEASE_WINDOWS_SIGNING_MISMATCH")
  } else {
    await Bun.write(output, JSON.stringify(policy, null, 2) + "\n")
  }
  console.log(policy.status === "none" ? policy.note : "signing: authenticode")
}

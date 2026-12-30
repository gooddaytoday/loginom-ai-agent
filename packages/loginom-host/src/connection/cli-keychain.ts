import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { realpath } from "node:fs/promises"
import { isAbsolute, join } from "node:path"

export async function cliKeychain(root: string, resources: string, create: boolean, accountOverride?: string) {
  if (process.platform !== "darwin" || !isAbsolute(root) || !isAbsolute(resources))
    throw Error("LOGINOM_CREDENTIAL_PROTECTION_UNAVAILABLE")
  if (accountOverride !== undefined && !/^[0-9a-f]{64}$/.test(accountOverride))
    throw Error("LOGINOM_CREDENTIAL_FORMAT_INVALID")
  const canonical = await realpath(root).catch(() => {
    throw Error("LOGINOM_CREDENTIAL_PROTECTION_UNAVAILABLE")
  })
  const profile = createHash("sha256").update(canonical).digest("hex")
  const account = accountOverride ?? profile
  const key = await new Promise<Buffer>((resolve, reject) => {
    const child = execFile(
      join(resources, "bin/loginom-keychain"),
      [],
      {
        env: {},
        timeout: 15000,
        maxBuffer: 1024,
        encoding: "utf8",
      },
      (error, stdout) => {
        if (!create && error && "code" in error && error.code === 2) {
          reject(Error("LOGINOM_CREDENTIAL_KEY_MISSING"))
          return
        }
        if (create && error && "code" in error && error.code === 3) {
          reject(Error("LOGINOM_CREDENTIAL_KEY_INACCESSIBLE"))
          return
        }
        if (error || !/^[A-Za-z0-9+/]{43}=$/.test(stdout)) {
          reject(Error("LOGINOM_CREDENTIAL_PROTECTION_UNAVAILABLE"))
          return
        }
        const bytes = Buffer.from(stdout, "base64")
        if (bytes.length !== 32 || bytes.toString("base64") !== stdout) {
          reject(Error("LOGINOM_CREDENTIAL_PROTECTION_UNAVAILABLE"))
          return
        }
        resolve(bytes)
      },
    )
    child.stdin?.on("error", () => reject(Error("LOGINOM_CREDENTIAL_PROTECTION_UNAVAILABLE")))
    child.stdin?.end(`${create ? "create" : "read"} ${account}`)
  })
  return { profile, account, key }
}

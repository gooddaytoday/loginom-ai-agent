import { createHash, randomBytes } from "node:crypto"
import type { CredentialCodec, ProtectedSecrets, Secrets } from "./credentials"
import { Option, Schema } from "effect"

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ apiKey: Schema.String, password: Schema.String })),
)

export function cliCredentials(
  platform: NodeJS.Platform,
  paths?: { root: string; resources: string; desktop?: boolean },
): CredentialCodec {
  if (!["linux", "win32", "darwin"].includes(platform)) throw new Error("LOGINOM_CREDENTIAL_PLATFORM_UNSUPPORTED")
  return {
    retireDesktopSecrets: platform === "linux" && paths?.desktop === true,
    async encode(value: Secrets): Promise<ProtectedSecrets> {
      if (platform === "darwin" && paths) {
        const { cliKeychain } = await import("./cli-keychain")
        const { sealKeychain } = await import("./keychain-envelope")
        const identity = await cliKeychain(paths.root, paths.resources, true).catch(async (error: unknown) => {
          if (!(error instanceof Error) || error.message !== "LOGINOM_CREDENTIAL_KEY_INACCESSIBLE") throw error
          // When another signing identity owns the default Keychain slot in an unlocked Keychain,
          // allocate a fresh slot owned by this build instead of forcing manual Keychain cleanup.
          const rotated = createHash("sha256").update(randomBytes(32)).digest("hex")
          return cliKeychain(paths.root, paths.resources, true, rotated).catch(() => {
            throw Error("LOGINOM_CREDENTIAL_PROTECTION_UNAVAILABLE")
          })
        })
        try {
          return sealKeychain(value, identity.key, identity.profile, "keychain", identity.account)
        } finally {
          identity.key.fill(0)
        }
      }
      if (platform === "win32") {
        const { cliDpapi } = await import("./cli-dpapi")
        return {
          format: "loginom-cli-secrets-v1",
          protection: "dpapi",
          payload: (
            await cliDpapi(
              "Protect",
              Buffer.from(JSON.stringify({ apiKey: value.apiKey, password: value.password }), "utf8"),
            )
          ).toString("base64"),
        }
      }
      if (platform !== "linux") throw new Error("LOGINOM_CREDENTIAL_PROTECTION_UNAVAILABLE")
      if (paths?.desktop) {
        const { linuxSecretService } = await import("./linux-secret-service")
        const { sealKeychain } = await import("./keychain-envelope")
        const identity = await linuxSecretService(paths.root, true)
        try {
          return sealKeychain(value, identity.key, identity.profile, "secret-service")
        } finally {
          identity.key.fill(0)
        }
      }
      return {
        format: "loginom-cli-secrets-v1",
        protection: "plaintext",
        payload: JSON.stringify({ apiKey: value.apiKey, password: value.password }),
      }
    },
    async decode(value: ProtectedSecrets): Promise<Secrets> {
      if (platform === "darwin" && paths) {
        if (
          !("format" in value) ||
          value.format !== "loginom-cli-secrets-v1" ||
          value.protection !== "keychain" ||
          value.payload.length > 2 * 1024 * 1024
        )
          throw Error("LOGINOM_CREDENTIAL_FORMAT_INVALID")
        const { cliKeychain } = await import("./cli-keychain")
        const { keychainAccount, openKeychain } = await import("./keychain-envelope")
        const account = keychainAccount(value)
        const identity = await cliKeychain(paths.root, paths.resources, false, account)
        try {
          return openKeychain(value, identity.key, identity.profile)
        } finally {
          identity.key.fill(0)
        }
      }
      if (platform === "win32") {
        if (
          !("format" in value) ||
          value.format !== "loginom-cli-secrets-v1" ||
          value.protection !== "dpapi" ||
          !value.payload ||
          value.payload.length > 2 * 1024 * 1024 ||
          Buffer.from(value.payload, "base64").toString("base64") !== value.payload
        )
          throw new Error("LOGINOM_CREDENTIAL_FORMAT_INVALID")
        const { cliDpapi } = await import("./cli-dpapi")
        const decoded = decode((await cliDpapi("Unprotect", Buffer.from(value.payload, "base64"))).toString("utf8"))
        if (Option.isNone(decoded)) throw new Error("LOGINOM_CREDENTIAL_FORMAT_INVALID")
        return decoded.value
      }
      if (platform !== "linux") throw new Error("LOGINOM_CREDENTIAL_PROTECTION_UNAVAILABLE")
      if (paths && "format" in value && value.protection === "secret-service") {
        const { linuxSecretService } = await import("./linux-secret-service")
        const { openKeychain } = await import("./keychain-envelope")
        const identity = await linuxSecretService(paths.root, false)
        try {
          return openKeychain(value, identity.key, identity.profile, "secret-service")
        } finally {
          identity.key.fill(0)
        }
      }
      if (!("format" in value) || value.format !== "loginom-cli-secrets-v1" || value.protection !== "plaintext")
        throw new Error("LOGINOM_CREDENTIAL_FORMAT_INVALID")
      const decoded = decode(value.payload)
      if (Option.isNone(decoded)) throw new Error("LOGINOM_CREDENTIAL_FORMAT_INVALID")
      return decoded.value
    },
  }
}

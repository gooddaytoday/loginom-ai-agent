import { extractFile } from "@electron/asar"
import { Product, productName, productSlug } from "@loginom-ai-agent/product"
import { $ } from "bun"
import { dirname, join } from "node:path"
import { Schema } from "effect"

const Package = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
  productName: Schema.String,
  desktopName: Schema.String,
  updaterCacheDirName: Schema.optional(Schema.String),
})

export async function verifyDesktopMetadata(
  asar: string,
  input: {
    channel: keyof typeof Product.channels
    version: string
    platform: string
  },
) {
  const { channel, version, platform } = input
  const metadata = Schema.decodeUnknownSync(Package)(JSON.parse(extractFile(asar, "package.json").toString("utf8")))
  if (
    metadata.version !== version ||
    metadata.name !== Product.namespace + "/desktop" ||
    metadata.productName !== productName(channel) ||
    metadata.desktopName !== Product.channels[channel] + ".desktop" ||
    (platform === "win32" &&
      metadata.updaterCacheDirName !==
        (channel === "prod" ? "@loginom-ai-agentdesktop-updater" : productSlug(channel) + "-updater"))
  )
    throw Error("RELEASE_DESKTOP_IDENTITY_INVALID")
  const serviceVersion = await Bun.file(join(dirname(asar), Product.cliExecutable + ".version")).text()
  if (serviceVersion !== version) throw Error("RELEASE_SERVICE_VERSION_MISMATCH")
}

export async function readMacSigning(application: string) {
  const details = (await $`codesign -d -vv ${application}`.quiet()).stderr.toString()
  if (details.includes("Signature=adhoc")) return { status: "ad-hoc", identity: "-", notarized: false }
  const certificate = /^Authority=(Developer ID Application: .+)$/m.exec(details)?.[1]
  const team = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(details)?.[1]
  if (!certificate || !team) throw Error("RELEASE_MAC_SIGNATURE_INVALID")
  const ticket = await $`xcrun stapler validate ${application}`.quiet().nothrow()
  return { status: "signed", identity: certificate, notarized: ticket.exitCode === 0 }
}

export async function readAuthenticode(file: string) {
  const command =
    "$s = Get-AuthenticodeSignature -LiteralPath $env:RELEASE_BINARY; if ($s.Status -eq 'NotSigned') { '' } elseif ($s.Status -eq 'Valid' -and $s.TimeStamperCertificate) { $s.SignerCertificate.Thumbprint } else { throw 'Invalid or untimestamped Authenticode signature' }"
  const details = await $`powershell -NoProfile -NonInteractive -Command ${command}`
    .env({ ...process.env, RELEASE_BINARY: file })
    .text()
  const identity = details.trim()
  return identity
    ? { status: "signed", identity, notarized: false }
    : { status: "unsigned", identity: null, notarized: false }
}

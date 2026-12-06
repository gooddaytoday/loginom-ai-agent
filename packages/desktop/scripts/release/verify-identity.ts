import { extractFile } from "@electron/asar"
import { Product, productName, productSlug } from "@loginom-ai-agent/product"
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

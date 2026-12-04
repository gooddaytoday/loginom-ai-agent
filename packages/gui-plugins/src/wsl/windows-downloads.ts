import { createHash } from "node:crypto"
import { createWriteStream } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Transform } from "node:stream"
import { pipeline } from "node:stream/promises"
import { Option, Schema } from "effect"
import type { WslOnlineDistro } from "./contract"

const catalogUrl = "https://raw.githubusercontent.com/microsoft/WSL/master/distributions/DistributionInfo.json"
const releaseUrl = "https://api.github.com/repos/microsoft/WSL/releases/latest"

const Digest = Schema.String.check(Schema.isPattern(/^(?:0x)?[a-f0-9]{64}$/i))
const Image = Schema.Struct({ Url: Schema.String, Sha256: Digest })
const Name = Schema.Struct({
  Name: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,80}$/i)),
  FriendlyName: Schema.String,
})
const Modern = Name.mapFields((fields) => ({
  ...fields,
  Amd64Url: Schema.optionalKey(Schema.Unknown),
  Arm64Url: Schema.optionalKey(Schema.Unknown),
}))
const Legacy = Name.mapFields((fields) => ({
  ...fields,
  Amd64PackageUrl: Schema.optionalKey(Schema.Unknown),
  Arm64PackageUrl: Schema.optionalKey(Schema.Unknown),
}))
const decodeModern = Schema.decodeUnknownOption(Modern)
const decodeImage = Schema.decodeUnknownOption(Image)
const decodeLegacy = Schema.decodeUnknownOption(Legacy)
const decodePackageUrl = Schema.decodeUnknownOption(Schema.NullOr(Schema.String))
const decodeCatalog = Schema.decodeUnknownSync(
  Schema.Struct({
    ModernDistributions: Schema.optionalKey(Schema.Record(Schema.String, Schema.Array(Schema.Unknown))),
    Distributions: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  }),
)
const decodeRelease = Schema.decodeUnknownSync(
  Schema.Struct({
    assets: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        browser_download_url: Schema.String,
        digest: Schema.optionalKey(Schema.NullOr(Schema.String)),
      }),
    ),
  }),
)

type Watch = { signal: AbortSignal; check: () => Promise<void> }
type Asset = { url: URL; file: string; sha256?: string }
type DistroAsset = Asset & { name: string; label: string; format: "wsl" | "appx" }

export type WslWindowsDownloads = ReturnType<typeof createWslWindowsDownloads>
export class WslImageUnsupportedError extends Error {}

export function createWslWindowsDownloads(
  request: (url: URL, signal: AbortSignal) => Promise<Response>,
  architecture = async (): Promise<string> => process.arch,
) {
  const archForDownload = async () => {
    const arch = await architecture()
    if (arch !== "x64" && arch !== "arm64") throw Error("WSL_WINDOWS_ARCH_UNSUPPORTED")
    return arch
  }

  const get = async (url: URL, watch: Watch) => {
    await watch.check()
    const response = await request(url, watch.signal)
    if (response.ok && response.body) return response.body

    await response.body?.cancel()
    throw Error("WSL_WINDOWS_DOWNLOAD_FAILED")
  }

  const catalog = async (watch: Watch, supportsWslImage: boolean) => {
    const arch = await archForDownload()
    const metadata = decodeCatalog(await readJson(await get(new URL(catalogUrl), watch)))
    const entries = new Map<string, DistroAsset>()
    for (const entry of Object.values(metadata.ModernDistributions ?? {}).flat()) {
      const distro = Option.getOrUndefined(decodeModern(entry))
      if (!distro) continue

      const image = Option.getOrUndefined(decodeImage(arch === "x64" ? distro.Amd64Url : distro.Arm64Url))
      const url = httpsUrl(image?.Url)
      if (url && image)
        entries.set(distro.Name, {
          url,
          file: "distro.wsl",
          format: "wsl",
          sha256: image.Sha256.replace(/^0x/i, ""),
          name: distro.Name,
          label: distro.FriendlyName,
        })
    }
    for (const entry of metadata.Distributions ?? []) {
      const distro = Option.getOrUndefined(decodeLegacy(entry))
      if (!distro) continue
      const current = entries.get(distro.Name)
      if (current && (supportsWslImage || current.format === "appx")) continue

      const packageUrl = decodePackageUrl(arch === "x64" ? distro.Amd64PackageUrl : distro.Arm64PackageUrl)
      const url = httpsUrl(Option.getOrUndefined(packageUrl) ?? undefined)
      const extension = url && /\.(appx|appxbundle|msix|msixbundle)$/i.exec(url.pathname)?.[1]?.toLowerCase()
      if (url && extension)
        entries.set(distro.Name, {
          url,
          file: "distro." + extension,
          format: "appx",
          name: distro.Name,
          label: distro.FriendlyName,
        })
    }
    await watch.check()

    return entries
  }

  const withLocalFile = async <A>(asset: Asset, watch: Watch, install: (path: string) => Promise<A>) => {
    const folder = await mkdtemp(join(tmpdir(), "loginom-wsl-windows-"))
    const file = join(folder, asset.file)
    const hash = createHash("sha256")

    try {
      await pipeline(
        await get(asset.url, watch),
        new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            hash.update(chunk)
            callback(null, chunk)
          },
        }),
        createWriteStream(file, { flags: "wx", mode: 0o600 }),
        { signal: watch.signal },
      )
      if (asset.sha256 && hash.digest("hex") !== asset.sha256.toLowerCase())
        throw Error("WSL_WINDOWS_CHECKSUM_MISMATCH")

      await watch.check()

      return await install(file)
    } finally {
      await rm(folder, { force: true, recursive: true, maxRetries: 3 })
    }
  }

  return {
    async list(watch: Watch, supportsWslImage: boolean) {
      return Array.from((await catalog(watch, supportsWslImage)).values(), ({ name, label, format }): WslOnlineDistro => ({
        name,
        label,
        install: format === "wsl" && !supportsWslImage ? "wsl-update" : format,
      }))
    },
    async installRuntime<A>(watch: Watch, install: (packageFile: { path: string; sha256: string }) => Promise<A>) {
      const arch = await archForDownload()
      const release = decodeRelease(await readJson(await get(new URL(releaseUrl), watch)))
      const asset = release.assets.find(({ name }) => name.endsWith("." + arch + ".msi"))
      const url = httpsUrl(asset?.browser_download_url)
      const sha256 = asset?.digest?.match(/^sha256:([a-f0-9]{64})$/i)?.[1]
      if (
        url?.origin !== "https://github.com" ||
        !url.pathname.toLowerCase().startsWith("/microsoft/wsl/releases/download/") ||
        !sha256
      )
        throw Error("WSL_WINDOWS_INSTALLER_UNAVAILABLE")

      return withLocalFile({ url, file: "wsl.msi", sha256 }, watch, (path) => install({ path, sha256 }))
    },
    async installDistro<A>(name: string, watch: Watch, supportsWslImage: boolean, install: (path: string) => Promise<A>) {
      const asset = (await catalog(watch, supportsWslImage)).get(name)
      if (!asset) throw Error("WSL_WINDOWS_DISTRO_UNAVAILABLE")
      if (asset.format === "wsl" && !supportsWslImage) throw new WslImageUnsupportedError()

      return withLocalFile(asset, watch, install)
    },
  }
}

function httpsUrl(value: string | undefined) {
  const url = value && URL.parse(value)

  return url && url.protocol === "https:" && !url.username && !url.password ? url : undefined
}

async function readJson(body: ReadableStream<Uint8Array>): Promise<unknown> {
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0

  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) return JSON.parse(Buffer.concat(chunks).toString("utf8"))
      bytes += chunk.value.length
      if (bytes > 1024 * 1024) throw Error("WSL_WINDOWS_METADATA_TOO_LARGE")
      chunks.push(chunk.value)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

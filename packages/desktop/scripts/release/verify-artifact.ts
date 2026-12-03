import { verifyMacArtifact } from "./verify-macos"
import { verifyLinuxPermissions } from "../linux-permissions"
import { parseArgs } from "node:util"
import { basename, join, resolve } from "node:path"
import { mkdtemp, rm, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { $ } from "bun"
import { decodeManifest, fileHash, verifyExecutable, verifyResourceTree, verifyWindowsApplication } from "./manifest"
import { verifyDesktopMetadata } from "./verify-identity"
import { Product, desktopScheme, productName, productSlug } from "@loginom-ai-agent/product"
import { verifyDesktopVersion } from "./verify-desktop-version"

const args = parseArgs({
  args: process.argv.slice(2),
  options: {
    manifest: { type: "string" },
    artifact: { type: "string" },
    unpacked: { type: "string" },
    uninstaller: { type: "string" },
    report: { type: "string" },
    "run-service-version": { type: "boolean" },
  },
  strict: true,
}).values
if (!args.manifest || !args.artifact || !args.report)
  throw Error(
    "Required: --manifest <json> --artifact <deb|AppImage|exe|dmg|zip> [--unpacked <directory> [--uninstaller <file>]] --report <json> [--run-service-version]",
  )
const manifest = decodeManifest(await Bun.file(args.manifest).json())
const runServiceVersion = args["run-service-version"]
if (runServiceVersion && (manifest.target.platform !== process.platform || manifest.target.arch !== process.arch))
  throw Error("RELEASE_SERVICE_PROBE_REQUIRES_NATIVE_TARGET")
if (
  manifest.product.name !== productName(manifest.channel) ||
  manifest.product.appId !== Product.channels[manifest.channel] ||
  manifest.product.executable !== productSlug(manifest.channel) ||
  manifest.product.uriScheme !== desktopScheme(manifest.channel, manifest.target.platform)
)
  throw Error("RELEASE_IDENTITY_INVALID")
const artifact = manifest.artifacts.find((item) => item.file === basename(args.artifact!))
if (!artifact || artifact.bytes !== Bun.file(args.artifact).size || (await fileHash(args.artifact)) !== artifact.sha256)
  throw Error("RELEASE_ARTIFACT_HASH_MISMATCH")

if (manifest.target.platform === "win32") {
  if (artifact.kind !== "nsis" || !args.unpacked) throw Error("RELEASE_WINDOWS_PAYLOAD_REQUIRED")
  const installer = await readFile(args.artifact)
  if (installer.length < 64 || installer.subarray(0, 2).toString() !== "MZ") throw Error("RELEASE_INSTALLER_INVALID")
  await verifyDesktopMetadata(join(args.unpacked, "resources/app.asar"), {
    ...manifest, platform: "win32",
  })
  const result = await verifyWindowsApplication(
    args.unpacked,
    manifest.product.executable,
    manifest.runtime.resourcesSha256,
  )
  const checkSignature = manifest.signing.status === "none" || manifest.signing.status === "authenticode"
  const publisher = manifest.signing.status === "authenticode" ? manifest.signing.identity : undefined
  if (checkSignature && process.platform !== "win32") throw Error("RELEASE_AUTHENTICODE_REQUIRES_WINDOWS")
  const signatures = checkSignature
    ? JSON.parse(
        await $`pwsh -NoProfile -NonInteractive -File ${join(import.meta.dir, "verify-windows-signatures.ps1")} ${[
          "-Installer",
          resolve(args.artifact),
          "-Application",
          resolve(args.unpacked, `${manifest.product.executable}.exe`),
          "-Cli",
          resolve(args.unpacked, "resources", `${Product.cliExecutable}.exe`),
          ...(args.uninstaller ? ["-Uninstaller", resolve(args.uninstaller)] : []),
          ...(publisher ? ["-Publisher", publisher] : []),
        ]}`.text(),
      )
    : undefined
  const versions = await verifyDesktopVersion(join(args.unpacked, "resources"), manifest.version, runServiceVersion)
  await Bun.write(
    args.report,
    JSON.stringify(
      {
        status: "PASS",
        artifact: artifact.file,
        sha256: artifact.sha256,
        ...result,
        ...versions,
        signatures,
        executableNotRun: true,
      },
      null,
      2,
    ) + "\n",
  )
  console.log(`PASS static ${artifact.file}: ${result.files} resources`)
  process.exit(0)
}

const directory = await mkdtemp(join(tmpdir(), "loginom-static-"))
try {
  if (artifact.kind === "dmg" || artifact.kind === "zip") {
    if (manifest.target.platform !== "darwin") throw Error("RELEASE_TARGET_INVALID")
    const result = await verifyMacArtifact({ manifest, artifact: args.artifact, kind: artifact.kind, directory, runServiceVersion })
    await Bun.write(
      args.report,
      JSON.stringify(
        { status: "PASS", artifact: artifact.file, sha256: artifact.sha256, ...result, executableNotRun: true },
        null,
        2,
      ) + "\n",
    )
    console.log(`PASS static ${artifact.file}: ${result.files} resources`)
  } else {
    if (manifest.target.platform !== "linux") throw Error("RELEASE_TARGET_INVALID")
    const root = join(directory, "extracted")
    if (artifact.kind === "deb") {
      const metadata = (
        await $`dpkg-deb --field ${resolve(args.artifact)} Package Version Architecture Depends`.text()
      ).trim()
      if (
        !metadata.includes(`Package: ${manifest.product.executable}\n`) ||
        // FPM represents a SemVer prerelease with Debian's lower-sorting tilde.
        !metadata.includes(`Version: ${manifest.version.replace("-", "~")}\n`) ||
        !metadata.includes("Architecture: amd64\n") ||
        !metadata.includes("libasound2") ||
        !metadata.includes("libgbm1")
      )
        throw Error("RELEASE_DEB_METADATA_INVALID")
      await $`dpkg-deb --extract ${resolve(args.artifact)} ${root}`.quiet()
    } else if (artifact.kind === "appimage") {
      const bytes = await readFile(args.artifact)
      const offsets = []
      for (let position = bytes.indexOf("hsqs"); position !== -1; position = bytes.indexOf("hsqs", position + 4)) {
        if (
          position + 96 <= bytes.length &&
          bytes.readUInt16LE(position + 28) === 4 &&
          bytes.readUInt16LE(position + 30) === 0 &&
          Number(bytes.readBigUInt64LE(position + 40)) <= bytes.length - position
        )
          offsets.push(position)
      }
      if (offsets.length !== 1) throw Error("RELEASE_SQUASHFS_INVALID")
      await $`unsquashfs -no-progress -d ${root} -offset ${offsets[0]} ${resolve(args.artifact)}`.quiet()
    } else throw Error("Only Linux installer artifacts can be statically extracted")
    const application = artifact.kind === "deb" ? join(root, "opt", manifest.product.executable) : root
    const executable = Bun.file(join(application, manifest.product.executable))
    verifyExecutable(Buffer.from(await executable.slice(0, 64).arrayBuffer()), "linux-x64")
    await verifyDesktopMetadata(join(application, "resources/app.asar"), { ...manifest, platform: "linux" })
    await verifyLinuxPermissions(application)
    await verifyLinuxPermissions(
      artifact.kind === "deb"
        ? join(root, "usr/share/applications", `${manifest.product.appId}.desktop`)
        : join(root, `${manifest.product.appId}.desktop`),
    )
    const result = await verifyResourceTree(
      join(application, "resources/loginom"),
      manifest.runtime.resourcesSha256,
      "linux-x64",
    )
    const versions = await verifyDesktopVersion(join(application, "resources"), manifest.version, runServiceVersion)
    const desktop = await readFile(
      artifact.kind === "deb"
        ? join(root, "usr/share/applications", `${manifest.product.appId}.desktop`)
        : join(root, `${manifest.product.appId}.desktop`),
      "utf8",
    )
    if (
      !desktop.includes(`Name=${manifest.product.name}`) ||
      !desktop.includes(`StartupWMClass=${manifest.product.appId}`)
    )
      throw Error("RELEASE_DESKTOP_IDENTITY_INVALID")
    if (
      artifact.kind === "deb" &&
      !desktop.includes(`Exec=/opt/${manifest.product.executable}/${manifest.product.executable} %U`)
    )
      throw Error("RELEASE_DESKTOP_EXEC_INVALID")
    await Bun.write(
      args.report,
      JSON.stringify(
        { status: "PASS", artifact: artifact.file, sha256: artifact.sha256, ...result, ...versions, executableNotRun: true },
        null,
        2,
      ) + "\n",
    )
    console.log(`PASS static ${artifact.file}: ${result.files} resources`)
  }
} finally {
  await rm(directory, { recursive: true, force: true })
}

import { $ } from "bun"
import { Product } from "@loginom-ai-agent/product"
import { dirname, join, resolve } from "node:path"
import { mkdir, readdir, readFile, stat } from "node:fs/promises"
import { verifyDesktopMetadata } from "./verify-identity"
import { decodeManifest, verifyContainedLinks, verifyResourceTree, relativePath } from "./manifest"
import { macSigning } from "./mac-signing"
import { verifyDesktopVersion } from "./verify-desktop-version"

export async function verifyMacArtifact(input: {
  manifest: ReturnType<typeof decodeManifest>
  artifact: string
  kind: "dmg" | "zip"
  directory: string
  runServiceVersion?: boolean
}) {
  const signing = input.manifest.signing
  if (process.env.GITHUB_REF_TYPE === "tag") {
    const expected = macSigning()
    if (
      expected.status === "developer-id" &&
      (signing.status !== "developer-id" || signing.identity !== expected.identity || signing.teamId !== expected.teamId)
    )
      throw Error("RELEASE_MAC_SIGNING_MISMATCH")
  }

  if (process.platform !== "darwin") throw Error("RELEASE_MAC_VERIFICATION_REQUIRES_MACOS")
  const root = join(input.directory, "extracted")
  await mkdir(root)
  if (input.kind === "dmg") {
    const dmg = resolve(input.artifact)
    if (signing.status === "developer-id") {
      await verifyDeveloperId(dmg, signing)
      await $`xcrun stapler validate ${dmg}`.quiet()
      await $`spctl --assess --type open --context context:primary-signature ${dmg}`.quiet()
    } else {
      const details = await $`codesign -d ${dmg}`.quiet().nothrow()
      if (details.exitCode === 0 || !details.stderr.toString().includes("code object is not signed at all"))
        throw Error("RELEASE_MAC_DMG_SIGNATURE_INVALID")
    }
    await $`hdiutil attach -readonly -nobrowse -noautoopen -mountpoint ${root} ${dmg}`.quiet()
  }
  try {
    if (input.kind === "zip") {
      const listing = await $`unzip -Z1 ${resolve(input.artifact)}`.text()
      for (const entry of listing.trim().split("\n")) relativePath(entry.replace(/\/$/, ""))
      await $`ditto -x -k ${resolve(input.artifact)} ${root}`.quiet()
    }
    const apps = (await readdir(root)).filter((file) => file.endsWith(".app"))
    if (apps.length !== 1) throw Error("RELEASE_MAC_APPLICATION_INVALID")
    const application = join(root, apps[0])
    await verifyContainedLinks(application)
    const plist = JSON.parse(await $`plutil -convert json -o - ${join(application, "Contents/Info.plist")}`.text())
    if (
      plist.CFBundleIdentifier !== input.manifest.product.appId ||
      plist.CFBundleShortVersionString !== input.manifest.version ||
      plist.LSMinimumSystemVersion !== "14.0" ||
      plist.CFBundleDisplayName !== input.manifest.product.name
    )
      throw Error("RELEASE_MAC_IDENTITY_INVALID")
    relativePath(plist.CFBundleExecutable)
    const executable = join(application, "Contents/MacOS", plist.CFBundleExecutable)
    await verifyDesktopMetadata(join(application, "Contents/Resources/app.asar"), {
      ...input.manifest, platform: "darwin",
    })
    const resource = await verifyResourceTree(
      join(application, "Contents/Resources/loginom"),
      input.manifest.runtime.resourcesSha256,
      "darwin-arm64",
    )
    for (const file of [
      executable,
      join(application, input.manifest.paths.node),
      join(application, input.manifest.paths.chromium),
    ]) {
      const bytes = await readFile(file)
      if (
        bytes.length < 32 ||
        bytes.readUInt32LE(0) !== 0xfeedfacf ||
        bytes.readUInt32LE(4) !== 0x0100000c ||
        !((await stat(file)).mode & 0o111)
      )
        throw Error("RELEASE_EXECUTABLE_INVALID")
      // The main executable's signature seals its owning bundle's resources.
      if (file !== join(application, input.manifest.paths.chromium))
        await $`codesign --verify --strict ${file === executable ? application : file}`.quiet()
      const commands = await $`otool -l ${file}`.text()
      const minimum =
        commands.match(/\bminos\s+(\d+(?:\.\d+)+)/)?.[1] ?? commands.match(/\bversion\s+(\d+(?:\.\d+)+)/)?.[1]
      if (
        !minimum ||
        Number(minimum.split(".")[0]) > 14 ||
        (Number(minimum.split(".")[0]) === 14 && Number(minimum.split(".")[1]) > 0)
      )
        throw Error("RELEASE_MAC_MINIMUM_OS_INVALID")
    }
    const chromiumSignature = await verifyMacBrowserSignature(join(application, input.manifest.paths.chromium))
    await verifyMacApplicationSignature(application, signing, input.manifest.product.appId)
    if (signing.status === "developer-id") {
      for (const file of [
        input.manifest.paths.node,
        input.manifest.paths.chromium,
        `Contents/Resources/${Product.cliExecutable}`,
        "Contents/Resources/loginom/bin/loginom-keychain",
      ])
        await verifyDeveloperId(join(application, file), signing)
      // Gatekeeper assesses the app as a download, using a writable copy when it came from the read-only DMG.
      const quarantined = join(input.directory, apps[0])
      await $`ditto ${application} ${quarantined}`.quiet()
      await $`xattr -w com.apple.quarantine ${"0081;" + Math.floor(Date.now() / 1000).toString(16) + ";Loginom Release Verification;"} ${quarantined}`.quiet()
      await $`syspolicy_check distribution ${quarantined}`.quiet()
    }
    const versions = await verifyDesktopVersion(
      join(application, "Contents/Resources"),
      input.manifest.version,
      input.runServiceVersion,
    )
    return {
      ...resource,
      ...versions,
      minimumOS: "14.0",
      signing: signing.status === "none" ? "ad-hoc" : signing.status,
      notarized: signing.notarized,
      gatekeeper: signing.notarized ? "PASS" : "NOT_RUN",
      vendorCodeSignaturesVerified: true,
      chromiumSignature,
    }
  } finally {
    if (input.kind === "dmg") await $`hdiutil detach ${root}`.quiet()
  }
}

type Signing = ReturnType<typeof decodeManifest>["signing"]

export async function verifyMacApplicationSignature(app: string, signing: Signing, bundleId: string) {
  await $`codesign --verify --deep --strict --all-architectures ${app}`.quiet()
  const signature = (await $`codesign -d -vv ${app}`.quiet()).stderr.toString().split(/\r?\n/)
  if (!signature.includes(`Identifier=${bundleId}`)) throw Error("RELEASE_MAC_IDENTITY_INVALID")
  if (signing.status === "developer-id") {
    await verifyDeveloperId(app, signing)
    await $`xcrun stapler validate ${app}`.quiet()
  } else if (!signature.includes("Signature=adhoc")) {
    throw Error("RELEASE_MAC_SIGNATURE_INVALID")
  }
}

async function verifyDeveloperId(file: string, signing: Extract<Signing, { status: "developer-id" }>) {
  const requirement =
    "anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists" +
    ` and certificate leaf[subject.OU] = "${signing.teamId}" and certificate leaf[subject.CN] = "${signing.identity}"`
  await $`codesign --verify --strict --all-architectures ${"-R=" + requirement} ${file}`.quiet()
}

export async function verifyMacBrowserSignature(executable: string) {
  const bundle = dirname(dirname(dirname(executable)))
  const target = bundle.endsWith(".app") ? bundle : executable
  const details = (await $`codesign -d -vv ${target}`.quiet()).stderr.toString()
  // The pinned Chrome for Testing ships linker-signed code but no resource seal.
  // Verify those code pages without inventing/replacing an upstream bundle signature.
  // Resource integrity is checked separately against every staged SHA256 and the outer app seal.
  if (
    details.includes("linker-signed") &&
    details.includes("Signature=adhoc") &&
    details.includes("Sealed Resources=none")
  ) {
    await $`codesign --verify --deep --strict --ignore-resources ${target}`.quiet()
    return "linker-signed-code-only; resource seal absent upstream"
  }
  await $`codesign --verify --deep --strict ${target}`.quiet()
  return "bundle-and-code"
}

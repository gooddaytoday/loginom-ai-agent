import { expect, test } from "bun:test"
import { $ } from "bun"
import { createPackage } from "@electron/asar"
import { Product } from "@loginom-ai-agent/product"
import { verifyMacArtifact, verifyMacBrowserSignature } from "./verify-macos"
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { copyProductSkillsFixture } from "../../../loginom-host/test/fixtures/product-skills"
import {
  decodeManifest,
  hash,
  relativePath,
  verifyExecutable,
  verifyResourceTree,
  verifyWindowsApplication,
} from "./manifest"

test("Desktop artifact verification rejects a complete manifest without Product skills", async () => {
  const directory = await mkdtemp(join(tmpdir(), "loginom-desktop-product-skills-"))
  try {
    const executable = Buffer.alloc(64)
    executable.write("\x7fELF")
    executable[4] = 2
    executable.writeUInt16LE(62, 18)
    for (const path of ["node", "chrome"]) await writeFile(join(directory, path), executable, { mode: 0o755 })
    const manifest = JSON.stringify({
      protocol: 1,
      target: "linux-x64",
      node: "node",
      browser: "chrome",
      files: ["node", "chrome"].map((path) => ({ path, sha256: hash(executable) })),
    })
    await writeFile(join(directory, "resource-manifest.json"), manifest)
    await expect(verifyResourceTree(directory, hash(manifest))).rejects.toThrow("LOGINOM_PRODUCT_SKILLS_INCOMPLETE")
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("static extraction validation detects missing, altered, escaped and foreign architecture resources", async () => {
  const directory = await mkdtemp(join(tmpdir(), "loginom-static-test-"))
  const executable = Buffer.alloc(64)
  executable.write("\x7fELF")
  executable[4] = 2
  executable.writeUInt16LE(62, 18)
  const resource = {
    protocol: 1,
    target: "linux-x64",
    node: "node",
    browser: "chrome",
    files: ["node", "chrome"].map((path) => ({ path, sha256: hash(executable) })),
  }
  try {
    resource.files.push(...(await copyProductSkillsFixture(directory)))
    const manifest = JSON.stringify(resource)
    await writeFile(join(directory, "resource-manifest.json"), manifest)
    for (const file of ["node", "chrome"]) {
      await writeFile(join(directory, file), executable)
      await chmod(join(directory, file), 0o755)
    }
    await Bun.write(join(directory, "host/node-host.mjs"), "export {}")
    expect((await verifyResourceTree(directory, hash(manifest))).files).toBe(resource.files.length)
    for (const path of [
      "skills/loginom-automation/references/workflow.md",
      "skills/loginom-automation/references/sources.md",
    ]) {
      const content = await readFile(join(directory, path))
      const files = resource.files
      await unlink(join(directory, path))
      resource.files = files.filter((file) => file.path !== path)
      const incomplete = JSON.stringify(resource)
      await writeFile(join(directory, "resource-manifest.json"), incomplete)
      await expect(verifyResourceTree(directory, hash(incomplete))).rejects.toThrow(
        "LOGINOM_SKILL_REQUIRED_RESOURCE_MISSING",
      )
      await writeFile(join(directory, path), content)
      resource.files = files
      await writeFile(join(directory, "resource-manifest.json"), manifest)
    }
    const unlisted = join(directory, "skills/loginom-automation/unlisted.mjs")
    await writeFile(unlisted, "unlisted")
    await expect(verifyResourceTree(directory, hash(manifest))).rejects.toThrow("LOGINOM_SKILL_UNMANIFESTED_FILE")
    await unlink(unlisted)
    await expect(verifyResourceTree(directory, "0".repeat(64))).rejects.toThrow("RELEASE_RESOURCES_MANIFEST_MISMATCH")
    await writeFile(join(directory, "chrome"), "modified")
    await expect(verifyResourceTree(directory, hash(manifest))).rejects.toThrow("RELEASE_RESOURCE_HASH_MISMATCH")
    await rm(join(directory, "chrome"))
    await expect(verifyResourceTree(directory, hash(manifest))).rejects.toThrow()
    await symlink(
      process.platform === "win32" ? tmpdir() : "/etc/hosts",
      join(directory, "chrome"),
      process.platform === "win32" ? "junction" : "file",
    )
    await expect(verifyResourceTree(directory, hash(manifest))).rejects.toThrow("RELEASE_RESOURCE_ESCAPE")
    await unlink(join(directory, "chrome"))
    executable.writeUInt16LE(183, 18)
    await writeFile(join(directory, "chrome"), executable, { mode: 0o755 })
    resource.files[1].sha256 = hash(executable)
    const foreign = JSON.stringify(resource)
    await writeFile(join(directory, "resource-manifest.json"), foreign)
    await expect(verifyResourceTree(directory, hash(foreign))).rejects.toThrow("RELEASE_EXECUTABLE_INVALID")
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("release paths and unsupported targets cannot enter the static verifier", () => {
  for (const path of ["../escape", "/absolute", "a/../b", "a\\b", "a//b", ""])
    expect(() => relativePath(path)).toThrow()
  expect(relativePath("resources/loginom/bin/node")).toBe("resources/loginom/bin/node")
  expect(() => decodeManifest({ schemaVersion: 1, target: { platform: "linux", arch: "arm64" } })).toThrow()
})

test("validates win32-x64 PE resources and unpacked application payload", async () => {
  const directory = await mkdtemp(join(tmpdir(), "loginom-windows-static-test-"))
  const executable = pe()
  const paths = {
    node: "bin/node.exe",
    browser: "browsers/chromium-1243/chrome-win64/chrome.exe",
  }
  const resource = {
    protocol: 1,
    target: "win32-x64",
    ...paths,
    files: Object.values(paths).map((path) => ({ path, sha256: hash(executable) })),
  }
  const manifest = JSON.stringify(resource)
  try {
    for (const path of Object.values(paths)) {
      await mkdir(join(directory, "resources/loginom", path, ".."), { recursive: true })
      await writeFile(join(directory, "resources/loginom", path), executable)
    }
    await writeFile(join(directory, "resources/loginom/resource-manifest.json"), manifest)
    await mkdir(join(directory, "resources/icons"), { recursive: true })
    await writeFile(join(directory, "loginom-ai-agent.exe"), executable)
    await writeFile(join(directory, "resources/app.asar"), "asar")
    await writeFile(join(directory, "resources/icons/icon.ico"), "icon")
    await writeFile(join(directory, "LICENSE.electron.txt"), "electron")
    await writeFile(join(directory, "LICENSES.chromium.html"), "chromium")

    await Bun.write(join(directory, "resources/loginom/host/node-host.mjs"), "export {}")
    expect((await verifyWindowsApplication(directory, "loginom-ai-agent", hash(manifest))).target).toBe("win32-x64")
    executable.writeUInt16LE(0x014c, executable.readUInt32LE(0x3c) + 4)
    await writeFile(join(directory, "resources/loginom", paths.browser), executable)
    resource.files[1].sha256 = hash(executable)
    const foreign = JSON.stringify(resource)
    await writeFile(join(directory, "resources/loginom/resource-manifest.json"), foreign)
    await expect(verifyWindowsApplication(directory, "loginom-ai-agent", hash(foreign))).rejects.toThrow(
      "RELEASE_EXECUTABLE_INVALID",
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test.skipIf(process.platform === "win32")(
  "macOS resources preserve framework links and reject foreign architecture and lost executable bits",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "loginom-mac-static-test-"))
    const executable = Buffer.alloc(64)
    executable.writeUInt32LE(0xfeedfacf)
    executable.writeUInt32LE(0x0100000c, 4)
    try {
      await mkdir(join(directory, "Framework/Versions/A"), { recursive: true })
      await writeFile(join(directory, "Framework/Versions/A/chrome"), executable, { mode: 0o755 })
      await writeFile(join(directory, "node"), executable, { mode: 0o755 })
      await symlink("A", join(directory, "Framework/Versions/Current"))
      const resource = {
        protocol: 1,
        target: "darwin-arm64",
        node: "node",
        browser: "Framework/Versions/A/chrome",
        files: [
          { path: "node", sha256: hash(executable) },
          { path: "Framework/Versions/A/chrome", sha256: hash(executable) },
          { path: "Framework/Versions/Current", link: "A", directory: true, sha256: hash("A") },
        ],
      }
      const manifest = JSON.stringify(resource)
      await writeFile(join(directory, "resource-manifest.json"), manifest)
      await Bun.write(join(directory, "host/node-host.mjs"), "export {}")
      expect((await verifyResourceTree(directory, hash(manifest), "darwin-arm64")).files).toBe(3)
      await chmod(join(directory, "node"), 0o644)
      await expect(verifyResourceTree(directory, hash(manifest), "darwin-arm64")).rejects.toThrow(
        "RELEASE_EXECUTABLE_INVALID",
      )
      await chmod(join(directory, "node"), 0o755)
      executable.writeUInt32LE(0x01000007, 4)
      await writeFile(join(directory, "node"), executable)
      resource.files[0].sha256 = hash(executable)
      const foreign = JSON.stringify(resource)
      await writeFile(join(directory, "resource-manifest.json"), foreign)
      await expect(verifyResourceTree(directory, hash(foreign), "darwin-arm64")).rejects.toThrow(
        "RELEASE_EXECUTABLE_INVALID",
      )
      await symlink("/tmp", join(directory, "escape"))
      await expect(verifyResourceTree(directory, hash(foreign), "darwin-arm64")).rejects.toThrow(
        "RELEASE_RESOURCE_ESCAPE",
      )
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  },
)

test("decodes Linux and Windows manifests without mixing installation or artifact contracts", () => {
  expect(decodeManifest(releaseManifest("linux")).installation.scope).toBe("machine")
  expect(decodeManifest(releaseManifest("win32")).installation.scope).toBe("user")
  expect(() =>
    decodeManifest({
      ...releaseManifest("win32"),
      installation: { ...releaseManifest("win32").installation, scope: "machine" },
    }),
  ).toThrow("RELEASE_MANIFEST_INVALID")
  expect(() =>
    decodeManifest({
      ...releaseManifest("win32"),
      artifacts: [{ file: "agent.deb", kind: "deb", bytes: 1, sha256: "0".repeat(64) }],
    }),
  ).toThrow("RELEASE_MANIFEST_INVALID")
})

function pe() {
  const executable = Buffer.alloc(256)
  executable.write("MZ")
  executable.writeUInt32LE(128, 0x3c)
  executable.write("PE\0\0", 128, "binary")
  executable.writeUInt16LE(0x8664, 132)
  return executable
}

function releaseManifest(platform: "linux" | "win32") {
  const windows = platform === "win32"
  return {
    schemaVersion: 1,
    version: "1.0.0",
    channel: "prod",
    builtAt: "2026-09-18T00:00:00.000Z",
    source: {
      commit: "0".repeat(40),
      dirty: false,
      patchSha256: null,
      inputsManifestSha256: "1".repeat(64),
      importSha256: "2".repeat(64),
    },
    target: { platform, arch: "x64", minimumOS: windows ? "Windows 11 x64" : "Ubuntu 22.04", backend: "v1" },
    build: { os: platform, arch: "x64", bun: "1.3.14", lockSha256: "3".repeat(64) },
    runtime: {
      electron: "42.11.18",
      electronNode: "24.19.0",
      node: "24.19.0",
      playwright: "1.0.0",
      playwrightMcp: "1.0.0",
      chromiumVersion: "1",
      chromiumRevision: "1243",
      catalogSha256: "4".repeat(64),
      resourcesSha256: "5".repeat(64),
    },
    product: {
      name: "Loginom AI Agent",
      appId: "com.loginom.aiagent",
      executable: "loginom-ai-agent",
      uriScheme: "loginom-ai-agent",
    },
    paths: {
      executor: "resources/loginom/runtime/src/managed-entry.mjs",
      node: windows ? "resources/loginom/bin/node.exe" : "resources/loginom/bin/node",
      chromium: windows
        ? "resources/loginom/browsers/chromium-1243/chrome-win64/chrome.exe"
        : "resources/loginom/browsers/chromium-1243/chrome-linux64/chrome",
      config: "profile",
      data: "profile",
      cache: "profile/cache",
      state: "profile",
      logs: "profile/logs",
      profiles: "profile/loginom/runtime",
      secretStore: windows ? "electron-safeStorage-dpapi-current-user" : "plaintext-private-0600",
    },
    connection: { schemaVersion: 1, generationProtocol: 1 },
    updater: { feed: null, channel: "prod", previousVersion: null },
    signing: { status: "unsigned", identity: null, notarized: false },
    installation: {
      scope: windows ? "user" : "machine",
      uninstallPolicy: "Retains user data.",
      preservesUserData: true,
    },
    validation: { commands: [], reportFiles: [] },
    provenance: { licensesSha256: "6".repeat(64), migrationManifestSha256: "7".repeat(64) },
    artifacts: [
      {
        file: windows ? "loginom-ai-agent-win-x64.exe" : "loginom-ai-agent-linux-x64.AppImage",
        kind: windows ? "nsis" : "appimage",
        bytes: 1,
        sha256: "8".repeat(64),
      },
    ],
  }
}

test("schema version 1 reads the released Linux manifest and accepts the macOS extension", async () => {
  const linux = await Bun.file(
    new URL(
      "../../../../docs/testing/loginom-ai-agent/reports/2026-09-17-proxy/release-manifest.json",
      import.meta.url,
    ),
  ).json()
  expect(decodeManifest(linux).target).toMatchObject({ platform: "linux", arch: "x64" })
  const mac = {
    ...linux,
    target: { platform: "darwin", arch: "arm64", minimumOS: "14.0", backend: "v1" },
    installation: { ...linux.installation, scope: "user" },
    signing: { status: "ad-hoc", identity: "-", notarized: false },
    artifacts: linux.artifacts.map((file: { kind: string; file: string }) => ({
      ...file,
      kind: file.kind === "deb" ? "dmg" : file.kind === "appimage" ? "zip" : file.kind,
      file: file.file.replace(/\.deb$/, ".dmg").replace(/\.AppImage$/, ".zip"),
    })),
  }
  expect(decodeManifest(mac).target.platform).toBe("darwin")
  const unsigned = { status: "none", identity: "-", notarized: false, note: "signing: none (как 0.4.5)" }
  expect(decodeManifest({ ...mac, signing: unsigned }).signing).toEqual(unsigned)
  const developerId = {
    status: "developer-id",
    identity: "Developer ID Application: Fixture (FIXTURE123)",
    teamId: "FIXTURE123",
    notarized: true,
  }
  expect(decodeManifest({ ...mac, signing: developerId }).signing).toEqual(developerId)
  expect(() => decodeManifest({ ...mac, signing: { ...developerId, notarized: false } })).toThrow()
  expect(() => decodeManifest({ ...mac, signing: { ...developerId, teamId: "FOREIGN123" } })).toThrow(
    "RELEASE_MAC_POLICY_INVALID",
  )
  expect(() => decodeManifest({ ...linux, signing: developerId })).toThrow("RELEASE_MAC_POLICY_INVALID")
  expect(() => decodeManifest({ ...mac, signing: linux.signing })).toThrow("RELEASE_MAC_POLICY_INVALID")
  expect(() => decodeManifest({ ...mac, target: { ...mac.target, arch: "x64" } })).toThrow("RELEASE_TARGET_INVALID")
  expect(() => decodeManifest({ ...mac, artifacts: linux.artifacts })).toThrow("RELEASE_MANIFEST_INVALID")
  expect(() => decodeManifest({ ...releaseManifest("win32"), artifacts: mac.artifacts })).toThrow(
    "RELEASE_MANIFEST_INVALID",
  )
})

test("native executable validation rejects another platform's binary", () => {
  const mac = Buffer.alloc(64)
  mac.writeUInt32LE(0xfeedfacf)
  mac.writeUInt32LE(0x0100000c, 4)
  expect(() => verifyExecutable(mac, "darwin-arm64")).not.toThrow()
  expect(() => verifyExecutable(mac, "win32-x64")).toThrow("RELEASE_EXECUTABLE_INVALID")
  expect(() => verifyExecutable(pe(), "darwin-arm64")).toThrow("RELEASE_EXECUTABLE_INVALID")
  expect(() => verifyExecutable(mac, "linux-x64")).toThrow("RELEASE_EXECUTABLE_INVALID")
})

test.each(["dmg", "zip"] as const)("a release tag requires the configured Developer ID for %s", async (kind) => {
  const credentials = {
    CSC_LINK: "fixture.p12",
    CSC_KEY_PASSWORD: "fixture",
    LOGINOM_MAC_SIGNING_IDENTITY: "Developer ID Application: Fixture (FIXTURE123)",
    APPLE_TEAM_ID: "FIXTURE123",
    APPLE_ID: "fixture@example.invalid",
    APPLE_APP_SPECIFIC_PASSWORD: "fixture",
  }
  const keys = ["GITHUB_REF_TYPE", ...Object.keys(credentials)]
  const previous = keys.map((key) => [key, process.env[key]] as const)
  const directory = await mkdtemp(join(tmpdir(), "loginom-mac-release-signing-"))
  const release = releaseManifest("linux")
  const verify = (signing: ReturnType<typeof decodeManifest>["signing"]) =>
    verifyMacArtifact({
      manifest: decodeManifest({
        ...release,
        target: { platform: "darwin", arch: "arm64", minimumOS: "14.0", backend: "v1" },
        installation: { ...release.installation, scope: "user" },
        signing,
        artifacts: [{ file: `agent.${kind}`, kind, bytes: 1, sha256: "8".repeat(64) }],
      }),
      artifact: join(directory, `agent.${kind}`),
      kind,
      directory: join(directory, "missing"),
    })
  const unsigned = { status: "none", identity: "-", notarized: false, note: "signing: none (как 0.4.5)" } as const
  const signed = {
    status: "developer-id",
    identity: credentials.LOGINOM_MAC_SIGNING_IDENTITY,
    teamId: credentials.APPLE_TEAM_ID,
    notarized: true,
  } as const
  // The missing extraction directory stops native verification once the signing policy accepts the manifest.
  const artifactError = process.platform === "darwin" ? "ENOENT" : "RELEASE_MAC_VERIFICATION_REQUIRES_MACOS"
  try {
    process.env.GITHUB_REF_TYPE = "tag"
    Object.assign(process.env, credentials)
    for (const signing of [
      unsigned,
      { ...signed, identity: "Developer ID Application: Foreign (FIXTURE123)" },
      { ...signed, identity: "Developer ID Application: Fixture (FOREIGN123)", teamId: "FOREIGN123" },
    ]) {
      await expect(verify(signing)).rejects.toThrow("RELEASE_MAC_SIGNING_MISMATCH")
    }
    await expect(verify(signed)).rejects.toThrow(artifactError)

    for (const key of Object.keys(credentials)) process.env[key] = ""
    await expect(verify(unsigned)).rejects.toThrow(artifactError)
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(directory, { recursive: true, force: true })
  }
})

test.skipIf(process.platform !== "darwin")(
  "macOS verifies a bundle seal and rejects missing or changed resources",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "loginom-bundle-signature-"))
    const bundle = join(directory, "Loginom AI Agent.app")
    const resources = join(bundle, "Contents/Resources/loginom")
    const executable = join(bundle, "Contents/MacOS/loginom-ai-agent")
    const artifact = join(directory, "agent.zip")
    try {
      await mkdir(resources, { recursive: true })
      await mkdir(join(bundle, "Contents/MacOS"), { recursive: true })
      await writeFile(join(directory, "main.c"), "int main(void) { return 0; }\n")
      await writeFile(
        join(bundle, "Contents/Info.plist"),
        `<?xml version="1.0"?><plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>loginom-ai-agent</string>
<key>CFBundleIdentifier</key><string>com.loginom.aiagent</string>
<key>CFBundleDisplayName</key><string>Loginom AI Agent</string>
<key>CFBundleShortVersionString</key><string>1.0.0</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
</dict></plist>`,
      )
      await $`clang -arch arm64 -mmacosx-version-min=14.0 ${join(directory, "main.c")} -o ${executable}`.quiet()
      const code = await readFile(executable)
      for (const file of ["node", "chrome"]) await writeFile(join(resources, file), code, { mode: 0o755 })
      const inventory = JSON.stringify({
        protocol: 1,
        target: "darwin-arm64",
        node: "node",
        browser: "chrome",
        files: ["node", "chrome"].map((path) => ({ path, sha256: hash(code) })),
      })
      await writeFile(join(resources, "resource-manifest.json"), inventory)
      await Bun.write(join(resources, "host/node-host.mjs"), "export {}")
      const marker = join(bundle, "Contents/Resources/marker.txt")
      await writeFile(marker, "sealed resource")
      await writeVersionFixture(directory, join(bundle, "Contents/Resources"), "1.0.0", "darwin")
      await $`codesign --force --sign - ${bundle}`.quiet()
      const manifest = decodeManifest({
        ...releaseManifest("linux"),
        target: { platform: "darwin", arch: "arm64", minimumOS: "14.0", backend: "v1" },
        runtime: { ...releaseManifest("linux").runtime, resourcesSha256: hash(inventory) },
        paths: {
          ...releaseManifest("linux").paths,
          node: "Contents/Resources/loginom/node",
          chromium: "Contents/Resources/loginom/chrome",
        },
        installation: { ...releaseManifest("linux").installation, scope: "user" },
        signing: { status: "ad-hoc", identity: "-", notarized: false },
        artifacts: [{ file: "agent.zip", kind: "zip", bytes: 1, sha256: "8".repeat(64) }],
      })
      await $`ditto -c -k --keepParent ${bundle} ${artifact}`.quiet()
      await mkdir(join(directory, "valid"))
      expect(
        await verifyMacArtifact({ manifest, artifact, kind: "zip", directory: join(directory, "valid") }),
      ).toMatchObject({ signing: "ad-hoc", vendorCodeSignaturesVerified: true })
      const seal = join(bundle, "Contents/_CodeSignature/CodeResources")
      const originalSeal = await readFile(seal)
      await unlink(seal)
      await rm(artifact)
      await $`ditto -c -k --keepParent ${bundle} ${artifact}`.quiet()
      await mkdir(join(directory, "missing-seal"))
      await expect(
        verifyMacArtifact({ manifest, artifact, kind: "zip", directory: join(directory, "missing-seal") }),
      ).rejects.toThrow()
      await writeFile(seal, originalSeal)
      // This resource is outside the runtime inventory, so only the bundle
      // signature can catch its modification.
      await writeFile(marker, "changed after signing")
      await rm(artifact)
      await $`ditto -c -k --keepParent ${bundle} ${artifact}`.quiet()
      await mkdir(join(directory, "altered"))
      await expect(
        verifyMacArtifact({ manifest, artifact, kind: "zip", directory: join(directory, "altered") }),
      ).rejects.toThrow()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  },
)

test.skipIf(process.platform !== "darwin")(
  "upstream linker-signed browser code is checked without a nonexistent resource seal",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "loginom-linker-signature-"))
    const bundle = join(directory, "Browser.app")
    const executable = join(bundle, "Contents/MacOS/Browser")
    try {
      await mkdir(join(bundle, "Contents/MacOS"), { recursive: true })
      await writeFile(join(directory, "main.c"), "int main(void) { return 0; }\n")
      await writeFile(
        join(bundle, "Contents/Info.plist"),
        `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>Browser</string><key>CFBundleIdentifier</key><string>com.loginom.signature-fixture</string></dict></plist>`,
      )
      await $`clang -arch arm64 -mmacosx-version-min=14.0 ${join(directory, "main.c")} -o ${executable}`.quiet()
      expect(await verifyMacBrowserSignature(executable)).toBe("linker-signed-code-only; resource seal absent upstream")
      const original = await readFile(executable)
      const modified = Buffer.from(original)
      modified[1024] ^= 1
      await writeFile(executable, modified)
      await expect(verifyMacBrowserSignature(executable)).rejects.toThrow()
      await writeFile(executable, original)
      await $`codesign --force --sign - ${bundle}`.quiet()
      expect(await verifyMacBrowserSignature(executable)).toBe("bundle-and-code")
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  },
)

test("verify-artifact accepts the installer listed in the manifest and rejects altered, unlisted, missing or foreign ones", async () => {
  const directory = await mkdtemp(join(tmpdir(), "loginom-verify-artifact-"))
  const executable = pe()
  const resources = join(directory, "app/resources/loginom")
  const resource = {
    protocol: 1,
    target: "win32-x64",
    node: "bin/node.exe",
    browser: "browsers/chromium-1243/chrome-win64/chrome.exe",
    files: ["bin/node.exe", "browsers/chromium-1243/chrome-win64/chrome.exe"].map((path) => ({
      path,
      sha256: hash(executable),
    })),
  }
  const inventory = JSON.stringify(resource)
  const installer = Buffer.alloc(128, 1)
  installer.write("MZ")
  const base = releaseManifest("win32")
  const write = (name: string, value: Buffer | string) => writeFile(join(directory, name), value)
  const verify = (manifest: string, artifact: string) =>
    $`${process.execPath} ${join(import.meta.dir, "verify-artifact.ts")} --manifest ${join(directory, manifest)} --artifact ${join(directory, artifact)} --unpacked ${join(directory, "app")} --report ${join(directory, "report.json")}`
      .quiet()
      .nothrow()
  try {
    for (const path of [resource.node, resource.browser]) {
      await mkdir(join(resources, path, ".."), { recursive: true })
      await writeFile(join(resources, path), executable)
    }
    await writeFile(join(resources, "resource-manifest.json"), inventory)
    const host = join(resources, "host/node-host.mjs")
    await Bun.write(host, "export {}")
    await mkdir(join(directory, "app/resources/icons"), { recursive: true })
    for (const path of ["loginom-ai-agent.exe", "LICENSE.electron.txt", "LICENSES.chromium.html"])
      await writeFile(join(directory, "app", path), path.endsWith(".exe") ? executable : path)
    await write("app/resources/icons/icon.ico", "icon.ico")
    await writeVersionFixture(directory, join(directory, "app/resources"), base.version, "win32")
    const artifact = {
      file: "loginom-ai-agent-win-x64.exe",
      kind: "nsis",
      bytes: installer.length,
      sha256: hash(installer),
    }
    const manifest = { ...base, runtime: { ...base.runtime, resourcesSha256: hash(inventory) }, artifacts: [artifact] }
    await write(artifact.file, installer)
    await write("manifest.json", JSON.stringify(manifest))
    expect((await verify("manifest.json", artifact.file)).exitCode).toBe(0)
    expect((await Bun.file(join(directory, "report.json")).json()).sha256).toBe(artifact.sha256)

    const failure = async (manifestName: string, file: string, code: string) => {
      const result = await verify(manifestName, file)
      expect(result.exitCode).not.toBe(0)
      expect(result.stderr.toString()).toContain(code)
    }
    await write("app/resources/loginom-ai-agent-cli.version", "2.3.0")
    await failure("manifest.json", artifact.file, "RELEASE_SERVICE_VERSION_MISMATCH")
    await write("app/resources/loginom-ai-agent-cli.version", manifest.version)
    await Bun.write(host, 'export const marker = "con08-fault"')
    await failure("manifest.json", artifact.file, "RELEASE_CON08_FIXTURE_PRESENT")
    await Bun.write(host, "export {}")

    const altered = Buffer.from(installer)
    altered[100] ^= 1
    await write("altered.exe", altered)
    await write(
      "manifest-altered.json",
      JSON.stringify({ ...manifest, artifacts: [{ ...artifact, file: "altered.exe" }] }),
    )
    await failure("manifest-altered.json", "altered.exe", "RELEASE_ARTIFACT_HASH_MISMATCH")
    await write("extra.exe", installer)
    await failure("manifest.json", "extra.exe", "RELEASE_ARTIFACT_HASH_MISMATCH")
    await rm(join(directory, artifact.file))
    await failure("manifest.json", artifact.file, "RELEASE_ARTIFACT_HASH_MISMATCH")
    await write(artifact.file, installer)
    await write(
      "manifest-foreign.json",
      JSON.stringify({ ...manifest, product: { ...manifest.product, appId: "com.example.foreign" } }),
    )
    await failure("manifest-foreign.json", artifact.file, "RELEASE_IDENTITY_INVALID")
    await write(
      "manifest-resources.json",
      JSON.stringify({ ...manifest, runtime: { ...manifest.runtime, resourcesSha256: "0".repeat(64) } }),
    )
    await failure("manifest-resources.json", artifact.file, "RELEASE_RESOURCES_MANIFEST_MISMATCH")
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 30_000)

async function writeVersionFixture(directory: string, resources: string, version: string, platform: "win32" | "darwin") {
  const app = join(directory, "asar-source")
  await Bun.write(join(app, "package.json"), JSON.stringify({
    name: Product.namespace + "/desktop",
    version,
    productName: "Loginom AI Agent",
    desktopName: "com.loginom.aiagent.desktop",
    ...(platform === "win32" && { updaterCacheDirName: "@loginom-ai-agentdesktop-updater" }),
  }))
  await createPackage(app, join(resources, "app.asar"))
  await Bun.write(join(resources, "loginom-ai-agent-cli.version"), version)
}

import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createHash, generateKeyPairSync } from "node:crypto"
import { deflateRawSync, gzipSync } from "node:zlib"
import { createPackage } from "@electron/asar"
import { Product } from "@loginom-ai-agent/product"
import { buildBlockMap } from "app-builder-lib/out/targets/blockmap/blockmap"
import { prepareFeed, readFeed, verifyFeed } from "./feed-assets"
import { verifyDesktopMetadata } from "./verify-identity"
import { signRelease, verifyPublicRelease, verifySignedRelease } from "../../../../script/update-feed"
import { loadSignedUpdate } from "../../../gui-plugins/src/updater/signed-feed"
import { hash } from "./manifest"
import { expectRed } from "./candidate"
import { writeSums } from "./sums"

// B5.2b: the checks loginom-release.yml runs after the three platform builds, against files made on the spot.
const reference = await Bun.file(
  new URL("../../../../docs/testing/loginom-ai-agent/reports/2026-09-17-proxy/release-manifest.json", import.meta.url),
).json()

const version = "0.5.0"
const fixturePlatforms = [
  ["linux", "latest-linux.yml", "loginom-ai-agent-linux-x86_64.AppImage", "loginom-ai-agent-linux-amd64.deb"],
  ["win32", "latest.yml", "loginom-ai-agent-win-x64.exe"],
  ["darwin", "latest-mac.yml", "loginom-ai-agent-mac-arm64.zip", "loginom-ai-agent-mac-arm64.dmg"],
] as const

async function collect() {
  const directory = await mkdtemp(join(tmpdir(), "loginom-sums-"))
  const files = new Map<string, Buffer>()
  for (const [platform, metadata, primary, secondary] of fixturePlatforms) {
    for (const name of [primary, secondary]) {
      if (!name) continue
      const installer = Buffer.from(`installer ${name}`)
      const map = JSON.stringify({
        version: "2",
        files: [
          {
            name: "file",
            offset: 0,
            sizes: [installer.length],
            checksums: ["fixture-checksum"],
          },
        ],
      })
      if (name.endsWith(".AppImage")) {
        const embedded = deflateRawSync(map)
        const footer = Buffer.alloc(4)
        footer.writeUInt32BE(embedded.length)
        files.set(name, Buffer.concat([installer, embedded, footer]))
      } else {
        files.set(name, installer)
        if (!name.endsWith(".deb") && !name.endsWith(".dmg")) files.set(name + ".blockmap", gzipSync(map))
      }
    }
    const bytes = files.get(primary)!
    const sha512 = createHash("sha512").update(bytes).digest("base64")
    const linuxEntries =
      platform === "linux" && secondary
        ? [secondary, "loginom-ai-agent-linux-x86_64.rpm"].map((url) => {
            const installer = files.get(url) ?? Buffer.from("RPM fixture")
            return { url, sha512: createHash("sha512").update(installer).digest("base64"), size: installer.length }
          })
        : []
    await Bun.write(
      join(directory, metadata),
      Bun.YAML.stringify({
        version,
        path: primary,
        sha512,
        releaseDate: "2026-12-03T00:00:00.000Z",
        files: [
          {
            url: primary,
            sha512,
            size: bytes.length,
            ...(platform === "linux" && {
              blockMapSize: bytes.readUInt32BE(bytes.length - 4),
            }),
          },
          ...linuxEntries,
        ],
      }),
    )
  }
  await Promise.all([...files].map(([name, body]) => writeFile(join(directory, name), body)))
  const dmg = "loginom-ai-agent-mac-arm64.dmg"
  const dmgBlockmap = join(directory, dmg + ".blockmap")
  await buildBlockMap(join(directory, dmg), "gzip", dmgBlockmap)
  files.set(dmg + ".blockmap", await readFile(dmgBlockmap))
  for (const [platform, , primary] of fixturePlatforms) {
    await prepareFeed(directory, platform, version, "prod")
    if (platform === "linux") files.set(primary + ".blockmap", await readFile(join(directory, primary + ".blockmap")))
  }
  const manifest = (platform: "linux" | "win32" | "darwin", kinds: [string, string][]) => ({
    ...reference,
    version,
    channel: "prod",
    source: { ...reference.source, commit: "a".repeat(40) },
    target:
      platform === "darwin"
        ? { platform, arch: "arm64", minimumOS: "14.0", backend: "v1" }
        : { ...reference.target, platform },
    installation: { ...reference.installation, scope: platform === "linux" ? "machine" : "user" },
    signing: platform === "darwin" ? { status: "ad-hoc", identity: "-", notarized: false } : reference.signing,
    paths:
      platform === "win32" ? { ...reference.paths, node: "bin/node.exe", chromium: "chrome.exe" } : reference.paths,
    artifacts: kinds
      .flatMap(([file, kind]) =>
        files.has(file + ".blockmap")
          ? [
              [file, kind],
              [file + ".blockmap", "updater-metadata"],
            ]
          : [[file, kind]],
      )
      .map(([file, kind]) => ({ file, kind, bytes: files.get(file)!.length, sha256: hash(files.get(file)!) })),
  })
  const manifests = {
    "release-manifest.json": manifest("linux", [
      ["loginom-ai-agent-linux-amd64.deb", "deb"],
      ["loginom-ai-agent-linux-x86_64.AppImage", "appimage"],
    ]),
    "windows-release-manifest.json": manifest("win32", [["loginom-ai-agent-win-x64.exe", "nsis"]]),
    "macos-release-manifest.json": manifest("darwin", [
      ["loginom-ai-agent-mac-arm64.dmg", "dmg"],
      ["loginom-ai-agent-mac-arm64.zip", "zip"],
    ]),
  }
  await Promise.all([
    ...Object.entries(manifests).map(([name, body]) => writeFile(join(directory, name), JSON.stringify(body))),
  ])
  return directory
}

test("SHA256SUMS.txt covers the prepared Linux feed with AppImage and DEB only", async () => {
  const directory = await collect()
  try {
    await writeSums(directory)
    const sums = await readFile(join(directory, "SHA256SUMS.txt"), "utf8")
    const linuxFeed = await readFeed(directory, "linux")
    expect(linuxFeed.files.map((file) => file.url)).toEqual([
      "loginom-ai-agent-linux-x86_64.AppImage",
      "loginom-ai-agent-linux-amd64.deb",
    ])
    expect(sums).toContain(`${hash(await readFile(join(directory, "latest-linux.yml")))}  latest-linux.yml\n`)
    expect(sums).toContain(`${hash("installer loginom-ai-agent-mac-arm64.dmg")}  loginom-ai-agent-mac-arm64.dmg\n`)
    for (const [, name, primary] of fixturePlatforms) {
      expect(sums).toContain(`  ${name}\n`)
      expect(sums).toContain(`  ${primary}.blockmap\n`)
    }
    expect(sums).not.toContain("SHA256SUMS.txt")
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("the Linux feed rejects any other RPM installer", async () => {
  const directory = await collect()
  try {
    const data = await readFeed(directory, "linux")
    const url = "other-linux-x86_64.rpm"
    await Bun.write(
      join(directory, "latest-linux.yml"),
      Bun.YAML.stringify({ ...data, files: [...data.files, { ...data.files[0], url }] }),
    )
    await expect(prepareFeed(directory, "linux", version, "prod")).rejects.toThrow(
      `Unexpected installer in latest-linux.yml: ${url}`,
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("the release is refused when a byte changed after the manifest was written, or a file is missing", async () => {
  const changed = await collect()
  const missing = await collect()
  try {
    await writeFile(join(changed, "loginom-ai-agent-win-x64.exe"), "modified")
    await expect(writeSums(changed)).rejects.toThrow("Feed SHA512/size mismatch: loginom-ai-agent-win-x64.exe")
    await rm(join(missing, "loginom-ai-agent-mac-arm64.zip.blockmap"))
    await expect(writeSums(missing)).rejects.toThrow("loginom-ai-agent-mac-arm64.zip.blockmap")
    await rm(join(missing, "windows-release-manifest.json"))
    await expect(writeSums(missing)).rejects.toThrow("Required release manifest missing")
  } finally {
    await Promise.all([changed, missing].map((directory) => rm(directory, { recursive: true, force: true })))
  }
})

test("the macOS feed rejects a blockmap from a different same-size DMG", async () => {
  const directory = await collect()
  const dmg = "loginom-ai-agent-mac-arm64.dmg"
  try {
    const bytes = await readFile(join(directory, dmg))
    bytes[0] ^= 1
    const stale = join(directory, "before-stapling.dmg")
    await writeFile(stale, bytes)
    await buildBlockMap(stale, "gzip", join(directory, dmg + ".blockmap"))
    await expect(verifyFeed(directory, "darwin", version, "prod")).rejects.toThrow(`DMG blockmap mismatch: ${dmg}`)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("manifests of two commits do not make one release", async () => {
  const directory = await collect()
  try {
    const name = join(directory, "macos-release-manifest.json")
    const manifest = await Bun.file(name).json()
    await writeFile(name, JSON.stringify({ ...manifest, source: { ...manifest.source, commit: "b".repeat(40) } }))
    await expect(writeSums(directory)).rejects.toThrow("Release provenance mismatch")
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("macOS G12 rejects a changed ZIP downloaded by a fresh job", async () => {
  const downloads = await collect()
  try {
    await writeFile(join(downloads, "loginom-ai-agent-mac-arm64.zip"), "ziP")
    const result = Bun.spawnSync([
      process.execPath,
      join(import.meta.dir, "candidate.ts"),
      "g12",
      "--platform",
      "macos",
      "--work",
      join(downloads, "fresh-work"),
      "--output",
      downloads,
      "--downloads",
      downloads,
    ])
    expect(result.exitCode).toBe(1)
    expect(result.stderr.toString()).toMatch(/^error: RELEASE_ARTIFACT_HASH_MISMATCH$/im)
  } finally {
    await rm(downloads, { recursive: true, force: true })
  }
})

test("the G5 control is red only when the check fails without the file, and restores the file", async () => {
  const directory = await mkdtemp(join(tmpdir(), "loginom-g5-"))
  try {
    await mkdir(join(directory, "host"))
    const file = join(directory, "host/node-host.mjs")
    await writeFile(file, "host")
    const present = async () => {
      if (!(await Bun.file(file).exists())) throw Error("missing")
    }
    await expectRed("CLI", file, false, present)
    expect(await readFile(file, "utf8")).toBe("host")
    // A check that does not look at the file, and a copy left intact, are both "stayed green".
    await expect(expectRed("CLI", file, false, async () => {})).rejects.toThrow(
      "G5 control: the CLI check stayed green",
    )
    expect(await readFile(file, "utf8")).toBe("host")
    await expect(expectRed("CLI", file, true, present)).rejects.toThrow("file not removed")
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("the complete signed feed serves 0.4.4 and 0.4.5 the same candidate and detects altered download bytes", async () => {
  const dir = await collect()
  const signer = generateKeyPairSync("ed25519")
  const pem = signer.privateKey.export({ type: "pkcs8", format: "pem" }).toString()
  const keys = [signer.publicKey.export({ type: "spki", format: "pem" }).toString()]
  const wrong = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString()
  let changed: string | undefined
  const windows = "loginom-ai-agent-win-x64.exe"
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname
      const name = path.split("/").at(-1)
      if (!name || !/^[\w.-]+$/.test(name) || !/^\/(github\/|test-prefix\/(unstable|releases\/0\.5\.0)\/)/.test(path))
        return new Response(null, { status: 404 })
      return new Response(path === changed ? "changed bytes" : Bun.file(join(dir, name)))
    },
  })
  const github = new URL("github/", server.url).href
  const s3 = new URL("test-prefix/", server.url).href
  const read = async (url: string) => {
    const response = await fetch(url)
    if (!response.ok) throw Error(`Fixture HTTP ${response.status}`)
    return Buffer.from(await response.arrayBuffer())
  }
  // The signed candidate job regenerates the delivery checksums after the signatures are added.
  const checksum = async () =>
    Bun.write(
      join(dir, "SHA256SUMS.txt"),
      (
        await Promise.all(
          (await readdir(dir))
            .filter((name) => name !== "SHA256SUMS.txt")
            .sort()
            .map(async (name) => `${hash(await readFile(join(dir, name)))}  ${name}\n`),
        )
      ).join(""),
    )
  try {
    await writeSums(dir)
    await expect(signRelease(dir, version, "0.4.4", pem, [wrong])).rejects.toThrow("Signing key is not trusted")
    await signRelease(dir, version, "0.4.4", pem, keys)
    await checksum()
    expect((await verifySignedRelease(dir, version, keys)).names.sort()).toEqual([
      "latest-linux.yml",
      "latest-mac.yml",
      "latest.yml",
    ])
    expect((await readFeed(dir, "linux")).files.map((file) => file.url)).toEqual([
      "releases/0.5.0/loginom-ai-agent-linux-x86_64.AppImage",
      "releases/0.5.0/loginom-ai-agent-linux-amd64.deb",
    ])
    await verifyPublicRelease(dir, version, github, s3, "unstable", keys)
    const sources = [{ kind: "generic" as const, feed: s3 + "unstable/" }]
    for (const [, file, installer] of fixturePlatforms) {
      for (const currentVersion of ["0.4.4", "0.4.5"]) {
        const update = await loadSignedUpdate({ sources, currentVersion, file, read, keys })
        expect(update?.signed.version).toBe("0.5.0")
        expect(update?.signed.minSupportedVersion).toBe("0.4.4")
        expect(update?.url(update.signed.path!)).toBe(s3 + `releases/0.5.0/${installer}`)
      }
    }
    const query = { sources, currentVersion: "0.4.5", file: "latest.yml", read, keys }
    await expect(loadSignedUpdate({ ...query, currentVersion: "0.5.1" })).resolves.toBeUndefined()
    await expect(loadSignedUpdate({ ...query, keys: [wrong] })).rejects.toThrow("LOGINOM_UPDATE_SIGNATURE_INVALID")
    await expect(loadSignedUpdate({ ...query, productChannel: "beta" })).rejects.toThrow(
      "LOGINOM_UPDATE_CHANNEL_MISMATCH",
    )
    await expect(verifySignedRelease(dir, "0.5.1", keys)).rejects.toThrow("Invalid metadata")
    changed = "/test-prefix/unstable/latest.yml"
    await expect(loadSignedUpdate(query)).rejects.toThrow("LOGINOM_UPDATE_SIGNATURE_INVALID")
    changed = "/test-prefix/releases/0.5.0/" + windows
    await expect(verifyPublicRelease(dir, version, github, s3, "unstable", keys)).rejects.toThrow(
      "Public SHA512 mismatch",
    )
    changed += ".blockmap"
    await expect(verifyPublicRelease(dir, version, github, s3, "unstable", keys)).rejects.toThrow(
      "Public blockmap SHA256 mismatch",
    )
  } finally {
    await server.stop(true)
    await rm(dir, { recursive: true, force: true })
  }
})

test("production identity is taken from the packaged Desktop and its bundled service version", async () => {
  const root = await mkdtemp(join(tmpdir(), "loginom-package-identity-"))
  try {
    const source = join(root, "src")
    const asar = join(root, "app.asar")
    const service = join(root, "loginom-ai-agent-cli.version")
    const input = { platform: "win32", channel: "prod" as const, version: "0.5.0" }
    const identity = {
      name: Product.namespace + "/desktop",
      productName: "Loginom AI Agent",
      desktopName: "com.loginom.aiagent.desktop",
      updaterCacheDirName: "@loginom-ai-agentdesktop-updater",
      version: "0.5.0",
    }
    await Bun.write(join(source, "package.json"), JSON.stringify(identity))
    await createPackage(source, asar)
    await Bun.write(service, "0.5.0")
    await expect(verifyDesktopMetadata(asar, input)).resolves.toBeUndefined()
    await Bun.write(service, "2.3.0")
    await expect(verifyDesktopMetadata(asar, input)).rejects.toThrow("RELEASE_SERVICE_VERSION_MISMATCH")
    await Bun.write(service, "0.5.0")
    const beta = join(root, "beta")
    const betaAsar = join(root, "beta.asar")
    await Bun.write(
      join(beta, "package.json"),
      JSON.stringify({
        ...identity,
        desktopName: "com.loginom.aiagent.beta.desktop",
      }),
    )
    await createPackage(beta, betaAsar)
    await expect(verifyDesktopMetadata(betaAsar, input)).rejects.toThrow("RELEASE_DESKTOP_IDENTITY_INVALID")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

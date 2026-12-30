import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
import { MachinePolicy } from "@loginom-ai-agent/product/policy"
import { expect, test } from "bun:test"
import { createHash, generateKeyPairSync, sign } from "node:crypto"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readUpdateSettings, UpdateHttpError, UpdateTransportError } from "../update-feed"
import { downloadWslRelease } from "./wsl-release"

const version = "2.3.0"

const archive = `loginom-ai-agent-cli-${version}-linux-x64.tar.gz`

const bytes = "Linux CLI"

const hash = createHash("sha256").update(bytes).digest("hex")

const checksum = `${hash}  ${archive}\n`

const { privateKey, publicKey } = generateKeyPairSync("ed25519")

const keys = [publicKey.export({ type: "spki", format: "pem" }).toString()]

const assets = [archive + ".sha256", archive + ".sha256.sig", archive]

const github = {
  api: "https://api.example.test/releases",
  download: "https://github.example.test/releases/download/",
}

const mirror = {
  endpoint: "https://store.example.test",
  bucket: "bucket",
  region: "us-east-1",
  accessKeyId: "test:access",
  secretAccessKey: "example-secret",
}

test.each(["github", "s3", "missing", "interrupted", "bad-signature"] as const)(
  "downloads the exact Desktop version using its configured release source (%s)",
  async (mode) => {
    const dir = await mkdtemp(join(tmpdir(), "wsl-release-source-"))
    const destination = join(dir, archive)
    const s3Path = join(dir, "updates-s3.json")

    if (mode !== "github") await writeFile(s3Path, JSON.stringify(mirror))

    const { sources } = readUpdateSettings({
      network: await NetworkMode.read({ config: dir }, () => MachinePolicy.read({ file: join(dir, "missing-policy.json"), trusted: async () => true })),
      s3Path,
      feed: mode === "github" ? null : "https://bucket.store.example.test/",
      github: mode === "s3" ? null : github,
      preference: "unstable",
    })

    const seen: URL[] = []

    try {
      const download = downloadWslRelease({
        version,
        sources,
        destination,
        keys,
        get: async (target) => {
          const url = new URL(target)
          seen.push(url)
          const file = url.pathname.split("/").at(-1)
          const primary = url.hostname === "github.example.test"

          if (mode === "missing" && primary) throw new UpdateHttpError(404)

          if (file === assets[0]) return new Response(checksum)

          if (file === assets[1])
            return new Response(
              sign(null, Buffer.from(mode === "bad-signature" ? "tampered" : checksum), privateKey).toString("base64"),
            )

          if (mode === "interrupted" && primary)
            return new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(new TextEncoder().encode("partial archive"))
                },
                async pull(controller) {
                  await Bun.sleep(5)
                  controller.error(new UpdateTransportError("LOGINOM_UPDATE_FEED_CONNECTION_CLOSED"))
                },
              }),
            )

          return new Response(bytes)
        },
      })

      if (mode === "bad-signature") {
        await expect(download).rejects.toThrow("WSL_CLI_SIGNATURE_INVALID")
      } else {
        expect(await download).toBe(hash)
        expect(await readFile(destination, "utf8")).toBe(bytes)
      }

      const fromGitHub = seen.filter((url) => url.hostname === "github.example.test")
      const fromMirror = seen.filter((url) => url.hostname === "bucket.store.example.test")

      const githubAssets = {
        github: assets,
        s3: [],
        missing: assets.slice(0, 1),
        interrupted: assets,
        "bad-signature": assets.slice(0, 2),
      }

      expect(fromGitHub.map((url) => url.href)).toEqual(
        githubAssets[mode].map((name) => `${github.download}v${version}/${name}`),
      )
      expect(fromMirror.map((url) => url.pathname)).toEqual(
        (mode === "github" || mode === "bad-signature" ? [] : assets).map((name) => `/releases/${version}/${name}`),
      )

      for (const url of fromMirror) {
        expect(url.searchParams.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256")
        expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[a-f0-9]{64}$/)
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  },
)

// Owner decision on LAB-2374: `updates: "off"` stops automatic downloads only. A user's WSL install or repair still
// downloads from the configured source, the built-in mirror or the policy's `feedUrl`, the same way.
test.each([
  { source: "built-in", policy: { updates: "off" }, release: "https://bucket.store.example.test/releases/" },
  {
    source: "feedUrl",
    policy: { updates: "off", feedUrl: "https://admin.example.test/feed" },
    release: "https://admin.example.test/feed/releases/",
  },
])("with updates off the WSL install downloads from the configured source ($source)", async (input) => {
  const dir = await mkdtemp(join(tmpdir(), "wsl-release-off-"))
  const policyPath = join(dir, "policy.json")
  const s3Path = join(dir, "updates-s3.json")
  const destination = join(dir, archive)
  await writeFile(policyPath, JSON.stringify(input.policy))
  await writeFile(s3Path, JSON.stringify(mirror))

  const settings = readUpdateSettings({
    network: await NetworkMode.read({ config: dir }, () => MachinePolicy.read({ file: policyPath, trusted: async () => true })),
    s3Path,
    feed: "https://bucket.store.example.test/",
    github: null,
    preference: null,
  })

  const seen: URL[] = []

  try {
    expect(settings.enabled).toBe(false)
    expect(
      await downloadWslRelease({
        version,
        sources: settings.sources,
        destination,
        keys,
        get: async (target) => {
          const url = new URL(target)
          seen.push(url)
          const file = url.pathname.split("/").at(-1)

          if (file === assets[0]) return new Response(checksum)

          if (file === assets[1]) return new Response(sign(null, Buffer.from(checksum), privateKey).toString("base64"))

          return new Response(bytes)
        },
      }),
    ).toBe(hash)
    expect(seen.map((url) => url.origin + url.pathname)).toEqual(
      assets.map((name) => `${input.release}${version}/${name}`),
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

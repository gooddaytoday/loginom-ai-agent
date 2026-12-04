import { expect, test } from "bun:test"
import { generateKeyPairSync } from "node:crypto"
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { signRelease } from "./update-feed"

test("the release CLI mirrors a signed kit to the acceptance prefix and verifies it without writes", async () => {
  const work = await mkdtemp(join(tmpdir(), "loginom-acceptance-mirror-"))
  const objects = new Map<string, { bytes: ArrayBuffer; cache: string }>()
  const writes: string[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname
      if (request.method === "PUT") {
        writes.push(path)
        objects.set(path, { bytes: await request.arrayBuffer(), cache: request.headers.get("cache-control") ?? "" })
        return new Response()
      }
      if (request.method !== "HEAD" && request.method !== "GET") return new Response(null, { status: 405 })
      const object = objects.get(path)
      if (!object) return new Response(null, { status: 404 })
      return new Response(request.method === "HEAD" ? null : object.bytes, {
        headers: { "content-length": String(object.bytes.byteLength), "cache-control": object.cache },
      })
    },
  })
  try {
    const version = "0.5.0"
    const kit = join(work, "signed")
    await mkdir(kit)
    const outputs = [
      ["latest.yml", "loginom-ai-agent-win.exe"],
      ["latest-linux.yml", "loginom-ai-agent-linux.AppImage"],
      ["latest-mac.yml", "loginom-ai-agent-mac.zip"],
    ] as const
    for (const [metadata, url] of outputs) {
      const bytes = new TextEncoder().encode(url)
      const sha512 = new Bun.CryptoHasher("sha512").update(bytes).digest("base64")
      await Bun.write(join(kit, url), bytes)
      await Bun.write(
        join(kit, metadata),
        Bun.YAML.stringify({ version, path: url, sha512, files: [{ url, sha512, size: bytes.length }] }),
      )
    }
    const sums = join(kit, "SHA256SUMS.txt")
    const writeSums = async () => {
      const names = (await readdir(kit)).filter((name) => name !== "SHA256SUMS.txt")
      const lines = await Promise.all(
        names.map(async (name) => {
          const bytes = await Bun.file(join(kit, name)).bytes()
          return `${new Bun.CryptoHasher("sha256").update(bytes).digest("hex")}  ${name}\n`
        }),
      )
      await Bun.write(sums, lines.join(""))
    }
    const pair = generateKeyPairSync("ed25519")
    const key = pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString()
    const publicKey = pair.publicKey.export({ format: "pem", type: "spki" }).toString()
    const pem = join(work, "public.pem")
    await Bun.write(pem, publicKey)
    await writeSums()
    await signRelease(kit, version, "0.4.4", key, [publicKey])
    await writeSums()

    const run = async (command: string) => {
      const child = Bun.spawn(
        [
          process.execPath,
          "--no-install",
          join(import.meta.dir, "update-feed.ts"),
          command,
          "--assets",
          kit,
          "--version",
          version,
          "--channel",
          "unstable",
          "--feed-base",
          "https://updates-loginom.s3.example.test/acceptance-050/",
          "--public-key",
          pem,
        ],
        {
          env: {
            HOME: work,
            LOGINOM_UPDATES_S3_BUCKET: "updates-loginom",
            LOGINOM_UPDATES_S3_ENDPOINT: server.url.origin,
            LOGINOM_UPDATES_S3_REGION: "ru-central-1",
            LOGINOM_UPDATES_S3_ACCESS_KEY: "fixture",
            LOGINOM_UPDATES_S3_SECRET_KEY: "fixture",
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      )
      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ])
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" })
      return stdout
    }
    expect(await run("mirror-release")).toBe("Release mirror: PASS\n")
    const names = await readdir(kit)
    const prefix = "/updates-loginom/acceptance-050"
    expect([...writes].sort()).toEqual(
      [
        ...names.map((name) => `${prefix}/releases/${version}/${name}`),
        ...outputs.flatMap(([name]) => [`${prefix}/unstable/${name}`, `${prefix}/unstable/${name}.sig`]),
      ].sort(),
    )
    const writesAfterMirror = writes.length
    expect(JSON.parse(await run("status"))).toMatchObject({ status: "PASS", version, channel: "unstable", assets: 9 })
    expect(writes).toHaveLength(writesAfterMirror)
  } finally {
    server.stop(true)
    await rm(work, { recursive: true, force: true })
  }
})

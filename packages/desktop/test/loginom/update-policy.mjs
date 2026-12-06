import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { createHash, generateKeyPairSync, sign, X509Certificate } from "node:crypto"
import { glob, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises"
import { createServer } from "node:https"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { promisify } from "node:util"

const desktop = resolve(import.meta.dirname, "../..")
const require = createRequire(import.meta.url)
const run = promisify(execFile)
const version = "2.3.1"
const archive = `loginom-ai-agent-cli-${version}-linux-x64.tar.gz`
const fixture = "signed fixture payload"
const digest = createHash("sha512").update(fixture).digest("base64")
const { publicKey, privateKey } = generateKeyPairSync("ed25519")
const signature = (bytes) => sign(null, Buffer.from(bytes), privateKey).toString("base64")

test(
  "Electron closes update bodies and clears staging when the policy changes",
  { skip: process.platform !== "linux", timeout: 60_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "upd-"))
    t.after(() => rm(root, { force: true, recursive: true }))
    const key = join(root, "key.pem")
    const cert = join(root, "cert.pem")
    await run("openssl", [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-keyout",
      key,
      "-out",
      cert,
    ])
    const certificate = new X509Certificate(await readFile(cert))
    const fingerprint = createHash("sha256")
      .update(certificate.publicKey.export({ type: "spki", format: "der" }))
      .digest("base64")
    await mkdir(join(root, "node_modules"))
    for (const [module, modules] of [
      ["electron-updater", desktop],
      ["effect", desktop],
      ["jsonc-parser", resolve(desktop, "../product")],
    ]) {
      await symlink(join(modules, "node_modules", module), join(root, "node_modules", module), "dir")
    }
    await writeFile(join(root, "package.json"), JSON.stringify({ main: "main.cjs", version: "2.3.0" }))
    await writeFile(join(root, "dev-app-update.yml"), "updaterCacheDirName: loginom-policy-test\n")
    await run(
      "bun",
      [
        "build",
        join(import.meta.dirname, "fixtures/update-policy.ts"),
        "--target=node",
        "--format=cjs",
        "--external=electron",
        "--external=electron-updater",
        "--external=electron-updater/*",
        "--external=effect",
        "--external=effect/*",
        "--external=jsonc-parser",
        "--define",
        `LOGINOM_AI_AGENT_UPDATE_TEST_PUBLIC_KEY=${JSON.stringify(publicKey.export({ type: "spki", format: "pem" }))}`,
        "--outfile",
        join(root, "main.cjs"),
      ],
      { cwd: desktop },
    )

    for (const scenario of ["manifest", "redirect", "deb", "AppImage", "wsl", "wsl-redirect", "AppImage-late", "AppImage-continue", "wsl-continue", "windows", "windows-redirect"]) {
      await t.test(scenario, { timeout: 12_000 }, async () => {
        const profile = await mkdtemp(join(root, "p-"))
        const policy = join(profile, "policy.json")
        const paths = []
        let changed = false
        const disconnected = Promise.withResolvers()
        const mutate = async (file, value) => {
          await writeFile(file + ".new", JSON.stringify(value))
          await rename(file + ".new", file)
        }

        const appImage = scenario.startsWith("AppImage")
        const continued = scenario.endsWith("-continue")
        const late = scenario === "AppImage-late"
        const installer = `loginom-ai-agent-${version}-linux-x64.${appImage ? "AppImage" : scenario}`
        const release = `/updates/releases/${version}/`
        const asset = `releases/${version}/${installer}`
        const manifest = `version: ${version}\nminSupportedVersion: 2.0.0\nfiles:\n  - url: ${asset}\n    sha512: ${digest}\npath: ${asset}\nsha512: ${digest}\n`
        const checksum = `${createHash("sha256").update(fixture).digest("hex")}  ${archive}\n`
        const metadata = "/updates/stable/latest-linux.yml"
        const redirects = scenario.endsWith("redirect")
        const windows = scenario.startsWith("windows")
        const wsl = scenario.startsWith("wsl")
        const manifestPath = windows ? "/updates/catalog" : wsl ? release + archive + ".sha256" : metadata
        const expected =
          redirects || scenario === "manifest"
            ? [manifestPath]
            : windows
              ? [manifestPath, "/updates/asset"]
              : [manifestPath, manifestPath + ".sig", release + (wsl ? archive : installer)]
        const server = createServer({ key: await readFile(key), cert: await readFile(cert) })
        const partial =
          windows ? "**/distro.wsl" : scenario === "deb" ? "**/.download" : appImage ? "**/temp-*.AppImage" : "cli.tar.gz"

        server.on("request", (request, response) => {
          const path = request.url
          paths.push(path)
          if (path === manifestPath && redirects) {
            void mutate(policy, { network: "device" }).then(
              () => response.writeHead(302, { Location: manifestPath + ".redirect" }).end(),
              (error) => response.destroy(error),
            )
            return
          }
          if (windows && path === manifestPath) {
            response.end(JSON.stringify({ ModernDistributions: { Debian: [{
              Name: "Debian",
              FriendlyName: "Debian",
              Amd64Url: { Url: "https://vendor.invalid/debian.wsl", Sha256: checksum.split(" ")[0] },
            }] } }))
            return
          }
          if (path === expected.at(-1) && (late || continued)) {
            if (late) return response.end(fixture)
            response.write(fixture.slice(0, 3))
            void mutate(policy, { feedUrl: feed.replace(/\/$/, "") }).then(
              () => response.end(fixture.slice(3)),
              (error) => response.destroy(error),
            )
            return
          }
          if (path === expected.at(-1)) {
            response.once("close", disconnected.resolve)
            response.writeHead(200, { "Content-Type": "application/octet-stream" })
            response.write(Buffer.alloc(128 * 1024, 97))
            void (async () => {
              if (scenario !== "manifest") {
                const signal = AbortSignal.timeout(5000)
                while (!(await Array.fromAsync(glob(partial, { cwd: profile }))).length)
                  await delay(10, undefined, { signal })
              }
              if (scenario === "wsl") await mutate(policy, { feedUrl: feed, network: "device" })
              else await mutate(join(profile, "loginom-ai-agent.jsonc"), { network: "device" })
              changed = true
            })().catch((error) => response.destroy(error))
            return
          }
          if (path === metadata) return response.end(manifest)
          if (path === metadata + ".sig") return response.end(signature(manifest))
          if (path === release + archive + ".sha256") return response.end(checksum)
          if (path === release + archive + ".sha256.sig") return response.end(signature(checksum))
          response.writeHead(404).end()
        })
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
        const feed = `https://127.0.0.1:${server.address().port}/updates/`
        await mutate(policy, continued ? { feedUrl: feed, network: "online" } : { feedUrl: feed })
        try {
          const { stdout, stderr } = await run(
            require("electron"),
            [
              "--no-sandbox",
              "--disable-background-networking",
              `--ignore-certificate-errors-spki-list=${fingerprint}`,
              `--user-data-dir=${profile}`,
              root,
            ],
            {
              timeout: 10_000,
              killSignal: "SIGKILL",
              env: {
                PATH: process.env.PATH,
                DISPLAY: process.env.DISPLAY,
                XAUTHORITY: process.env.XAUTHORITY,
                HOME: profile,
                XDG_CACHE_HOME: profile,
                XDG_CONFIG_HOME: profile,
                XDG_DATA_HOME: profile,
                XDG_STATE_HOME: profile,
                TMPDIR: profile,
                TEST_UPDATE_SCENARIO: scenario,
                ...(windows && { TEST_WINDOWS_FEED: feed }),
                ...(appImage && { APPIMAGE: join(profile, "old.AppImage") }),
              },
            },
          )
          assert.deepEqual(paths, expected)
          if (continued) {
            assert.match(stdout, /Update completed/, stderr)
            const file = wsl ? "cli.tar.gz" : `**/${installer}`
            const [downloaded] = await Array.fromAsync(glob(file, { cwd: profile }))
            assert.equal(await readFile(join(profile, downloaded), "utf8"), fixture)
            return
          }
          assert.match(
            stdout,
            /LOGINOM_UPDATE_SOURCES_CHANGED/,
            `Policy changed during the body: ${changed}\nRequests: ${paths.join(", ")}\n${stdout}\n${stderr}`,
          )
          if (!redirects && !late)
            await Promise.race([
              disconnected.promise,
              delay(1000).then(() => assert.fail("Update connection stayed open")),
            ])
          assert.deepEqual(await Array.fromAsync(glob(partial, { cwd: profile })), [])
          if (windows) assert.deepEqual(await Array.fromAsync(glob("handoff", { cwd: profile })), [])
          assert.deepEqual(await Array.fromAsync(glob(`**/${installer}`, { cwd: profile })), [])
          assert.deepEqual(await Array.fromAsync(glob("**/update-info.json", { cwd: profile })), [])
        } finally {
          server.closeAllConnections()
          await new Promise((resolve) => server.close(resolve))
        }
      })
    }
  },
)

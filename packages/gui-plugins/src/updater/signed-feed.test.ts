import { Predicate } from "effect"
import { expect, test } from "bun:test"
import { createHash, generateKeyPairSync, sign } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer, request } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NsisUpdater } from "electron-updater/out/NsisUpdater.js"
import { checkAutomaticUpdate, downloadSignedUpdate, loadSignedUpdate } from "./signed-feed"
import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
import { desktopUpdateNetwork, readUpdateBytes, readUpdateSettings, updateAssetUrl, updateTargetAllowed, UpdateHttpError } from "../update-feed"

const installedVersion = "0.4.4"

const nextVersion = "0.5.0"

const feed = "https://updates.s3.example.test/updates/"

const override = "https://admin.example.test/alternate/"

const github = { api: "https://api.example.test/releases", download: "https://download.example.test/assets/" }

const trusted = generateKeyPairSync("ed25519")

const foreign = generateKeyPairSync("ed25519")

const keys = [trusted.publicKey.export({ format: "pem", type: "spki" }).toString()]

const hash = createHash("sha512").update("fixture installer").digest("base64")

function manifest(target = `releases/${nextVersion}/loginom-ai-agent-win-x64.exe`, version = nextVersion) {
  return `version: ${version}\nminSupportedVersion: ${installedVersion}\nfiles:\n  - url: ${target}\n    sha512: ${hash}\npath: ${target}\nsha512: ${hash}\n`
}

test.each([
  { name: "trusted signature offers N+1 to 0.4.4", path: "/updates/stable", offered: nextVersion },
  { name: "trusted signature offers N+1 to 0.4.5", installed: "0.4.5", path: "/updates/stable", offered: nextVersion },
  { name: "foreign signature refuses N+1", path: "/updates/stable", signer: foreign, error: "SIGNATURE_INVALID" },
  { name: "changed bytes refuse N+1", path: "/updates/stable", tamper: true, error: "SIGNATURE_INVALID" },
  {
    name: "a signed OpenCode target is refused",
    path: "/updates/stable",
    target: `releases/${nextVersion}/opencode-desktop-win-x64.exe`,
    error: "TARGET_INVALID",
  },
  {
    name: "a signed cross-origin target is refused",
    path: "/updates/stable",
    target: `https://other.example.test/releases/${nextVersion}/loginom-ai-agent-win-x64.exe`,
    error: "TARGET_INVALID",
  },
  {
    name: "a signed traversing target is refused",
    path: "/updates/stable",
    target: `../stable/${nextVersion}/loginom-ai-agent-win-x64.exe`,
    error: "TARGET_INVALID",
  },
  {
    name: "an installed release is not offered again",
    path: "/updates/stable",
    version: installedVersion,
    target: `releases/${installedVersion}/loginom-ai-agent-win-x64.exe`,
  },
  {
    name: "an older signed release cannot downgrade",
    path: "/updates/stable",
    version: "0.4.2",
    target: "releases/0.4.2/loginom-ai-agent-win-x64.exe",
  },
  { name: "updates off makes no requests", policy: { updates: "off" } },
  { name: "device mode disables even the policy feed", network: "device", policy: { feedUrl: override } },
  { name: "retired organization value leaves the default feed usable", network: "organization", path: "/updates/stable", offered: nextVersion },
  {
    name: "a profile restricted to the intranet uses the machine feed",
    network: "intranet",
    githubStatus: 200,
    policy: { updates: "on", channel: "unstable", feedUrl: override },
    path: "/alternate/unstable",
    offered: nextVersion,
  },
  { name: "invalid policy fails closed", policy: { updates: "false" }, error: "POLICY_INVALID" },
  {
    name: "device mode in policy denies a valid feed even for an online profile",
    network: "online",
    policy: { network: "device", feedUrl: override },
  },
  {
    name: "organization mode in policy denies all update requests",
    policy: { network: "organization", feedUrl: override },
    error: "POLICY_INVALID",
  },
  {
    name: "machine intranet policy overrides a device profile and offers the signed update from its feed only",
    network: "device",
    githubStatus: 200,
    policy: { network: "intranet", feedUrl: override },
    path: "/alternate/stable",
    offered: nextVersion,
  },
  {
    name: "machine intranet policy without a feed blocks built-in sources",
    policy: { network: "intranet" },
  },
  {
    name: "machine intranet policy with an invalid feed blocks built-in sources",
    policy: { network: "intranet", feedUrl: "http://admin.example.test/feed" },
    error: "POLICY_INVALID",
  },
  {
    name: "machine online policy overrides an intranet profile and uses the built-in feed",
    network: "intranet",
    policy: { network: "online" },
    path: "/updates/stable",
    offered: nextVersion,
  },
  { name: "the imported preference is used", preference: "unstable", path: "/updates/unstable", offered: nextVersion },
  {
    name: "policy overrides the imported preference and built-in sources",
    preference: "stable",
    policy: { updates: "on", channel: "unstable", feedUrl: override },
    path: "/alternate/unstable",
    offered: nextVersion,
  },
  { name: "GitHub precedes its S3 mirror", githubStatus: 200, path: `/assets/v${nextVersion}`, offered: nextVersion },
  {
    name: "GitHub transport failure falls back to signed S3",
    githubStatus: 503,
    path: "/stable",
    offered: nextVersion,
  },
  {
    name: "GitHub signature failure does not fall back",
    githubStatus: 200,
    path: `/assets/v${nextVersion}`,
    signer: foreign,
    error: "SIGNATURE_INVALID",
  },
  { name: "an absent GitHub release does not fall back", githubStatus: 404 },
])(
  "UPDATE-01: $name",
  async ({ path, offered, signer, tamper, policy, preference, error, target, version, githubStatus, network, installed = installedVersion }) => {
    const root = mkdtempSync(join(tmpdir(), "loginom-updates-"))
    const policyPath = join(root, "policy.json")
    const s3Path = join(root, "updates-s3.json")

    if (policy) writeFileSync(policyPath, JSON.stringify(policy))

    if (network) writeFileSync(join(root, "loginom-ai-agent.jsonc"), JSON.stringify({ network }))
    writeFileSync(
      s3Path,
      JSON.stringify({
        endpoint: "https://s3.example.test",
        region: "fixture",
        bucket: "updates",
        accessKeyId: "fixture:reader",
        secretAccessKey: "fixture-only",
      }),
    )
    const yaml = manifest(target, version)
    const signature = sign(null, Buffer.from(yaml), (signer ?? trusted).privateKey).toString("base64")
    const observed: string[] = []

    const server = createServer((req, response) => {
      const url = new URL(req.url ?? "", "http://127.0.0.1")
      const pathname = url.pathname
      observed.push(pathname)

      if (pathname === "/releases/latest" && githubStatus)
        return response
          .writeHead(githubStatus)
          .end(JSON.stringify({ tag_name: `v${nextVersion}`, draft: false, prerelease: false }))

      if (
        (pathname.startsWith("/stable/") || pathname.startsWith("/updates/")) &&
        !url.searchParams.has("X-Amz-Signature")
      )
        return response.writeHead(403).end()

      if (pathname === `${path}/latest.yml`) return response.end(tamper ? `${yaml}\n` : yaml)

      if (pathname === `${path}/latest.yml.sig`) return response.end(signature)
      response.writeHead(404).end()
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const address = server.address()

    if (!address || Predicate.isString(address)) throw Error("Expected a TCP fixture")

    const updater = new NsisUpdater(null, {
      version: installed,
      name: "fixture desktop",
      isPackaged: true,
      appUpdateConfigPath: join(root, "app-update.yml"),
      userDataPath: root,
      baseCachePath: root,
      whenReady: async () => {},
      relaunch: () => {},
      quit: () => {},
      onQuit: () => {},
    })

    updater.autoDownload = false
    updater.logger = null
    const emitted: string[] = []
    updater.on("update-available", (info) => emitted.push(info.version))

    const check = async () => {
      const settings = readUpdateSettings({
        policyPath,
        network: await NetworkMode.read(root),
        s3Path,
        feed: githubStatus ? null : feed,
        preference,
        github: githubStatus || (policy && "feedUrl" in policy) ? github : null,
      })

      if (!settings.enabled) return undefined

      const selected = await loadSignedUpdate({
        sources: settings.sources,
        currentVersion: installed,
        file: "latest.yml",
        keys,
        read: (url, timeout) =>
          readUpdateBytes(
            url,
            (url) => {
              const { pathname, search } = new URL(url)

              return request({ hostname: "127.0.0.1", port: address.port, path: pathname + search })
            },
            timeout,
          ),
      })

      return selected && (await checkAutomaticUpdate(updater, selected, false))?.info.version
    }

    try {
      if (error) await expect(check()).rejects.toThrow(`LOGINOM_UPDATE_${error}`)
      else expect(await check()).toBe(offered)
      expect(emitted).toEqual(offered ? [offered] : [])
      expect(observed).toEqual([
        ...(githubStatus && !(policy && "feedUrl" in policy) ? ["/releases/latest"] : []),
        ...(path ? [`${path}/latest.yml`, `${path}/latest.yml.sig`] : []),
      ])
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(root, { recursive: true, force: true })
    }
  },
)

// Owner decision policy-feed-redirects. The same check guards redirects of metadata and WSL reads (update-request.ts)
// and every request of the updater session, including electron-updater's installer download (platform.ts).
const policyFeed = "https://corp.example.test/loginom"

function policySources(policy?: { feedUrl: string }) {
  const root = mkdtempSync(join(tmpdir(), "loginom-update-sources-"))

  try {
    if (policy) writeFileSync(join(root, "policy.json"), JSON.stringify(policy))
    writeFileSync(
      join(root, "updates-s3.json"),
      JSON.stringify({
        endpoint: "https://s3.example.test",
        region: "fixture",
        bucket: "updates",
        accessKeyId: "fixture:reader",
        secretAccessKey: "fixture-only",
      }),
    )

    return readUpdateSettings({
      policyPath: join(root, "policy.json"),
      s3Path: join(root, "updates-s3.json"),
      feed: null,
      github,
      preference: null,
    }).sources
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const outsidePolicyFeed = [
  "https://other.example.test/loginom/stable/latest.yml",
  "https://corp.example.test/elsewhere/latest.yml",
  "https://corp.example.test/loginom-x/stable/latest.yml",
  "https://corp.example.test:8443/loginom/stable/latest.yml",
  "http://corp.example.test/loginom/stable/latest.yml",
  "https://reader@corp.example.test/loginom/stable/latest.yml",
]

test("UPDATE-01: a machine-policy feed refuses metadata redirects outside it", () => {
  const sources = policySources({ feedUrl: policyFeed })
  expect(sources).toEqual([{ kind: "policy", feed: `${policyFeed}/stable/`, base: `${policyFeed}/` }])
  const [source] = sources

  expect([
    updateAssetUrl(source, `${policyFeed}/stable/`, "latest.yml"),
    updateAssetUrl(source, `${policyFeed}/stable/`, "latest.yml.sig"),
    `${policyFeed}/mirror/latest.yml`,
  ].filter((url) => !updateTargetAllowed(url, source))).toEqual([])
  expect(outsidePolicyFeed.filter((url) => updateTargetAllowed(url, source))).toEqual([])
})

test("UPDATE-01: a machine-policy feed refuses installer and WSL archive redirects outside it", () => {
  const [source] = policySources({ feedUrl: policyFeed })
  const installer = `loginom-ai-agent-${nextVersion}-win-x64.exe`

  expect(
    [
      updateAssetUrl(source, `${policyFeed}/stable/`, `releases/${nextVersion}/${installer}`),
      updateAssetUrl(
        source,
        `${policyFeed}/stable/`,
        `releases/${nextVersion}/loginom-ai-agent-cli-${nextVersion}-linux-x64.tar.gz`,
      ),
      `${policyFeed}/blobs/${installer}`,
    ].filter((url) => !updateTargetAllowed(url, source)),
  ).toEqual([])
  expect(
    [
      `https://other.example.test/files/${installer}`,
      `https://corp.example.test/outside/${installer}`,
      ...outsidePolicyFeed,
    ].filter((url) => updateTargetAllowed(url, source)),
  ).toEqual([])
})

test.each(["matching", "different version", "different digest", "managed"] as const)(
  "a 503 on the approved installer only retries a matching signed mirror (%s)",
  async (scenario) => {
    const sources = policySources(scenario === "managed" ? { feedUrl: policyFeed } : undefined)
    const mirror = "updates.s3.example.test"
    const requests: string[] = []

    const load = (candidates: typeof sources) =>
      loadSignedUpdate({
        sources: candidates,
        file: "latest.yml",
        currentVersion: installedVersion,
        keys,
        read: async (target) => {
          const url = new URL(target)
          requests.push(url.hostname)

          if (url.pathname === "/releases/latest")
            return Buffer.from(JSON.stringify({ tag_name: `v${nextVersion}`, draft: false, prerelease: false }))

          const version = url.hostname === mirror && scenario === "different version" ? "0.5.1" : nextVersion

          const digest = url.hostname === mirror && scenario === "different digest"
            ? createHash("sha512").update("different installer").digest("base64")
            : hash

          const yaml = Buffer.from(
            manifest(`releases/${version}/loginom-ai-agent-probe.deb`, version).replaceAll(hash, digest),
          )

          return url.pathname.endsWith(".sig") ? Buffer.from(sign(null, yaml, trusted.privateKey).toString("base64")) : yaml
        },
      })

    const selected = await load(sources)

    if (!selected) throw Error("Expected an update offer")

    requests.length = 0

    const download = downloadSignedUpdate({
      selected,
      fallback: () => load(sources.filter((source) => source.kind !== "github")),
      download: async (release) => {
        const url = new URL(release.url("releases/" + nextVersion + "/loginom-ai-agent-probe.deb"))
        requests.push(url.hostname)

        if (url.hostname !== mirror) throw new UpdateHttpError(503)

        return "fixture installer"
      },
    })

    if (scenario === "matching") {
      expect(await download).toBe("fixture installer")
      expect(requests).toEqual(["download.example.test", mirror, mirror, mirror])
    } else if (scenario === "managed") {
      await expect(download).rejects.toThrow("LOGINOM_UPDATE_FEED_HTTP_503")
      expect(requests).toEqual(["corp.example.test"])
    } else {
      await expect(download).rejects.toThrow("LOGINOM_UPDATE_MANIFEST_MISMATCH")
      expect(requests).toEqual(["download.example.test", mirror, mirror])
    }
  },
)

test("UPDATE-01: without a machine policy GitHub may redirect to its CDN", () => {
  const sources = policySources()
  const cdn = `https://release-assets.githubusercontent.example.test/1/loginom-ai-agent-${nextVersion}-win-x64.exe?sig=x`

  expect(sources.map((source) => source.kind)).toEqual(["github", "s3"])
  expect(sources.filter((source) => !updateTargetAllowed(cdn, source))).toEqual([])
})

test("the updater reads the configured service profile and policy on each operation", async () => {
  const root = mkdtempSync(join(tmpdir(), "loginom-update-profile-"))

  try {
    const config = join(root, "config")
    const state = join(root, "state")
    const profile = join(root, "profile")
    const policyPath = join(root, "policy.json")

    for (const dir of [config, state, profile]) mkdirSync(dir)
    writeFileSync(join(config, "loginom-ai-agent.json"), '{"network":"online"}')
    writeFileSync(join(state, "service-desktop.json"), JSON.stringify({ env: { LOGINOM_AI_AGENT_CONFIG_DIR: profile } }))
    const file = join(profile, "loginom-ai-agent.jsonc")

    const check = async () => readUpdateSettings({
      policyPath,
      s3Path: join(root, "updates-s3.json"),
      feed,
      github,
      preference: null,
      network: await desktopUpdateNetwork(config, state),
    })

    expect((await check()).sources.map((source) => source.kind)).toEqual(["github", "s3"])
    writeFileSync(file, '{ "network": "device" }')
    expect(await check()).toMatchObject({ blocked: "device", enabled: false, sources: [] })
    writeFileSync(file, '{ "network": "intranet" }')
    expect(await check()).toMatchObject({ network: "intranet", enabled: false, sources: [] })
    writeFileSync(policyPath, JSON.stringify({ feedUrl: override }))
    expect(await check()).toMatchObject({
      enabled: true,
      sources: [{ kind: "policy", feed: override + "stable/", base: override }],
    })
    writeFileSync(policyPath, JSON.stringify({ network: "device", feedUrl: override }))
    expect(await check()).toMatchObject({ blocked: "device", enabled: false, sources: [] })
    writeFileSync(policyPath, "{invalid}")
    await expect(check()).rejects.toThrow("LOGINOM_UPDATE_POLICY_INVALID")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

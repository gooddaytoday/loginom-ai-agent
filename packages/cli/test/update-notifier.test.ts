import { describe, expect, test } from "bun:test"
import { generateKeyPairSync, sign } from "node:crypto"
import { existsSync } from "node:fs"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { MachinePolicy } from "@loginom-ai-agent/product/policy"
import { UpdateNotifier } from "../src/update-notifier"

// Loginom AI Agent (B2.7d): the cases of 0.4 `test/cli/update-notifier.test.ts` (`v0.4.0:packages/opencode`). The feed is
// a local server; every request goes through `request`, which records it and refuses any host but the local one, so a
// notifier that asked another feed (opencode.ai) fails here without leaving the machine.
const source = path.resolve(import.meta.dir, "../src/update-notifier.ts")
const primary = generateKeyPairSync("ed25519")
const backup = generateKeyPairSync("ed25519")
const publicKeys = [primary, backup].map((key) => key.publicKey.export({ type: "spki", format: "pem" }).toString())
const manifest = {
  version: "0.4.0",
  minSupportedVersion: "0.3.0",
  downloads: {
    "linux-x64": { url: "0.4.0/cli-linux.tar.gz", sha256: "ab".repeat(32) },
    "win32-x64": { url: "0.4.0/cli-windows.zip", sha256: "cd".repeat(32) },
    "darwin-arm64": { url: "0.4.0/cli-mac.tar.gz", sha256: "ef".repeat(32) },
  },
}

async function fixture(
  options: {
    value?: unknown
    key?: typeof primary
    invalid?: boolean
    tamper?: boolean
    status?: number
    redirect?: (pathname: string) => string | undefined
  } = {},
) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "loginom-update-notifier-"))
  const requests: string[] = []
  const asked: string[] = []
  const output: string[] = []
  const bytes = JSON.stringify(options.value ?? manifest, null, 2) + "\n"
  const signature = sign(null, Buffer.from(bytes), (options.key ?? primary).privateKey).toString("base64")
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const route = new URL(request.url).pathname
      requests.push(route)
      const redirect = options.redirect?.(route)
      if (redirect) return new Response(null, { status: 302, headers: { Location: redirect } })
      if (options.status) return new Response(null, { status: options.status })
      return new Response(
        route.endsWith(".sig") ? (options.invalid ? "bad signature" : signature) : bytes + (options.tamper ? " " : ""),
      )
    },
  })
  const input = {
    data: path.join(root, "data"),
    config: path.join(root, "config"),
    policyFile: path.join(root, "policy.json"),
    feed: `${server.url}feed/`.replace(/^http:/, "https:"),
    current: "0.3.9",
    platform: "linux" as NodeJS.Platform,
    arch: "x64",
    env: {},
    isTTY: true,
    publicKeys,
    // Test HTTPS URL validation independently of TLS trust using a local HTTP fixture transport.
    request: (url: URL, init: RequestInit) => {
      asked.push(url.href)
      if (url.hostname !== "127.0.0.1") return Promise.reject(new Error(`unexpected host: ${url.href}`))
      return fetch(url.href.replace(/^https:/, "http:"), init)
    },
    write: (text: string) => {
      output.push(text)
    },
  }
  await fs.mkdir(input.data)
  await fs.mkdir(input.config)
  return {
    input,
    requests,
    asked,
    output,
    async [Symbol.asyncDispose]() {
      await server.stop(true)
      await fs.rm(root, { recursive: true, force: true })
    },
  }
}

// Runs the notifier in its own Bun process, with `defines` applied by the runtime transpiler as the build applies them.
async function child(
  input: Record<string, unknown>,
  host: string,
  options: { defines?: Record<string, string>; env?: Record<string, string> } = {},
) {
  const process_ = Bun.spawn(
    [
      process.execPath,
      ...Object.entries(options.defines ?? {}).flatMap(([name, value]) => [
        "--define",
        `${name}=${JSON.stringify(value)}`,
      ]),
      "--eval",
      `
      import { UpdateNotifier } from ${JSON.stringify(source)};
      await UpdateNotifier.notify({ ...${JSON.stringify(input)},
        request: (url, init) => url.hostname === ${JSON.stringify(host)}
          ? fetch(url.href.replace(/^https:/, 'http:'), init)
          : Promise.reject(new Error('unexpected host: ' + url.href)),
      });
    `,
    ],
    { env: { ...process.env, ...options.env }, stdout: "pipe", stderr: "pipe" },
  )
  const [code, stdout, stderr] = await Promise.all([
    process_.exited,
    new Response(process_.stdout).text(),
    new Response(process_.stderr).text(),
  ])
  return { code, stdout, stderr }
}

describe("signed CLI update notifier", () => {
  test("rejects HTTP feed before requests or timestamp writes", async () => {
    await using f = await fixture()
    await UpdateNotifier.notify({ ...f.input, feed: f.input.feed.replace(/^https:/, "http:") })
    expect(f.requests).toEqual([])
    expect(f.output).toEqual([])
    expect(await fs.readdir(f.input.data)).toEqual([])
  })

  test("rejects HTTP download even with a valid signature", async () => {
    await using f = await fixture({
      value: {
        ...manifest,
        downloads: {
          "linux-x64": { url: "http://downloads.example.invalid/cli.tar.gz", sha256: "ab".repeat(32) },
        },
      },
    })
    await UpdateNotifier.notify(f.input)
    expect(f.requests).toHaveLength(2)
    expect(f.output).toEqual([])
  })

  test("new release produces exactly one line with the platform download, asking only the product feed", async () => {
    await using f = await fixture()
    await UpdateNotifier.notify(f.input)
    expect(f.requests.toSorted()).toEqual(["/feed/stable/cli.json", "/feed/stable/cli.json.sig"])
    expect(f.asked.toSorted()).toEqual([`${f.input.feed}stable/cli.json`, `${f.input.feed}stable/cli.json.sig`])
    expect(f.output).toEqual([`Доступно обновление CLI до версии 0.4.0. Скачать: ${f.input.feed}stable/0.4.0/cli-linux.tar.gz\n`])
  })

  for (const current of ["0.4.0", "0.5.0"]) {
    test(`no notice when current is ${current}`, async () => {
      await using f = await fixture()
      await UpdateNotifier.notify({ ...f.input, current })
      expect(f.output).toEqual([])
    })
  }

  test("a source build (version local) asks nothing", async () => {
    await using f = await fixture()
    await UpdateNotifier.notify({ ...f.input, current: "local" })
    expect(f.asked).toEqual([])
    expect(f.output).toEqual([])
  })

  test("updates can cross major versions", async () => {
    await using f = await fixture({ value: { ...manifest, version: "1.0.0" } })
    await UpdateNotifier.notify(f.input)
    expect(f.output[0]).toContain("Доступно обновление CLI до версии 1.0.0")
  })

  test("versions compare by number, not by text", async () => {
    await using f = await fixture({ value: { ...manifest, version: "0.10.0" } })
    await UpdateNotifier.notify(f.input)
    expect(f.output[0]).toContain("Доступно обновление CLI до версии 0.10.0")
  })

  test("unsupported release has a prominent warning on the same line", async () => {
    await using f = await fixture()
    await UpdateNotifier.notify({ ...f.input, current: "0.2.9" })
    expect(f.output).toHaveLength(1)
    expect(f.output[0]).toStartWith("Текущая версия CLI больше не поддерживается сервером. Обновите CLI.")
    expect(f.output[0].trim().split("\n")).toHaveLength(1)
  })

  test("accepts the backup key", async () => {
    await using f = await fixture({ key: backup })
    await UpdateNotifier.notify(f.input)
    expect(f.output).toHaveLength(1)
  })

  test("rejects a signature from an unknown key", async () => {
    await using f = await fixture({ key: generateKeyPairSync("ed25519") })
    await UpdateNotifier.notify(f.input)
    expect(f.output).toEqual([])
  })

  test("trusts only the product keys by default", async () => {
    await using f = await fixture()
    const { publicKeys, ...input } = f.input
    await UpdateNotifier.notify(input)
    expect(f.requests).toHaveLength(2)
    expect(f.output).toEqual([])
  })

  test("rejects malformed signature", async () => {
    await using f = await fixture({ invalid: true })
    await UpdateNotifier.notify(f.input)
    expect(f.output).toEqual([])
  })

  test("verifies exact bytes, including insignificant JSON whitespace", async () => {
    await using f = await fixture({ tamper: true })
    await UpdateNotifier.notify(f.input)
    expect(f.output).toEqual([])
  })

  test("a damaged timestamp does not permanently disable checks", async () => {
    await using f = await fixture()
    await Bun.write(path.join(f.input.data, "update-notifier.json"), "{")
    await UpdateNotifier.notify(f.input)
    expect(f.output).toHaveLength(1)
  })

  test("build-time feed and version are used without runtime overrides", async () => {
    await using f = await fixture()
    const { feed, current, request, write, ...input } = f.input
    const result = await child(input, "127.0.0.1", {
      defines: { LOGINOM_AI_AGENT_UPDATE_FEED: feed, LOGINOM_AI_AGENT_VERSION: "0.3.9" },
    })
    expect(result).toEqual({
      code: 0,
      stdout: "",
      stderr: `Доступно обновление CLI до версии 0.4.0. Скачать: ${feed}stable/0.4.0/cli-linux.tar.gz\n`,
    })
    expect(f.requests).toHaveLength(2)
  })

  test("fixture transport respects proxy environment without querying the feed host directly", async () => {
    await using f = await fixture()
    const { request, write, ...input } = f.input
    const proxy = new URL(f.input.feed).origin.replace(/^https:/, "http:")
    const result = await child({ ...input, feed: "https://updates.example.invalid/feed/" }, "updates.example.invalid", {
      env: {
        HTTP_PROXY: proxy,
        http_proxy: proxy,
        HTTPS_PROXY: proxy,
        https_proxy: proxy,
        NO_PROXY: "",
        no_proxy: "",
      },
    })
    expect(result).toEqual({
      code: 0,
      stdout: "",
      stderr: "Доступно обновление CLI до версии 0.4.0. Скачать: https://updates.example.invalid/feed/stable/0.4.0/cli-linux.tar.gz\n",
    })
    expect(f.requests).toHaveLength(2)
  })

  test("checks at most daily, including failed checks", async () => {
    await using f = await fixture({ invalid: true })
    const now = 1_800_000_000_000
    await UpdateNotifier.notify({ ...f.input, now })
    await UpdateNotifier.notify({ ...f.input, now: now + 86_400_000 - 1 })
    expect(f.requests).toHaveLength(2)
    await UpdateNotifier.notify({ ...f.input, now: now + 86_400_000 })
    expect(f.requests).toHaveLength(4)
    expect(await fs.readdir(f.input.data)).toEqual(["update-notifier.json"])
  })

  for (const override of [
    { isTTY: false },
    { feed: "" },
    { env: { CI: "true" } },
    { env: { CONTINUOUS_INTEGRATION: "1" } },
    { env: { GITHUB_ACTIONS: "true" } },
    { env: { TF_BUILD: "True" } },
    { env: { LOGINOM_AI_AGENT_NO_UPDATE_NOTIFIER: "1" } },
  ]) {
    test(`disabled without network or data writes: ${JSON.stringify(override)}`, async () => {
      await using f = await fixture()
      await UpdateNotifier.notify({ ...f.input, ...override })
      expect(f.asked).toEqual([])
      expect(f.output).toEqual([])
      expect(await fs.readdir(f.input.data)).toEqual([])
    })
  }

  test("a build without a product feed asks nobody, whatever the environment says", async () => {
    await using f = await fixture()
    const { feed, ...input } = f.input
    await UpdateNotifier.notify({ ...input, env: { LOGINOM_AI_AGENT_UPDATE_FEED: feed } })
    expect(f.asked).toEqual([])
    expect(f.output).toEqual([])
    expect(await fs.readdir(f.input.data)).toEqual([])
  })

  test("machine policy off overrides the CLI config", async () => {
    await using f = await fixture()
    const policy = MachinePolicy.parse('{"updates":"off","channel":"unstable"}', f.input.policyFile)
    await Bun.write(path.join(f.input.config, "updates.json"), JSON.stringify({ channel: "stable" }))
    await UpdateNotifier.notify({ ...f.input, policy })
    expect(f.asked).toEqual([])
    expect(f.output).toEqual([])
    expect(await fs.readdir(f.input.data)).toEqual([])
  })

  // Loginom AI Agent (B2.8): the network mode is the `network` key of the profile's global config.
  test("«Только этот компьютер» checks for no updates", async () => {
    await using f = await fixture()
    await Bun.write(path.join(f.input.config, "loginom-ai-agent.json"), JSON.stringify({ network: "device" }))
    await UpdateNotifier.notify(f.input)
    expect(f.asked).toEqual([])
    expect(f.output).toEqual([])
    expect(await fs.readdir(f.input.data)).toEqual([])
  })

  test("the administrator's closed mode wins over the CLI preference", async () => {
    await using f = await fixture()
    await Bun.write(path.join(f.input.config, "loginom-ai-agent.json"), '{"network":"online"}')
    const policy = MachinePolicy.parse('{"network":"intranet"}', f.input.policyFile)
    await UpdateNotifier.notify({ ...f.input, policy })
    expect(f.asked).toEqual([])
    expect(await fs.readdir(f.input.data)).toEqual([])
  })

  test("«Интернет» asks the product feed", async () => {
    await using f = await fixture()
    await Bun.write(path.join(f.input.config, "loginom-ai-agent.json"), JSON.stringify({ network: "online" }))
    await UpdateNotifier.notify(f.input)
    expect(f.requests).toContain("/feed/stable/cli.json")
    expect(f.output).toHaveLength(1)
  })

  test("the machine feed replaces the built-in feed and also works without one", async () => {
    await using builtIn = await fixture()
    await using managed = await fixture()
    await Bun.write(builtIn.input.policyFile, JSON.stringify({ network: "online", feedUrl: managed.input.feed }))

    for (const feed of [builtIn.input.feed, ""]) {
      await UpdateNotifier.notify({ ...builtIn.input, feed })
      expect(builtIn.requests).toEqual([])
      expect(managed.requests.splice(0).toSorted()).toEqual(["/feed/stable/cli.json", "/feed/stable/cli.json.sig"])
      expect(builtIn.output.splice(0)).toEqual([
        `Доступно обновление CLI до версии 0.4.0. Скачать: ${managed.input.feed}stable/0.4.0/cli-linux.tar.gz\n`,
      ])
      await fs.unlink(path.join(builtIn.input.data, "update-notifier.json"))
    }
  })

  test.each([
    { name: "device", network: "device", feedUrl: true },
    { name: "profile device with a feed and no machine mode", profile: "device", feedUrl: true },
    { name: "profile device with machine online", profile: "device", network: "online", feedUrl: true },
    { name: "reserved machine intranet mode with a feed", network: "intranet", feedUrl: true },
    { name: "reserved machine intranet mode without a feed", network: "intranet" },
    { name: "intranet with a non-HTTPS feed", network: "intranet", feedUrl: "http://example.test/updates/" },
    { name: "invalid mode", network: "organization", feedUrl: true },
  ])("effective policy makes no requests ($name)", async ({ network, feedUrl, profile }) => {
    await using f = await fixture()
    if (profile) await Bun.write(path.join(f.input.config, "loginom-ai-agent.json"), JSON.stringify({ network: profile }))
    await Bun.write(f.input.policyFile, JSON.stringify({ network, feedUrl: feedUrl === true ? f.input.feed : feedUrl }))
    await UpdateNotifier.notify(f.input)
    expect(f.asked).toEqual([])
    expect(f.output).toEqual([])
    expect(await fs.readdir(f.input.data)).toEqual([])
  })

  test.each(["origin", "directory"])("a signed machine-feed notice drops an installer outside its %s", async (boundary) => {
    await using other = await fixture()
    await using f = await fixture({
      value: {
        ...manifest,
        downloads: {
          "linux-x64": {
            ...manifest.downloads["linux-x64"],
            url:
              boundary === "origin" ? new URL("installer.tar.gz", other.input.feed).href : "/feed-outside/install.tar.gz",
          },
        },
      },
    })
    await Bun.write(f.input.policyFile, JSON.stringify({ feedUrl: f.input.feed }))
    await UpdateNotifier.notify(f.input)
    expect(f.requests.toSorted()).toEqual(["/feed/stable/cli.json", "/feed/stable/cli.json.sig"])
    expect(other.requests).toEqual([])
    expect(f.output).toEqual([])
  })

  test("a machine feed follows metadata and signature redirects within its directory", async () => {
    await using f = await fixture({
      redirect: (route) => route.startsWith("/feed/stable/") ? "../mirror/" + path.posix.basename(route) : undefined,
    })
    await Bun.write(f.input.policyFile, JSON.stringify({ feedUrl: f.input.feed }))

    await UpdateNotifier.notify(f.input)

    expect(f.requests.toSorted()).toEqual([
      "/feed/mirror/cli.json",
      "/feed/mirror/cli.json.sig",
      "/feed/stable/cli.json",
      "/feed/stable/cli.json.sig",
    ])
    expect(f.output).toEqual([`Доступно обновление CLI до версии 0.4.0. Скачать: ${f.input.feed}stable/0.4.0/cli-linux.tar.gz\n`])
  })

  test.each(["directory", "origin", "scheme"])("a machine feed stops a redirect across its %s boundary", async (boundary) => {
    await using other = await fixture()
    await using f = await fixture({
      redirect: (route) => {
        if (route !== "/feed/stable/cli.json") return
        if (boundary === "origin") return new URL("moved.json", other.input.feed).href
        if (boundary === "scheme") return new URL("moved.json", f.input.feed).href.replace(/^https:/, "http:")
        return "/feed-other/moved.json"
      },
    })
    await Bun.write(f.input.policyFile, JSON.stringify({ feedUrl: f.input.feed }))

    await UpdateNotifier.notify(f.input)

    expect(f.asked.every((url) => url.startsWith(f.input.feed + "stable/"))).toBe(true)
    expect(f.requests).toContain("/feed/stable/cli.json")
    expect(other.requests).toEqual([])
    expect(f.output).toEqual([])
  })

  test("a policy feed change stops a pending redirect and allows a check of the new feed", async () => {
    await using previous = await fixture({
      redirect: (route) => route === "/feed/stable/cli.json" ? "moved.json" : undefined,
    })
    await using next = await fixture()
    await Bun.write(previous.input.policyFile, JSON.stringify({ feedUrl: previous.input.feed }))

    await UpdateNotifier.notify({
      ...previous.input,
      request: async (url, init) => {
        const response = await previous.input.request(url, init)
        if (response.status === 302)
          await Bun.write(previous.input.policyFile, JSON.stringify({ feedUrl: next.input.feed }))
        return response
      },
    })

    expect(previous.requests).toEqual(["/feed/stable/cli.json"])
    expect(next.requests).toEqual([])
    expect(previous.output).toEqual([])
    expect(await fs.readdir(previous.input.data)).toEqual([])

    await UpdateNotifier.notify(previous.input)

    expect(next.requests.toSorted()).toEqual(["/feed/stable/cli.json", "/feed/stable/cli.json.sig"])
    expect(previous.output[0]).toContain(next.input.feed)
  })

  test("a machine feed stops after five consecutive redirects", async () => {
    await using f = await fixture({
      redirect: (route) => {
        if (route.endsWith(".sig")) return
        const hop = /^\/feed\/stable\/hop-(\d+)$/.exec(route)
        return "hop-" + (hop ? Number(hop[1]) + 1 : 1)
      },
    })
    await Bun.write(f.input.policyFile, JSON.stringify({ feedUrl: f.input.feed }))

    await UpdateNotifier.notify(f.input)

    expect(f.requests.filter((route) => route.startsWith("/feed/stable/hop-"))).toEqual(
      [1, 2, 3, 4, 5].map((hop) => `/feed/stable/hop-${hop}`),
    )
    expect(f.output).toEqual([])
  })

  test("policy channel overrides CLI channel", async () => {
    await using f = await fixture()
    const policy = MachinePolicy.parse('{"channel":"unstable"}', f.input.policyFile)
    await Bun.write(path.join(f.input.config, "updates.json"), JSON.stringify({ channel: "stable" }))
    await UpdateNotifier.notify({ ...f.input, policy })
    expect(f.requests).toContain("/feed/unstable/cli.json")
    expect(f.output[0]).toContain("/feed/unstable/0.4.0/")
  })

  test("CLI channel is used when policy does not select one", async () => {
    await using f = await fixture()
    await Bun.write(path.join(f.input.config, "updates.json"), JSON.stringify({ channel: "unstable" }))
    await UpdateNotifier.notify(f.input)
    expect(f.requests).toContain("/feed/unstable/cli.json")
  })

  for (const [platform, arch, filename] of [
    ["win32", "x64", "cli-windows.zip"],
    ["darwin", "arm64", "cli-mac.tar.gz"],
  ] as const) {
    test(`selects ${platform}-${arch} download`, async () => {
      await using f = await fixture()
      await UpdateNotifier.notify({ ...f.input, platform, arch })
      expect(f.output[0]).toContain(filename)
    })
  }

  for (const value of [
    "not json",
    { ...manifest, version: "0.4.0-beta.1" },
    { ...manifest, minSupportedVersion: "9.0.0" },
    { ...manifest, version: "9007199254740992.0.0" },
    { ...manifest, downloads: { "linux-x64": { url: "javascript:alert(1)", sha256: "ab".repeat(32) } } },
    { ...manifest, downloads: { "linux-x64": { url: "0.4.0/cli.tar.gz", sha256: "invalid" } } },
  ]) {
    test(`invalid signed manifest is silent: ${JSON.stringify(value)}`, async () => {
      await using f = await fixture({ value })
      await UpdateNotifier.notify(f.input)
      expect(f.output).toEqual([])
    })
  }

  test("HTTP failure is silent", async () => {
    await using f = await fixture({ status: 503 })
    await UpdateNotifier.notify(f.input)
    expect(f.output).toEqual([])
  })

  test("a stalled body is bounded by the overall timeout", async () => {
    await using f = await fixture()
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array([123]))
            },
          }),
        ),
    })
    try {
      const start = Date.now()
      await UpdateNotifier.notify({ ...f.input, feed: server.url.toString().replace(/^http:/, "https:"), timeout: 100 })
      expect(Date.now() - start).toBeLessThan(1500)
      expect(f.output).toEqual([])
    } finally {
      await server.stop(true)
    }
  })

  test.each(["profile", "policy", "invalid"])("a policy change (%s) closes the manifest stream without requesting the signature", async (change) => {
    await using f = await fixture()
    const received = Promise.withResolvers<void>()
    const disconnected = Promise.withResolvers<void>()
    const paths: string[] = []
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request) {
        paths.push(new URL(request.url).pathname)
        request.signal.addEventListener("abort", () => disconnected.resolve(), { once: true })
        if (paths.length > 1) return new Response(null, { status: 404 })
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array([123]))
            received.resolve()
          },
        }))
      },
    })
    try {
      const pending = UpdateNotifier.notify({
        ...f.input,
        feed: server.url.toString().replace(/^http:/, "https:"),
        timeout: 10_000,
      })
      await received.promise
      const file = change === "profile" ? path.join(f.input.config, "loginom-ai-agent.jsonc") : f.input.policyFile
      await fs.writeFile(file + ".new", change === "invalid" ? "{" : '{"network":"device"}')
      await fs.rename(file + ".new", file)
      await Promise.all([pending, disconnected.promise])
      expect(paths).toEqual(["/stable/cli.json"])
      expect(f.output).toEqual([])
      expect(await fs.readdir(f.input.data)).toEqual([])
    } finally {
      await server.stop(true)
    }
  })

  test.each(["profile", "policy"])("continues from the same feed after a permitted %s change", async (change) => {
    await using f = await fixture()
    const profile = path.join(f.input.config, "loginom-ai-agent.jsonc")
    const feed = { feedUrl: f.input.feed }
    await fs.writeFile(profile, '{"network":"online"}')
    await fs.writeFile(f.input.policyFile, JSON.stringify(change === "policy" ? { ...feed, network: "online" } : feed))

    await UpdateNotifier.notify({
      ...f.input,
      request: async (url, init) => {
        const response = await f.input.request(url, init)
        if (url.pathname.endsWith("/cli.json")) {
          if (change === "profile") await fs.writeFile(profile, "{}")
          else await fs.writeFile(f.input.policyFile, JSON.stringify(feed))
        }
        return response
      },
    })
    expect(f.requests).toEqual(["/feed/stable/cli.json", "/feed/stable/cli.json.sig"])
    expect(f.output).toHaveLength(1)
  })

  test("publishes a permitted notice before storing its daily marker", async () => {
    await using f = await fixture()
    const marker = path.join(f.input.data, "update-notifier.json")
    const markerDuringNotice: boolean[] = []

    await UpdateNotifier.notify({
      ...f.input,
      write: (text) => {
        markerDuringNotice.push(existsSync(marker))
        f.input.write(text)
      },
    })
    expect(markerDuringNotice).toEqual([false])
    expect(existsSync(marker)).toBe(true)
  })

  test("an already aborted invocation does not start a check", async () => {
    await using f = await fixture()
    await UpdateNotifier.notify({ ...f.input, signal: AbortSignal.abort() })
    expect(f.asked).toEqual([])
    expect(f.output).toEqual([])
  })

  test("an abort cancels an active request without waiting for the timeout", async () => {
    await using f = await fixture()
    const received = Promise.withResolvers<void>()
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        received.resolve()
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array([123]))
            },
          }),
        )
      },
    })
    const controller = new AbortController()
    try {
      const pending = UpdateNotifier.notify({
        ...f.input,
        feed: server.url.toString().replace(/^http:/, "https:"),
        signal: controller.signal,
        timeout: 5000,
      })
      await received.promise
      const start = Date.now()
      controller.abort()
      await pending
      expect(Date.now() - start).toBeLessThan(1000)
      expect(f.output).toEqual([])
    } finally {
      controller.abort()
      await server.stop(true)
    }
  })
})

test("machine policy paths match Desktop locations", () => {
  expect(UpdateNotifier.policyPath("linux", {})).toBe("/etc/loginom-ai-agent/policy.json")
  expect(UpdateNotifier.policyPath("darwin", {})).toBe("/Library/Application Support/Loginom AI Agent/policy.json")
  expect(UpdateNotifier.policyPath("win32", { ProgramData: "D:\\ProgramData" })).toBe(
    "D:\\ProgramData\\Loginom AI Agent\\policy.json",
  )
})

describe("effective machine update feed", () => {
  test("follows same-directory redirects for a signed notice without a built-in feed", async () => {
    await using f = await fixture({
      redirect: (route) => route.startsWith("/feed/stable/") ? "../mirror/" + path.posix.basename(route) : undefined,
    })
    await fs.writeFile(f.input.policyFile, JSON.stringify({ feedUrl: f.input.feed }))
    await UpdateNotifier.notify({ ...f.input, feed: "" })

    expect(f.requests).toEqual([
      "/feed/stable/cli.json", "/feed/mirror/cli.json", "/feed/stable/cli.json.sig", "/feed/mirror/cli.json.sig",
    ])
    expect(f.output).toHaveLength(1)
  })

  test.each(["directory", "origin"])("does not follow a machine feed outside its %s", async (boundary) => {
    await using f = await fixture({
      redirect: () => boundary === "origin" ? "https://outside.invalid/feed/cli.json" : "/other/cli.json",
    })
    await fs.writeFile(f.input.policyFile, JSON.stringify({ feedUrl: f.input.feed }))
    await UpdateNotifier.notify(f.input)

    expect(f.asked).toHaveLength(1)
    expect(f.requests).toEqual(["/feed/stable/cli.json"])
    expect(f.output).toEqual([])
  })

  test("rechecks policy before following a redirect and does not throttle a canceled attempt", async () => {
    await using f = await fixture({ redirect: () => "/feed/mirror/cli.json" })
    await fs.writeFile(f.input.policyFile, JSON.stringify({ feedUrl: f.input.feed }))
    await UpdateNotifier.notify({
      ...f.input,
      request: async (url, init) => {
        const response = await f.input.request(url, init)
        if (response.status === 302)
          await fs.writeFile(f.input.policyFile, JSON.stringify({ feedUrl: f.input.feed, network: "device" }))
        return response
      },
    })
    expect(f.requests).toEqual(["/feed/stable/cli.json"])
    expect(await fs.readdir(f.input.data)).toEqual([])
  })

  test("does not publish a signed machine-feed download link outside the directory", async () => {
    await using f = await fixture({
      value: { ...manifest, downloads: { "linux-x64": { url: "/other/cli.tar.gz", sha256: "ab".repeat(32) } } },
    })
    await fs.writeFile(f.input.policyFile, JSON.stringify({ feedUrl: f.input.feed }))
    await UpdateNotifier.notify(f.input)

    expect(f.requests).toHaveLength(2)
    expect(f.output).toEqual([])
  })
})

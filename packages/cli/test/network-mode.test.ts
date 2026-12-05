import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { MachinePolicy } from "@loginom-ai-agent/product/policy"
import { terminalClosedText } from "@loginom-ai-agent/product/permissions"
import { ModelServerRpc } from "@loginom-ai-agent/loginom-host/model-server-rpc"
import { Definition } from "@loginom-ai-agent/loginom-host/network-settings-rpc"
import { TerminalPolicyRpc } from "@loginom-ai-agent/loginom-host/settings-rpc"
import { withRegistrationLock } from "@opencode/client/effect/service"
import { Effect } from "effect"
import { OpenCode } from "@opencode/client/promise"
import { NetworkMode } from "../src/network-mode"
import { ServiceConfig } from "../src/services/service-config"
import { isolatedEnv } from "./fixture/environment"
import { product, productRoot, scriptedModel } from "./fixture/product-run"

// Loginom AI Agent (B2.8, U4): the product's defaults reach the server the CLI starts without Desktop's environment.
// Each case starts `serve` without the product's switches in the environment (no `LOGINOM_AI_AGENT_DISABLE_*`, no
// inline config) and with every proxy variable pointing to a stub that records connections, so a request off loopback
// is seen, not made. The network mode is the `network` key of the global config. «Только этот компьютер» repeats S6 of
// the spike: start, session, a turn with a scripted model that calls `todowrite`, exit. No case reaches a real model:
// OpenCode's free model is a local server listed by a catalog file in its place.
const cli = path.join(import.meta.dir, "..")
const password = "network-mode-test"
const roots: string[] = []

afterAll(async () => {
  await Promise.all(roots.map((root) => fs.rm(root, { recursive: true, force: true })))
})

describe("network mode in the global config", () => {
  test("defaults to online, supports three modes and falls back to device for a broken file", async () => {
    const config = await temporary("cli-network-read-")
    const write = (name: string, text: string) => Bun.write(path.join(config, name), text)
    const absent: MachinePolicy.Result = { kind: "absent", file: path.join(config, "policy.json") }
    expect(await NetworkMode.read(config, absent)).toBe("online")
    await write("loginom-ai-agent.json", JSON.stringify({ model: "stub/stub-model" }))
    expect(await NetworkMode.read(config, absent)).toBe("online")
    await write("loginom-ai-agent.json", JSON.stringify({ network: "device" }))
    expect(await NetworkMode.read(config, absent)).toBe("device")
    await write("loginom-ai-agent.jsonc", `{\n  // «Интернет»\n  "network": "online",\n}\n`)
    expect(await NetworkMode.read(config, absent)).toBe("online")
    await write("loginom-ai-agent.jsonc", JSON.stringify({ network: "intranet" }))
    expect(await NetworkMode.read(config, absent)).toBe("intranet")
    await write("loginom-ai-agent.json", JSON.stringify({ network: "online" }))
    await write("loginom-ai-agent.jsonc", `{ "network": "online"`)
    expect(await NetworkMode.read(config, absent)).toBe("device")
  })
})

test.skipIf(process.platform !== "linux")("CLI run sends its model request only to an admitted destination", async () => {
  const external = scriptedModel([{ text: "External reply" }], "0.0.0.0")
  const local = scriptedModel([{ text: "Local reply" }])
  using _externalServer = external.server
  using _localServer = local.server
  for (const [mode, url, allowed] of [
    ["device", external.url, false],
    ["intranet", external.url, false],
    ["device", local.url, true],
    ["online", external.url, true],
  ] as const) {
    const { root, project } = await productRoot(url, { network: mode })
    roots.push(root)
    const result = await product(root, ["run", "--model", "test/test-model", "--dir", project, "--format", "json", "Policy probe"], {
      LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH: "true",
      LOGINOM_AI_AGENT_NO_UPDATE_NOTIFIER: "1",
      NO_PROXY: "*",
      no_proxy: "*",
    })
    if (allowed) {
      expect(result.code).toBe(0)
      expect(result.stdout).toContain(mode === "online" ? "External reply" : "Local reply")
    } else {
      expect(result.code).toBe(1)
      expect(result.stdout + result.stderr).toContain("Model destination is blocked by the network mode")
      expect(external.hits.count).toBe(0)
    }
  }
  expect(external.hits.count).toBeGreaterThan(0)
}, 60_000)

test.skipIf(process.env.LOGINOM_AI_AGENT_TEST_DESTINATION_TMPFS !== "1")(
  "CLI run applies a protected destination list and rejects an invalid machine policy",
  async () => {
    const file = MachinePolicy.filePath(process.platform)
    const directory = path.dirname(file)
    const mounts = (await fs.readFile("/proc/self/mountinfo", "utf8")).split("\n")
    expect(mounts.some((line) => line.split(" ")[4] === directory && line.split(" - ")[1]?.startsWith("tmpfs "))).toBe(true)
    expect(await fs.readdir(directory)).toEqual([])
    const model = scriptedModel([{ text: "Approved model reply" }], "192.0.2.3")
    using _server = model.server
    const origin = new URL(model.url).origin
    const cases = [
      ['{"network":"device"}', false],
      ['{', false],
      ['{"network":"intranet"}', false],
      [JSON.stringify({ network: "intranet", allowedDestinations: [origin] }), true],
    ] as const

    try {
      for (const [policy, allowed] of cases) {
        const next = path.join(directory, "next.json")
        await fs.writeFile(next, policy, { mode: 0o644 })
        await fs.rename(next, file)
        const { root, project } = await productRoot(model.url)
        roots.push(root)
        const result = await product(root, ["run", "--model", "test/test-model", "--dir", project, "--format", "json", "Policy probe"], {
          LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH: "true",
          LOGINOM_AI_AGENT_NO_UPDATE_NOTIFIER: "1",
          NO_PROXY: "*",
          no_proxy: "*",
        })

        expect(result.code).toBe(allowed ? 0 : 1)
        if (allowed) {
          expect(result.stdout).toContain("Approved model reply")
          expect(model.hits.count).toBeGreaterThan(0)
        } else {
          expect(result.stdout + result.stderr).toContain("Model destination is blocked by the network mode")
          expect(model.hits.count).toBe(0)
        }
      }
    } finally {
      await fs.unlink(file)
    }
  },
  90_000,
)

test("settings RPC strips proxy credentials and keeps the active port until restart", async () => {
  const root = await temporary("cli-network-settings-")
  const [occupied, starting, next] = await Promise.all([listen(), listen(), listen()])
  const current = boundPort(starting)
  const saved = boundPort(next)
  await close(starting)
  await close(next)
  await Bun.write(path.join(root, "config", "service-local.json"), JSON.stringify({ port: current }))
  const env = {
    LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH: "true",
    HTTPS_PROXY: "http://sample-user:sample-pass@127.0.0.1:1",
    https_proxy: "http://sample-user:sample-pass@127.0.0.1:1",
    HTTP_PROXY: undefined,
    http_proxy: undefined,
    ALL_PROXY: undefined,
    all_proxy: undefined,
  }
  const location = { location: { directory: root } }
  const maximum = ServiceConfig.maximumPort()
  try {
    const result = await serve(
      root,
      async (call, client) => {
        await active(call, root)
        const settings = client.rpc(Definition)
        const status = await settings.status({}, location)
        expect(status).toEqual({
          proxy: { source: "environment", hosts: ["127.0.0.1:1"], routeFingerprint: expect.any(String) },
          network: { mode: "online", locked: false, preference: "online" },
          port: { current, saved: current, editable: true, maximum },
        })
        if (process.platform === "win32") expect(await settings.savePort({ port: 0x8000 }, location)).toBe("invalid")
        expect(await settings.savePort({ port: boundPort(occupied) }, location)).toBe("occupied")
        expect((await settings.status({}, location)).port?.saved).toBe(current)
        expect(await settings.savePort({ port: saved }, location)).toBe("saved")
        expect((await settings.status({}, location)).port).toEqual({ current, saved, editable: true, maximum })
        return status.proxy.routeFingerprint
      },
      env,
      ["--service"],
    )
    expect(result.requests).toEqual([])
    await serve(
      root,
      async (call, client) => {
        await active(call, root)
        const settings = client.rpc(Definition)
        const status = await settings.status({}, location)
        expect(status.port).toEqual({
          current: saved,
          saved,
          editable: true,
          maximum,
        })
        expect(status.proxy.hosts).toEqual(["127.0.0.1:1"])
        expect(status.proxy.routeFingerprint).toMatch(/^[a-f0-9]{64}$/)
        expect(status.proxy.routeFingerprint).not.toBe(result.value)
        expect(await settings.saveMode({ mode: "intranet" }, location)).toBe("saved")
        expect((await settings.status({}, location)).network).toEqual({
          mode: "intranet",
          preference: "intranet",
          locked: false,
        })
      },
      { ...env, no_proxy: "internal.example" },
      ["--service"],
    )
    await serve(
      root,
      async (call, client) => {
        await active(call, root)
        const status = await client.rpc(Definition).status({}, location)
        expect(status.network).toEqual({ mode: "intranet", preference: "intranet", locked: false })
        expect(status.proxy.hosts).toEqual([])
      },
      env,
      ["--service"],
    )
  } finally {
    await close(occupied)
  }
}, 60_000)

test.skipIf(process.env.LOGINOM_AI_AGENT_TEST_POLICY_TMPFS !== "1")(
  "a live intranet policy replaces the inherited model proxy with the system PAC",
  async () => {
    const file = MachinePolicy.filePath(process.platform)
    const directory = path.dirname(file)
    const mounts = (await fs.readFile("/proc/self/mountinfo", "utf8")).split("\n")
    expect(mounts.some((line) => line.split(" ")[4] === directory && line.split(" - ")[1]?.startsWith("tmpfs "))).toBe(true)
    expect(await fs.readdir(directory)).toEqual([])
    using model = Bun.serve({
      hostname: "0.0.0.0",
      port: 0,
      fetch: () => Response.json({ data: [{ id: "fixture-model" }] }),
    })
    const { root, project } = await productRoot(model.url.href, { network: "online" })
    roots.push(root)
    const hits = { inherited: 0, system: 0, pac: 0 }
    const proxy = async (name: "inherited" | "system") => {
      const relay = net.createServer((socket) => {
        socket.once("data", (chunk) => {
          hits[name]++
          const address = model.url
          const upstream = net.connect(Number(address.port), "127.0.0.1")
          upstream.on("error", () => socket.destroy())
          socket.on("error", () => upstream.destroy())
          socket.on("close", () => upstream.destroy())
          const request = chunk.toString("latin1")
          if (request.startsWith("CONNECT ")) socket.write("HTTP/1.1 200 Connection Established\r\n\r\n")
          else upstream.write(request.replace(/^(\S+) http:\/\/[^/]+/, "$1 "), "latin1")
          socket.pipe(upstream).pipe(socket)
        })
      })
      await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve))
      return { host: `127.0.0.1:${boundPort(relay)}`, [Symbol.asyncDispose]: () => close(relay) }
    }
    await using inherited = await proxy("inherited")
    await using system = await proxy("system")
    const inheritedUrl = `http://${inherited.host}`
    using pac = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        hits.pac++
        return new Response(`function FindProxyForURL(url, host) { return "PROXY ${system.host}"; }`)
      },
    })
    await Bun.write(path.join(root, "gsettings"), [
      "#!/bin/sh",
      `echo "org.gnome.system.proxy mode 'auto'"`,
      `echo "org.gnome.system.proxy autoconfig-url '${pac.url.href}'"`,
    ].join("\n"))
    await fs.chmod(path.join(root, "gsettings"), 0o700)
    try {
      await serve(root, async (call, client, pid) => {
        await active(call, project)
        const location = { location: { directory: project } }
        const status = () => client.rpc(Definition).status({}, location)
        const discover = async () => {
          expect(await client.rpc(ModelServerRpc).discover({ address: model.url.href }, location))
            .toEqual({ ok: true, value: ["fixture-model"] })
        }
        expect((await status()).proxy.source).toBe("environment")
        await discover()
        expect(hits.inherited).toBeGreaterThan(0)
        expect(hits.system).toBe(0)
        const inheritedBefore = hits.inherited
        await fs.writeFile(file, JSON.stringify({
          network: "intranet", allowedDestinations: [model.url.origin],
        }), { mode: 0o644 })
        const current = await status()
        expect(current.network?.mode).toBe("intranet")
        expect(current.proxy).toEqual({
          source: "gnome",
          hosts: [system.host],
          routeFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
        })
        await discover()
        expect(hits.pac).toBe(1)
        expect(hits.system).toBeGreaterThan(0)
        expect(hits.inherited).toBe(inheritedBefore)
        expect(await Bun.file(`/proc/${pid}/stat`).exists()).toBe(true)
      }, {
        PATH: root + path.delimiter + process.env.PATH,
        XDG_CURRENT_DESKTOP: "GNOME",
        HTTP_PROXY: inheritedUrl, http_proxy: inheritedUrl,
        HTTPS_PROXY: inheritedUrl, https_proxy: inheritedUrl,
        ALL_PROXY: inheritedUrl, all_proxy: inheritedUrl,
        LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH: "true",
      })
    } finally {
      await fs.rm(file, { force: true })
    }
  }, 60_000,
)

// Use a disposable Linux container with a dedicated tmpfs mounted at the real policy directory.
test.skipIf(process.env.LOGINOM_AI_AGENT_TEST_POLICY_TMPFS !== "1")(
  "a running service applies and releases a protected machine policy and cancels active operations",
  async () => {
    const file = MachinePolicy.filePath(process.platform)
    const directory = path.dirname(file)
    const mounts = (await fs.readFile("/proc/self/mountinfo", "utf8")).split("\n")
    expect(mounts.some((line) => line.split(" ")[4] === directory && line.split(" - ")[1]?.startsWith("tmpfs "))).toBe(true)
    expect(await fs.readdir(directory)).toEqual([])

    const root = await temporary("cli-live-machine-policy-")
    const started = Promise.withResolvers<void>()
    const cancelled = Promise.withResolvers<void>()
    let requests = 0
    const catalog = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        requests++
        if (requests > 1) return Response.json({})
        return new Response(new ReadableStream({
          start(stream) {
            stream.enqueue(new TextEncoder().encode("{"))
            started.resolve()
          },
          cancel() {
            cancelled.resolve()
          },
        }))
      },
    })
    const deploy = async (mode: NetworkMode.Mode, permissions = 0o644) => {
      const temporary = path.join(directory, "next.json")
      await fs.writeFile(temporary, JSON.stringify({ network: mode }), { mode: permissions })
      await fs.chmod(temporary, permissions)
      await fs.rename(temporary, file)
    }
    const query = `location[directory]=${encodeURIComponent(root)}`
    const location = { location: { directory: root } }

    try {
      await serve(root, async (call, client) => {
        await active(call, root)
        const settings = client.rpc(Definition)
        const status = async () => (await settings.status({}, location)).network
        const terminal = async () =>
          (await call("POST", `/api/rpc/loginom.permission/terminalPolicy?${query}`, { input: {} })).output
        const probe = async () =>
          (await call("POST", `/api/rpc/loginom.model-server/catalogAvailable?${query}`, { input: {} })).output
        const session = (await call("POST", "/api/session", { location: { directory: root } })).data.id
        const shell = `/api/session/${session}/shell`
        const persistent = `/api/experimental/session/${session}/terminal`
        const pty = `/api/pty?${query}`

        expect(await status()).toMatchObject({ mode: "online", locked: false })
        expect(await terminal()).toEqual({ disabled: false })
        await started.promise
        const running = call("POST", shell, { command: "touch running; exec sleep 60" })
        void running.catch(() => undefined)
        const deadline = Date.now() + 10_000
        while (!(await Bun.file(path.join(root, "running")).exists()) && Date.now() < deadline) await Bun.sleep(25)
        expect(await Bun.file(path.join(root, "running")).exists()).toBe(true)
        await call("POST", pty, { command: "/bin/sh", args: ["-c", "exec sleep 60"] })
        await call("POST", persistent, {
          command: "/bin/sh", args: ["-c", "exec sleep 60"], env: {}, title: "Open",
        })
        expect((await call("GET", persistent)).data).toHaveLength(1)

        await deploy("device")
        await Promise.race([Promise.all([cancelled.promise, running]), Bun.sleep(8_000).then(() => {
          throw Error("The catalog request or shell did not stop")
        })])
        await expect(call("POST", shell, { command: "echo closed" })).rejects.toThrow("403")
        await expect(call("POST", persistent, { args: [], env: {}, title: "Closed" })).rejects.toThrow(/403 .*ForbiddenError/)
        await expect(call("POST", pty, { command: "/bin/sh" })).rejects.toThrow("403")
        expect(await status()).toEqual({ mode: "device", locked: true, policyFile: file })
        expect(await terminal()).toEqual({ disabled: true, source: "administrator" })
        expect(await settings.saveMode({ mode: "intranet" }, location)).toBe("managed")
        expect(await probe()).toMatchObject({ ok: true, value: false })
        expect((await call("GET", pty)).data).toEqual([])
        const removedBy = Date.now() + 8_000
        while ((await call("GET", persistent)).data.length && Date.now() < removedBy) await Bun.sleep(25)
        expect((await call("GET", persistent)).data).toEqual([])
        expect(requests).toBe(1)

        await deploy("online", 0o666)
        expect(await status()).toMatchObject({
          mode: "device",
          locked: true,
          policyError: { file, reason: "permissions" },
        })
        expect(await terminal()).toEqual({ disabled: true, source: "policy-error" })

        const report = await call("POST", `/api/rpc/loginom.diagnostics/report?${query}`, { input: {} })
        expect(JSON.parse(report.output)).toMatchObject({
          network: "device",
          policy: "invalid",
          policyDetails: { file, reason: "permissions" },
        })

        await deploy("online")
        expect(await status()).toEqual({ mode: "online", locked: true, policyFile: file })
        expect(await terminal()).toEqual({ disabled: false })
        expect(await probe()).toMatchObject({ ok: true, value: true })
        expect(requests).toBe(2)
        await call("POST", shell, { command: "echo reopened" })
        await fs.unlink(file)
        expect(await status()).toEqual({ mode: "online", locked: false, preference: "online" })
        const outcomes = await Promise.all([
          settings.saveMode({ mode: "intranet" }, location),
          status(),
        ])
        expect(outcomes[0]).toBe("saved")
        expect(await status()).toEqual({ mode: "intranet", locked: false, preference: "intranet" })
      }, { LOGINOM_AI_AGENT_MODELS_URL: catalog.url.href.replace(/\/$/, "") }, ["--service", "--port", "0"])
    } finally {
      await catalog.stop(true)
      await fs.rm(file, { force: true })
    }
  },
  45_000,
)

test("starting the same managed service after saving a different port keeps the registered owner", async () => {
  const root = await temporary("cli-network-single-owner-")
  const [activePort, nextPort] = await Promise.all([listen(), listen()])
  const current = boundPort(activePort)
  const saved = boundPort(nextPort)
  await Promise.all([close(activePort), close(nextPort)])

  const name = "network-single-owner"
  const file = ServiceConfig.filename("local", { name, port: undefined })
  const registration = path.join(root, "state", "loginom-ai-agent-dev", file)
  const env = {
    LOGINOM_AI_AGENT_SERVICE_IDENTITY: name,
    LOGINOM_AI_AGENT_DISABLE_FREE_MODELS: "true",
    LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH: "true",
    LOGINOM_AI_AGENT_PASSWORD: password,
    NO_PROXY: "*",
    no_proxy: "*",
  }
  await Bun.write(path.join(root, "config", file), JSON.stringify({ port: current, password }))

  await serve(root, async (call, client) => {
    await active(call, root)
    const owner = await waitForServiceInfo(current, 5_000)
    expect(owner).toEqual({ status: 200, pid: expect.any(Number) })
    expect(await client.rpc(Definition).savePort({ port: saved }, { location: { directory: root } })).toBe("saved")

    const second = Bun.spawn([process.execPath, path.join(cli, "src/index.ts"), "serve", "--service"], {
      cwd: cli,
      env: isolatedEnv(root, env),
      stdout: "ignore",
      stderr: "ignore",
    })
    try {
      expect(await waitForServiceInfo(saved, 4_000)).toBeUndefined()
      expect(await Promise.race([second.exited, Bun.sleep(5_000).then(() => undefined)])).toBe(0)
      expect(await Bun.file(registration).json()).toMatchObject({ pid: owner?.pid, url: `http://127.0.0.1:${current}` })
      expect(await waitForServiceInfo(current, 1_000)).toEqual(owner)
    } finally {
      second.kill("SIGTERM")
      await second.exited
    }
  }, env, ["--service"])
}, 30_000)

const recycledRegistrations = [
  ["legacy", "same"],
  ["legacy", "different"],
  ["stamped", "different"],
] as const

test.each(recycledRegistrations)("a recycled PID does not keep a %s service registration on the %s port", async (format, destination) => {
  const root = await temporary("cli-network-recycled-owner-")
  const [activePort, nextPort] = await Promise.all([listen(), listen()])
  const current = boundPort(activePort)
  const saved = destination === "same" ? current : boundPort(nextPort)
  await Promise.all([close(activePort), close(nextPort)])

  const name = "network-recycled-owner"
  const file = ServiceConfig.filename("local", { name, port: current })
  const config = path.join(root, "config", file)
  const registration = path.join(root, "state", "loginom-ai-agent-dev", file)
  const env = {
    LOGINOM_AI_AGENT_SERVICE_IDENTITY: name,
    LOGINOM_AI_AGENT_SERVICE_PORT: String(current),
    LOGINOM_AI_AGENT_DISABLE_FREE_MODELS: "true",
    LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH: "true",
    NO_PROXY: "*",
    no_proxy: "*",
  }
  await Bun.write(config, JSON.stringify({ port: current, password }))
  const original = (await serve(root, async () => Bun.file(registration).json(), env, ["--service"])).value
  expect(original.processStart).toEqual(expect.any(String))
  const unrelated = Bun.spawn([process.execPath, "-e", "await Bun.sleep(30000)"], { env: isolatedEnv(root, env) })

  let oldRequests = 0
  const oldListener = format === "stamped"
    ? Bun.serve({
        hostname: "127.0.0.1",
        port: current,
        fetch() {
          oldRequests += 1
          return new Response(null, { status: 401 })
        },
      })
    : undefined

  try {
    await Bun.write(config, JSON.stringify({ port: saved, password }))
    await Bun.write(registration, JSON.stringify({
      ...original,
      pid: unrelated.pid,
      ...(format === "legacy" ? { processStart: undefined } : {}),
    }))
    await serve(root, async (_call, _client, pid) => {
      expect(await waitForServiceInfo(saved, 5_000)).toEqual({ status: 200, pid })
      expect(await Bun.file(registration).json()).toMatchObject({ pid, url: `http://127.0.0.1:${saved}` })
      expect(unrelated.exitCode).toBeNull()
      expect(oldRequests).toBe(0)
    }, env, ["--service"])
  } finally {
    await oldListener?.stop(true)
    unrelated.kill("SIGTERM")
    await unrelated.exited
  }
}, 30_000)

for (const platform of ["linux", "win32"] as const) {
  test.skipIf(process.platform !== "linux")(
    `a live unresponsive owner prevents service replacement on ${platform}`,
    async () => {
      const root = await temporary("cli-network-unresponsive-owner-")
      const maximum = ServiceConfig.maximumPort(platform)
      const [activePort, nextPort] = await Promise.all([listen(maximum), listen(maximum)])
      const current = boundPort(activePort)
      const saved = boundPort(nextPort)
      await Promise.all([close(activePort), close(nextPort)])

      const name = "network-unresponsive-owner"
      const file = ServiceConfig.filename("local", { name, port: current })
      const registration = path.join(root, "state", "loginom-ai-agent-dev", file)
      const env = {
        LOGINOM_AI_AGENT_SERVICE_IDENTITY: name,
        LOGINOM_AI_AGENT_SERVICE_PORT: String(current),
        LOGINOM_AI_AGENT_DISABLE_FREE_MODELS: "true",
        LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH: "true",
        LOGINOM_AI_AGENT_PASSWORD: password,
        NO_PROXY: "*",
        no_proxy: "*",
      }
      const managed = ["--service"]
      const windows = platform === "win32" ? {} : undefined
      await Bun.write(path.join(root, "config", file), JSON.stringify({ port: current, password }))

      let originalPid = 0

      await serve(root, async (call, client, pid) => {
        originalPid = pid
        await active(call, root)
        expect(await waitForServiceInfo(current, 5_000)).toEqual({ status: 200, pid })
        expect(await client.rpc(Definition).savePort({ port: saved }, { location: { directory: root } })).toBe("saved")

        process.kill(pid, "SIGSTOP")

        try {
          expect(await waitForServiceInfo(current, 750)).toBeUndefined()
          const command = windows
            ? [path.join(import.meta.dir, "fixture/network-fallback.ts")]
            : [path.join(cli, "src/index.ts"), "serve", ...managed]
          const launch = () => Bun.spawn([process.execPath, ...command], {
            cwd: cli,
            env: isolatedEnv(root, env),
            stdout: "ignore",
            stderr: "pipe",
          })

          if (platform === "linux") {
            let requests = 0
            using unrelated = Bun.serve({
              hostname: "127.0.0.1",
              port: saved,
              fetch() {
                requests += 1
                return new Response(null, { status: 401 })
              },
            })
            expect(unrelated.port).toBe(saved)
            const againstOccupiedPort = launch()
            const output = new Response(againstOccupiedPort.stderr).text()
            try {
              expect(await Promise.race([againstOccupiedPort.exited, Bun.sleep(8_000).then(() => undefined)])).toBe(1)
              expect(await output).toContain(`Managed service PID ${pid} still owns its registration`)
              expect(requests).toBe(0)
            } finally {
              againstOccupiedPort.kill("SIGTERM")
              await againstOccupiedPort.exited
            }
          }

          const contender = launch()
          const stderr = new Response(contender.stderr).text()
          try {
            expect(await waitForServiceInfo(saved, 5_000)).toBeUndefined()
            expect(await Promise.race([contender.exited, Bun.sleep(8_000).then(() => undefined)])).toBe(1)
            expect(await stderr).toContain(`Managed service PID ${pid} still owns its registration`)
            expect(await Bun.file(registration).json()).toMatchObject({ pid, url: `http://127.0.0.1:${current}` })
          } finally {
            contender.kill("SIGTERM")
            await contender.exited
          }
        } finally {
          process.kill(pid, "SIGCONT")
        }

        expect(await waitForServiceInfo(current, 5_000)).toEqual({ status: 200, pid })
        // Leave the registration behind to exercise recovery from a dead owner as well.
        process.kill(pid, "SIGKILL")
      }, env, managed, windows)

      expect(await Bun.file(registration).json()).toMatchObject({ pid: originalPid })
      await serve(root, async (_call, _client, pid) => {
        expect(pid).not.toBe(originalPid)
        expect(await waitForServiceInfo(saved, 5_000)).toEqual({ status: 200, pid })
        expect(await Bun.file(registration).json()).toMatchObject({ pid, url: `http://127.0.0.1:${saved}` })
      }, env, managed, windows)
    },
    45_000,
  )
}

test("Windows accepts configured ports only below 0x8000", () => {
  expect(ServiceConfig.maximumPort("win32")).toBe(0x7fff)
  expect(ServiceConfig.maximumPort("linux")).toBe(65_535)
})

test.each(["EADDRINUSE", "EACCES"] as const)("a saved Windows port with %s falls back to the Desktop default", async (code) => {
  const root = await temporary("cli-network-fallback-")
  const maximum = ServiceConfig.maximumPort("win32")
  const [candidate, fallbackListener] = await Promise.all([listen(maximum), listen(maximum)])
  const saved = boundPort(candidate)
  const fallback = boundPort(fallbackListener)
  await close(fallbackListener)
  if (code === "EACCES") await close(candidate)
  const name = "network-test"
  await Bun.write(path.join(root, "config", `service-${name}.json`), JSON.stringify({ port: saved }))
  try {
    const result = await serve(
      root,
      async (call, client) => {
        await active(call, root)
        const settings = client.rpc(Definition)
        const location = { location: { directory: root } }
        expect((await settings.status({}, location)).port).toEqual({
          current: fallback,
          saved,
          fallback: saved,
          editable: true,
          maximum,
        })
        expect(await settings.savePort({ port: 0x8000 }, location)).toBe("invalid")
      },
      {
        LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH: "true",
        LOGINOM_AI_AGENT_SERVICE_IDENTITY: name,
        LOGINOM_AI_AGENT_SERVICE_PORT: String(fallback),
      },
      ["--service"],
      { accessDeniedPort: code === "EACCES" ? saved : undefined },
    )
    expect(result.requests).toEqual([])
  } finally {
    if (candidate.listening) await close(candidate)
  }
}, 60_000)

test.each(["EADDRINUSE", "EACCES"] as const)(
  "Windows fallback keeps one service when the saved port becomes available after %s",
  async (code) => {
    const root = await temporary("cli-network-fallback-race-")
    const maximum = ServiceConfig.maximumPort("win32")
    const [candidate, fallbackListener] = await Promise.all([listen(maximum), listen(maximum)])
    const saved = boundPort(candidate)
    const fallback = boundPort(fallbackListener)
    await close(fallbackListener)
    if (code === "EACCES") await close(candidate)

    const name = "network-race"
    const file = ServiceConfig.filename("local", { name, port: fallback })
    const registration = path.join(root, "state", "loginom-ai-agent-dev", file)
    const env = isolatedEnv(root, {
      LOGINOM_AI_AGENT_PASSWORD: password,
      LOGINOM_AI_AGENT_SERVICE_IDENTITY: name,
      LOGINOM_AI_AGENT_SERVICE_PORT: String(fallback),
      LOGINOM_AI_AGENT_DISABLE_FREE_MODELS: "true",
      NO_PROXY: "*",
      no_proxy: "*",
    })
    await Bun.write(path.join(root, "config", file), JSON.stringify({ port: saved, password }))

    // Pause publication while the fallback HTTP listener is already answering.
    const held = Promise.withResolvers<void>()
    const publish = Promise.withResolvers<void>()
    const holding = Effect.runPromise(
      withRegistrationLock(
        registration,
        Effect.promise(async () => {
          held.resolve()
          await publish.promise
        }),
      ),
    )
    await Promise.race([held.promise, holding])

    const start = (denied?: number) =>
      Bun.spawn([process.execPath, path.join(import.meta.dir, "fixture/network-fallback.ts"), String(denied ?? "")], {
        cwd: cli,
        env,
        stdout: "ignore",
        stderr: "ignore",
      })
    const first = start(code === "EACCES" ? saved : undefined)
    let second: ReturnType<typeof start> | undefined
    try {
      expect(await waitForServiceInfo(fallback, 30_000)).toEqual({ status: 503, pid: first.pid })
      expect(await Bun.file(registration).exists()).toBe(false)
      if (candidate.listening) await close(candidate)
      second = start()
      expect(await waitForServiceInfo(saved, 4_000)).toBeUndefined()

      publish.resolve()
      await holding
      expect(await Promise.race([second.exited, Bun.sleep(15_000).then(() => undefined)])).toBe(0)
      expect(await Bun.file(registration).json()).toMatchObject({
        pid: first.pid,
        url: `http://127.0.0.1:${fallback}`,
      })
      expect(await waitForServiceInfo(saved, 500)).toBeUndefined()
    } finally {
      publish.resolve()
      await holding
      second?.kill("SIGTERM")
      first.kill("SIGTERM")
      await Promise.all([first.exited, second?.exited])
      if (candidate.listening) await close(candidate)
    }
  },
  60_000,
)

async function waitForServiceInfo(port: number, timeout: number) {
  const deadline = Date.now() + timeout

  while (Date.now() < deadline) {
    const response = await fetch(`http://127.0.0.1:${port}/api/info`, {
      headers: { authorization: `Basic ${btoa(`loginom-ai-agent:${password}`)}` },
      signal: AbortSignal.timeout(500),
    }).catch(() => undefined)
    if (response) {
      const info = await response.json()
      return { status: response.status, pid: info.pid }
    }
    await Bun.sleep(50)
  }
}

async function listen(maximum = ServiceConfig.maximumPort()) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const server = net.createServer()
    const port = maximum < 65_535 ? 20_000 + Math.floor(Math.random() * 12_000) : 0
    const success = await new Promise<boolean>((resolve) => {
      server.once("error", () => resolve(false))
      server.listen(port, "127.0.0.1", () => resolve(true))
    })
    if (success) return server
  }
  throw new Error("No test port available")
}

function boundPort(server: net.Server) {
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("No test port bound")
  return address.port
}

function close(server: net.Server) {
  return new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
}

describe("product defaults of the server", () => {
  test("diagnostics and the report use the effective default when no model is configured", async () => {
    const root = await temporary("cli-network-fallback-diagnostics-")
    const project = path.join(root, "project")
    await fs.mkdir(project)
    const service = scriptedModel([{ text: "Fixture answer" }])
    const provider = stub(service.url).stub
    await Bun.write(path.join(root, "config", "loginom-ai-agent.json"), JSON.stringify({
      network: "device",
      providers: { test: { ...provider, models: { "only-model": { name: "Fixture model" } } } },
    }))

    try {
      const { value, requests } = await serve(root, async (call) => {
        await active(call, project)
        const query = `location[directory]=${encodeURIComponent(project)}`
        const sessionID = (await call("POST", "/api/session", { location: { directory: project } })).data.id
        await call("POST", `/api/session/${sessionID}/prompt`, { text: "Reply with the fixture answer." })
        await call("POST", `/api/experimental/session/${sessionID}/wait`, {})
        const status = await call("POST", `/api/rpc/loginom.diagnostics/status?${query}`, { input: { sessionID, check: true } })
        const report = await call("POST", `/api/rpc/loginom.diagnostics/report?${query}`, { input: {} })
        return { status: status.output, report: JSON.parse(report.output) }
      })

      expect(requests).toEqual([])
      expect(service.requests).toEqual(expect.arrayContaining([expect.objectContaining({ model: "only-model" })]))
      expect(value.status).toMatchObject({ model: { id: "test/only-model", available: true } })
      expect(value.report).toMatchObject({ model: "test/only-model" })
    } finally {
      await service.server.stop(true)
    }
  }, 60_000)

  test("diagnostics and the report use the model selected for the supplied session", async () => {
    const root = await temporary("cli-network-session-diagnostics-")
    const project = path.join(root, "project")
    const otherProject = path.join(root, "other-project")
    await fs.mkdir(project)
    await fs.mkdir(otherProject)
    const service = scriptedModel([{ text: "Fixture answer" }])
    const provider = stub(service.url).stub
    await Bun.write(path.join(root, "config", "loginom-ai-agent.json"), JSON.stringify({
      network: "device",
      model: "test/review-default",
      providers: { test: { ...provider, models: {
        "review-default": { name: "Fixture default" },
        "review-selected": { name: "Fixture selected" },
      } } },
    }))

    try {
      const { value, requests } = await serve(root, async (call) => {
        await active(call, project)
        const query = `location[directory]=${encodeURIComponent(project)}`
        const sessionID = (await call("POST", "/api/session", { location: { directory: project } })).data.id as string
        await call("POST", `/api/session/${sessionID}/model`, { model: { providerID: "test", id: "review-selected" } })
        await call("POST", `/api/session/${sessionID}/prompt`, { text: "Reply with the fixture answer." })
        await call("POST", `/api/experimental/session/${sessionID}/wait`, {})
        const selected = await call("POST", `/api/rpc/loginom.diagnostics/status?${query}`, { input: { sessionID, check: true } })
        const report = await call("POST", `/api/rpc/loginom.diagnostics/report?${query}`, { input: { sessionID } })
        const profile = await call("POST", `/api/rpc/loginom.diagnostics/status?${query}`, { input: { check: false } })
        const model = { providerID: "test", modelID: "review-preview" }
        const preview = await call("POST", `/api/rpc/loginom.diagnostics/status?${query}`, { input: { sessionID, model, check: true } })
        const previewReport = await call("POST", `/api/rpc/loginom.diagnostics/report?${query}`, { input: { sessionID, model } })
        await active(call, otherProject)
        const otherQuery = `location[directory]=${encodeURIComponent(otherProject)}`
        const modelRequests = service.requests.length
        // Another Location must not read this conversation (#1741), so the report is refused before Host or the model.
        const unrelated = await call("POST", `/api/rpc/loginom.diagnostics/report?${otherQuery}`, { input: { sessionID, model } })
          .catch((error: Error) => error.message)
        return {
          selected: selected.output,
          report: JSON.parse(report.output),
          profile: profile.output,
          preview: preview.output,
          previewReport: JSON.parse(previewReport.output),
          unrelated,
          unrelatedModelRequests: service.requests.slice(modelRequests),
        }
      })
      expect(requests).toEqual([])
      expect(service.requests).toEqual(expect.arrayContaining([expect.objectContaining({ model: "review-selected" })]))
      expect(value.selected).toMatchObject({ model: { id: "test/review-selected", available: true } })
      expect(value.report).toMatchObject({ model: "test/review-selected" })
      expect(value.profile).toMatchObject({ model: { id: "test/review-default", available: true } })
      expect(value.preview).toMatchObject({ model: { id: "test/review-preview", available: false } })
      expect(value.previewReport).toMatchObject({ model: "test/review-preview" })
      expect(value.unrelated).toMatch(/: 400 .*"invalid_session"/)
      expect(value.unrelated).not.toContain("review-selected")
      expect(value.unrelatedModelRequests).toEqual([])
    } finally {
      await service.server.stop(true)
    }
  }, 60_000)

  test("the diagnostics report masks an effective provider config key without contacting the provider", async () => {
    const root = await temporary("cli-network-diagnostics-")
    const project = path.join(root, "project")
    await fs.mkdir(project)
    const key = "fixture-provider-config-value"
    const provider = stub("http://127.0.0.1:9/v1").stub
    const model = `test/${key}`
    await Bun.write(path.join(root, "config", "loginom-ai-agent.json"), JSON.stringify({
      network: "device",
      model,
      providers: { test: { ...provider, settings: { ...provider.settings, apiKey: key }, models: { [key]: { name: "Fixture" } } } },
    }))

    const result = await serve(root, async (call) => {
      await active(call, project)
      const query = `location[directory]=${encodeURIComponent(project)}`
      const status = await call("POST", `/api/rpc/loginom.diagnostics/status?${query}`, { input: { check: false } })
      expect(status.output).toMatchObject({ model: { id: model, available: true } })
      const report = await call("POST", `/api/rpc/loginom.diagnostics/report?${query}`, { input: {} })
      const preview = await call("POST", `/api/rpc/loginom.diagnostics/report?${query}`, {
        input: { model: { providerID: "test", modelID: encodeURIComponent(key + "/") } },
      })
      return { report: JSON.parse(report.output), preview: JSON.parse(preview.output) }
    })
    expect(result.requests).toEqual([])
    expect(result.value).toMatchObject({ report: { model: "[redacted]" }, preview: { model: "[redacted]" } })
  }, 60_000)

  test("all working directories see the live terminal policy", async () => {
    const root = await temporary("cli-terminal-mode-")
    const first = path.join(root, "first")
    const second = path.join(root, "second")
    await Promise.all([fs.mkdir(first), fs.mkdir(second)])

    const config = path.join(root, "config", "loginom-ai-agent.json")
    const write = (network: NetworkMode.Mode) =>
      Bun.write(config, JSON.stringify({ network, permissions: [{ action: "shell", resource: "*", effect: "ask" }] }))

    const policy = async (call: Call, directory: string) => {
      await active(call, directory)
      const location = `location[directory]=${encodeURIComponent(directory)}`
      const session = (await call("POST", "/api/session", { location: { directory } })).data.id
      const permission = await call("POST", `/api/session/${session}/permission?${location}`, {
        action: "shell",
        resources: ["echo test"],
        source: { type: "tool", messageID: "msg_probe", id: "call_probe" },
      })
      const status = await call("POST", `/api/rpc/loginom.permission/terminalPolicy?${location}`, { input: {} })
      return { disabled: status.output.disabled, effect: permission.data.effect }
    }

    await write("device")
    const closed = await serve(root, async (call) => {
      expect(await policy(call, first)).toEqual({ disabled: true, effect: "deny" })
      await write("online")
      expect(await policy(call, first)).toEqual({ disabled: false, effect: "ask" })
      expect(await policy(call, second)).toEqual({ disabled: false, effect: "ask" })
      await write("intranet")
      expect(await policy(call, first)).toEqual({ disabled: true, effect: "deny" })
      expect(await policy(call, second)).toEqual({ disabled: true, effect: "deny" })
    }, { LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH: "true" })
    expect(closed.requests).toEqual([])
  }, 60_000)

  for (const kind of ["legacy", "persistent"] as const) {
    test.skipIf(process.platform === "win32" || (kind === "persistent" && !process.env.LOGINOM_AI_AGENT_PTY_BIN))(
      `tightening a live contour closes an open PTY (${kind})`, async () => {
        const model = scriptedModel([])
        using _server = model.server
        const { root, project, profile } = await productRoot(model.url, { model: "test/test-model", network: "device" })
        roots.push(root)
        const result = await serve(root, async (call, client) => {
          await active(call, project)
          const location = { directory: project }
          const settings = client.rpc(Definition)
          const terminal = () => client.rpc(TerminalPolicyRpc).terminalPolicy({}, { location })
          expect(await terminal()).toEqual({ disabled: true, source: "network" })

          const sessionID = (await call("POST", "/api/session", { location })).data.id
          const spec = { cwd: project, command: "/bin/cat", args: [], title: "Live network", env: {} }
          const open = async () => kind === "legacy"
            ? (await client.pty.create({ location, ...spec })).data
            : client.experimental.persistentPty.create({ sessionID, ...spec })
          const list = async (signal?: AbortSignal) => kind === "legacy"
            ? (await client.pty.list({ location }, { signal })).data
            : client.experimental.persistentPty.list({ sessionID }, { signal })

          for (const mode of ["device", "intranet"] as const) {
            expect(await settings.saveMode({ mode: "online" }, { location })).toBe("saved")
            expect(await terminal()).toEqual({ disabled: false })

            const pty = await open()
            expect(pty.status).toBe("running")
            expect((await list()).map(({ id }) => id)).toEqual([pty.id])

            expect(await settings.saveMode({ mode }, { location })).toBe("saved")
            expect(await terminal()).toEqual({ disabled: true, source: "network" })
            const deadline = AbortSignal.timeout(10_000)
            while ((await list(deadline)).length > 0) {
              deadline.throwIfAborted()
              await Bun.sleep(25)
            }
          }
        }, { LOGINOM_AI_AGENT_CONFIG_DIR: profile.config, LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH: "true" })
        expect(result.requests).toEqual([])
        expect(model.hits.count).toBe(0)
      }, 60_000,
    )
  }

  for (const mode of ["device", "intranet"] as const) {
    test.skipIf(process.platform === "win32" || !process.env.LOGINOM_AI_AGENT_PTY_BIN)(
      `tightening a live contour to ${mode} closes an inherited PTY`,
      async () => {
        const model = scriptedModel([])
        using _server = model.server
        const { root, project, profile } = await productRoot(model.url, { model: "test/test-model", network: "online" })
        roots.push(root)
        const env = { LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH: "true" }
        await Bun.write(path.join(root, "config", "loginom-ai-agent.json"), Bun.file(path.join(profile.config, "loginom-ai-agent.json")))
        const listener = await listen()
        const port = boundPort(listener)
        await close(listener)
        await Bun.write(path.join(root, "config", "service-local.json"), JSON.stringify({ port, password }))
        const args = ["--service"]
        const location = { directory: project }
        const original = await serve(root, async (call, client, pid) => {
          await active(call, project)
          const sessionID = (await call("POST", "/api/session", { location })).data.id
          const terminal = await client.experimental.persistentPty.create({
            sessionID,
            cwd: project,
            command: "/bin/sh",
            args: ["-c", 'while IFS= read -r line; do printf "%s\\n" "$line" >> input; done'],
            title: "Inherited terminal",
            env: {},
          })
          const { handoff } = await client.experimental.persistentPty.handoff()
          expect(handoff).not.toBeNull()
          return { sessionID, terminal, handoff, pid }
        }, env, args)
        const { sessionID, terminal, handoff, pid } = original.value
        const replacement = await serve(root, async (call, client, replacementPID, url) => {
          await active(call, project)
          expect(replacementPID).not.toBe(pid)
          const pty = client.experimental.persistentPty
          expect(await pty.list({ sessionID })).toMatchObject([{ id: terminal.id, pid: terminal.pid, status: "running" }])
          expect(process.kill(terminal.pid, 0)).toBe(true)
          const connectToken = () => pty.connectToken({ ptyID: terminal.id, "x-opencode-ticket": "1" })
          const { ticket } = await connectToken()
          const connect = new URL(`/api/experimental/persistent-pty/${terminal.id}/connect`, url)
          connect.protocol = "ws:"
          connect.searchParams.set("ticket", ticket)
          const socket = new WebSocket(connect)
          const attached = Promise.withResolvers<void>()
          const ready = AbortSignal.timeout(5_000)
          ready.addEventListener("abort", () => attached.reject(ready.reason), { once: true })
          socket.addEventListener("message", ({ data }) => {
            if (typeof data === "string" && data.includes('"type":"replay_complete"')) attached.resolve()
          })
          socket.addEventListener("close", () => attached.reject(new Error("PTY connection closed")), { once: true })
          try {
            await attached.promise
            socket.send("accepted\n")
            const input = path.join(project, "input")
            while (!(await Bun.file(input).exists()) || (await fs.readFile(input, "utf8")) !== "accepted\n") {
              ready.throwIfAborted()
              await Bun.sleep(20)
            }

            expect(await client.rpc(Definition).saveMode({ mode }, { location })).toBe("saved")
            if (socket.readyState === WebSocket.OPEN) socket.send("blocked\n")
            expect(await client.rpc(TerminalPolicyRpc).terminalPolicy({}, { location }))
              .toEqual({ disabled: true, source: "network" })
            await expect(connectToken()).rejects.toThrow(terminalClosedText)

            const deadline = AbortSignal.timeout(5_000)
            let running = true
            while (running && !deadline.aborted) {
              try {
                process.kill(terminal.pid, 0)
              } catch (error) {
                if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error
                running = false
              }
              if (running) await Bun.sleep(20)
            }
            expect(await fs.readFile(input, "utf8")).toBe("accepted\n")
            expect(running).toBe(false)
            expect(await pty.list({ sessionID })).toEqual([])
          } finally {
            socket.close()
          }
        }, { ...env, LOGINOM_AI_AGENT_PTY_HANDOFF: JSON.stringify(handoff) }, args)
        expect([...original.requests, ...replacement.requests]).toEqual([])
        expect(model.hits.count).toBe(0)
      },
      60_000,
    )
  }

  test("«Только этот компьютер» repeats S6 without a request off loopback", async () => {
    const root = await temporary("cli-network-device-")
    const project = path.join(root, "project")
    const model = scriptedModel([
      { tools: [{ name: "todowrite", input: { todos: [{ content: "check", status: "pending", priority: "low" }] } }] },
      { text: "done" },
    ])
    await Bun.write(path.join(root, "config", "loginom-ai-agent.json"), JSON.stringify({ network: "device" }))
    // A project cannot open the network the global config closed.
    await Bun.write(
      path.join(project, ".loginom-ai-agent", "loginom-ai-agent.json"),
      JSON.stringify({ network: "online", model: "stub/stub-model", providers: stub(model.url) }),
    )
    try {
      const result = await serve(root, async (call) => {
        await active(call, project)
        const query = `location[directory]=${encodeURIComponent(project)}`
        const models = (await call("GET", `/api/model?${query}`)).data as {
          providerID: string
        }[]
        const diagnostics = await call("POST", `/api/rpc/loginom.diagnostics/status?${query}`, {
          input: { check: false },
        })
        expect(diagnostics.output).toMatchObject({ model: { id: "stub/stub-model", available: true } })
        const session = (await call("POST", "/api/session", { location: { directory: project } })).data.id as string
        await call("POST", `/api/session/${session}/prompt`, { text: "Make a todo list" })
        await call("POST", `/api/experimental/session/${session}/wait`, {})
        return models.map((item) => item.providerID)
      })
      expect(result.requests).toEqual([])
      expect(result.value).toContain("stub")
      expect(result.value).not.toContain("opencode")
      // The turn ran: the next request carries the `todowrite` call and its result.
      expect(model.requests.length).toBeGreaterThanOrEqual(2)
      expect(JSON.stringify(model.requests.at(-1)?.messages)).toContain("todowrite")
      expect(JSON.stringify(model.requests.at(-1)?.messages)).toContain(`"role":"tool"`)
    } finally {
      await model.server.stop(true)
    }
  }, 60_000)

  // A service applies the saved environment of its config (`env`) before it starts the server. When that moves
  // LOGINOM_AI_AGENT_CONFIG_DIR, the mode comes from the directory the server then reads, not from the one it started with.
  test("«Только этот компьютер» in a config dir moved by the saved service environment keeps the service offline", async () => {
    const root = await temporary("cli-network-service-")
    const project = path.join(root, "project")
    const saved = path.join(root, "saved-config")
    await fs.mkdir(project)
    await Bun.write(
      path.join(saved, "loginom-ai-agent.json"),
      JSON.stringify({ network: "device", model: "stub/missing", providers: stub("http://127.0.0.1:9/v1") }),
    )
    const free = net.createServer()
    await new Promise<void>((resolve) => free.listen(0, "127.0.0.1", resolve))
    const port = (free.address() as net.AddressInfo).port
    await new Promise((resolve) => free.close(resolve))
    await Bun.write(
      path.join(root, "config", "service-local.json"),
      JSON.stringify({ port, env: { LOGINOM_AI_AGENT_CONFIG_DIR: saved } }),
    )
    const result = await serve(
      root,
      async (call) => {
        await active(call, project)
        const query = `location[directory]=${encodeURIComponent(project)}`
        const models = (await call("GET", `/api/model?${query}`)).data as {
          providerID: string
        }[]
        const diagnostics = await call("POST", `/api/rpc/loginom.diagnostics/status?${query}`, { input: { check: false } })
        const fallback = await call("GET", `/api/model/default?${query}`)
        const report = await call("POST", `/api/rpc/loginom.diagnostics/report?${query}`, { input: {} })
        return {
          models: models.map((item) => item.providerID),
          status: diagnostics.output,
          fallback: fallback.data,
          report: JSON.parse(report.output),
        }
      },
      {},
      ["--service"],
    )
    expect(result.requests).toEqual([])
    // The server read the moved config (its provider is listed) and offers no free model.
    expect(result.value.models).toContain("stub")
    expect(result.value.models).not.toContain("opencode")
    expect(result.value.fallback).toMatchObject({ providerID: "stub", id: "stub-model" })
    expect(result.value.status).toMatchObject({
      network: "device",
      model: { id: "stub/missing", available: false },
      catalog: { bundled: false, source: "notConnected" },
    })
    expect(result.value.report).toMatchObject({ model: "stub/missing" })
  }, 60_000)

  test("«Интернет» by default asks the model catalog and answers with OpenCode's free model", async () => {
    const free = await freeModel()
    try {
      const result = await freeTurn(free, {})
      expect(result.value.skills).toEqual(skills)
      expect(result.requests).toContain("CONNECT models.opencode.ai:443 HTTP/1.1")
      expect(result.value.models).toContain("big-pickle")
      // The free route signs in as `public`, not with a configured key.
      expect(free.authorizations).not.toHaveLength(0)
      expect(free.authorizations.every((value) => value === "Bearer public")).toBe(true)
      expect(result.value.messages).toContain("Free model answer")
    } finally {
      await free.server.stop(true)
    }
  }, 60_000)

  test("«Только этот компьютер» offers no free model from the same catalog", async () => {
    const free = await freeModel()
    try {
      const result = await freeTurn(free, { network: "device" })
      expect(result.value.skills).toEqual(skills)
      expect(result.requests).toEqual([])
      expect(result.value.models).not.toContain("big-pickle")
      expect(free.authorizations).toEqual([])
      expect(result.value.messages).not.toContain("Free model answer")
    } finally {
      await free.server.stop(true)
    }
  }, 60_000)
})

// `.claude` skills are never read, in either mode and without the variable; `.agents` is read by the same plugin, so its
// skill shows the roots were scanned.
const skills = { "home-agents": true, "home-claude": false, "project-claude": false }

// A model-less turn in a project whose catalog file lists only OpenCode's free model at `free`, with a skill in each of
// `~/.agents`, `~/.claude` and the project's `.claude`.
async function freeTurn(free: Awaited<ReturnType<typeof freeModel>>, config: Record<string, unknown>) {
  const root = await temporary("cli-network-free-")
  const project = path.join(root, "project")
  const skill = (directory: string, name: string) =>
    Bun.write(
      path.join(directory, name, "SKILL.md"),
      `---\nname: ${name}\ndescription: ${name} skill.\n---\n\n${name}\n`,
    )
  await skill(path.join(root, ".agents", "skills"), "home-agents")
  await skill(path.join(root, ".claude", "skills"), "home-claude")
  await skill(path.join(project, ".claude", "skills"), "project-claude")
  await Bun.write(path.join(root, "config", "loginom-ai-agent.json"), JSON.stringify(config))
  const catalog = path.join(root, "catalog.json")
  await Bun.write(catalog, JSON.stringify(free.catalog))
  return serve(
    root,
    async (call) => {
      await active(call, project)
      const query = `location[directory]=${encodeURIComponent(project)}`
      const listed = ((await call("GET", `/api/skill?${query}`)).data as { id: string }[]).map((item) => item.id)
      const models = (await call("GET", `/api/model?${query}`)).data as { id: string }[]
      const session = (await call("POST", "/api/session", { location: { directory: project } })).data.id as string
      await call("POST", `/api/session/${session}/prompt`, { text: "Say hello" })
      await call("POST", `/api/experimental/session/${session}/wait`, {})
      const messages = await call("GET", `/api/session/${session}/message`)
      return {
        skills: Object.fromEntries(Object.keys(skills).map((name) => [name, listed.includes(name)])),
        models: models.map((item) => item.id),
        messages: JSON.stringify(messages),
      }
    },
    { LOGINOM_AI_AGENT_MODELS_PATH: catalog },
  )
}

// OpenCode's free model as a local OpenAI-compatible server, and a catalog naming it as models.dev would.
async function freeModel() {
  const authorizations: (string | null)[] = []
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      if (!new URL(request.url).pathname.endsWith("/chat/completions"))
        return new Response("not found", { status: 404 })
      authorizations.push(request.headers.get("authorization"))
      const chunk = (body: unknown) => `data: ${JSON.stringify(body)}\n\n`
      const base = { id: "free", object: "chat.completion.chunk", created: 0, model: "big-pickle" }
      return new Response(
        [
          chunk({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "Free model answer" } }] }),
          chunk({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
          "data: [DONE]\n\n",
        ].join(""),
        { headers: { "content-type": "text/event-stream" } },
      )
    },
  })
  const catalog = {
    opencode: {
      id: "opencode",
      name: "OpenCode",
      env: ["OPENCODE_API_KEY"],
      models: {
        "big-pickle": {
          id: "big-pickle",
          type: "chat",
          name: "Big Pickle",
          release_date: "2025-10-17",
          modalities: { input: ["text"], output: ["text"] },
          capabilities: { tools: { supported: true }, reasoning: { supported: false } },
          cost: { text: { input: { price: 0 }, output: { price: 0 } } },
          api: {
            "chat-completions": {
              base_url: `http://127.0.0.1:${server.port}/v1`,
              sdk: { opencodeai: "@opencode/ai/providers/openai-compatible" },
            },
          },
        },
      },
    },
  }
  return { server, authorizations, catalog }
}

function stub(url: string) {
  return {
    stub: {
      name: "Stub provider",
      package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: url },
      models: {
        "stub-model": { name: "Stub model", capabilities: { tools: true, input: ["text"], output: ["text"] } },
      },
    },
  }
}

type Call = ReturnType<typeof api>

// `serve --port 0` (or `args`) in an isolated home with a recording proxy stub; `run` drives it, then the server stops.
async function serve<A>(
  root: string,
  run: (call: Call, client: ReturnType<typeof OpenCode.make>, pid: number, url: string) => Promise<A>,
  overrides: Record<string, string | undefined> = {},
  args = ["--port", "0"],
  windows?: { accessDeniedPort?: number },
) {
  const requests: string[] = []
  const proxy = net.createServer((socket) =>
    socket.once("data", (chunk) => {
      requests.push(chunk.toString("latin1").split("\r\n")[0]!)
      socket.destroy()
    }),
  )
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve))
  const address = `http://127.0.0.1:${(proxy.address() as net.AddressInfo).port}`
  const command = windows
    ? [path.join(import.meta.dir, "fixture/network-fallback.ts"), String(windows.accessDeniedPort ?? "")]
    : [path.join(cli, "src/index.ts"), "serve", ...args]
  const child = Bun.spawn([process.execPath, ...command], {
    // The CLI entry needs the preload from this package's bunfig.toml.
    cwd: cli,
    env: isolatedEnv(root, {
      LOGINOM_AI_AGENT_CONFIG_CONTENT: undefined,
      LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH: undefined,
      LOGINOM_AI_AGENT_DISABLE_FREE_MODELS: undefined,
      LOGINOM_AI_AGENT_DISABLE_CLAUDE_CODE: undefined,
      LOGINOM_AI_AGENT_DISABLE_CLAUDE_CODE_SKILLS: undefined,
      LOGINOM_AI_AGENT_MODELS_URL: undefined,
      LOGINOM_AI_AGENT_MODELS_PATH: undefined,
      LOGINOM_AI_AGENT_PASSWORD: password,
      LOGINOM_AI_AGENT_SERVICE_IDENTITY: undefined,
      LOGINOM_AI_AGENT_SERVICE_PORT: undefined,
      LOGINOM_AI_AGENT_RUNTIME_PROXY_SOURCE: undefined,
      OPENCODE_API_KEY: undefined,
      HTTPS_PROXY: address,
      HTTP_PROXY: address,
      ALL_PROXY: address,
      https_proxy: address,
      http_proxy: address,
      all_proxy: address,
      NO_PROXY: "127.0.0.1,localhost",
      no_proxy: "127.0.0.1,localhost",
      ...overrides,
    }),
    stdout: "pipe",
    stderr: "pipe",
  })
  try {
    const url = await listening(child)
    // A service keeps its password in its config file, written before it listens.
    const secret = args.includes("--service")
      ? (
          await Bun.file(
            path.join(root, "config", ServiceConfig.filename("local", ServiceConfig.identity(overrides))),
          ).json()
        ).password
      : password
    const client = OpenCode.make({
      baseUrl: url,
      headers: { authorization: `Basic ${btoa(`loginom-ai-agent:${secret}`)}` },
    })
    const value = await run(api(url, secret), client, child.pid, url)
    return { value, requests }
  } finally {
    child.kill("SIGTERM")
    await child.exited
    await new Promise((resolve) => proxy.close(resolve))
  }
}

// A cold Location lists its skills and models before the product plugin settles; it activates last.
async function active(call: Call, project: string) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const plugins = (await call("GET", `/api/plugin?location[directory]=${encodeURIComponent(project)}`)).data as {
      id?: string
      state: { status: string }
    }[]
    if (plugins.some((plugin) => plugin.id === "loginom.product" && plugin.state.status === "active")) return
    await Bun.sleep(50)
  }
  throw new Error("the product plugin did not activate")
}

async function listening(child: Bun.Subprocess<"ignore", "pipe", "pipe">) {
  const stderr = new Response(child.stderr).text()
  const decoder = new TextDecoder()
  const output = { text: "" }
  for await (const chunk of child.stdout) {
    output.text += decoder.decode(chunk)
    const url = /server listening on (http:\/\/\S+)/.exec(output.text)?.[1]
    if (url) return url
  }
  throw new Error(`serve exited with ${await child.exited}: ${await stderr}`)
}

function api(base: string, secret: string) {
  return async (method: string, route: string, body?: unknown) => {
    const response = await fetch(new URL(route, base), {
      method,
      headers: {
        authorization: `Basic ${btoa(`loginom-ai-agent:${secret}`)}`,
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${text}`)
    return text ? JSON.parse(text) : undefined
  }
}

async function temporary(prefix: string) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)))
  roots.push(root)
  return root
}

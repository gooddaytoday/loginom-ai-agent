import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { lookup } from "node:dns/promises"
import { once } from "node:events"
import { mkdtemp, mkdir, open, readFile, rm, stat, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"

// Run with the bundled Node and Xvfb as an unprivileged user in a network-isolated Linux container.
// The container's root must map updates.test to 127.0.0.1 and set root-owned policy.json to
// {"feedUrl":"https://updates.test:29483/"} with mode 0644. The installed beta needs a product update feed.
const slug = "loginom-ai-agent-beta"

const executable = process.env.LOGINOM_AI_AGENT_EXECUTABLE ?? join("/opt", slug, slug)

const feed = new URL("https://updates.test:29483/")

const policy = "/etc/loginom-ai-agent/policy.json"

const configName = "service-desktop.json"

assert.notEqual(process.getuid(), 0)

const policyInfo = await stat(policy)

assert.equal(policyInfo.uid, 0)

assert.equal(policyInfo.mode & 0o022, 0)

assert.deepEqual(JSON.parse(await readFile(policy, "utf8")), { feedUrl: feed.href })

assert.deepEqual(await lookup(feed.hostname, { all: true }), [{ address: "127.0.0.1", family: 4 }])

for (const mode of ["online", "device", "intranet"]) {
  for (const route of ["manual", "pac"]) {
    test(`saved service profile ${mode} with ${route} proxy`, async (t) => {
      const home = await mkdtemp(join(tmpdir(), "loginom-updater-network-"))
      t.after(() => rm(home, { recursive: true, force: true }))

      const xdg = {
        TMPDIR: join(home, "tmp"),
        XDG_CONFIG_HOME: join(home, "config"),
        XDG_STATE_HOME: join(home, "state"),
        XDG_CACHE_HOME: join(home, "cache"),
        XDG_DATA_HOME: join(home, "data"),
        XDG_RUNTIME_DIR: join(home, "runtime"),
      }

      const config = join(xdg.XDG_CONFIG_HOME, slug)
      const saved = join(home, "saved-service-config")

      for (const folder of [xdg.TMPDIR, xdg.XDG_RUNTIME_DIR, config, saved])
        await mkdir(folder, { recursive: true, mode: 0o700 })

      const counts = { proxyTCP: 0, connect: 0, feedConnect: 0, pacTCP: 0, pacGET: 0, feedTCP: 0 }
      const proxy = createServer((_req, res) => res.writeHead(502).end())
      proxy.on("connection", () => counts.proxyTCP++)
      proxy.on("connect", (req, socket) => {
        counts.connect++

        if (req.url === feed.host) counts.feedConnect++
        socket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n")
      })
      const proxyPort = await listen(t, proxy)

      const pac = createServer((_req, res) => {
        counts.pacGET++
        res.writeHead(200, { "content-type": "application/x-ns-proxy-autoconfig" })
        res.end(`function FindProxyForURL(url, host) {
          if (host === "127.0.0.1" || host === "localhost" || host === "${feed.hostname}") return "DIRECT";
          return "PROXY 127.0.0.1:${proxyPort}";
        }`)
      })

      pac.on("connection", () => counts.pacTCP++)
      const pacPort = await listen(t, pac)
      const update = createServer()
      update.on("connection", (socket) => {
        counts.feedTCP++
        socket.destroy()
      })
      await listen(t, update, Number(feed.port))

      const model = createServer((_req, res) => res.end('{"object":"list","data":[{"id":"local","object":"model"}]}'))
      const modelURL = `http://127.0.0.1:${await listen(t, model)}/v1`
      assert.equal((await (await fetch(modelURL + "/models")).json()).data[0].id, "local")
      await writeFile(join(config, "network.json"), JSON.stringify({ network: "online" }))
      await writeFile(join(config, configName), JSON.stringify({ env: { LOGINOM_AI_AGENT_CONFIG_DIR: saved } }))
      await writeFile(join(saved, "network.json"), JSON.stringify({ network: mode }))
      await writeFile(join(saved, "loginom-ai-agent.jsonc"), JSON.stringify({
        model: "test/local",
        providers: {
          test: {
            name: "Local test",
            package: "@opencode/ai/providers/openai-compatible",
            settings: { baseURL: modelURL },
            models: { local: { name: "Local test" } },
          },
        },
      }))

      const network = route === "pac"
        ? `--proxy-pac-url=http://127.0.0.1:${pacPort}/proxy.pac`
        : `--proxy-server=http://127.0.0.1:${proxyPort}`

      const flags = [network]

      if (process.env.LOGINOM_AI_AGENT_TEST_NO_SANDBOX === "1") flags.push("--no-sandbox")
      const log = await open(join(home, "desktop.log"), "w")

      const app = spawn(executable, flags, {
        cwd: home,
        env: {
          ...xdg,
          HOME: home,
          PATH: process.env.PATH,
          DISPLAY: process.env.DISPLAY,
          XAUTHORITY: process.env.XAUTHORITY,
          DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
          HTTPS_PROXY: route === "manual" ? `http://127.0.0.1:${proxyPort}` : undefined,
          LOGINOM_AI_AGENT_DISABLE_FREE_MODELS: "1",
          LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH: "1",
          LOGINOM_AI_AGENT_NO_UPDATE_NOTIFIER: "1",
        },
        stdio: ["ignore", log.fd, log.fd],
      })

      const closed = once(app, "close")
      closed.catch(() => {})
      await log.close()
      let service
      let headers

      try {
        const registration = join(xdg.XDG_STATE_HOME, slug, configName)
        const fallback = join(home, ".local", "state", slug, configName)
        service = await until(app, async () =>
          JSON.parse(await readFile(registration, "utf8").catch(() => readFile(fallback, "utf8"))),
        )
        headers = {
          authorization: "Basic " + Buffer.from("loginom-ai-agent:" + service.password).toString("base64"),
          "content-type": "application/json",
        }
        const url = new URL("/api/rpc/loginom.network/status", service.url)
        url.searchParams.set("location[directory]", home)

        const status = await until(app, async () => {
          const response = await fetch(url, {
            method: "POST",
            body: JSON.stringify({ input: {} }),
            headers,
            signal: AbortSignal.timeout(6000),
          })

          if (response.ok) return (await response.json()).output
          throw Error(`Network status HTTP ${response.status}`)
        })

        assert.equal(status.network.mode, mode)

        if (mode === "online") {
          await until(app, () => (route === "manual" ? counts.feedConnect > 0 : counts.pacGET > 0 && counts.feedTCP > 0))
        } else {
          assert.equal(status.proxy.source, "disabled")
          await sleep(2000)
          assert.deepEqual(counts, { proxyTCP: 0, connect: 0, feedConnect: 0, pacTCP: 0, pacGET: 0, feedTCP: 0 })
        }
      } finally {
        t.diagnostic(JSON.stringify({ mode, route, ...counts }))

        if (app.kill("SIGTERM")) {
          await Promise.race([closed, sleep(3000, undefined, { ref: false })])

          if (app.exitCode === null && app.signalCode === null) app.kill("SIGKILL")
          await closed
        }
        // Desktop owns this service. Wait for its port to close before starting the next case.

        if (service) {
          await fetch(new URL("/api/experimental/service/stop", service.url), {
            method: "POST",
            headers,
            signal: AbortSignal.timeout(2000),
          }).then((response) => response.body?.cancel(), () => undefined)
          const untilStopped = Date.now() + 10_000

          while (true) {
            const response = await fetch(service.url, { signal: AbortSignal.timeout(1000) }).catch(() => undefined)

            if (!response) break
            await response.body?.cancel()

            if (Date.now() >= untilStopped) throw Error("Desktop service is still listening")
            await sleep(200)
          }
        }
      }
    })
  }
}

async function listen(t, server, port = 0) {
  server.listen(port, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()

    return new Promise((resolve) => server.close(resolve))
  })

  return server.address().port
}

async function until(app, probe) {
  const end = Date.now() + 60_000
  let error

  while (Date.now() < end) {
    if (app.exitCode !== null || app.signalCode !== null) throw Error("Desktop exited")

    try {
      const value = await probe()

      if (value) return value
    } catch (issue) {
      error = issue
    }

    await sleep(200)
  }

  throw Error("Desktop check timed out", { cause: error })
}

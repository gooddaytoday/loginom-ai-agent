import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
import { CliProfile } from "../src/profile"
import { isolatedEnv } from "./fixture/environment"

// Loginom AI Agent (closed contour): both entries of the CLI with a collector that counts connections, not requests. The
// collector is on this computer, which the contour otherwise allows: telemetry is off there whatever the address.
const cli = path.join(import.meta.dir, "..")
const password = "otlp-startup-test"

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "otlp-startup-"))
  const requests: string[] = []
  const seen = { connections: 0 }
  const collector = http.createServer((request, response) => {
    requests.push(request.url ?? "")
    request.resume().once("end", () => response.writeHead(200).end("{}"))
  })
  collector.on("connection", () => seen.connections++)
  await new Promise<void>((resolve) => collector.listen(0, "127.0.0.1", resolve))
  const address = collector.address()
  if (!address || typeof address === "string") throw new Error("OTLP collector has no TCP address")
  const network = (directory: string, mode: string) =>
    Bun.write(path.join(root, directory, "loginom-ai-agent.json"), JSON.stringify({ network: mode }))
  return {
    root,
    requests,
    seen,
    network,
    spawn: (args: string[], environment: Record<string, string | undefined> = {}) =>
      Bun.spawn([process.execPath, ...args], {
        cwd: cli,
        env: isolatedEnv(root, {
          LOGINOM_AI_AGENT_SERVICE_IDENTITY: undefined,
          LOGINOM_AI_AGENT_SERVICE_LOG_DIR: path.join(root, "service-logs"),
          LOGINOM_AI_AGENT_NO_UPDATE_NOTIFIER: "1",
          LOGINOM_AI_AGENT_DISABLE_FREE_MODELS: "1",
          OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${address.port}`,
          OTEL_EXPORTER_OTLP_HEADERS: undefined,
          ...environment,
        }),
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        timeout: 40_000,
        killSignal: "SIGKILL",
      }),
    async [Symbol.asyncDispose]() {
      await fs.rm(root, { recursive: true, force: true })
      collector.closeAllConnections()
      await new Promise<void>((resolve) => collector.close(() => resolve()))
    },
  }
}

const listening = async (child: { stdout: ReadableStream<Uint8Array> }) => {
  let output = ""
  const decoder = new TextDecoder()
  for await (const chunk of child.stdout) {
    output += decoder.decode(chunk, { stream: true })
    const url = /(?:listening on |"url":")(http:\/\/[^"\s]+)/.exec(output)?.[1]
    if (url) return url
  }
  throw new Error("The server did not listen")
}

const authorization = `Basic ${btoa(`loginom-ai-agent:${password}`)}`
const stop = (url: string) =>
  fetch(new URL("/api/experimental/service/stop", url), { method: "POST", headers: { authorization } })

test.each(["closed", "device", "online"])("a command of a profile in %s", async (mode) => {
  await using f = await fixture()
  const profile = path.join(f.root, "profile")
  CliProfile.apply(isolatedEnv(f.root, { LOGINOM_AI_AGENT_CLI_PROFILE: profile }))
  await f.network("profile/config", mode)
  const child = f.spawn(["src/loginom-cli.ts", "debug", "paths"], {
    LOGINOM_AI_AGENT_CLI_PROFILE: profile,
    LOGINOM_AI_AGENT_CLI_ROOT: undefined,
    LOGINOM_AI_AGENT_SERVICE_LOG_DIR: undefined,
  })
  const stderr = new Response(child.stderr).text()
  await new Response(child.stdout).text()
  expect(await child.exited, await stderr).toBe(0)
  if (mode === "online") return expect(f.requests).toContain("/v1/logs")
  expect(f.seen.connections).toBe(0)
}, 45_000)

test("a server without the managed service reads its own config, not the service's saved one", async () => {
  await using f = await fixture()
  await f.network("config", "closed")
  await f.network("saved-config", "online")
  await Bun.write(
    path.join(f.root, "config", "service-local.json"),
    JSON.stringify({ password, env: { LOGINOM_AI_AGENT_CONFIG_DIR: path.join(f.root, "saved-config") } }),
  )
  const child = f.spawn(["src/index.ts", "serve", "--service=n", "--stdio", "--port", "0"])
  const stderr = new Response(child.stderr).text()
  await listening(child)
  await child.stdin.end()
  expect(await child.exited, await stderr).toBe(0)
  expect(f.seen.connections).toBe(0)
}, 45_000)

test("the service decides with the config its saved environment names, before anything is sent", async () => {
  await using f = await fixture()
  await f.network("config", "online")
  await f.network("saved-config", "closed")
  await Bun.write(
    path.join(f.root, "config", "service-local.json"),
    JSON.stringify({ password, env: { LOGINOM_AI_AGENT_CONFIG_DIR: path.join(f.root, "saved-config") } }),
  )
  const child = f.spawn(["src/index.ts", "serve", "--service", "--port", "0"])
  const stderr = new Response(child.stderr).text()
  expect((await stop(await listening(child))).status).toBe(202)
  expect(await child.exited, await stderr).toBe(0)
  expect(f.seen.connections).toBe(0)
}, 45_000)

test("an online service sends logs and traces, and stops once the contour closes", async () => {
  await using f = await fixture()
  await f.network("config", "online")
  await Bun.write(path.join(f.root, "config", "service-local.json"), JSON.stringify({ password }))
  const child = f.spawn(["src/index.ts", "serve", "--service", "--port", "0"])
  const stderr = new Response(child.stderr).text()
  const url = await listening(child)
  const call = () => fetch(new URL("/api/location", url), { headers: { authorization } }).then((reply) => reply.text())
  const deadline = Date.now() + 20_000
  while (!(f.requests.includes("/v1/logs") && f.requests.includes("/v1/traces")) && Date.now() < deadline) {
    await call()
    await Bun.sleep(100)
  }
  expect(f.requests).toContain("/v1/logs")
  expect(f.requests).toContain("/v1/traces")

  await NetworkMode.save(path.join(f.root, "config"), "closed")
  // An export already on its way may still arrive.
  await Bun.sleep(1_500)
  const sent = f.requests.length
  for (const _ of Array(10)) await call()
  await Bun.sleep(6_000)
  expect((await stop(url)).status).toBe(202)
  expect(await child.exited, await stderr).toBe(0)
  expect(f.requests.length).toBe(sent)
}, 60_000)

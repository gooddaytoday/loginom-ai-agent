import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { CliProfile } from "../src/profile"
import { isolatedEnv } from "./fixture/environment"

const cli = path.join(import.meta.dir, "..")
const password = "otlp-startup-test"
const scenarios = [
  { launcher: "standalone", network: "device" },
  { launcher: "standalone", network: "online" },
  { launcher: "stdio", network: "device" },
  { launcher: "service", network: "device" },
  { launcher: "service", network: "online" },
] as const

test.each(scenarios)("$launcher starts with local logging and respects OTLP policy in $network", async (scenario) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "otlp-startup-"))
  const requests: string[] = []
  let connections = 0
  const collector = http.createServer((request, response) => {
    requests.push(request.url ?? "")
    request.resume().once("end", () => response.writeHead(200).end("{}"))
  })
  collector.on("connection", () => connections++)
  await new Promise<void>((resolve) => collector.listen(0, "127.0.0.1", resolve))

  try {
    const address = collector.address()
    if (!address || typeof address === "string") throw new Error("OTLP collector has no TCP address")
    const standalone = scenario.launcher === "standalone"
    const service = scenario.launcher === "service"
    const profile = path.join(root, "profile")
    const serviceLogs = path.join(root, "service-logs")
    if (standalone) CliProfile.apply(isolatedEnv(root, { LOGINOM_AI_AGENT_CLI_PROFILE: profile }))
    const effectiveConfig = path.join(root, standalone ? "profile/config" : service ? "saved-config" : "config")
    await Bun.write(
      path.join(effectiveConfig, "loginom-ai-agent.json"),
      JSON.stringify({ network: scenario.network }),
    )
    if (!standalone) {
      const alternateConfig = path.join(root, service ? "config" : "saved-config")
      await Bun.write(path.join(alternateConfig, "loginom-ai-agent.json"), JSON.stringify({ network: "online" }))
      await Bun.write(
        path.join(root, "config", "service-local.json"),
        JSON.stringify({
          password,
          env: { LOGINOM_AI_AGENT_CONFIG_DIR: service ? effectiveConfig : alternateConfig },
        }),
      )
    }
    const args = standalone
      ? ["src/loginom-cli.ts", "debug", "paths"]
      : ["src/index.ts", "serve", ...(service ? ["--service"] : ["--service=n", "--stdio"]), "--port", "0"]
    const child = Bun.spawn([process.execPath, ...args], {
      cwd: cli,
      env: isolatedEnv(root, {
        LOGINOM_AI_AGENT_CLI_PROFILE: profile,
        LOGINOM_AI_AGENT_CLI_ROOT: undefined,
        LOGINOM_AI_AGENT_SERVICE_IDENTITY: undefined,
        LOGINOM_AI_AGENT_SERVICE_LOG_DIR: standalone ? undefined : serviceLogs,
        LOGINOM_AI_AGENT_NO_UPDATE_NOTIFIER: "1",
        LOGINOM_AI_AGENT_DISABLE_FREE_MODELS: "1",
        OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${address.port}`,
        OTEL_EXPORTER_OTLP_HEADERS: undefined,
      }),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      timeout: 20_000,
      killSignal: "SIGKILL",
    })
    const stderr = new Response(child.stderr).text()
    try {
      if (!standalone) {
        let output = ""
        let listening = false
        const decoder = new TextDecoder()
        for await (const chunk of child.stdout) {
          output += decoder.decode(chunk, { stream: true })
          const url = (service ? /server listening on (http:\/\/\S+)/ : /"url":"(http:\/\/[^"]+)"/).exec(output)?.[1]
          if (!url) continue
          listening = true
          if (!service) {
            await child.stdin.end()
            break
          }
          const stopped = await fetch(new URL("/api/experimental/service/stop", url), {
            method: "POST",
            headers: { authorization: `Basic ${btoa(`loginom-ai-agent:${password}`)}` },
            signal: AbortSignal.timeout(5_000),
          })
          expect(stopped.status).toBe(202)
          break
        }
        expect(listening).toBe(true)
      } else {
        await new Response(child.stdout).text()
      }
      expect(await child.exited, await stderr).toBe(0)
    } finally {
      if (child.exitCode === null) child.kill()
      await child.exited
    }

    const logs = standalone ? path.join(profile, "data", "log") : serviceLogs
    const files = (await fs.readdir(logs)).filter((file) => file.endsWith(".log"))
    const content = await Promise.all(files.map((file) => Bun.file(path.join(logs, file)).text()))
    expect(content.join("\n")).toContain("cli starting")
    if (scenario.network === "device") {
      expect(connections).toBe(0)
      expect(requests).toEqual([])
    } else {
      expect(connections).toBeGreaterThan(0)
      expect(requests).toContain("/v1/logs")
      if (service) expect(requests).toContain("/v1/traces")
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true })
    collector.closeAllConnections()
    await new Promise<void>((resolve) => collector.close(() => resolve()))
  }
}, 30_000)

import { expect, test } from "bun:test"
import { fileURLToPath } from "node:url"

test.each([
  "legacy off",
  "unreachable",
  "socks-only",
  "timeout",
  "failed",
  "failed update handoff",
  "Windows timeout and retry",
  "Windows service recovery",
  "Windows service reuse",
  "Windows service changes proxy",
  "Windows service switches to direct",
  "Windows direct service reuse",
  "Windows service adds a proxy exception",
  "Windows service removes a proxy exception",
  "Windows service keeps equivalent proxy exceptions",
  "Windows service reports an older proxy status",
  "Windows service proxy status loads",
  "Windows service proxy status stays unavailable",
  "cold online manual",
  "cold device manual",
  "cold online pac",
  "cold broken pac",
  "cold intranet pac",
  "cold intranet inherited pac",
  "cold intranet inherited direct",
])("Desktop system proxy: %s", async (scenario) => {
  const fixture = fileURLToPath(new URL("../../../test/system-proxy.fixture.ts", import.meta.url))
  const child = Bun.spawn([process.execPath, fixture, scenario], { stdout: "pipe", stderr: "pipe" })

  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])

  expect({ code, output: code ? stdout + stderr : "" }).toEqual({ code: 0, output: "" })
})

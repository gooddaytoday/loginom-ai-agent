import { expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { NetworkMode } from "../src/network-mode"
import { MachinePolicy } from "../src/policy"

const file = "/etc/loginom-ai-agent/policy.json"

test("the administrator guide provides valid policies for all three network modes", async () => {
  const guide = await readFile(new URL("../../../docs/testing/loginom-ai-agent/machine-policy.md", import.meta.url), "utf8")
  const modes = Array.from(guide.matchAll(/^```json\r?\n([\s\S]*?)^```$/gm), ([, example]) => {
    const policy = MachinePolicy.parse(example, file)
    if (policy.kind !== "valid") throw new Error(`Invalid administrator example: ${policy.kind}`)
    return policy.fields.network
  })
  expect(modes).toEqual(["online", "intranet", "device"])
})

test("the machine policy keeps the existing platform paths", () => {
  expect(MachinePolicy.filePath("linux")).toBe(file)
  expect(MachinePolicy.filePath("darwin")).toBe("/Library/Application Support/Loginom AI Agent/policy.json")
  expect(MachinePolicy.filePath("win32", "D:\\ProgramData")).toBe("D:\\ProgramData\\Loginom AI Agent\\policy.json")
})

test.each([
  "null",
  "[]",
  '{"network":"closed"}',
  '{"unknown":true}',
  '{"updates":false}',
  '{"channel":"beta"}',
  '{"feedUrl":"http://updates.example.test"}',
  '{"feedUrl":"https://user:pass@updates.example.test"}',
  '{"feedUrl":"https://updates.example.test?token=sample"}',
])("an unsupported policy has a safe diagnostic (%s)", (input) => {
  expect(MachinePolicy.parse(input, file)).toEqual({ kind: "invalid", reason: "unsupported", file })
})

test("broken JSON has a safe diagnostic", () => {
  expect(MachinePolicy.parse('{"network":', file)).toEqual({ kind: "invalid", reason: "format", file })
})

test("network and update locks belong to the fields the administrator set", () => {
  const network = MachinePolicy.parse('{"network":"intranet"}', file)
  expect(network.kind === "valid" && MachinePolicy.updateManaged(network.fields)).toBe(false)
  expect(NetworkMode.managedMode(network)).toBe("intranet")

  const updates = MachinePolicy.parse(
    '{"updates":"off","channel":"stable","feedUrl":"https://updates.example.test"}',
    file,
  )
  expect(updates.kind === "valid" && MachinePolicy.updateManaged(updates.fields)).toBe(true)
  expect(NetworkMode.managedMode(updates)).toBeUndefined()
})

test("an explicit machine mode and invalid policy take precedence over a saved user preference", async () => {
  const config = await mkdtemp(path.join(tmpdir(), "loginom-network-policy-"))
  try {
    await writeFile(path.join(config, "loginom-ai-agent.jsonc"), '{"network":"device"}')
    const absent: MachinePolicy.Result = { kind: "absent", file }
    expect(await NetworkMode.read(config, absent)).toBe("device")
    await NetworkMode.save(config, "intranet")
    expect(await NetworkMode.read(config, absent)).toBe("intranet")
    expect(await NetworkMode.read(config, MachinePolicy.parse('{"network":"online"}', file))).toBe("online")
    expect(await NetworkMode.read(config, MachinePolicy.parse('{"unknown":true}', file))).toBe("device")
    expect(await NetworkMode.read(config, absent)).toBe("intranet")
  } finally {
    await rm(config, { recursive: true, force: true })
  }
})

test("Desktop resolves the saved service config directory with the same machine priority as the CLI", async () => {
  const config = await mkdtemp(path.join(tmpdir(), "loginom-service-network-"))
  try {
    const filename = "service-desktop.json"
    const other = path.join(config, "other")
    const env = { LOGINOM_AI_AGENT_CONFIG_DIR: other }
    const absent: MachinePolicy.Result = { kind: "absent", file }

    await NetworkMode.save(config, "online")
    await NetworkMode.save(other, "device")
    await writeFile(path.join(config, filename), JSON.stringify({ env, remote: false }))
    expect(await NetworkMode.readService(config, filename, absent)).toBe("device")

    const locked = MachinePolicy.parse('{"network":"intranet"}', file)
    expect(await NetworkMode.readService(config, filename, locked)).toBe("intranet")

    await writeFile(path.join(config, filename), JSON.stringify({ env, port: "invalid" }))
    expect(await NetworkMode.readService(config, filename, absent)).toBe("online")
  } finally {
    await rm(config, { recursive: true, force: true })
  }
})

test("the machine allows exact organization origins and always confines device mode to loopback", () => {
  const policy = MachinePolicy.parse(
    '{"allowedDestinations":["https://models.example.test:8443","http://192.0.2.10"]}',
    "policy.json",
  )
  expect(policy.kind).toBe("valid")
  for (const [url, allowed] of [
    ["https://models.example.test:8443/chat", true],
    ["http://192.0.2.10/v1", true],
    ["https://models.example.test/chat", false],
    ["https://other.models.example.test:8443/chat", false],
    ["http://192.0.2.11/v1", false],
    ["http://localhost:9000/v1", true],
    ["http://[::1]:9000/v1", true],
    ["http://127.0.0.2:9000/v1", true],
    ["http://127.0.0.1.example.test:9000/v1", false],
  ] as const) {
    expect(NetworkMode.allows({ mode: "intranet", policy }, new URL(url))).toBe(allowed)
  }
  expect(NetworkMode.allows({ mode: "device", policy }, new URL("https://models.example.test:8443"))).toBe(false)
  expect(MachinePolicy.parse('{"allowedDestinations":["https://example.test/only-this-path"]}', "policy.json").kind)
    .toBe("invalid")
})

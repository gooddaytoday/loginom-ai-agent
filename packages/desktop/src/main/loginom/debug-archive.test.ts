import { afterEach, expect, test } from "bun:test"
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from "@zip.js/zip.js"
import { cliCredentials } from "@loginom-ai-agent/loginom-host/connection/cli-credentials"
import { connectionStore } from "@loginom-ai-agent/loginom-host/connection/connection-store"
import { secretTool } from "../../../../loginom-host/test/fixtures/secret-tool"
import { DebugArchive } from "./debug-archive"

// Contract (C5.2 LOG-01, C5.10 SEC-01): on Linux the service's Host erases the secrets of older generations, which the
// archive then no longer knows to mask. Desktop's debug archive omits every log begun before they were erased and still
// masks the secrets the service keeps. Secret Service is a stand-in `secret-tool`; the values are fictional.
const environment = { PATH: process.env.PATH, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS }

const roots: string[] = []

afterEach(async () => {
  for (const [key, value] of Object.entries(environment)) {
    if (value === undefined) delete process.env[key]

    if (value !== undefined) process.env[key] = value
  }

  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})

test.skipIf(process.platform !== "linux")(
  "Desktop exports validation stages and operation IDs with the same secret protection as its logs",
  async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "desktop-debug-archive-")))
    roots.push(root)
    Object.assign(process.env, (await secretTool(path.join(root, "keyring"))).environment)
    const data = path.join(root, "data")
    const loginom = path.join(data, "loginom")
    const resources = path.join(root, "resources")
    const logs = path.join(root, "logs")
    mkdirSync(resources)

    // A service profile of an earlier Desktop: plaintext generations, the first with the previous password.
    const legacy = connectionStore(path.join(loginom, "connection"), cliCredentials("linux"))

    for (const [generation, password] of [
      [1, "fixture-desktop-previous"],
      [2, "fixture-desktop-current"],
    ] as const) {
      await legacy.stage({ generation, revision: generation, url: "https://app.loginom.ai", username: "u", apiKey: "", password })
      await legacy.activate(generation)
    }

    put(path.join(logs, "run-1", "main.log"), "signed in with fixture-desktop-previous, then fixture-desktop-current\n")

    // The service's Host starts: it seals the records and erases the previous password.
    const host = cliCredentials("linux", { root: loginom, resources, desktop: true })
    await connectionStore(path.join(loginom, "connection"), host).protectDesktopCredentials()
    await Bun.sleep(20)
    appendFileSync(path.join(logs, "run-1", "main.log"), "still running after the erase\n")
    put(path.join(logs, "run-2", "main.log"), "signed in with fixture-desktop-current\n")
    const validationLog = "validation/startup-phases.jsonl"
    const failureLog = "validation/startup-failures.jsonl"
    const operationLog = "runtime/generations/2/chats/fixture-chat/attempts/fixture-attempt/execution-events.jsonl"
    const privateFile = "validation/profile/cookies.jsonl"
    put(path.join(loginom, validationLog), '{"phase":"login.navigation","note":"fixture-desktop-current"}\n')
    put(path.join(loginom, failureLog), '{"phase":"login.navigation","error":{"code":"LOGINOM_LOGIN_FAILED"}}\n')
    put(path.join(loginom, operationLog), '{"session_id":"fixture-dock-session","operation_id":"fixture-operation"}\n')
    put(path.join(loginom, privateFile), '{"example":"private browser data"}\n')

    const { zip, manifest } = await DebugArchive.build({
      data,
      resources,
      dockHome: path.join(root, "dock"),
      extra: [],
      logs: [{ dir: logs, prefix: "desktop", match: /\.log$/ }],
      attachDumps: false,
      manifest: {},
    })

    const files = await unpack(zip)
    const bytes = Buffer.concat([...files].flatMap(([name, value]) => [Buffer.from(name), Buffer.from(value)]))

    for (const value of ["fixture-desktop-previous", "fixture-desktop-current"]) expect(bytes.includes(value)).toBe(false)
    expect(manifest).toMatchObject({ knownSecrets: "ok" })
    expect(manifest.files).toContainEqual(
      expect.objectContaining({ name: "desktop/run-1/main.log", status: "omitted", reason: "retired-secret" }),
    )
    expect(new TextDecoder().decode(files.get("desktop/run-2/main.log"))).toBe("signed in with [redacted]\n")
    expect(new TextDecoder().decode(files.get(validationLog))).toContain('"phase":"login.navigation"')
    expect(new TextDecoder().decode(files.get(failureLog))).toContain('"code":"LOGINOM_LOGIN_FAILED"')
    expect(new TextDecoder().decode(files.get(operationLog))).toContain('"operation_id":"fixture-operation"')
    expect(new TextDecoder().decode(files.get(operationLog))).toContain('"session_id":"fixture-dock-session"')
    expect([...files.keys()]).not.toContain(privateFile)
  },
)

function put(file: string, text: string) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, text, { mode: 0o600 })
}

async function unpack(zip: Uint8Array) {
  const reader = new ZipReader(new Uint8ArrayReader(zip))
  const entries = await reader.getEntries()
  const files = new Map<string, Uint8Array>()

  for (const entry of entries) if (!entry.directory) files.set(entry.filename, await entry.getData!(new Uint8ArrayWriter()))
  await reader.close()

  return files
}

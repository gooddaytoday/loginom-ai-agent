import { afterEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from "@zip.js/zip.js"
import { cliCredentials } from "@loginom-ai-agent/loginom-host/connection/cli-credentials"
import { connectionStore } from "@loginom-ai-agent/loginom-host/connection/connection-store"
import { buildDiagnosticsArchive } from "@loginom-ai-agent/loginom-host/diagnostics-export"
import { writeOutcomes } from "@loginom-ai-agent/loginom-host/write-outcomes"
import { createLoginomHost } from "../../../../loginom-host/src/host"
import { chatId } from "../../../../loginom-host/src/host-port"
import { stageKnowledgeFixture, waitForKnowledge } from "../../../../loginom-host/test/fixtures/knowledge"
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
  "Desktop exports startup failures and correlates operations by chat with the same secret protection as its logs",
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
    const apiKey = "fixture-desktop-api-key"
    const cookie = "fixture-desktop-cookie"
    const authorization = "fixture-desktop-auth-token"

    for (const [generation, password] of [
      [1, "fixture-desktop-previous"],
      [2, "fixture-desktop-current"],
    ] as const) {
      await legacy.stage({ generation, revision: generation, url: "https://app.loginom.ai", username: "u", apiKey, password })
      await legacy.activate(generation)
    }

    put(path.join(logs, "run-1", "main.log"), "signed in with fixture-desktop-previous, then fixture-desktop-current\n")

    // The service's Host starts: it seals the records and erases the previous password.
    const host = cliCredentials("linux", { root: loginom, resources, desktop: true })
    const store = connectionStore(path.join(loginom, "connection"), host)
    await store.protectDesktopCredentials()
    const { at } = await store.retired()
    if (at === undefined) throw Error("Expected the previous password to be retired")
    await Bun.sleep(20)
    appendFileSync(path.join(logs, "run-1", "main.log"), "still running after the erase\n")
    put(path.join(logs, "run-2", "main.log"), "signed in with fixture-desktop-current\n")
    const validationLog = `validation/startup-${at}/startup-phases.jsonl`
    const failureLog = `validation/startup-${at}/startup-failures.jsonl`
    const operationChat = "ses_fixture-operation"
    const failedChat = "ses_fixture-failed-start"
    const operationPath = (chat: string) => `runtime/generations/2/chats/${chat}/attempts/fixture-attempt/execution-events.jsonl`
    const runtimePhases = "runtime/startup-phases.jsonl"
    const runtimeFailures = `runtime/startup-${at}/startup-failures.jsonl`
    const privateFile = "validation/profile/cookies.jsonl"
    put(path.join(loginom, validationLog), '{"phase":"login.navigation","note":"fixture-desktop-current"}\n')
    put(path.join(loginom, failureLog), '{"phase":"login.navigation","error":{"code":"LOGINOM_LOGIN_FAILED"}}\n')
    put(path.join(loginom, operationPath(chatId(operationChat))), '{"session_id":"fixture-dock-session","operation_id":"fixture-operation"}\n')
    put(path.join(loginom, runtimePhases), JSON.stringify({ chat: chatId(failedChat), phase: "login.navigation", status: "failed" }) + "\n")
    put(path.join(loginom, runtimeFailures), JSON.stringify({
      chat: chatId(failedChat), phase: "login.navigation", error: { code: "LOGINOM_URL_UNREACHABLE" },
      note: apiKey, headers: { Cookie: `session=${cookie}`, Authorization: `Bearer ${authorization}` },
    }) + "\n")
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

    for (const value of ["fixture-desktop-previous", "fixture-desktop-current", apiKey, cookie, authorization])
      expect(bytes.includes(value)).toBe(false)
    expect(manifest).toMatchObject({ knownSecrets: "ok" })
    expect(manifest.files).toContainEqual(
      expect.objectContaining({ name: "desktop/run-1/main.log", status: "omitted", reason: "retired-secret" }),
    )
    expect(new TextDecoder().decode(files.get("desktop/run-2/main.log"))).toBe("signed in with [redacted]\n")
    expect(new TextDecoder().decode(files.get(validationLog))).toContain('"phase":"login.navigation"')
    expect(new TextDecoder().decode(files.get(failureLog))).toContain('"code":"LOGINOM_LOGIN_FAILED"')
    const operationHash = createHash("sha256").update(operationChat).digest("hex")
    const failedHash = createHash("sha256").update(failedChat).digest("hex")
    const operation = JSON.parse(new TextDecoder().decode(files.get(operationPath(operationHash))))
    const failure = new TextDecoder().decode(files.get(runtimeFailures))
    expect(new TextDecoder().decode(files.get(runtimePhases))).toContain('"status":"failed"')
    expect(failure).toContain('"code":"LOGINOM_URL_UNREACHABLE"')
    expect(failure).toContain(`"chat":"${failedHash}"`)
    expect(operation).toMatchObject({ operation_id: "fixture-operation", session_id: "fixture-dock-session" })
    expect(files.has(operationPath(failedHash))).toBe(false)
    expect([...files.keys()]).not.toContain(privateFile)
  },
)

for (const { retired, invalidObject } of [
  { retired: false, invalidObject: false },
  { retired: true, invalidObject: false },
  { retired: false, invalidObject: true },
]) {
  test.skipIf(process.platform !== "linux")(`Desktop exports a chat startup failure before Runtime launch, retired=${retired}, invalidObject=${invalidObject}`, async () => {
    const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
    if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "desktop-early-start-")))
    roots.push(root)
    Object.assign(process.env, (await secretTool(path.join(root, "keyring"))).environment)
    const data = path.join(root, "data")
    const loginom = path.join(data, "loginom")
    const resources = path.join(root, "resources")
    const previousPassword = "fixture-retired-manifest-password"
    const currentPassword = "fixture-current-manifest-password"
    const malformedFragment = "fixture-unparsed-manifest-fragment"
    const legacy = "runtime/startup-failures.jsonl"
    const launched = path.join(root, "runtime-launched")
    await stageKnowledgeFixture(resources)
    await fs.mkdir(path.join(resources, "bin"))
    await fs.symlink(node, path.join(resources, "bin", "node"))
    put(path.join(resources, "runtime/src/managed-entry.mjs"),
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(launched)}, "1"); process.exit(1);`)
    put(path.join(resources, "resource-manifest.json"), invalidObject ? "null" : malformedFragment + currentPassword)

    const codec = cliCredentials("linux", { root: loginom, resources, desktop: true })
    const store = connectionStore(path.join(loginom, "connection"), codec)
    const generation = retired ? 2 : 1
    const connection = { url: "http://127.0.0.1:1/app/", username: "fixture-user", apiKey: "" }
    if (retired) {
      await store.stage({ ...connection, generation: 1, revision: 1, password: previousPassword })
      await store.activate(1)
      put(path.join(loginom, legacy), JSON.stringify({ message: previousPassword }) + "\n")
      await Bun.sleep(20)
    }
    await store.stage({ ...connection, generation, revision: generation, password: currentPassword })
    await store.activate(generation)
    if (retired) await Bun.sleep(20)

    const host = await createLoginomHost({ root: loginom, resources, codec, headless: true })
    const chat = chatId("ses_fixture-invalid-resource-manifest")
    try {
      await waitForKnowledge(host)
      await expect(host.runtime(generation, chat)).rejects.toBeInstanceOf(Error)
      expect(await Bun.file(launched).exists()).toBe(false)
      const { zip, manifest } = await DebugArchive.build({
        data, resources, dockHome: path.join(root, "dock"), extra: [], logs: [], attachDumps: false, manifest: {},
      })
      expect(manifest).toMatchObject({ knownSecrets: "ok" })
      if (retired) expect(manifest.files).toContainEqual(
        expect.objectContaining({ name: legacy, status: "omitted", reason: "retired-secret" }),
      )
      const files = await unpack(zip)
      const journal = [...files].find(([name]) => /^runtime\/(?:startup-\d+\/)?startup-failures\.jsonl$/.test(name))
      const rows = new TextDecoder().decode(journal?.[1]).split("\n").filter(Boolean)
      expect(rows.map((line) => JSON.parse(line))).toContainEqual(expect.objectContaining({
        phase: "resources.verify", status: "failed", generation, chat,
        error: expect.objectContaining({
          code: "LOGINOM_RESOURCES_INVALID",
          message: invalidObject ? "Resource manifest must be a JSON object" : "Resource manifest contains invalid JSON",
        }),
      }))
      const contents = Buffer.concat([...files].flatMap(([name, value]) => [Buffer.from(name), Buffer.from(value)]))
      for (const value of [previousPassword, currentPassword, malformedFragment]) expect(contents.includes(value)).toBe(false)
      expect(await Bun.file(path.join(loginom, "startup-phases.jsonl")).text()).not.toContain(malformedFragment)
    } finally { await host.close() }
  })
}

test("a persisted unknown write correlates with its chat in diagnostics ZIPs", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "desktop-debug-write-"))
  roots.push(root)
  const data = path.join(root, "data")
  const loginom = path.join(data, "loginom")
  const runtime = path.join(loginom, "runtime")
  const journal = path.join(loginom, "write-outcomes")
  const chat = "ses_con07"
  const otherChat = "ses_other"
  const operationId = "Alex.Example.1984-05-01"
  const otherOperation = "fixture-other-operation"
  const redactedOperation = "fixture-known-secret-as-operation"
  const first = await recordUnknownWrite(journal, chat, operationId, 1)
  const other = await recordUnknownWrite(journal, otherChat, otherOperation, 2)
  const third = await recordUnknownWrite(journal, chat, redactedOperation, 3)
  const withoutOperation = await recordUnknownWrite(journal, chat, null, 4)
  const ready = `runtime/generations/1/chats/${chatId(chat)}/attempts/ready/execution-events.jsonl`
  put(path.join(loginom, ready), '{"event":"workspace_prepared","state":{"status":"READY"}}\n')
  const logs = path.join(root, "logs")
  const cookie = "fixture-con07-cookie"
  put(path.join(logs, "main.log"), `Cookie: session=${cookie}\n`)
  const password = "fixture-con07-password"

  const buildInput = {
    data, dockHome: path.join(root, "dock"), extra: [password, redactedOperation],
    logs: [{ dir: logs, prefix: "desktop" }], attachDumps: false, manifest: {},
  }

  const expectReceipt = async (zip: Uint8Array, scoped: boolean) => {
    const files = await unpack(zip)
    const archive = [...files].flatMap(([name, value]) => [name, new TextDecoder().decode(value)]).join("\n")
    for (const value of [
      operationId, otherOperation, redactedOperation, first.id, other.id, third.id, withoutOperation.id,
      password, cookie, "/fixture/1.lgp", "fixture-private-turn", "fixture-private-call",
    ]) expect(archive.includes(value)).toBe(false)
    expect(JSON.parse(new TextDecoder().decode(files.get(ready)))).toMatchObject({ state: { status: "READY" } })
    const expected = (scoped ? [first, third, withoutOperation] : [first, other, third, withoutOperation]).map((record) => ({
      chat: record.chat, operation_ref: createHash("sha256").update(record.id).digest("hex"), status: "unknown",
    }))
    const projections = writeProjections(files)
    expect(projections).toHaveLength(expected.length)
    expect(projections).toEqual(expect.arrayContaining(expected))
    expect(archive.includes(chatId(otherChat))).toBe(!scoped)
  }

  await expectReceipt((await DebugArchive.build(buildInput)).zip, false)
  expect((await writeOutcomes(journal)).pending(chatId(chat)).some((record) => record.receipt.operationID === operationId)).toBe(true)
  await expectReceipt((await DebugArchive.build(buildInput)).zip, false)
  await expectReceipt((await buildDiagnosticsArchive({
    runtime, writeOutcomes: journal, sessionID: chat,
    knownSecrets: [redactedOperation], secretsRetiredAt: undefined,
  })).zip, true)
})

test.skipIf(process.platform !== "linux")("a password change keeps the unknown write correlation across cold starts", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "desktop-debug-write-rotation-"))
  roots.push(root)
  Object.assign(process.env, (await secretTool(path.join(root, "keyring"))).environment)
  const data = path.join(root, "data")
  const loginom = path.join(data, "loginom")
  const journal = path.join(loginom, "write-outcomes")
  const logs = path.join(root, "logs")
  const store = connectionStore(path.join(loginom, "connection"), cliCredentials("linux", {
    root: loginom, resources: root, desktop: true,
  }))
  const previous = "fixture-previous-password"
  const current = "fixture-current-password"
  const save = async (generation: number, password: string) => {
    await store.stage({ generation, revision: generation, url: "https://app.loginom.ai", username: "user", apiKey: "", password })
    await store.activate(generation)
  }
  await save(1, previous)
  const chat = "ses_con07"
  const receipt = await recordUnknownWrite(journal, chat, previous, 1)
  put(path.join(logs, "old.log"), `fixture login with ${previous}\n`)

  const buildInput = {
    data, resources: root, dockHome: path.join(root, "dock"), extra: [],
    logs: [{ dir: logs, prefix: "desktop" }], attachDumps: false, manifest: {},
  }
  const before = await DebugArchive.build(buildInput)
  await save(2, current)
  expect((await store.retired()).at).toBeGreaterThan(0)
  const reopened = await writeOutcomes(journal)
  expect(reopened.find(chatId(chat), undefined, previous)).toMatchObject({ id: receipt.id, status: "unknown" })
  const after = await DebugArchive.build(buildInput)
  const afterFiles = await unpack(after.zip)
  const afterProjections = writeProjections(afterFiles)
  expect(afterProjections).toHaveLength(1)
  expect(afterProjections).toEqual(writeProjections(await unpack(before.zip)))
  expect(afterProjections).toEqual([{
    chat: chatId(chat), operation_ref: createHash("sha256").update(receipt.id).digest("hex"), status: "unknown",
  }])
  expect(after.manifest.files).toContainEqual(
    expect.objectContaining({ name: "desktop/old.log", status: "omitted", reason: "retired-secret" }),
  )
  const archive = [...afterFiles].flatMap(([name, bytes]) => [name, new TextDecoder().decode(bytes)]).join("\n")
  for (const value of [previous, current, receipt.id]) expect(archive.includes(value)).toBe(false)
})

test("the archive file limit retains Host startup journals ahead of Desktop logs", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "desktop-debug-priority-"))
  roots.push(root)
  const data = path.join(root, "data")
  const logs = path.join(root, "logs")
  const paths = ["runtime/startup-failures.jsonl", "validation/startup-phases.jsonl"]
  for (const name of paths) put(path.join(data, "loginom", name), '{"phase":"resources.verify"}\n')
  for (let i = 0; i < 200; i++) put(path.join(logs, `${i}.log`), "desktop log\n")
  const { zip, manifest } = await DebugArchive.build({
    data, dockHome: path.join(root, "dock"), extra: [],
    logs: [{ dir: logs, prefix: "desktop" }], attachDumps: false, manifest: {},
  })
  const files = await unpack(zip)
  for (const name of paths) expect(files.has(name)).toBe(true)
  expect(files.size).toBe(201)
  expect(manifest.files.filter((file) => file.reason === "file-count")).toHaveLength(2)
})

async function recordUnknownWrite(journal: string, session: string, operationID: string | null, index: number) {
  const writes = await writeOutcomes(journal)
  const packagePath = `/fixture/${index}.lgp`
  const record = await writes.begin({
    chat: chatId(session), generation: 1, server: "a".repeat(64),
    effect: "package", operation: "dock_prepare", paths: [packagePath],
    turn: "fixture-private-turn", call: "fixture-private-call",
    receipt: { operationID, owner: "6dacdbbe-d355-4e8f-aad9-c2308483e481", fresh: operationID !== null },
    baseline: { document: null, workflow: null, packagePath, savedDigest: null, draft: false },
  })
  await writes.dispatch(record)
  return record
}

function writeProjections(files: Map<string, Uint8Array>) {
  return [...files].filter(([name]) => /^write-outcomes\/unknown-\d+\.json$/.test(name))
    .map(([, bytes]) => JSON.parse(new TextDecoder().decode(bytes)))
}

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

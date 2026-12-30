import { afterEach, expect, test } from "bun:test"
import { createHash, randomUUID } from "node:crypto"
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { connectionStore } from "../src/connection/connection-store"
import { credentials } from "../src/connection/credentials"
import { createLoginomHost } from "../src/host"
import { RUN_RETENTION, retainRuns } from "../src/run-retention"
import { stageKnowledgeFixture } from "./fixtures/knowledge"

const DAY = 24 * 60 * 60 * 1000
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const sha = (value: string) => createHash("sha256").update(value).digest("hex")
const child = Bun.spawn([process.execPath, "--version"], { stdout: "ignore" })
const deadPid = child.pid
await child.exited

function state() {
  const root = mkdtempSync(join(tmpdir(), "loginom-retention-"))
  roots.push(root)
  return join(root, "runtime")
}
function put(path: string, text = "x", days = 0) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  const time = new Date(Date.now() - days * DAY)
  utimesSync(path, time, time)
}
/** An attempt as the runtime leaves it: everything a person may still need sits next to what retention may remove. */
function attempt(stateDir: string, input: { days?: number; pid?: number; bytes?: number; chat?: string; session?: string; generation?: number } = {}) {
  const directory = join(stateDir, "generations", String(input.generation ?? 1), "chats", input.chat ?? sha(randomUUID()), "attempts", randomUUID())
  if (input.pid !== undefined) put(join(directory, "owner.json"), JSON.stringify({ version: 1, pid: input.pid }))
  put(join(directory, "execution-events.jsonl"), "x".repeat(input.bytes ?? 10), input.days)
  put(join(directory, "session.json"), JSON.stringify({ sessionId: input.session ?? randomUUID() }), input.days)
  put(join(directory, "tools.json"), "[]", input.days)
  put(join(directory, "browser-profile", "Default", "Cookies"), "x", input.days)
  for (const name of kept) put(join(directory, name), "result")
  return directory
}
const kept = [
  "artifacts/input/output-1/report.xlsx", "d/download.csv", "server-cache/source.txt",
  "package-cleanup.json", "saved-write-1.json", "playwright.json",
]
const intact = (directory: string) => existsSync(join(directory, "execution-events.jsonl")) && existsSync(join(directory, "session.json")) &&
  existsSync(join(directory, "tools.json")) && existsSync(join(directory, "browser-profile/Default/Cookies"))
const cleaned = (directory: string) =>
  ["execution-events.jsonl", "session.json", "tools.json", "browser-profile"].every((name) => !existsSync(join(directory, name)))

test("a finished run older than 14 days loses its journal, catalog and profile and keeps its results and receipts", async () => {
  const stateDir = state()
  const old = attempt(stateDir, { days: 15, pid: deadPid })
  const draft = `execution-events.jsonl.${randomUUID()}.tmp.previous`
  put(join(old, draft), "x", 15)
  const recent = attempt(stateDir, { days: 13, pid: deadPid })
  attempt(stateDir, { pid: deadPid })
  await retainRuns(stateDir)
  expect(cleaned(old)).toBe(true)
  expect(existsSync(join(old, draft))).toBe(false)
  for (const name of kept) expect(readFileSync(join(old, name), "utf8")).toBe("result")
  expect(existsSync(join(old, "journal-expired.json"))).toBe(true)
  expect(intact(recent)).toBe(true)
})

test("the oldest runs leave first once they exceed the size limit", async () => {
  const stateDir = state()
  const runs = [3, 2, 1, 0].map((days) => attempt(stateDir, { days, pid: deadPid, bytes: 1000 }))
  await retainRuns(stateDir, { limits: { ...RUN_RETENTION, bytes: 2500 } })
  expect(runs.map(intact)).toEqual([false, false, true, true])
  expect(runs.map(cleaned)).toEqual([true, true, false, false])
})

test("the last finished conversation stays whatever its age and size, until the next one", async () => {
  const stateDir = state()
  const session = randomUUID()
  const last = attempt(stateDir, { days: 30, pid: deadPid, bytes: 5000, session })
  const diagnostics = join(stateDir, "diagnostics", sha("dock:" + session), "events.jsonl")
  put(diagnostics, "x", 30)
  const other = attempt(stateDir, { days: 31, pid: deadPid })
  // A package view is not a conversation.
  const view = attempt(stateDir, { days: 1, pid: deadPid, chat: randomUUID() })
  await retainRuns(stateDir, { limits: { ...RUN_RETENTION, bytes: 1000 } })
  expect(intact(last)).toBe(true)
  expect(existsSync(diagnostics)).toBe(true)
  expect(cleaned(other)).toBe(true)
  expect(cleaned(view)).toBe(true)

  const next = attempt(stateDir, { pid: deadPid })
  await retainRuns(stateDir, { limits: { ...RUN_RETENTION, bytes: 1000 } })
  expect(cleaned(last)).toBe(true)
  expect(intact(next)).toBe(true)
})

test("every run of the last conversation stays, so the one before a window restart keeps its journal", async () => {
  const stateDir = state()
  const chat = sha("restarted")
  const limits = { ...RUN_RETENTION, bytes: 1000 }
  const session = randomUUID()
  const failed = attempt(stateDir, { days: 30, pid: deadPid, chat, bytes: 600, session })
  const diagnostics = join(stateDir, "diagnostics", sha("dock:" + session), "events.jsonl")
  put(diagnostics, "x", 30)
  // The connection was saved again in between, so the restarted window belongs to the next generation.
  const restarted = attempt(stateDir, { days: 1, pid: deadPid, chat, bytes: 600, generation: 2 })
  const other = attempt(stateDir, { days: 2, pid: deadPid })
  await retainRuns(stateDir, { limits })
  expect([failed, restarted].map(intact)).toEqual([true, true])
  expect(existsSync(diagnostics)).toBe(true)
  // Together they exceed the limit, which the other conversations pay for.
  expect(cleaned(other)).toBe(true)

  const next = attempt(stateDir, { pid: deadPid, bytes: 600 })
  await retainRuns(stateDir, { limits })
  expect([failed, restarted].map(cleaned)).toEqual([true, true])
  expect(intact(next)).toBe(true)
})

test("an open window makes its conversation the last one, even before it writes a journal", async () => {
  const stateDir = state()
  const chat = sha("open")
  const failed = attempt(stateDir, { days: 3, pid: deadPid, chat })
  const other = attempt(stateDir, { days: 1, pid: deadPid })
  // A run cleaned by hand names no owner. Its directory changed last, which says nothing about its conversation.
  put(join(stateDir, "generations", "1", "chats", sha("emptied"), "attempts", randomUUID(), "playwright.json"))
  put(join(stateDir, "generations", "1", "chats", chat, "attempts", randomUUID(), "owner.json"), JSON.stringify({ version: 1, pid: process.pid }))
  await retainRuns(stateDir, { limits: { ...RUN_RETENTION, bytes: 1 } })
  expect(intact(failed)).toBe(true)
  expect(cleaned(other)).toBe(true)
})

test("a dead run on Windows gives back its profile in the temporary directory, and only that one", async () => {
  const stateDir = state()
  const temporary = (prefix: string) => {
    const path = mkdtempSync(join(tmpdir(), prefix))
    roots.push(path)
    put(join(path, "Default", "Cookies"))
    return path
  }
  const owned = (profile: string, pid = deadPid) => {
    const directory = join(stateDir, "generations", "1", "chats", sha(randomUUID()), "attempts", randomUUID())
    put(join(directory, "owner.json"), JSON.stringify({ version: 1, pid, profile }))
    return directory
  }
  const dead = temporary("lb")
  owned(dead)
  const live = temporary("lb")
  owned(live, process.pid)
  const foreign = temporary("other-")
  owned(foreign)
  const nested = join(temporary("other-"), "lbAbc123")
  put(join(nested, "Cookies"))
  owned(nested)
  const unrecorded = temporary("lb")
  await retainRuns(stateDir)
  expect(existsSync(dead)).toBe(true)
  await retainRuns(stateDir, { now: Date.now() + 15 * DAY })
  expect(existsSync(dead)).toBe(false)
  expect([live, foreign, nested, unrecorded].map(existsSync)).toEqual([true, true, true, true])
})

test("a run whose owner may be alive is never touched", async () => {
  const stateDir = state()
  const session = randomUUID()
  const live = attempt(stateDir, { days: 30, pid: process.pid, session })
  const liveView = attempt(stateDir, { days: 30, pid: process.pid, chat: randomUUID() })
  const diagnostics = join(stateDir, "diagnostics", sha("dock:" + session), "events.jsonl")
  put(diagnostics, "x", 30)
  // The previous version writes no owner: a run that started after the system did may still belong to it.
  const unknown = attempt(stateDir, { days: 30 })
  const damaged = attempt(stateDir, { days: 30 })
  put(join(damaged, "owner.json"), "{")
  attempt(stateDir, { pid: deadPid })
  await retainRuns(stateDir, { limits: { ...RUN_RETENTION, bytes: 1 } })
  expect([live, liveView, unknown, damaged].map(intact)).toEqual([true, true, true, true])
  expect(existsSync(diagnostics)).toBe(true)
})

test("a run of the previous version is finished by its last trace or by a system restart", async () => {
  const stateDir = state()
  const closed = attempt(stateDir, { days: 30 })
  put(join(closed, "terminal-close.jsonl"))
  await retainRuns(stateDir, { limits: { ...RUN_RETENTION, bytes: 1 } })
  expect(intact(closed)).toBe(true)
  const newer = attempt(stateDir, { days: 20 })
  put(join(newer, "terminal-close.jsonl"))
  // An interrupted package view leaves only a profile, dated by the directory itself.
  const view = join(stateDir, "generations", "1", "chats", randomUUID(), "attempts", randomUUID())
  put(join(view, "browser-profile", "Default", "Cookies"))
  await retainRuns(stateDir, { now: Date.now() + 15 * DAY })
  expect(cleaned(closed)).toBe(true)
  expect(intact(newer)).toBe(true)
  expect(existsSync(join(view, "browser-profile"))).toBe(true)
  await retainRuns(stateDir, { now: Date.now() + 15 * DAY, booted: Date.now() + DAY })
  expect(cleaned(view)).toBe(true)
  // Nothing was recorded there, so nothing expired either.
  expect(existsSync(join(view, "journal-expired.json"))).toBe(false)
})

test("close receipts, startup journals and diagnostics leave on the same terms", async () => {
  const stateDir = state()
  const closing = (days: number) => {
    const name = `runtime-close-${days + 1}-${randomUUID()}.json`
    put(join(stateDir, name), "{}", days)
    return join(stateDir, name)
  }
  const old = [
    closing(15),
    join(stateDir, "startup-100", "startup-phases.jsonl"),
    join(stateDir, "diagnostics", sha("dock:old"), "events.jsonl"),
    join(stateDir, "diagnostics", sha("dock:old"), "records-lost"),
    join(stateDir, "startup-failures.jsonl"),
  ]
  for (const path of old.slice(1)) put(path, "x", 15)
  const recent = [closing(1), join(stateDir, "startup-200", "startup-phases.jsonl"), join(stateDir, "diagnostics", sha("dock:new"), "events.jsonl")]
  for (const path of recent.slice(1)) put(path, "x", 1)
  const foreign = [join(stateDir, "package-copies", "copy.json"), join(stateDir, "notes.txt"), join(stateDir, "diagnostics", "notes", "events.jsonl")]
  for (const path of foreign) put(path, "x", 100)
  await retainRuns(stateDir)
  expect(old.map(existsSync)).toEqual(old.map(() => false))
  expect(existsSync(join(stateDir, "startup-100"))).toBe(false)
  expect(existsSync(join(stateDir, "diagnostics", sha("dock:old")))).toBe(false)
  expect([...recent, ...foreign].map(existsSync)).toEqual([...recent, ...foreign].map(() => true))
})

test("one journal above the whole size limit does not take the fresh receipts and startup journals with it", async () => {
  const stateDir = state()
  const last = attempt(stateDir, { pid: deadPid, bytes: 5000 })
  const other = attempt(stateDir, { days: 1, pid: deadPid })
  const diagnostics = join(stateDir, "diagnostics", sha("dock:other"), "events.jsonl")
  put(diagnostics, "x", 1)
  const fresh = [`runtime-close-1-${randomUUID()}.json`, "startup-phases.jsonl", "startup-200/startup-failures.jsonl"].map((name) => join(stateDir, name))
  for (const path of fresh) put(path, "{}\n", 2)
  await retainRuns(stateDir, { limits: { ...RUN_RETENTION, bytes: 1000 } })
  expect(intact(last)).toBe(true)
  expect(cleaned(other)).toBe(true)
  expect(existsSync(diagnostics)).toBe(false)
  expect(fresh.map(existsSync)).toEqual([true, true, true])
})

test("a startup journal that only grows moves aside, so at most two of them remain", async () => {
  const stateDir = state()
  const limits = { ...RUN_RETENTION, startupBytes: 100 }
  put(join(stateDir, "startup-phases.jsonl"), "1".repeat(101))
  put(join(stateDir, "startup-failures.jsonl"), "small")
  await retainRuns(stateDir, { limits })
  expect(readFileSync(join(stateDir, "startup-phases.old.jsonl"), "utf8")).toBe("1".repeat(101))
  expect(existsSync(join(stateDir, "startup-phases.jsonl"))).toBe(false)
  expect(readFileSync(join(stateDir, "startup-failures.jsonl"), "utf8")).toBe("small")
  put(join(stateDir, "startup-phases.jsonl"), "2".repeat(101))
  await retainRuns(stateDir, { limits })
  expect(readdirSync(stateDir).sort()).toEqual(["startup-failures.jsonl", "startup-phases.old.jsonl"])
  expect(readFileSync(join(stateDir, "startup-phases.old.jsonl"), "utf8")).toBe("2".repeat(101))
})

// Creating symlinks requires administrator access on some Windows machines.
test.skipIf(process.platform === "win32")("links are neither followed nor removed, and unknown names stay", async () => {
  const stateDir = state()
  const outside = join(dirname(stateDir), "outside")
  const foreign = attempt(outside, { days: 30, pid: deadPid })
  const foreignChats = dirname(dirname(dirname(foreign)))
  mkdirSync(join(stateDir, "generations", "3"), { recursive: true })
  symlinkSync(foreignChats, join(stateDir, "generations", "3", "chats"))
  symlinkSync(dirname(foreignChats), join(stateDir, "generations", "2"))
  put(join(outside, sha("dock:linked"), "events.jsonl"), "x", 30)
  mkdirSync(join(stateDir, "diagnostics"), { recursive: true })
  symlinkSync(join(outside, sha("dock:linked")), join(stateDir, "diagnostics", sha("dock:linked")))
  const linked = attempt(stateDir, { days: 30, pid: deadPid })
  for (const name of ["execution-events.jsonl", "browser-profile", "session.json"]) {
    rmSync(join(linked, name), { recursive: true })
    symlinkSync(join(foreign, name), join(linked, name))
  }
  const oddName = join(stateDir, "generations", "1", "chats", "notes", "attempts", randomUUID())
  put(join(oddName, "execution-events.jsonl"), "x", 30)
  put(join(oddName, "terminal-close.jsonl"))
  attempt(stateDir, { pid: deadPid })
  await retainRuns(stateDir)
  expect(intact(foreign)).toBe(true)
  expect(existsSync(join(outside, sha("dock:linked"), "events.jsonl"))).toBe(true)
  expect(readdirSync(linked)).toEqual(expect.arrayContaining(["execution-events.jsonl", "browser-profile", "session.json"]))
  expect(existsSync(join(linked, "tools.json"))).toBe(false)
  expect(existsSync(join(oddName, "execution-events.jsonl"))).toBe(true)
})

test("one line of the startup journal tells what left and what could not", async () => {
  const stateDir = state()
  await retainRuns(stateDir)
  expect(existsSync(stateDir)).toBe(false)
  const old = attempt(stateDir, { days: 15, pid: deadPid, bytes: 1000 })
  attempt(stateDir, { pid: deadPid })
  await retainRuns(stateDir)
  await retainRuns(stateDir)
  const rows = readFileSync(join(stateDir, "startup-phases.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line))
  expect(rows).toEqual([expect.objectContaining({ phase: "runtime.retention", status: "ready", removed: 1 })])
  expect(rows[0].bytes).toBeGreaterThanOrEqual(1000)
  expect(JSON.stringify(rows)).not.toContain(old)
})

test("what cannot be moved or removed is reported by code and does not stop the rest", async () => {
  const stateDir = state()
  const old = attempt(stateDir, { days: 15, pid: deadPid })
  attempt(stateDir, { pid: deadPid })
  put(join(stateDir, "startup-phases.jsonl"), JSON.stringify({ phase: "login" }) + "\n")
  put(join(stateDir, "startup-phases.old.jsonl", "occupied"))
  await retainRuns(stateDir, { limits: { ...RUN_RETENTION, startupBytes: 1 } })
  expect(cleaned(old)).toBe(true)
  const rows = readFileSync(join(stateDir, "startup-phases.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line))
  expect(rows).toEqual([
    { phase: "login" },
    expect.objectContaining({ phase: "runtime.retention", status: "failed", removed: 1, failed: 1, errors: [expect.stringMatching(/^E[A-Z]+$/)] }),
  ])
})

/** Stops the cleanup at its nth look at the signal, wherever that is. */
function stopAt(look: number) {
  const seen = { looks: 0 }
  return Object.defineProperty(new AbortController().signal, "aborted", { get: () => ++seen.looks >= look })
}

test("a cleanup stopped before it starts moves nothing", async () => {
  const stateDir = state()
  const old = attempt(stateDir, { days: 15, pid: deadPid })
  put(join(stateDir, "startup-phases.jsonl"), "large")
  attempt(stateDir, { pid: deadPid })
  await retainRuns(stateDir, { signal: AbortSignal.abort(), limits: { ...RUN_RETENTION, startupBytes: 1 } })
  expect(intact(old)).toBe(true)
  expect(existsSync(join(stateDir, "startup-phases.jsonl"))).toBe(true)
})

test("a cleanup stopped while it lists the runs, measures a profile or lists the diagnostics removes nothing", async () => {
  const runs = state()
  const listed = [15, 16, 17].map((days) => attempt(runs, { days, pid: deadPid, chat: randomUUID() }))
  for (const directory of listed) rmSync(join(directory, "browser-profile"), { recursive: true })
  await retainRuns(runs, { signal: stopAt(3) })
  expect(listed.map((directory) => existsSync(join(directory, "execution-events.jsonl")))).toEqual([true, true, true])

  const profiles = state()
  const measured = attempt(profiles, { days: 15, pid: deadPid, chat: randomUUID() })
  for (const name of ["a", "b", "c"]) put(join(measured, "browser-profile", name))
  await retainRuns(profiles, { signal: stopAt(4) })
  expect(intact(measured)).toBe(true)

  const diagnostics = state()
  const events = ["a", "b", "c"].map((name) => join(diagnostics, "diagnostics", sha(name), "events.jsonl"))
  for (const path of events) put(path, "x", 15)
  await retainRuns(diagnostics, { signal: stopAt(3) })
  expect(events.map(existsSync)).toEqual([true, true, true])
})

test("a cleanup stopped while it removes finishes the run it is at and leaves the next", async () => {
  const stateDir = state()
  const runs = [17, 16, 15].map((days) => attempt(stateDir, { days, pid: deadPid }))
  attempt(stateDir, { pid: deadPid })
  const signal = Object.defineProperty(new AbortController().signal, "aborted", { get: () => cleaned(runs[0]) })
  await retainRuns(stateDir, { signal })
  expect(runs.map(cleaned)).toEqual([true, false, false])
  expect(runs.map(intact)).toEqual([false, true, true])
})

test("closing the Host stops the cleanup and waits for the removal it is at", async () => {
  const stateDir = state()
  const root = dirname(stateDir)
  const removing = attempt(stateDir, { days: 30, pid: deadPid })
  // Large enough that the close comes while it is being removed.
  for (let i = 0; i < 3000; i++) put(join(removing, "browser-profile", String(i % 30), String(i)))
  const waiting = [15, 16, 17].map((days) => attempt(stateDir, { days, pid: deadPid }))
  attempt(stateDir, { pid: deadPid })
  const host = await createLoginomHost({ root, resources: join(root, "absent"), codec: credentials("linux"), environment: {} })
  const deadline = Date.now() + 20_000
  while (!existsSync(join(removing, "journal-expired.json")) && Date.now() < deadline) await Bun.sleep(1)
  await host.close()
  expect(cleaned(removing)).toBe(true)
  expect(waiting.map(intact)).toEqual([true, true, true])
}, 30_000)

test("the Host cleans old runs in the background after its start and after a conversation or a package view closes", async () => {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  const root = dirname(state())
  const stateDir = join(root, "runtime")
  const resources = join(root, "resources")
  const binary = join(resources, "bin", process.platform === "win32" ? "node.exe" : "node")
  mkdirSync(dirname(binary), { recursive: true })
  copyFileSync(node, binary, constants.COPYFILE_FICLONE)
  await stageKnowledgeFixture(resources)
  put(join(resources, "resource-manifest.json"), "{}")
  put(join(resources, "runtime/src/managed-entry.mjs"), `
    import { mkdirSync, writeFileSync } from "node:fs"
    import { join } from "node:path"
    process.on("message", (m) => {
      if (m.operation === "start") {
        const directory = join(m.input.stateDir, "generations/1/chats", m.input.chat, "attempts/${randomUUID()}")
        mkdirSync(directory, { recursive: true })
        writeFileSync(join(directory, "owner.json"), JSON.stringify({ version: 1, pid: process.pid }))
        writeFileSync(join(directory, "execution-events.jsonl"), "current")
        process.send({ id: m.id, result: { protocol: 1, generation: 1, chat: m.input.chat, ready: true } })
      }
      if (m.operation === "closePackageView") process.send({ id: m.id, result: "closed" })
      if (m.operation === "close") process.send({ id: m.id, result: { closed: true } }, () => process.disconnect())
    })
  `)
  const store = connectionStore(join(root, "connection"), credentials("linux"))
  await store.stage({ generation: 1, revision: 1, url: "http://example.test/app", username: "user", password: "", apiKey: "fixture" })
  await store.activate(1)
  const gone = async (directory: string) => {
    const deadline = Date.now() + 10_000
    while (!cleaned(directory) && Date.now() < deadline) await Bun.sleep(5)
    expect(cleaned(directory)).toBe(true)
  }
  const checked = attempt(join(root, "validation"), { days: 15, pid: deadPid, chat: randomUUID() })
  const before = attempt(stateDir, { days: 15, pid: deadPid })
  attempt(stateDir, { days: 1, pid: deadPid })
  const host = await createLoginomHost({ root, resources, codec: credentials("linux"), environment: {} })
  try {
    await Promise.all([gone(before), gone(checked)])
    await host.settled()

    const chat = sha("conversation")
    const older = attempt(stateDir, { days: 15, pid: deadPid })
    await host.runtime(1, chat)
    host.markRuntimeStale(chat)
    await host.retireRuntime(chat)
    await gone(older)

    const oldest = attempt(stateDir, { days: 15, pid: deadPid })
    expect(await host.openPackageView(1, "/user/report.lgp")).toBe("opened")
    expect(await host.closeOwnedPackageView(1, "/user/report.lgp")).toBe("closed")
    await gone(oldest)
    const [current] = readdirSync(join(stateDir, "generations/1/chats", chat, "attempts"))
    expect(readFileSync(join(stateDir, "generations/1/chats", chat, "attempts", current, "execution-events.jsonl"), "utf8")).toBe("current")
  } finally {
    await host.close()
  }
}, 30_000)

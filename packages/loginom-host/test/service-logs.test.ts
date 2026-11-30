import { expect, test } from "bun:test"
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { retainedServiceLogs } from "../src/service-logs"

const MiB = 1024 * 1024

test("two processes share the same service log quota while both keep writing", async () => {
  const root = mkdtempSync(join(tmpdir(), "service-log-quota-"))
  const fixture = `import { retainedServiceLogs } from ${JSON.stringify(join(import.meta.dir, "../src/service-logs.ts"))}
    const root = ${JSON.stringify(root)}
    const logs = retainedServiceLogs(root, ${2 * MiB})
    const target = root + '/service-' + process.pid + '.log'
    for (let batch = 0; batch < 24; batch++) {
      for (let i = 0; i < 8; i++) logs.append(target, String(batch).repeat(10) + 'x'.repeat(30 * 1024))
      await logs.flush()
    }`
  try {
    const children = Array.from({ length: 2 }, () => Bun.spawn([process.execPath, "-e", fixture], {
      stdout: "ignore", stderr: "inherit",
    }))
    const finished = Promise.all(children.map((child) => child.exited))
    let done = false
    void finished.then(() => { done = true })
    let maxBytes = 0
    do {
      const bytes = readdirSync(root).filter((file) => file.endsWith(".log")).reduce((total, file) => {
        return total + (statSync(join(root, file), { throwIfNoEntry: false })?.size ?? 0)
      }, 0)
      maxBytes = Math.max(maxBytes, bytes)
      if (!done) await Bun.sleep(3)
    } while (!done)
    expect(await finished).toEqual([0, 0])
    expect(maxBytes).toBeGreaterThan(MiB)
    // A scan can observe files on both sides of a deletion, so verify the settled on-disk budget separately.
    const files = readdirSync(root).filter((file) => file.endsWith(".log"))
    expect(files.reduce((total, file) => total + statSync(join(root, file)).size, 0)).toBeLessThanOrEqual(2 * MiB)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a new writer reclaims an abandoned lock and records how many log entries were dropped", async () => {
  const root = mkdtempSync(join(tmpdir(), "service-log-recovery-"))
  const directory = join(root, ".service-log-retention")
  const fixture = `import { Flock } from "@opencode/util/flock"
    await Flock.acquire("service-logs", { dir: ${JSON.stringify(directory)} })
    console.log("locked")
    setInterval(() => {}, 1000)`
  const child = Bun.spawn([process.execPath, "-e", fixture], { stdout: "pipe", stderr: "inherit" })
  try {
    const output = child.stdout.getReader()
    try {
      expect(new TextDecoder().decode((await output.read()).value).trim()).toBe("locked")
    } finally {
      output.releaseLock()
    }
    child.kill("SIGKILL")
    await child.exited

    const lock = readdirSync(directory)[0]
    const heartbeat = join(directory, lock, "heartbeat")
    const stale = new Date(Date.now() - 4000)
    utimesSync(heartbeat, stale, stale)
    const target = join(root, "service-restarted.log")
    const logs = retainedServiceLogs(root)
    const line = "x".repeat(64 * 1024)
    for (let i = 0; i < 18; i++) logs.append(target, line)
    await logs.flush()
    const entries = readFileSync(target, "utf8").trim().split("\n")
    expect(entries.filter((entry) => entry === "[3 entries dropped]")).toHaveLength(1)
    expect(entries.filter((entry) => entry === line)).toHaveLength(15)
  } finally {
    child.kill()
    await child.exited
    rmSync(root, { recursive: true, force: true })
  }
})

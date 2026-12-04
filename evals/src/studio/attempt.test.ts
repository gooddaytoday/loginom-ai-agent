import { expect, test } from "bun:test"
import { chmod, mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { archiveProfileEvidence } from "../profile-archive"
import { ProcessCleanupUnconfirmed } from "./agent"
import { settleAttemptResources, verdictAfterCleanup } from "./attempt"

test("retains the owned profile, its registration and the Studio fixture until process cleanup is confirmed", async () => {
  const fixtures = await mkdtemp(path.join(tmpdir(), "studio-cleanup-test-"))
  try {
    const local = path.join(fixtures, "owned-attempt")
    const marker = path.join(local, "profile.process-group")
    const studioFixture = path.join(fixtures, "studio-fixture")
    await mkdir(path.join(local, "profile"), { recursive: true })
    await writeFile(marker, "1234", { mode: 0o600 })
    await writeFile(path.join(local, "studio-eval-input.json"), "synthetic input", { mode: 0o600 })
    await mkdir(studioFixture)
    await writeFile(path.join(studioFixture, "sales.csv"), "synthetic")
    const deleteOwnedFolder = async () => {
      await rm(studioFixture, { recursive: true })
      return true
    }

    const uncertainty = new ProcessCleanupUnconfirmed("model", null)
    const retained = await settleAttemptResources(local, deleteOwnedFolder, uncertainty, "studio-fixture")
    expect(retained.cleanup).toEqual({ studioFolder: false, localAttempt: false })
    expect(await Bun.file(marker).text()).toBe("1234")
    expect(await Bun.file(path.join(local, "studio-eval-input.json")).text()).toBe("synthetic input")
    await expect(readdir(path.join(fixtures, "history"))).rejects.toMatchObject({ code: "ENOENT" })
    expect(await Bun.file(path.join(studioFixture, "sales.csv")).exists()).toBe(true)
    expect(await Bun.file(path.join(local, "process-recovery.json")).json()).toMatchObject({
      stage: "model", studioFolder: "studio-fixture",
    })
    expect(retained.recovery).toEqual({ localAttemptId: "owned-attempt", receipt: "process-recovery.json" })
  } finally {
    await rm(fixtures, { recursive: true, force: true })
  }
})

test("archives the full session and original inputs before cleaning up a settled attempt", async () => {
  const fixtures = await mkdtemp(path.join(tmpdir(), "studio-history-test-"))
  try {
    const local = path.join(fixtures, "owned-attempt")
    const profile = path.join(local, "profile")
    const history = path.join(fixtures, "history")
    const input = JSON.stringify({ prompt: "Copy the original file", csv: "YSxiDQo=" })
    const session = {
      "data/loginom-ai-agent.db": "synthetic database",
      "data/loginom-ai-agent.db-wal": "synthetic wal",
      "data/loginom-ai-agent.db-shm": "synthetic shm",
    }
    await mkdir(path.join(profile, "data"), { recursive: true, mode: 0o700 })
    await writeFile(path.join(local, "studio-eval-input.json"), input, { mode: 0o600 })
    await Promise.all(Object.entries(session).map(([file, value]) => writeFile(path.join(profile, file), value)))
    await writeFile(path.join(profile, "data/auth.json"), "synthetic private auth")

    const settled = await settleAttemptResources(local, async () => (await readdir(history)).length === 1)
    expect(settled.cleanup).toEqual({ studioFolder: true, localAttempt: true })
    await expect(readdir(local)).rejects.toMatchObject({ code: "ENOENT" })
    const [archive] = await readdir(history)
    expect(archive).toBe("owned-attempt")
    for (const [file, value] of Object.entries(session))
      expect(await Bun.file(path.join(history, archive!, file)).text()).toBe(value)
    expect(await Bun.file(path.join(history, archive!, "studio-eval-input.json")).text()).toBe(input)
    expect(await Bun.file(path.join(history, archive!, "data/auth.json")).exists()).toBe(false)
  } finally {
    await rm(fixtures, { recursive: true, force: true })
  }
})

test("retains the session, exact input and Studio fixture when the archive cannot be created", async () => {
  const fixtures = await mkdtemp(path.join(tmpdir(), "studio-history-test-"))
  try {
    const local = path.join(fixtures, "owned-attempt")
    const profile = path.join(local, "profile")
    const history = path.join(fixtures, "history")
    const studioFixture = path.join(fixtures, "studio-fixture")
    const input = JSON.stringify({ prompt: "Copy the original file", csv: "YSxiDQo=" })
    await mkdir(path.join(profile, "data"), { recursive: true, mode: 0o700 })
    await writeFile(path.join(local, "studio-eval-input.json"), input, { mode: 0o600 })
    await writeFile(path.join(profile, "data/loginom-ai-agent.db"), "synthetic database")
    await writeFile(history, "blocks the archive directory")
    await writeFile(studioFixture, "original")
    const settled = await settleAttemptResources(local, async () => {
      await rm(studioFixture)
      return true
    })
    expect(settled.cleanup).toEqual({ studioFolder: false, localAttempt: false })
    expect(settled.recovery).toMatchObject({ localAttemptId: "owned-attempt" })
    expect(settled.reasons[0]).toContain("archive")
    expect(settled.reasons[0]).not.toContain(fixtures)
    expect(await Bun.file(studioFixture).text()).toBe("original")
    expect(await Bun.file(path.join(local, "studio-eval-input.json")).text()).toBe(input)
    expect(await Bun.file(path.join(profile, "data/loginom-ai-agent.db")).text()).toBe("synthetic database")
    await rm(history)
    const recovered = await settleAttemptResources(local, async () => {
      await rm(studioFixture)
      return true
    })
    expect(recovered.cleanup).toEqual({ studioFolder: true, localAttempt: true })
    expect(await Bun.file(path.join(history, recovered.archive!, "studio-eval-input.json")).text()).toBe(input)
  } finally {
    await rm(fixtures, { recursive: true, force: true })
  }
})

test("resumes a split transaction in the original archive before cleaning up Studio", async () => {
  const fixtures = await mkdtemp(path.join(tmpdir(), "studio-history-test-"))
  const local = path.join(fixtures, "owned-attempt")
  const profile = path.join(local, "profile")
  const archive = path.join(fixtures, "history", "owned-attempt")
  const journal = path.join(fixtures, "archive-journals", "owned-attempt.json")
  const input = JSON.stringify({ prompt: "Copy the original file", csv: "YSxiDQo=" })
  const db = "data/loginom-ai-agent.db"
  const wal = `${db}-wal`
  try {
    await Promise.all([path.join(profile, "data"), path.join(archive, "data"), path.dirname(journal)]
      .map(directory => mkdir(directory, { recursive: true, mode: 0o700 })))
    await writeFile(path.join(local, "studio-eval-input.json"), input, { mode: 0o600 })
    await writeFile(path.join(profile, "studio-eval-input.json"), input, { mode: 0o600 })
    await writeFile(path.join(profile, db), "original database")
    await writeFile(path.join(profile, wal), "original wal")
    // Record the real migration intent, then simulate an interruption between the two renames.
    await chmod(path.join(archive, "data"), 0o500)
    await expect(archiveProfileEvidence(profile, archive, journal)).rejects.toThrow("EACCES")
    await chmod(path.join(archive, "data"), 0o700)
    await rename(path.join(profile, db), path.join(archive, db))

    const recovered = await settleAttemptResources(local, async () => {
      const intent = await Bun.file(journal).json()
      return intent.status === "committed" && await Bun.file(path.join(archive, wal)).exists()
    })
    expect(recovered.cleanup).toEqual({ studioFolder: true, localAttempt: true })
    expect(recovered.archive).toBe("owned-attempt")
    expect(await readdir(path.dirname(archive))).toEqual(["owned-attempt"])
    expect(await Bun.file(path.join(archive, db)).text()).toBe("original database")
    expect(await Bun.file(path.join(archive, wal)).text()).toBe("original wal")
    expect(await Bun.file(path.join(archive, "studio-eval-input.json")).text()).toBe(input)
  } finally {
    await chmod(path.join(archive, "data"), 0o700).catch(() => {})
    await rm(fixtures, { recursive: true, force: true })
  }
})

test("retains a proven product failure when cleanup cannot be confirmed", () => {
  const cleanup = { studioFolder: false, localAttempt: true }
  expect(verdictAfterCleanup("FAIL", cleanup)).toBe("FAIL")
  expect(verdictAfterCleanup("PASS", cleanup)).toBe("ERROR")
  expect(verdictAfterCleanup("ERROR", cleanup)).toBe("ERROR")
})

test("archives an idle owned profile after its stale writer remains", async () => {
  const fixtures = await mkdtemp(path.join(tmpdir(), "studio-stale-writer-"))
  try {
    const local = path.join(fixtures, "owned-attempt")
    const profile = path.join(local, "profile")
    await mkdir(path.join(profile, ".writer"), { recursive: true, mode: 0o700 })
    await writeFile(path.join(profile, ".writer", "owner"), "synthetic closed CLI writer")
    await writeFile(path.join(local, "studio-eval-input.json"), "synthetic input", { mode: 0o600 })
    const settled = await settleAttemptResources(local, undefined)
    expect(settled.cleanup.localAttempt).toBe(true)
    expect(settled.archive).toBe("owned-attempt")
  } finally {
    await rm(fixtures, { recursive: true, force: true })
  }
})

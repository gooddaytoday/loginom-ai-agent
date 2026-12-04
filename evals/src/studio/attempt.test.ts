import { expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { ProcessCleanupUnconfirmed } from "./agent"
import { settleAttemptResources } from "./attempt"

test("retains the owned profile, its registration and the Studio fixture until process cleanup is confirmed", async () => {
  const fixtures = await mkdtemp("/tmp/studio-cleanup-test-")
  try {
    const local = path.join(fixtures, "owned-attempt")
    const marker = path.join(local, "profile.process-group")
    const studioFixture = path.join(fixtures, "studio-fixture")
    await mkdir(path.join(local, "profile"), { recursive: true })
    await writeFile(marker, "1234", { mode: 0o600 })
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
    expect(await Bun.file(path.join(studioFixture, "sales.csv")).exists()).toBe(true)
    expect(await Bun.file(path.join(local, "process-recovery.json")).json()).toMatchObject({
      stage: "model", studioFolder: "studio-fixture",
    })
    expect(retained.recovery).toEqual({ localAttemptId: "owned-attempt", receipt: "process-recovery.json" })

    const settled = await settleAttemptResources(local, deleteOwnedFolder)
    expect(settled.cleanup).toEqual({ studioFolder: true, localAttempt: true })
    expect(await Bun.file(marker).exists()).toBe(false)
    expect(await Bun.file(path.join(studioFixture, "sales.csv")).exists()).toBe(false)
  } finally {
    await rm(fixtures, { recursive: true, force: true })
  }
})

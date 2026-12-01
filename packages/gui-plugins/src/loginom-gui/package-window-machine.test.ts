import { expect, test } from "bun:test"
import { initial, lastSave, savedState, updatePackage } from "./package-window-machine"
import type { PackageSnapshot } from "@loginom-ai-agent/loginom-agent/package-state-contract"

const dirty: typeof PackageSnapshot.Type = {
  open: true,
  path: "/demo/current.lgp",
  modified: true,
  modifiedDetectedAt: 5_000,
  staleForSeconds: null,
  lastSave: { path: "/demo/previous.lgp", confirmedAt: 3_000 },
}

test("retains a known package through a missed read, including the server's observation age", () => {
  expect(updatePackage(initial, undefined, 10_000)).toEqual({ type: "unavailable" })

  const cached = updatePackage(initial, { ...dirty, staleForSeconds: 4 }, 10_000)
  expect(cached).toMatchObject({ type: "stale", observedAt: 6_000, snapshot: { path: dirty.path, modified: true } })
  expect(updatePackage(cached, undefined, 12_000)).toEqual(cached)
  expect(updatePackage(cached, { ...dirty, open: null, path: null }, 13_000)).toEqual(cached)

  const saved = {
    ...dirty,
    modified: false,
    modifiedDetectedAt: null,
    lastSave: { path: "/demo/current.lgp", confirmedAt: 14_000 },
  }

  expect(updatePackage(cached, saved, 15_000)).toEqual({ type: "fresh", observedAt: 15_000, snapshot: saved })
  expect(lastSave(saved)).toEqual(saved.lastSave)
  expect(lastSave(dirty)).toBeUndefined()
  expect(savedState(saved)).toBe("package.saved")
  expect(savedState({ ...saved, modified: null })).toBe("package.unknown")
})

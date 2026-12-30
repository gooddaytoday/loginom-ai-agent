import { expect, test } from "bun:test"
import { copyAttempt, initial, initialCopy, lastSave, nextLeavingWindow, savedState, transitionCopy, updatePackage, windowInSight, windowOpening, packageTitle } from "./package-window-machine"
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

test("the working package keeps one copy attempt until it settles", () => {
  const first = {}
  const next = {}
  const pending = transitionCopy(initialCopy, { type: "start", attempt: first })

  expect(copyAttempt(pending)).toBe(first)
  expect(transitionCopy(pending, { type: "start", attempt: next })).toBe(pending)
  expect(transitionCopy(pending, { type: "settled", attempt: next })).toBe(pending)
  expect(transitionCopy(pending, { type: "settled", attempt: first })).toBe(initialCopy)
})

test("leaving the conversation disposes its pending copy attempt", () => {
  const attempt = {}
  const pending = transitionCopy(initialCopy, { type: "start", attempt })
  const disposed = transitionCopy(pending, { type: "disposed" })

  expect(copyAttempt(disposed)).toBeUndefined()
  expect(transitionCopy(disposed, { type: "settled", attempt })).toBe(disposed)
  expect(transitionCopy(disposed, { type: "start", attempt: {} })).toBe(disposed)
})

test.each([
  { windows: undefined, shown: true },
  { windows: [{ sessionID: "own", state: "open" as const }], shown: true },
  { windows: [{ sessionID: "own", state: "busy" as const }], shown: true },
  { windows: [{ sessionID: "own", state: "minimized" as const }], shown: false },
  { windows: [{ sessionID: "other", state: "open" as const }], shown: false },
])("the person can touch the scenario only with their window in sight: $windows", ({ windows, shown }) => {
  expect(windowInSight(windows, "own")).toBe(shown)
})

test.each([
  {
    path: "/demo/ux-proverka-1 — правка агента.lgp",
    name: "ux_proverka_1___правка_агента",
    title: "ux-proverka-1 — правка агента",
  },
  { path: "C:\\demo\\Продажи.LGP", name: null, title: "Продажи" },
  { path: null, name: "Package1", title: "Package1" },
  { path: null, name: null, title: undefined },
])("names a package by its file, not by Loginom's identifier: $title", ({ path, name, title }) => {
  expect(packageTitle(path, name)).toBe(title)
})

test("asks once about each window that has to go, and again about a window opened later", () => {
  const window = { sessionID: "ses_one", generation: 1, openedAt: 5, state: "open", package: null } as const
  const leaving = { ...window, sessionID: "ses_two", leaving: true } as const
  expect(nextLeavingWindow(undefined, new Set())).toBeUndefined()
  expect(nextLeavingWindow([window], new Set())).toBeUndefined()
  expect(nextLeavingWindow([window, leaving], new Set())).toBe(leaving)
  const asked = new Set([windowOpening(leaving)])
  expect(nextLeavingWindow([window, leaving], asked)).toBeUndefined()
  expect(nextLeavingWindow([{ ...leaving, openedAt: 6 }], asked)).toMatchObject({ openedAt: 6 })
})
